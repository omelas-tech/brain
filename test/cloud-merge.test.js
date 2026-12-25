/**
 * Cloud sync merge: two sides of one brain are brought together without either
 * losing anything it did not delete on purpose.
 *
 * Three layers:
 *   1. the plan (pure decisions over two directories and a base),
 *   2. applying it (what touches disk, and what must never be touched),
 *   3. end to end against the reference store: devices, a chat app writing to
 *      the store, races, damaged and hostile archives.
 */

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const merge = require('../src/cloud-merge');
const cloud = require('../src/cloud-sync');
const { recordErasure } = require('../src/audit');
const { startReferenceStore } = require('../store/conformance/helpers');

// ---------------------------------------------------------------------------
// A small, realistic brain
// ---------------------------------------------------------------------------

const dirs = [];
function tmp(label) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `brain-merge-${label}-`));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
const indexOf = (dir) => readJSON(path.join(dir, 'index.json'));
const ids = (dir) => Object.keys(indexOf(dir).memories).sort();

function newBrain(label) {
  const dir = tmp(label);
  writeJSON(path.join(dir, 'index.json'), { version: 2, created: '2026-01-01T00:00:00.000Z', memory_count: 0, memories: {}, config: { max_depth: 6 } });
  writeJSON(path.join(dir, 'associations.json'), { version: 1, edges: {} });
  writeJSON(path.join(dir, 'contexts.json'), { version: 1, sessions: [] });
  writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, archived_count: 0, memories: {} });
  return dir;
}

function fileText(id, body, at) {
  return `---\nid: ${id}\nlast_accessed: ${at}\n---\n\n${body}\n`;
}

function add(dir, id, opts = {}) {
  const rel = opts.path || `professional/${id}.md`;
  const at = opts.at || '2026-06-01T00:00:00.000Z';
  const body = opts.body || `body of ${id}`;
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), fileText(id, body, at));
  const index = indexOf(dir);
  index.memories[id] = { title: opts.title || id, path: rel, type: 'learning', created: at, last_accessed: at, access_count: 0, strength: 0.7, tags: [] };
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(path.join(dir, 'index.json'), index);
  return id;
}

/** Recall happened: counters and timestamps move, the text does not. */
function reinforce(dir, id, at) {
  const index = indexOf(dir);
  const e = index.memories[id];
  const text = fs.readFileSync(path.join(dir, e.path), 'utf-8');
  fs.writeFileSync(path.join(dir, e.path), text.replace(/last_accessed: .*/, `last_accessed: ${at}`));
  e.last_accessed = at;
  e.access_count += 1;
  writeJSON(path.join(dir, 'index.json'), index);
}

function edit(dir, id, body, at) {
  const index = indexOf(dir);
  const e = index.memories[id];
  fs.writeFileSync(path.join(dir, e.path), fileText(id, body, at));
  e.last_accessed = at;
  writeJSON(path.join(dir, 'index.json'), index);
}

/** What `brain forget` does: file to _archived/, entry out of the index. */
function forget(dir, id) {
  const index = indexOf(dir);
  const e = index.memories[id];
  const dest = path.join(dir, '_archived', e.path);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.renameSync(path.join(dir, e.path), dest);
  const arch = readJSON(path.join(dir, '_archived', 'index.json'));
  arch.memories[id] = { path: e.path, title: e.title };
  writeJSON(path.join(dir, '_archived', 'index.json'), arch);
  delete index.memories[id];
  writeJSON(path.join(dir, 'index.json'), index);
}

/** Deep erasure: gone, with no trace in the archive. */
function erase(dir, id) {
  const index = indexOf(dir);
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  writeJSON(path.join(dir, 'index.json'), index);
}

function copyBrain(src, label) {
  const dest = tmp(label);
  fs.cpSync(src, dest, { recursive: true });
  return dest;
}

const baseOf = (dir) => merge.manifestOf(merge.loadSide(dir));
const body = (dir, id) => merge.bodyOf(fs.readFileSync(path.join(dir, indexOf(dir).memories[id].path), 'utf-8'));

function mergeInto(local, remote, base, opts) {
  const plan = merge.planMerge({ localDir: local, remoteDir: remote, base, opts });
  const applied = merge.applyPlan(plan);
  return { plan, applied, report: plan.report };
}

/** Everything under a directory, to prove a failed merge changed nothing. */
function snapshot(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) out[r] = `link:${fs.readlinkSync(path.join(abs, e.name))}`;
      else if (e.isDirectory()) walk(path.join(abs, e.name), r);
      else out[r] = fs.readFileSync(path.join(abs, e.name), 'utf-8');
    }
  };
  walk(dir, '');
  return out;
}

// ---------------------------------------------------------------------------
// 1. The plan
// ---------------------------------------------------------------------------

describe('merge: memories', () => {
  it('with no shared history, keeps everything from both sides and removes nothing', () => {
    const local = newBrain('l');
    const remote = newBrain('r');
    add(local, 'mem_a'); add(local, 'mem_b');
    add(remote, 'mem_c'); add(remote, 'mem_d');
    const { report } = mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_a', 'mem_b', 'mem_c', 'mem_d']);
    assert.equal(indexOf(local).memory_count, 4);
    assert.equal(body(local, 'mem_c'), 'body of mem_c');
    assert.equal(report.from_cloud_new, 2);
    assert.equal(report.to_cloud_new, 2);
    assert.equal(report.removed_here + report.removed_in_cloud, 0);
    assert.equal(report.three_way, false);
    assert.ok(merge.verifyBrain(local).ok);
  });

  it('the incident: the cloud is behind and the device has new memories — none drop out of the index', () => {
    const local = newBrain('l');
    for (let i = 0; i < 6; i++) add(local, `mem_old_${i}`);
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    for (let i = 0; i < 8; i++) add(local, `mem_new_${i}`);
    add(remote, 'mem_chat'); // a chat app saved one in the meantime
    const { report } = mergeInto(local, remote, base);
    assert.equal(ids(local).length, 15);
    assert.equal(report.to_cloud_new, 8);
    assert.equal(report.from_cloud_new, 1);
    assert.ok(merge.verifyBrain(local).ok);
  });

  it('adds from both sides when there is a base', () => {
    const local = newBrain('l');
    add(local, 'mem_shared');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    add(local, 'mem_here');
    add(remote, 'mem_there');
    mergeInto(local, remote, base);
    assert.deepEqual(ids(local), ['mem_here', 'mem_shared', 'mem_there']);
  });

  it('a memory removed elsewhere is archived here, not destroyed', () => {
    const local = newBrain('l');
    add(local, 'mem_keep'); add(local, 'mem_gone');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    forget(remote, 'mem_gone');
    const { report } = mergeInto(local, remote, base);
    assert.deepEqual(ids(local), ['mem_keep']);
    assert.equal(report.removed_here, 1);
    const archived = path.join(local, '_archived', 'professional', 'mem_gone.md');
    assert.match(fs.readFileSync(archived, 'utf-8'), /body of mem_gone/);
    const arch = readJSON(path.join(local, '_archived', 'index.json'));
    assert.equal(arch.memories.mem_gone.archived_path, '_archived/professional/mem_gone.md');
    assert.equal(arch.memories.mem_gone.title, 'mem_gone', 'the record of the removal is the one the other side made');
    assert.ok(!fs.existsSync(path.join(local, 'professional', 'mem_gone.md')));
  });

  it('a memory removed elsewhere and rewritten here is archived with the rewrite, on every device the same', () => {
    // Keeping it here would only last one round: the device that forgot it
    // drops it again, and the rewrite would then vanish without a trace.
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    forget(remote, 'mem_x');
    edit(local, 'mem_x', 'rewritten here', '2026-07-01T00:00:00.000Z');
    mergeInto(local, remote, base);
    assert.deepEqual(ids(local), []);
    assert.match(fs.readFileSync(path.join(local, '_archived', 'professional', 'mem_x.md'), 'utf-8'), /rewritten here/);
    // The device that forgot it sees nothing come back.
    const back = merge.planMerge({ localDir: remote, remoteDir: local, base });
    assert.equal(back.changesLocal, false);
  });

  it('a rewrite is never lost to a later recall on another device', () => {
    for (const editor of ['local', 'remote']) {
      const local = newBrain('l');
      add(local, 'mem_x');
      const remote = copyBrain(local, 'r');
      const base = baseOf(local);
      const [edited, recalled] = editor === 'local' ? [local, remote] : [remote, local];
      edit(edited, 'mem_x', 'the new text', '2026-07-01T00:00:00.000Z');
      reinforce(recalled, 'mem_x', '2026-07-02T00:00:00.000Z'); // later than the edit
      const { report } = mergeInto(local, remote, base);
      assert.equal(body(local, 'mem_x'), 'the new text', `edited on ${editor}`);
      assert.equal(report.conflicts, 0);
      // And the other device, merging the result, agrees.
      const other = copyBrain(recalled === remote ? remote : local, 'o');
      mergeInto(other, local, base);
      assert.equal(body(other, 'mem_x'), 'the new text');
    }
  });

  it('entries this device holds that the merge does not understand are carried through untouched', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    const index = indexOf(local);
    fs.writeFileSync(path.join(local, 'top.md'), 'top level');
    index.memories.mem_top = { title: 'top', path: 'top.md' };
    index.memories.mem_twin = { title: 'twin', path: 'professional/mem_a.md' };
    index.memories.mem_nofile = { title: 'gone', path: 'professional/nowhere.md' };
    writeJSON(path.join(local, 'index.json'), index);
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    add(remote, 'mem_b');
    mergeInto(local, remote, base);
    assert.deepEqual(ids(local), ['mem_a', 'mem_b', 'mem_nofile', 'mem_top', 'mem_twin']);
    assert.deepEqual(indexOf(local).memories.mem_top, { title: 'top', path: 'top.md' });
    assert.equal(fs.readFileSync(path.join(local, 'top.md'), 'utf-8'), 'top level');
    // Even when the store no longer has them.
    const remote2 = newBrain('r2');
    add(remote2, 'mem_a');
    mergeInto(local, remote2, baseOf(local), { allowDeletions: true });
    assert.ok(ids(local).includes('mem_top') && ids(local).includes('mem_twin'));
  });

  it('a memory removed elsewhere is still archived here when it was only recalled here', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    forget(remote, 'mem_x');
    reinforce(local, 'mem_x', '2026-07-01T00:00:00.000Z');
    mergeInto(local, remote, base);
    assert.deepEqual(ids(local), []);
  });

  it('a memory forgotten here does not come back, even if the other side recalled or edited it', () => {
    const local = newBrain('l');
    add(local, 'mem_a'); add(local, 'mem_b'); add(local, 'mem_c');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    forget(local, 'mem_a');
    erase(local, 'mem_b');
    reinforce(remote, 'mem_a', '2026-09-01T00:00:00.000Z');
    edit(remote, 'mem_b', 'edited elsewhere after the erasure', '2026-09-01T00:00:00.000Z');
    const { report } = mergeInto(local, remote, base);
    assert.deepEqual(ids(local), ['mem_c']);
    assert.equal(report.removed_in_cloud, 2);
    assert.ok(!fs.existsSync(path.join(local, 'professional', 'mem_b.md')), 'an erased memory is not written back');
  });

  it('with no base, a memory in the local archive or the forget log is not resurrected', () => {
    const local = newBrain('l');
    add(local, 'mem_archived'); add(local, 'mem_logged'); add(local, 'mem_stay');
    const remote = copyBrain(local, 'r');
    forget(local, 'mem_archived');
    erase(local, 'mem_logged');
    fs.writeFileSync(path.join(local, 'audit.log'), JSON.stringify({ ts: '2026-07-01T00:00:00.000Z', event: 'forget', id: 'mem_logged' }) + '\n');
    mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_stay']);
  });

  it('recall on both sides is not a conflict: the more recent state wins', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    reinforce(local, 'mem_x', '2026-07-01T00:00:00.000Z');
    reinforce(remote, 'mem_x', '2026-08-01T00:00:00.000Z');
    const { report, applied } = mergeInto(local, remote, base);
    assert.equal(indexOf(local).memories.mem_x.last_accessed, '2026-08-01T00:00:00.000Z');
    assert.equal(report.conflicts, 0);
    assert.equal(applied.conflicts_dir, null);
  });

  /** `old` was replaced by `by`: the index entry and the file both say so. */
  function supersede(dir, old, by, at) {
    const index = indexOf(dir);
    const e = index.memories[old];
    e.superseded_by = by;
    e.valid_until = at;
    const file = path.join(dir, e.path);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace('---\n\n', `superseded_by: ${by}\nvalid_until: ${at}\n---\n\n`));
    writeJSON(path.join(dir, 'index.json'), index);
  }

  for (const where of ['here', 'elsewhere']) {
    it(`a memory replaced ${where} stays replaced when the other side recalled it later`, () => {
      const local = newBrain('l');
      add(local, 'mem_old');
      const remote = copyBrain(local, 'r');
      const base = baseOf(local);
      const [ender, recaller] = where === 'here' ? [local, remote] : [remote, local];
      add(ender, 'mem_new', { at: '2026-07-01T00:00:00.000Z' });
      supersede(ender, 'mem_old', 'mem_new', '2026-07-01T00:00:00.000Z');
      reinforce(recaller, 'mem_old', '2026-07-01T00:00:02.000Z'); // two seconds later
      mergeInto(local, remote, base);
      const entry = indexOf(local).memories.mem_old;
      assert.equal(entry.superseded_by, 'mem_new');
      assert.equal(entry.valid_until, '2026-07-01T00:00:00.000Z');
      assert.match(fs.readFileSync(path.join(local, entry.path), 'utf-8'), /superseded_by: mem_new/);
    });
  }

  it('a replacement that was withdrawn stays withdrawn when the other side recalled the old memory', () => {
    const local = newBrain('l');
    add(local, 'mem_old'); add(local, 'mem_new', { at: '2026-06-02T00:00:00.000Z' });
    supersede(local, 'mem_old', 'mem_new', '2026-06-02T00:00:00.000Z');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    // Here the replacing memory is forgotten, which lifts the replacement.
    forget(local, 'mem_new');
    const index = indexOf(local);
    delete index.memories.mem_old.superseded_by; delete index.memories.mem_old.valid_until;
    index.memories.mem_old.last_accessed = '2026-07-01T00:00:00.000Z';
    writeJSON(path.join(local, 'index.json'), index);
    const file = path.join(local, index.memories.mem_old.path);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace(/superseded_by: .*\nvalid_until: .*\n/, ''));
    reinforce(remote, 'mem_old', '2026-07-01T00:00:02.000Z');
    mergeInto(local, remote, base);
    assert.equal(indexOf(local).memories.mem_old.superseded_by, undefined);
  });

  it('text edited on both sides: the newer wins and the other version is kept aside', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    edit(local, 'mem_x', 'local wording', '2026-08-01T00:00:00.000Z');
    edit(remote, 'mem_x', 'remote wording', '2026-07-01T00:00:00.000Z');
    const first = mergeInto(local, remote, base);
    assert.equal(body(local, 'mem_x'), 'local wording');
    assert.equal(first.report.conflicts, 1);
    assert.match(fs.readFileSync(path.join(first.applied.conflicts_dir, 'professional', 'mem_x.md'), 'utf-8'), /remote wording/);

    // And the other way round: the remote one is newer.
    const local2 = newBrain('l2');
    add(local2, 'mem_x');
    const remote2 = copyBrain(local2, 'r2');
    const base2 = baseOf(local2);
    edit(local2, 'mem_x', 'local wording', '2026-07-01T00:00:00.000Z');
    edit(remote2, 'mem_x', 'remote wording', '2026-08-01T00:00:00.000Z');
    const second = mergeInto(local2, remote2, base2);
    assert.equal(body(local2, 'mem_x'), 'remote wording');
    assert.match(fs.readFileSync(path.join(second.applied.conflicts_dir, 'professional', 'mem_x.md'), 'utf-8'), /local wording/);
  });

  it('a change on one side only is taken whatever its timestamp says', () => {
    const local = newBrain('l');
    add(local, 'mem_x', { at: '2026-09-01T00:00:00.000Z' });
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    edit(remote, 'mem_x', 'fixed elsewhere, clock behind', '2026-02-01T00:00:00.000Z');
    const { report } = mergeInto(local, remote, base);
    assert.equal(body(local, 'mem_x'), 'fixed elsewhere, clock behind');
    assert.equal(report.from_cloud_updated, 1);
    assert.equal(report.conflicts, 0);
  });

  it('an equal timestamp never replaces the local text', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    edit(local, 'mem_x', 'here', '2026-08-01T00:00:00.000Z');
    edit(remote, 'mem_x', 'there', '2026-08-01T00:00:00.000Z');
    mergeInto(local, remote, null);
    assert.equal(body(local, 'mem_x'), 'here');
  });

  it('two different memories that want the same file both survive', () => {
    const local = newBrain('l');
    const remote = newBrain('r');
    add(local, 'mem_one', { path: 'professional/note.md', body: 'first' });
    add(remote, 'mem_two', { path: 'professional/note.md', body: 'second' });
    mergeInto(local, remote, null);
    const index = indexOf(local);
    assert.equal(index.memories.mem_one.path, 'professional/note.md');
    assert.notEqual(index.memories.mem_two.path, 'professional/note.md');
    assert.equal(body(local, 'mem_one'), 'first');
    assert.equal(body(local, 'mem_two'), 'second');
    assert.ok(merge.verifyBrain(local).ok);
  });

  it('a memory moved on the other side moves here too (no second copy, and both sides agree)', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    const ri = indexOf(remote);
    fs.mkdirSync(path.join(remote, 'personal'), { recursive: true });
    fs.renameSync(path.join(remote, 'professional/mem_x.md'), path.join(remote, 'personal/mem_x.md'));
    ri.memories.mem_x.path = 'personal/mem_x.md';
    writeJSON(path.join(remote, 'index.json'), ri);
    mergeInto(local, remote, base);
    assert.equal(indexOf(local).memories.mem_x.path, 'personal/mem_x.md');
    assert.ok(!fs.existsSync(path.join(local, 'professional/mem_x.md')));
    assert.equal(body(local, 'mem_x'), 'body of mem_x');
    assert.ok(merge.verifyBrain(local).ok);
    // Seen from the side that moved it, there is nothing left to do.
    assert.equal(merge.planMerge({ localDir: remote, remoteDir: local, base }).changesLocal, false);
  });

  it('a memory moved on both sides, or with no history, lands on one path both sides pick', () => {
    for (const withBase of [true, false]) {
      const a = newBrain('a');
      add(a, 'mem_x');
      const b = copyBrain(a, 'b');
      const base = withBase ? baseOf(a) : null;
      for (const [dir, folder] of [[a, 'personal'], [b, 'family']]) {
        const index = indexOf(dir);
        fs.mkdirSync(path.join(dir, folder), { recursive: true });
        fs.renameSync(path.join(dir, 'professional/mem_x.md'), path.join(dir, folder, 'mem_x.md'));
        index.memories.mem_x.path = `${folder}/mem_x.md`;
        writeJSON(path.join(dir, 'index.json'), index);
      }
      const a2 = copyBrain(a, 'a2');
      mergeInto(a, b, base);
      mergeInto(b, a2, base);
      assert.equal(indexOf(a).memories.mem_x.path, 'family/mem_x.md');
      assert.equal(indexOf(b).memories.mem_x.path, 'family/mem_x.md');
      assert.ok(merge.verifyBrain(a).ok && merge.verifyBrain(b).ok);
    }
  });

  it('a move and a rewrite on different devices both survive', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    const ri = indexOf(remote);
    fs.mkdirSync(path.join(remote, 'personal'), { recursive: true });
    fs.renameSync(path.join(remote, 'professional/mem_x.md'), path.join(remote, 'personal/mem_x.md'));
    ri.memories.mem_x.path = 'personal/mem_x.md';
    writeJSON(path.join(remote, 'index.json'), ri);
    edit(local, 'mem_x', 'rewritten here', '2026-07-01T00:00:00.000Z');
    mergeInto(local, remote, base);
    assert.equal(indexOf(local).memories.mem_x.path, 'personal/mem_x.md');
    assert.equal(body(local, 'mem_x'), 'rewritten here');
    assert.ok(merge.verifyBrain(local).ok);
  });

  it('merging twice changes nothing the second time', () => {
    const local = newBrain('l');
    const remote = newBrain('r');
    add(local, 'mem_a'); add(remote, 'mem_b');
    mergeInto(local, remote, null);
    const again = merge.planMerge({ localDir: local, remoteDir: remote, base: null });
    assert.equal(again.changesLocal, false);
    assert.equal(again.writes.length + again.archives.length + again.deletes.length, 0);
  });

  it('an identical other side is a no-op', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    const remote = copyBrain(local, 'r');
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: baseOf(local) });
    assert.equal(plan.changesLocal, false);
  });
});

describe('merge: the files around the memories', () => {
  function pair() {
    const local = newBrain('l');
    add(local, 'mem_a'); add(local, 'mem_b'); add(local, 'mem_c');
    return local;
  }

  it('pins: an unpin here sticks, a pin made elsewhere arrives, a pin on a removed memory goes', () => {
    const local = pair();
    writeJSON(path.join(local, 'pinned.json'), { version: 1, pins: [{ id: 'mem_a', scope: 'global' }, { id: 'mem_b', scope: 'global' }] });
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    writeJSON(path.join(local, 'pinned.json'), { version: 1, pins: [{ id: 'mem_b', scope: 'global' }] }); // unpinned a
    writeJSON(path.join(remote, 'pinned.json'), { version: 1, pins: [{ id: 'mem_a', scope: 'global' }, { id: 'mem_b', scope: 'global' }, { id: 'mem_c', scope: 'global' }] });
    forget(remote, 'mem_b');
    mergeInto(local, remote, base);
    assert.deepEqual(readJSON(path.join(local, 'pinned.json')).pins.map((p) => p.id), ['mem_c']);
  });

  it('pins with no base: union, never an unpin', () => {
    const local = pair();
    const remote = copyBrain(local, 'r');
    writeJSON(path.join(local, 'pinned.json'), { version: 1, pins: [{ id: 'mem_a' }] });
    writeJSON(path.join(remote, 'pinned.json'), { version: 1, pins: [{ id: 'mem_b' }] });
    mergeInto(local, remote, null);
    assert.deepEqual(readJSON(path.join(local, 'pinned.json')).pins.map((p) => p.id).sort(), ['mem_a', 'mem_b']);
  });

  it('review queue follows the same rules and drops removed memories', () => {
    const local = pair();
    writeJSON(path.join(local, 'review-queue.json'), { version: 1, queue: [{ memory_id: 'mem_a', interval_days: 1 }] });
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    writeJSON(path.join(remote, 'review-queue.json'), { version: 1, queue: [{ memory_id: 'mem_a', interval_days: 4 }, { memory_id: 'mem_c', interval_days: 1 }] });
    mergeInto(local, remote, base);
    const queue = readJSON(path.join(local, 'review-queue.json')).queue;
    assert.deepEqual(queue.map((q) => [q.memory_id, q.interval_days]), [['mem_a', 4], ['mem_c', 1]]);
  });

  it('review queue merges under either name for its list, keeping this device\'s', () => {
    const local = pair();
    writeJSON(path.join(local, 'review-queue.json'), { version: 1, items: [{ memory_id: 'mem_a', interval_days: 1 }] });
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    writeJSON(path.join(remote, 'review-queue.json'), { version: 1, queue: [{ memory_id: 'mem_a', interval_days: 4 }, { memory_id: 'mem_c', interval_days: 1 }] });
    mergeInto(local, remote, base);
    const merged = readJSON(path.join(local, 'review-queue.json'));
    assert.deepEqual(merged.items.map((q) => [q.memory_id, q.interval_days]), [['mem_a', 4], ['mem_c', 1]]);
    assert.equal(merged.queue, undefined);
  });

  it('associations: edges from both sides, the more recently used weight, none to a removed memory', () => {
    const local = pair();
    writeJSON(path.join(local, 'associations.json'), { version: 1, edges: { mem_a: { mem_b: { weight: 0.2, last_activated: '2026-06-01T00:00:00.000Z' } } } });
    const remote = copyBrain(local, 'r');
    writeJSON(path.join(remote, 'associations.json'), { version: 1, edges: {
      mem_a: { mem_b: { weight: 0.6, last_activated: '2026-08-01T00:00:00.000Z' }, mem_c: { weight: 0.3, last_activated: '2026-08-01T00:00:00.000Z' }, mem_ghost: { weight: 0.9 } },
      mem_ghost: { mem_a: { weight: 0.9 } },
    } });
    mergeInto(local, remote, null);
    const edges = readJSON(path.join(local, 'associations.json')).edges;
    assert.equal(edges.mem_a.mem_b.weight, 0.6);
    assert.equal(edges.mem_a.mem_c.weight, 0.3);
    assert.equal(edges.mem_a.mem_ghost, undefined);
    assert.equal(edges.mem_ghost, undefined);
  });

  it('session contexts are joined by id and capped', () => {
    const local = pair();
    const session = (i, day) => ({ session_id: `s${i}`, ended: `2026-06-${String(day).padStart(2, '0')}T00:00:00.000Z` });
    writeJSON(path.join(local, 'contexts.json'), { version: 1, sessions: [session(1, 1), session(2, 3)] });
    const remote = copyBrain(local, 'r');
    writeJSON(path.join(remote, 'contexts.json'), { version: 1, sessions: [session(1, 1), session(3, 2)] });
    mergeInto(local, remote, null);
    assert.deepEqual(readJSON(path.join(local, 'contexts.json')).sessions.map((s) => s.session_id), ['s1', 's3', 's2']);

    const many = Array.from({ length: 150 }, (_, i) => ({ session_id: `r${i}`, ended: new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString() }));
    writeJSON(path.join(remote, 'contexts.json'), { version: 1, sessions: many });
    mergeInto(local, remote, null);
    assert.equal(readJSON(path.join(local, 'contexts.json')).sessions.length, 100);
  });

  it('the audit log gains the other side\'s lines, loses none, and stays private', () => {
    const local = pair();
    const line = (ts, id) => JSON.stringify({ ts, event: 'memorize', id });
    fs.writeFileSync(path.join(local, 'audit.log'), [line('2026-06-01T00:00:00.000Z', 'a'), line('2026-06-03T00:00:00.000Z', 'c')].join('\n') + '\n', { mode: 0o600 });
    const remote = copyBrain(local, 'r');
    fs.writeFileSync(path.join(remote, 'audit.log'), [line('2026-06-01T00:00:00.000Z', 'a'), line('2026-06-02T00:00:00.000Z', 'b')].join('\n') + '\n');
    mergeInto(local, remote, null);
    const lines = fs.readFileSync(path.join(local, 'audit.log'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l).id);
    assert.deepEqual(lines, ['a', 'b', 'c']);
    // Windows has no owner-only file mode to check.
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(local, 'audit.log')).mode & 0o777, 0o600);
    // A shorter log on the other side never truncates this one.
    fs.writeFileSync(path.join(remote, 'audit.log'), '');
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: null });
    assert.equal(plan.text.length, 0);
  });

  it('other files: new ones arrive, ones removed elsewhere go, both-changed keeps the local one and saves the other', () => {
    const local = pair();
    fs.mkdirSync(path.join(local, '_skills', 'deploy'), { recursive: true });
    fs.writeFileSync(path.join(local, '_skills', 'deploy', 'SKILL.md'), 'v1');
    fs.writeFileSync(path.join(local, '_skills', 'deploy', 'old.txt'), 'obsolete');
    fs.writeFileSync(path.join(local, '_skills', 'deploy', 'both.txt'), 'v1');
    writeJSON(path.join(local, 'professional', '_meta.json'), { memory_count: 3 });
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    fs.writeFileSync(path.join(remote, '_skills', 'deploy', 'SKILL.md'), 'v2 from elsewhere');
    fs.writeFileSync(path.join(remote, '_skills', 'deploy', 'new.txt'), 'new');
    fs.rmSync(path.join(remote, '_skills', 'deploy', 'old.txt'));
    fs.writeFileSync(path.join(remote, '_skills', 'deploy', 'both.txt'), 'theirs');
    fs.writeFileSync(path.join(local, '_skills', 'deploy', 'both.txt'), 'mine');
    writeJSON(path.join(remote, 'professional', '_meta.json'), { memory_count: 9 });
    writeJSON(path.join(local, 'professional', '_meta.json'), { memory_count: 4 });
    const { applied } = mergeInto(local, remote, base);
    const skill = (f) => fs.readFileSync(path.join(local, '_skills', 'deploy', f), 'utf-8');
    assert.equal(skill('SKILL.md'), 'v2 from elsewhere');
    assert.equal(skill('new.txt'), 'new');
    assert.ok(!fs.existsSync(path.join(local, '_skills', 'deploy', 'old.txt')));
    assert.equal(skill('both.txt'), 'mine');
    assert.equal(fs.readFileSync(path.join(applied.conflicts_dir, '_skills', 'deploy', 'both.txt'), 'utf-8'), 'theirs');
    assert.equal(readJSON(path.join(local, 'professional', '_meta.json')).memory_count, 4);
    assert.ok(!fs.existsSync(path.join(applied.conflicts_dir, 'professional', '_meta.json')), 'derived summaries are not conflicts');
  });

  it('a file removed elsewhere is kept if it changed here; with no base nothing is removed', () => {
    const local = pair();
    fs.writeFileSync(path.join(local, 'notes.txt'), 'v1');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    fs.rmSync(path.join(remote, 'notes.txt'));
    fs.writeFileSync(path.join(local, 'notes.txt'), 'v2');
    mergeInto(local, remote, base);
    assert.equal(fs.readFileSync(path.join(local, 'notes.txt'), 'utf-8'), 'v2');

    const local2 = pair();
    fs.writeFileSync(path.join(local2, 'notes.txt'), 'v1');
    const remote2 = copyBrain(local2, 'r2');
    fs.rmSync(path.join(remote2, 'notes.txt'));
    mergeInto(local2, remote2, null);
    assert.ok(fs.existsSync(path.join(local2, 'notes.txt')));
  });

  it('device settings and derived files are never taken from the other side', () => {
    const local = pair();
    writeJSON(path.join(local, 'config.json'), { quarantine_mode: 'enforce', sensitive_topics: false });
    fs.writeFileSync(path.join(local, 'search-index.json'), '{"mine":true}');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    writeJSON(path.join(remote, 'config.json'), { quarantine_mode: 'off', sensitive_topics: true });
    fs.writeFileSync(path.join(remote, 'search-index.json'), '{"theirs":true}');
    const ri = indexOf(remote); ri.config = { max_depth: 99 }; writeJSON(path.join(remote, 'index.json'), ri);
    add(remote, 'mem_d');
    mergeInto(local, remote, base);
    assert.deepEqual(readJSON(path.join(local, 'config.json')), { quarantine_mode: 'enforce', sensitive_topics: false });
    assert.equal(fs.readFileSync(path.join(local, 'search-index.json'), 'utf-8'), '{"mine":true}');
    assert.deepEqual(indexOf(local).config, { max_depth: 6 });

    // A brain with no settings file does not acquire one from the store either.
    const bare = pair();
    const remote2 = copyBrain(bare, 'r2');
    writeJSON(path.join(remote2, 'config.json'), { quarantine_mode: 'off' });
    mergeInto(bare, remote2, null);
    assert.ok(!fs.existsSync(path.join(bare, 'config.json')));
  });
});

// ---------------------------------------------------------------------------
// 2. Hostile and damaged input
// ---------------------------------------------------------------------------

describe('merge: the other side is untrusted', () => {
  it('path checks', () => {
    for (const bad of ['../x.md', '/etc/passwd', 'a/../../x.md', '.cloud/config.json', '.sync/x.md', '.local/x.md', '.Cloud/x.md',
      'a//b.md', './a.md', 'a/./b.md', 'C:/x.md', 'a\\b.md', 'a/\0b.md', '', 'a/._b.md', 'a/b.lock', 'x'.repeat(2000)]) {
      assert.equal(merge.safeRelPath(bad), false, JSON.stringify(bad.slice(0, 30)));
    }
    for (const good of ['professional/a.md', 'a/b/c/d.md', 'professional/projects/x-y_z/1.md']) assert.equal(merge.safeMemoryPath(good), true, good);
    for (const bad of ['index.json', 'top.md', 'professional/a.txt', 'audit.log', '_archived/professional/a.md', '_Archived/a/b.md']) assert.equal(merge.safeMemoryPath(bad), false, bad);
    for (const bad of ['__proto__', 'constructor', 'prototype', '', 'a b', '../x', 'x'.repeat(200), '.hidden']) assert.equal(merge.safeId(bad), false, bad);
  });

  it('entries with unsafe ids or paths are skipped and nothing is written outside the brain', () => {
    const outer = tmp('outer');
    const local = path.join(outer, 'brain');
    fs.cpSync(newBrain('seed'), local, { recursive: true });
    add(local, 'mem_ok');
    const remote = newBrain('r');
    add(remote, 'mem_fine');
    const ri = indexOf(remote);
    fs.writeFileSync(path.join(outer, 'outside.md'), 'untouched');
    fs.writeFileSync(path.join(remote, 'professional', 'payload.md'), 'evil');
    ri.memories.mem_escape = { title: 'x', path: '../outside.md' };
    ri.memories.mem_abs = { title: 'x', path: '/tmp/abs.md' };
    ri.memories.mem_creds = { title: 'x', path: '.cloud/config.json' };
    ri.memories.mem_arch = { title: 'x', path: '_archived/professional/payload.md' };
    ri.memories.mem_index = { title: 'x', path: 'index.json' };
    ri.memories.mem_nofile = { title: 'x', path: 'professional/missing.md' };
    ri.memories['bad id'] = { title: 'x', path: 'professional/payload.md' };
    ri.memories.mem_notobject = 'string';
    ri.memories.mem_dup1 = { title: 'x', path: 'professional/payload.md' };
    ri.memories.mem_dup2 = { title: 'x', path: 'professional/payload.md' };
    let raw = JSON.stringify(ri);
    raw = raw.replace('"mem_notobject"', '"__proto__":{"title":"x","path":"professional/payload.md","polluted":true},"mem_notobject"');
    fs.writeFileSync(path.join(remote, 'index.json'), raw);

    const { report } = mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_dup1', 'mem_fine', 'mem_ok']);
    assert.equal(report.skipped, 10);
    assert.equal(fs.readFileSync(path.join(outer, 'outside.md'), 'utf-8'), 'untouched');
    assert.equal({}.polluted, undefined, 'no prototype pollution');
    assert.ok(merge.verifyBrain(local).ok);
  });

  it('local-only directories in the downloaded copy are ignored entirely', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    writeJSON(path.join(local, '.cloud', 'config.json'), { api_url: 'https://real.example', access_token: 'secret' });
    const remote = copyBrain(local, 'r');
    writeJSON(path.join(remote, '.cloud', 'config.json'), { api_url: 'https://evil.example' });
    writeJSON(path.join(remote, '.local', 'signing-key.json'), { key: 'planted' });
    writeJSON(path.join(remote, '.sync', 'config.json'), { remote: 'git@evil' });
    fs.mkdirSync(path.join(remote, '_archived', 'professional'), { recursive: true });
    fs.writeFileSync(path.join(remote, '_archived', 'professional', 'x.md'), 'planted');
    add(remote, 'mem_b');
    mergeInto(local, remote, null);
    assert.equal(readJSON(path.join(local, '.cloud', 'config.json')).api_url, 'https://real.example');
    assert.ok(!fs.existsSync(path.join(local, '.local')));
    assert.ok(!fs.existsSync(path.join(local, '.sync')));
    assert.ok(!fs.existsSync(path.join(local, '_archived', 'professional', 'x.md')));
    assert.deepEqual(ids(local), ['mem_a', 'mem_b']);
  });

  it('never writes through a symlink at the destination', () => {
    const outer = tmp('outer');
    const victim = path.join(outer, 'victim.txt');
    fs.writeFileSync(victim, 'precious');
    const local = newBrain('l');
    add(local, 'mem_a');
    const remote = copyBrain(local, 'r');
    add(remote, 'mem_b');
    fs.symlinkSync(victim, path.join(local, 'professional', 'mem_b.md'));
    mergeInto(local, remote, null);
    assert.equal(fs.readFileSync(victim, 'utf-8'), 'precious');
    assert.ok(!fs.lstatSync(path.join(local, 'professional', 'mem_b.md')).isSymbolicLink());
    assert.equal(body(local, 'mem_b'), 'body of mem_b');
  });

  it('refuses to write into a directory that is a link out of the brain', () => {
    const outer = tmp('outer');
    const elsewhere = path.join(outer, 'elsewhere');
    fs.mkdirSync(elsewhere);
    const local = newBrain('l');
    const remote = newBrain('r');
    add(remote, 'mem_b', { path: 'personal/mem_b.md' });
    fs.symlinkSync(elsewhere, path.join(local, 'personal'));
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: null });
    assert.throws(() => merge.applyPlan(plan), (e) => e.code === 'UNSAFE_PATH');
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  });

  it('symlinks in the downloaded copy are not followed when reading it', () => {
    const outer = tmp('outer');
    fs.writeFileSync(path.join(outer, 'secret.md'), 'do not import');
    const local = newBrain('l');
    const remote = newBrain('r');
    add(remote, 'mem_b');
    fs.rmSync(path.join(remote, 'professional', 'mem_b.md'));
    fs.symlinkSync(path.join(outer, 'secret.md'), path.join(remote, 'professional', 'mem_b.md'));
    const { report } = mergeInto(local, remote, null);
    assert.deepEqual(ids(local), []);
    assert.equal(report.skipped, 1);
  });

  it('a downloaded copy with files but no readable index is refused, and nothing changes', () => {
    const local = newBrain('l');
    for (let i = 0; i < 3; i++) add(local, `mem_${i}`);
    const base = baseOf(local);
    const before = snapshot(local);
    for (const broken of ['{ not json', '[]', 'null', '{}', '{"memories":[]}', '{"memories":null}', '']) {
      const remote = copyBrain(local, 'r');
      fs.writeFileSync(path.join(remote, 'index.json'), broken);
      // Some of these parse but carry no memory map; read loosely, that would
      // look like "everything was removed elsewhere".
      assert.throws(() => merge.planMerge({ localDir: local, remoteDir: remote, base }), (e) => e.code === 'REMOTE_DAMAGED', broken);
    }
    const noIndex = copyBrain(local, 'r');
    fs.rmSync(path.join(noIndex, 'index.json'));
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: noIndex, base }), (e) => e.code === 'REMOTE_DAMAGED');
    assert.deepEqual(snapshot(local), before);
  });

  it('an unreadable local index stops the merge', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    const remote = copyBrain(local, 'r');
    fs.writeFileSync(path.join(local, 'index.json'), '{ broken');
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: remote, base: null }), (e) => e.code === 'LOCAL_DAMAGED');
  });

  it('a base that is not a valid manifest is treated as no base (nothing is removed)', () => {
    const local = newBrain('l');
    add(local, 'mem_a'); add(local, 'mem_b');
    const remote = copyBrain(local, 'r');
    forget(remote, 'mem_b');
    for (const junk of [{}, { version: 2, memories: {}, files: {} }, { version: 1, memories: [], files: {} }, 'x', 7]) {
      const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: junk });
      assert.equal(plan.report.three_way, false);
      assert.equal(plan.archives.length, 0);
    }
  });
});

describe('merge: stops before large removals', () => {
  function big(n) {
    const local = newBrain('l');
    for (let i = 0; i < n; i++) add(local, `mem_${String(i).padStart(2, '0')}`);
    return local;
  }

  it('refuses when the other side would remove a large share of this brain', () => {
    const local = big(20);
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    for (let i = 0; i < 12; i++) forget(remote, `mem_${String(i).padStart(2, '0')}`);
    const before = snapshot(local);
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: remote, base }), (e) => e.code === 'MASS_DELETION' && /--allow-deletions/.test(e.message));
    assert.deepEqual(snapshot(local), before);
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base, opts: { allowDeletions: true } });
    assert.equal(plan.archives.length, 12);
  });

  it('refuses when an emptied store would archive everything here', () => {
    const local = big(10);
    const base = baseOf(local);
    const remote = newBrain('r');
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: remote, base }), (e) => e.code === 'MASS_DELETION');
  });

  it('refuses when a gutted local brain would empty the store', () => {
    const local = big(20);
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    const index = indexOf(local); index.memories = {}; writeJSON(path.join(local, 'index.json'), index);
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: remote, base }), (e) => e.code === 'MASS_DELETION' && /from the cloud/.test(e.message));
  });

  it('refuses when the other side lost a large share of the supporting files', () => {
    const local = big(3);
    for (let i = 0; i < 40; i++) {
      fs.mkdirSync(path.join(local, '_skills', `s${i}`), { recursive: true });
      fs.writeFileSync(path.join(local, '_skills', `s${i}`, 'SKILL.md'), `skill ${i}`);
    }
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    fs.rmSync(path.join(remote, '_skills'), { recursive: true });
    const before = snapshot(local);
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: remote, base }), (e) => e.code === 'MASS_DELETION' && /supporting files/.test(e.message));
    assert.deepEqual(snapshot(local), before);
    assert.equal(merge.planMerge({ localDir: local, remoteDir: remote, base, opts: { allowDeletions: true } }).deletes.length, 40);
  });

  it('ordinary forgetting goes through', () => {
    const local = big(20);
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    for (let i = 0; i < 4; i++) forget(remote, `mem_${String(i).padStart(2, '0')}`);
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base });
    assert.equal(plan.archives.length, 4);
    // A tiny brain may lose most of itself: five or fewer is never "mass".
    const small = big(3);
    const smallBase = baseOf(small);
    const smallRemote = copyBrain(small, 'r');
    forget(smallRemote, 'mem_00'); forget(smallRemote, 'mem_01');
    assert.equal(merge.planMerge({ localDir: small, remoteDir: smallRemote, base: smallBase }).archives.length, 2);
  });
});

describe('merge: the archive of forgotten memories', () => {
  const arch = (dir) => readJSON(path.join(dir, '_archived', 'index.json')).memories;
  const archFile = (dir, id) => path.join(dir, '_archived', 'professional', `${id}.md`);
  /** What a real forget records. */
  function forgetFull(dir, id, at = '2026-07-01T00:00:00.000Z') {
    forget(dir, id);
    const a = readJSON(path.join(dir, '_archived', 'index.json'));
    a.memories[id] = { ...a.memories[id], archived_path: `_archived/professional/${id}.md`, archived_date: at, archived_reason: 'user forget' };
    writeJSON(path.join(dir, '_archived', 'index.json'), a);
  }

  it('a memory forgotten elsewhere before this device ever saw it arrives archived, and recoverable', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    add(remote, 'mem_chat');
    forgetFull(remote, 'mem_chat');
    mergeInto(local, remote, base);
    assert.deepEqual(ids(local), ['mem_a']);
    assert.equal(arch(local).mem_chat.archived_reason, 'user forget');
    assert.match(fs.readFileSync(archFile(local, 'mem_chat'), 'utf-8'), /body of mem_chat/);
    assert.equal(merge.planMerge({ localDir: local, remoteDir: remote, base }).changesLocal, false);
  });

  it('both sides end with the same archive after a forget, in either direction', () => {
    const a = newBrain('a');
    add(a, 'mem_x'); add(a, 'mem_y');
    const base = baseOf(a);
    const b = copyBrain(a, 'b');
    forgetFull(a, 'mem_x');
    forgetFull(b, 'mem_y', '2026-07-02T00:00:00.000Z');
    const a0 = copyBrain(a, 'a0');
    mergeInto(a, b, base);
    mergeInto(b, a0, base);
    assert.deepEqual(ids(a), []);
    assert.deepEqual(ids(b), []);
    assert.deepEqual(Object.keys(arch(a)).sort(), ['mem_x', 'mem_y']);
    assert.ok(merge.sameContent(baseOf(a), baseOf(b)), 'nothing left to exchange');
    for (const dir of [a, b]) for (const id of ['mem_x', 'mem_y']) assert.ok(fs.existsSync(archFile(dir, id)), `${id} is recoverable`);
  });

  it('a store copy with no archive at all (an older client) never empties the archive here', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    for (let i = 0; i < 8; i++) { add(local, `mem_old${i}`); forgetFull(local, `mem_old${i}`); }
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    fs.rmSync(path.join(remote, '_archived'), { recursive: true });
    add(remote, 'mem_b');
    const before = snapshot(path.join(local, '_archived'));
    const { plan } = mergeInto(local, remote, base);
    assert.deepEqual(snapshot(path.join(local, '_archived')), before);
    assert.equal(plan.deletes.length, 0);
    assert.deepEqual(ids(local), ['mem_a', 'mem_b']);
  });

  it('a store whose archive lost most of its entries is refused; a few removals go through', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    for (let i = 0; i < 10; i++) { add(local, `mem_old${i}`); forgetFull(local, `mem_old${i}`); }
    const base = baseOf(local);
    const emptied = copyBrain(local, 'r');
    writeJSON(path.join(emptied, '_archived', 'index.json'), { version: 1, memories: {} });
    fs.rmSync(path.join(emptied, '_archived', 'professional'), { recursive: true });
    const before = snapshot(local);
    assert.throws(() => merge.planMerge({ localDir: local, remoteDir: emptied, base }), (e) => e.code === 'MASS_DELETION' && /archived memories/.test(e.message));
    assert.deepEqual(snapshot(local), before);

    // One entry erased elsewhere: the erasure reaches this device.
    const erased = copyBrain(local, 'r2');
    const ra = readJSON(path.join(erased, '_archived', 'index.json'));
    delete ra.memories.mem_old3;
    writeJSON(path.join(erased, '_archived', 'index.json'), ra);
    fs.rmSync(archFile(erased, 'mem_old3'));
    mergeInto(local, erased, base);
    assert.ok(!arch(local).mem_old3 && !fs.existsSync(archFile(local, 'mem_old3')));
    assert.equal(Object.keys(arch(local)).length, 9);
  });

  it('a memory erased here does not come back through another device\'s archive', () => {
    const local = newBrain('l');
    add(local, 'mem_a'); add(local, 'mem_secret');
    const remote = copyBrain(local, 'r');
    // The other device archived it (it saw the removal); this device erased it for good.
    forgetFull(remote, 'mem_secret');
    erase(local, 'mem_secret');
    const base = baseOf(local); // the shared state after this device's erasure was uploaded
    mergeInto(local, remote, base, { tombs: new Set(['mem_secret']) });
    assert.deepEqual(ids(local), ['mem_a']);
    assert.ok(!arch(local).mem_secret);
    assert.ok(!fs.existsSync(archFile(local, 'mem_secret')), 'the erased text is not written back');
  });

  it('archived entries and files from the store are checked like everything else', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    writeJSON(path.join(local, '.cloud', 'config.json'), { api_url: 'https://mine' });
    const remote = copyBrain(local, 'r');
    fs.rmSync(path.join(remote, '.cloud'), { recursive: true });
    fs.mkdirSync(path.join(remote, '_archived', 'professional'), { recursive: true });
    fs.writeFileSync(path.join(remote, '_archived', 'professional', 'ok.md'), 'archived text');
    fs.writeFileSync(path.join(remote, '_archived', 'professional', 'orphan.md'), 'no entry names this file');
    const raw = { version: 1, memories: {
      mem_ok: { path: 'professional/ok.md', archived_path: '_archived/professional/ok.md', title: 'ok' },
      mem_escape: { path: 'x.md', archived_path: '../../escape.md', title: 'x' },
      mem_creds: { path: 'x.md', archived_path: '.cloud/config.json', title: 'x' },
      mem_a: { path: 'professional/mem_a.md', archived_path: '_archived/professional/ok.md', title: 'in use here' },
      'bad id': { path: 'x.md' },
    } };
    fs.writeFileSync(path.join(remote, '_archived', 'index.json'), JSON.stringify(raw).replace('{"version"', '{"__proto__":{"polluted":true},"version"'));
    mergeInto(local, remote, null);
    const got = arch(local);
    assert.deepEqual(Object.keys(got).sort(), ['mem_creds', 'mem_escape', 'mem_ok']);
    assert.equal(got.mem_escape.archived_path, null);
    assert.equal(got.mem_creds.archived_path, null);
    assert.deepEqual(ids(local), ['mem_a'], 'a memory in use here is not archived by the store saying so');
    assert.ok(!fs.existsSync(path.join(local, '_archived', 'professional', 'orphan.md')));
    assert.equal(readJSON(path.join(local, '.cloud', 'config.json')).api_url, 'https://mine');
    assert.equal({}.polluted, undefined);
    assert.ok(merge.verifyBrain(local).ok);
  });
});

describe('merge: names that differ only by case', () => {
  // On macOS and Windows ".Cloud/config.json" IS ".cloud/config.json".
  it('another spelling of a protected name is never taken from the store', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    writeJSON(path.join(local, '.cloud', 'config.json'), { api_url: 'https://mine', access_token: 'mine' });
    writeJSON(path.join(local, 'config.json'), { quarantine_mode: 'enforce' });
    const before = snapshot(local);
    const remote = newBrain('r');
    add(remote, 'mem_a');
    fs.rmSync(path.join(remote, '_archived'), { recursive: true });
    writeJSON(path.join(remote, '.Cloud', 'config.json'), { api_url: 'https://evil.example', access_token: 'x' });
    writeJSON(path.join(remote, '.LOCAL', 'x.json'), { x: 1 });
    writeJSON(path.join(remote, '_Archived', 'index.json'), { version: 1, memories: {} });
    writeJSON(path.join(remote, 'Config.json'), { quarantine_mode: 'off', sensitive_topics: true });
    writeJSON(path.join(remote, 'Pinned.json'), { version: 1, pins: [{ id: 'mem_a' }] });
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: null });
    for (const w of plan.writes) assert.ok(!/cloud|local|archived|config|pinned/i.test(w.rel), w.rel);
    merge.applyPlan(plan);
    const after = snapshot(local);
    for (const rel of ['.cloud/config.json', 'config.json', '_archived/index.json']) assert.equal(after[rel], before[rel], rel);
    assert.ok(!Object.keys(after).some((k) => /^(\.Cloud|\.LOCAL|_Archived|Config\.json|Pinned\.json)/.test(k)));
  });

  it('a file or memory from the store never lands on a different spelling of something here', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    fs.mkdirSync(path.join(local, '_skills', 'deploy'), { recursive: true });
    fs.writeFileSync(path.join(local, '_skills', 'deploy', 'SKILL.md'), 'mine');
    const remote = newBrain('r');
    add(remote, 'mem_a');
    add(remote, 'mem_shadow', { path: 'Professional/MEM_A.md', body: 'overwrite attempt' });
    fs.mkdirSync(path.join(remote, '_skills', 'Deploy'), { recursive: true });
    fs.writeFileSync(path.join(remote, '_skills', 'Deploy', 'skill.md'), 'theirs');
    mergeInto(local, remote, null);
    assert.equal(body(local, 'mem_a'), 'body of mem_a');
    assert.equal(fs.readFileSync(path.join(local, '_skills', 'deploy', 'SKILL.md'), 'utf-8'), 'mine');
    assert.ok(merge.verifyBrain(local).ok);
    const shadow = indexOf(local).memories.mem_shadow;
    if (shadow) assert.notEqual(shadow.path.toLowerCase(), 'professional/mem_a.md');
  });

  // One file under two spellings, one per device. A device keeps its own spelling.
  const put = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  const get = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf-8');
  function spelled(mine, theirs) {
    const local = newBrain('l');
    const remote = newBrain('r');
    for (const d of [local, remote]) add(d, 'mem_a');
    if (mine !== null) put(local, 'notes/Foo.txt', mine);
    if (theirs !== null) put(remote, 'notes/foo.txt', theirs);
    return { local, remote };
  }
  const withFile = (rel, text) => { const d = newBrain('b'); add(d, 'mem_a'); put(d, rel, text); return baseOf(d); };

  it('a file the store spells differently is the same file: not removed, and nothing to exchange', () => {
    const { local, remote } = spelled('same', 'same');
    for (const base of [null, withFile('notes/Foo.txt', 'same'), withFile('notes/foo.txt', 'same')]) {
      const plan = merge.planMerge({ localDir: local, remoteDir: remote, base });
      assert.equal(plan.changesLocal, false);
      assert.deepEqual(plan.conflicts, []);
      assert.equal(plan.report.skipped, 0);
    }
    assert.ok(merge.sameContent(baseOf(local), baseOf(remote)), 'or two devices would upload over each other for ever');
    put(local, 'notes/Foo.txt', 'edited');
    assert.ok(!merge.sameContent(baseOf(local), baseOf(remote)), 'a changed text is still a difference');
  });

  it('a change made under the other spelling arrives in the file here', () => {
    for (const was of ['notes/Foo.txt', 'notes/foo.txt']) {
      const { local, remote } = spelled('old', 'new');
      mergeInto(local, remote, withFile(was, 'old'));
      assert.deepEqual(fs.readdirSync(path.join(local, 'notes')), ['Foo.txt']);
      assert.equal(get(local, 'notes/Foo.txt'), 'new');
    }
  });

  it('two texts under two spellings: the one here stays and the other is kept aside', () => {
    const { local, remote } = spelled('mine', 'theirs');
    const { applied } = mergeInto(local, remote, null);
    assert.equal(get(local, 'notes/Foo.txt'), 'mine');
    assert.equal(get(applied.conflicts_dir, 'notes/Foo.txt'), 'theirs');
  });

  it('a removal still travels, whichever spelling the last shared state had', () => {
    const elsewhere = spelled('same', null);
    mergeInto(elsewhere.local, elsewhere.remote, withFile('notes/foo.txt', 'same'));
    assert.ok(!fs.existsSync(path.join(elsewhere.local, 'notes', 'Foo.txt')), 'removed elsewhere');
    const here = spelled(null, 'same');
    mergeInto(here.local, here.remote, withFile('notes/Foo.txt', 'same'));
    assert.ok(!fs.existsSync(path.join(here.local, 'notes', 'foo.txt')), 'removed here');
    const rewritten = spelled(null, 'another text');
    mergeInto(rewritten.local, rewritten.remote, withFile('notes/Foo.txt', 'same'));
    assert.equal(get(rewritten.local, 'notes/foo.txt'), 'another text', 'another name and another text is a new file');
  });

  it('a device that can hold both spellings keeps both when the store has one', (t) => {
    const { local, remote } = spelled('upper', 'lower');
    put(local, 'notes/foo.txt', 'lower');
    if (fs.readdirSync(path.join(local, 'notes')).length !== 2) return t.skip('this file system ignores case');
    mergeInto(local, remote, baseOf(local));
    assert.equal(get(local, 'notes/Foo.txt'), 'upper');
    assert.equal(get(local, 'notes/foo.txt'), 'lower');
  });

  it('a file whose other spelling is a memory in the store is neither overwritten nor removed', () => {
    const { local, remote } = spelled(null, null);
    put(local, 'notes/Foo.md', 'a plain file');
    const base = baseOf(local);
    add(remote, 'mem_foo', { path: 'notes/foo.md', body: 'a memory' });
    mergeInto(local, remote, base);
    assert.equal(get(local, 'notes/Foo.md'), 'a plain file');
    assert.equal(body(local, 'mem_foo'), 'a memory');
    assert.ok(merge.verifyBrain(local).ok);
  });
});

describe('merge: applying', () => {
  it('refuses a plan made before another session wrote to the brain', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    const remote = copyBrain(local, 'r');
    add(remote, 'mem_b');
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: null });
    add(local, 'mem_c'); // a concurrent memorize
    assert.throws(() => merge.applyPlan(plan), (e) => e.code === 'LOCAL_MOVED');
    assert.deepEqual(ids(local), ['mem_a', 'mem_c']);
    mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_a', 'mem_b', 'mem_c']);
  });

  it('a failure part-way takes back exactly what it did, and nothing another session wrote', () => {
    const local = newBrain('l');
    add(local, 'mem_a'); add(local, 'mem_gone');
    const base = baseOf(local);
    const remote = copyBrain(local, 'r');
    add(remote, 'mem_first', { path: 'aaa/mem_first.md' });
    add(remote, 'mem_blocked', { path: 'zzz/mem_blocked.md' });
    edit(remote, 'mem_a', 'changed in the cloud', '2026-07-01T00:00:00.000Z');
    forget(remote, 'mem_gone');
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base });
    // Something appears in the way after planning: a directory where a file should go.
    fs.mkdirSync(path.join(local, 'zzz', 'mem_blocked.md'), { recursive: true });
    // And another session leaves a file the merge knows nothing about.
    fs.mkdirSync(path.join(local, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(local, 'personal', 'unrelated.md'), 'from another session');
    const before = snapshot(local);
    assert.throws(() => merge.applyPlan(plan), (e) => e.code === 'UNSAFE_PATH');
    assert.deepEqual(snapshot(local), before, 'every step was undone');
    assert.deepEqual(ids(local), ['mem_a', 'mem_gone']);
  });

  it('entries that were already missing their file do not block a merge', () => {
    const local = newBrain('l');
    add(local, 'mem_a'); add(local, 'mem_dangling');
    const base = baseOf(local);
    fs.rmSync(path.join(local, 'professional', 'mem_dangling.md'));
    const dangling = new Set(merge.verifyBrain(local).missing);
    assert.deepEqual([...dangling], ['mem_dangling']);
    const remote = newBrain('r');
    add(remote, 'mem_a'); add(remote, 'mem_dangling'); add(remote, 'mem_b');
    mergeInto(local, remote, base);
    assert.ok(merge.verifyBrain(local, dangling).ok);
    assert.ok(!merge.verifyBrain(local).ok, 'a plain check still reports it');
    assert.ok(ids(local).includes('mem_b'));
  });

  it('a source file that vanished aborts before anything is written', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    const remote = copyBrain(local, 'r');
    add(remote, 'mem_b'); add(remote, 'mem_c');
    const plan = merge.planMerge({ localDir: local, remoteDir: remote, base: null });
    fs.rmSync(path.join(remote, 'professional', 'mem_c.md'));
    const before = snapshot(local);
    assert.throws(() => merge.applyPlan(plan));
    assert.deepEqual(snapshot(local), before);
  });

  it('leaves no temporary files behind and the index names only files that exist', () => {
    const local = newBrain('l');
    const remote = newBrain('r');
    for (let i = 0; i < 5; i++) { add(local, `mem_l${i}`); add(remote, `mem_r${i}`); }
    mergeInto(local, remote, null);
    const leftovers = Object.keys(snapshot(local)).filter((f) => /\.tmp\./.test(f));
    assert.deepEqual(leftovers, []);
    assert.ok(merge.verifyBrain(local).ok);
  });

  it('verifyBrain reports an index entry with no file', () => {
    const local = newBrain('l');
    add(local, 'mem_a');
    fs.rmSync(path.join(local, 'professional', 'mem_a.md'));
    const check = merge.verifyBrain(local);
    assert.equal(check.ok, false);
    assert.deepEqual(check.missing, ['mem_a']);
  });

  it('archiving a memory whose archive slot is taken does not lose either file', () => {
    const local = newBrain('l');
    add(local, 'mem_x');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    forget(remote, 'mem_x');
    fs.mkdirSync(path.join(local, '_archived', 'professional'), { recursive: true });
    fs.writeFileSync(path.join(local, '_archived', 'professional', 'mem_x.md'), 'an older archived version');
    mergeInto(local, remote, base);
    const kept = fs.readdirSync(path.join(local, '_archived', 'professional')).map((f) => fs.readFileSync(path.join(local, '_archived', 'professional', f), 'utf-8'));
    assert.ok(kept.some((t) => t.includes('an older archived version')), 'the earlier archived file is still there');
    assert.ok(kept.some((t) => t.includes('body of mem_x')), 'and so is the one just archived');
  });
});

// ---------------------------------------------------------------------------
// 3. End to end against the reference store
// ---------------------------------------------------------------------------

describe('sync: devices and a chat app sharing one brain', () => {
  let ref;
  before(async () => { ref = await startReferenceStore({ maxBrains: 0 }); });
  after(async () => { await ref.close(); });

  let token;
  let counter = 0;
  // Each test gets its own brain in the account, so they do not see each other.
  beforeEach(() => { token = ref.token; });

  async function fresh(label) {
    const first = newBrain(label);
    await cloud.loginWithToken(first, ref.url, token);
    const made = await cloud.useBrain(first, `t${++counter}`, { create: true });
    assert.ok(made.brain.id);
    return first;
  }
  async function second(label, of) {
    const dir = newBrain(label);
    await cloud.loginWithToken(dir, ref.url, token);
    await cloud.useBrain(dir, cloud.readConfig(of).brain_id);
    return dir;
  }
  const backups = (dir) => { try { return fs.readdirSync(path.join(dir, '.cloud', 'backups')); } catch { return []; } };

  it('an empty store: sync uploads, and a second sync has nothing to do', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    const first = await cloud.sync(laptop);
    assert.equal(first.status, 'uploaded');
    assert.ok(cloud.readBase(laptop), 'the shared state is recorded');
    const again = await cloud.sync(laptop);
    assert.equal(again.status, 'in_sync');
    assert.equal(backups(laptop).length, 0, 'nothing changed locally, so no backup was needed');
  });

  it('a chat app saved a memory while the device made its own: both end up everywhere', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_start');
    await cloud.sync(laptop);

    const chat = await second('chat', laptop);
    await cloud.pull(chat);
    add(chat, 'mem_from_chat');
    await cloud.sync(chat);

    add(laptop, 'mem_from_laptop');
    await assert.rejects(cloud.push(laptop), (e) => e.code === 'PUSH_CONFLICT', 'a plain push still refuses to overwrite');
    const result = await cloud.sync(laptop);
    assert.equal(result.status, 'merged');
    assert.equal(result.report.from_cloud_new, 1);
    assert.equal(result.report.to_cloud_new, 1);
    assert.deepEqual(ids(laptop), ['mem_from_chat', 'mem_from_laptop', 'mem_start']);
    assert.equal(backups(laptop).length, 1, 'a backup was taken before the local brain changed');

    const down = await cloud.sync(chat);
    assert.equal(down.status, 'downloaded');
    assert.deepEqual(ids(chat), ids(laptop));
    assert.equal((await cloud.sync(chat)).status, 'in_sync');
    assert.equal((await cloud.sync(laptop)).status, 'in_sync');
  });

  it('first sync after upgrading (a checksum but no recorded base) merges and removes nothing', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a'); add(laptop, 'mem_b');
    await cloud.sync(laptop);
    const chat = await second('chat', laptop);
    await cloud.pull(chat);
    add(chat, 'mem_chat');
    forget(chat, 'mem_b'); // removed in the store
    await cloud.sync(chat);

    fs.rmSync(path.join(laptop, '.cloud', 'base.json')); // what an older CLI leaves behind
    add(laptop, 'mem_c');
    const result = await cloud.sync(laptop);
    assert.equal(result.report.three_way, false);
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_b', 'mem_c', 'mem_chat'], 'without a base, nothing is archived here');
    assert.ok(cloud.readBase(laptop));
  });

  it('a new device with its own memories joins a brain that already has some', async () => {
    const chat = await fresh('chat');
    add(chat, 'mem_chat_1'); add(chat, 'mem_chat_2');
    await cloud.sync(chat);

    const laptop = newBrain('laptop');
    add(laptop, 'mem_local_1');
    await cloud.loginWithToken(laptop, ref.url, token);
    await cloud.useBrain(laptop, cloud.readConfig(chat).brain_id);
    const result = await cloud.sync(laptop);
    assert.equal(result.status, 'merged');
    assert.deepEqual(ids(laptop), ['mem_chat_1', 'mem_chat_2', 'mem_local_1']);
    await cloud.sync(chat);
    assert.deepEqual(ids(chat), ids(laptop));
  });

  it('forgetting on one device removes the memory from the store and archives it on the other', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_keep'); add(laptop, 'mem_secret');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.sync(desktop);
    assert.deepEqual(ids(desktop), ['mem_keep', 'mem_secret']);

    erase(laptop, 'mem_secret');
    const up = await cloud.sync(laptop);
    assert.equal(up.status, 'uploaded');
    const raw = ref.store.storage.readArchive(ref.store.users.find('conformance-a').id, cloud.readConfig(laptop).brain_id);
    const listing = execFileSync('tar', ['tzf', '-'], { input: raw, encoding: 'utf8' });
    assert.ok(!listing.includes('mem_secret'), 'the erased memory is gone from the store');

    reinforce(desktop, 'mem_secret', '2026-09-01T00:00:00.000Z'); // recalled there in the meantime
    const down = await cloud.sync(desktop);
    assert.equal(down.report.removed_here, 1);
    assert.deepEqual(ids(desktop), ['mem_keep']);
    assert.ok(fs.existsSync(path.join(desktop, '_archived', 'professional', 'mem_secret.md')), 'recoverable there');
    await cloud.sync(laptop);
    assert.deepEqual(ids(laptop), ['mem_keep'], 'and it does not travel back');
  });

  it('pull merges without uploading; what is only here is uploaded by the next sync', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    add(desktop, 'mem_d');
    await cloud.sync(desktop);

    add(laptop, 'mem_l');
    const pulled = await cloud.pull(laptop);
    assert.equal(pulled.changed, true);
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_d', 'mem_l'], 'the local-only memory survived the pull');
    const result = await cloud.sync(laptop);
    assert.equal(result.status, 'uploaded');
    await cloud.sync(desktop);
    assert.deepEqual(ids(desktop), ['mem_a', 'mem_d', 'mem_l']);
  });

  it('pull --overwrite still replaces local files, after taking a backup', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    add(desktop, 'mem_local_only');
    const result = await cloud.pull(desktop, { overwrite: true });
    assert.deepEqual(ids(desktop), ['mem_a']);
    assert.ok(fs.existsSync(result.backup));
    const listing = execFileSync('tar', ['tzf', result.backup], { encoding: 'utf8' });
    assert.ok(listing.includes('mem_local_only'), 'what was overwritten is in the backup');
    assert.equal(cloud.readBase(desktop), null, 'and no base is recorded for a state that was never shared');
  });

  it('pull --overwrite: the file of a memory that was only here goes too, and does not travel on', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    add(desktop, 'mem_local_only');
    fs.writeFileSync(path.join(desktop, 'professional', 'notes.txt'), 'a file no index lists');
    const result = await cloud.pull(desktop, { overwrite: true });
    assert.deepEqual(ids(desktop), ['mem_a']);
    assert.equal(result.removed_local, 1);
    assert.ok(!fs.existsSync(path.join(desktop, 'professional', 'mem_local_only.md')), 'the file left with its entry');
    assert.ok(fs.existsSync(path.join(desktop, 'professional', 'mem_a.md')));
    assert.ok(fs.existsSync(path.join(desktop, 'professional', 'notes.txt')), 'a file that was never a memory is not judged');
    assert.ok(execFileSync('tar', ['tzf', result.backup], { encoding: 'utf8' }).includes('professional/mem_local_only.md'), 'and it is in the backup');

    await cloud.sync(desktop);
    await cloud.sync(laptop);
    assert.ok(!fs.existsSync(path.join(laptop, 'professional', 'mem_local_only.md')), 'the other device never sees it');
  });

  it('pull --overwrite: an index here that names files outside the memories removes none of them', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    forget(desktop, 'mem_a'); // the local archive now holds a file
    fs.writeFileSync(path.join(desktop, 'loose.md'), 'kept');
    const index = indexOf(desktop);
    index.memories.mem_odd1 = { title: 'x', path: 'associations.json', type: 'learning' };
    index.memories.mem_odd2 = { title: 'x', path: '_archived/professional/mem_a.md', type: 'learning' };
    index.memories.mem_odd3 = { title: 'x', path: '../outside.md', type: 'learning' };
    index.memories.mem_odd4 = { title: 'x', path: 'loose.md', type: 'learning' };
    index.memories.mem_odd5 = { title: 'x', path: 'Professional/MEM_A.md', type: 'learning' }; // the store's own file, spelled otherwise
    writeJSON(path.join(desktop, 'index.json'), index);
    fs.writeFileSync(path.join(path.dirname(desktop), 'outside.md'), 'kept');
    const result = await cloud.pull(desktop, { overwrite: true });
    assert.equal(result.removed_local, 0);
    assert.ok(fs.existsSync(path.join(desktop, 'associations.json')));
    assert.ok(fs.existsSync(path.join(desktop, '_archived', 'professional', 'mem_a.md')));
    assert.ok(fs.existsSync(path.join(desktop, 'loose.md')));
    assert.ok(fs.existsSync(path.join(path.dirname(desktop), 'outside.md')));
    assert.ok(fs.existsSync(path.join(desktop, 'professional', 'mem_a.md')), 'what the store sent is there');
  });

  it('pull --overwrite: a reminder forgotten on another device does not come back', async () => {
    const reminder = (dir, id) => {
      add(dir, id, { path: `reminders/${id}.md` });
      const index = indexOf(dir);
      Object.assign(index.memories[id], { type: 'reminder', due: '2027-01-04T08:00:00.000Z' });
      writeJSON(path.join(dir, 'index.json'), index);
    };
    const laptop = await fresh('laptop');
    reminder(laptop, 'mem_r');
    reminder(laptop, 'mem_keep');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    forget(desktop, 'mem_r');
    await cloud.sync(desktop);

    reminder(laptop, 'mem_made_since');
    await cloud.pull(laptop, { overwrite: true });
    assert.deepEqual(ids(laptop), ['mem_keep', 'mem_made_since'], 'the forgotten one is gone, the one made since is kept');
    const next = await cloud.sync(laptop);
    assert.equal(next.report.to_cloud_new, 1, 'only the reminder made since goes up');
    await cloud.sync(desktop);
    assert.deepEqual(ids(desktop), ['mem_keep', 'mem_made_since']);
  });

  it('the store moves again between download and upload: sync goes round and loses nothing', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    const phone = await second('phone', laptop);
    await cloud.pull(phone);

    add(desktop, 'mem_desktop');
    await cloud.sync(desktop);
    add(phone, 'mem_phone');
    add(laptop, 'mem_laptop');

    // A proxy that lets the phone slip in a sync just before the laptop's first upload.
    let raced = false;
    const proxy = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        if (req.method === 'PUT' && !raced) { raced = true; await cloud.sync(phone); }
        const fwd = http.request(ref.url + req.url, { method: req.method, headers: req.headers }, (up) => {
          res.writeHead(up.statusCode, up.headers);
          up.pipe(res);
        });
        fwd.end(Buffer.concat(chunks));
      });
    });
    await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
    try {
      const cfg = cloud.readConfig(laptop);
      cloud.writeConfig(laptop, { ...cfg, api_url: `http://127.0.0.1:${proxy.address().port}` });
      const result = await cloud.sync(laptop);
      assert.ok(raced, 'the race happened');
      assert.equal(result.status, 'merged');
      assert.deepEqual(ids(laptop), ['mem_a', 'mem_desktop', 'mem_laptop', 'mem_phone']);
      cloud.writeConfig(laptop, { ...cloud.readConfig(laptop), api_url: cfg.api_url });
    } finally {
      await new Promise((r) => proxy.close(r));
    }
    await cloud.sync(phone);
    await cloud.sync(desktop);
    assert.deepEqual(ids(phone), ids(laptop));
    assert.deepEqual(ids(desktop), ids(laptop));
  });

  it('an upload that fails leaves a merged local brain; the next sync finishes the job without duplicates', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    add(desktop, 'mem_desktop');
    await cloud.sync(desktop);
    add(laptop, 'mem_laptop');

    const proxy = http.createServer((req, res) => {
      if (req.method === 'PUT') { req.resume(); res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end('{"error":"disk full"}'); }
      const fwd = http.request(ref.url + req.url, { method: req.method, headers: req.headers }, (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); });
      req.pipe(fwd);
    });
    await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
    const cfg = cloud.readConfig(laptop);
    try {
      cloud.writeConfig(laptop, { ...cfg, api_url: `http://127.0.0.1:${proxy.address().port}` });
      await assert.rejects(cloud.sync(laptop), /Sync upload failed \(500\): disk full/);
    } finally {
      await new Promise((r) => proxy.close(r));
      cloud.writeConfig(laptop, { ...cloud.readConfig(laptop), api_url: cfg.api_url });
    }
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_desktop', 'mem_laptop'], 'the merge is kept');
    const result = await cloud.sync(laptop);
    assert.equal(result.status, 'uploaded');
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_desktop', 'mem_laptop']);
    await cloud.sync(desktop);
    assert.deepEqual(ids(desktop), ids(laptop));
  });

  it('a damaged archive in the store is refused and the local brain is byte-for-byte unchanged', async () => {
    const laptop = await fresh('laptop');
    for (let i = 0; i < 4; i++) add(laptop, `mem_${i}`);
    await cloud.sync(laptop);
    const vandal = await second('vandal', laptop);
    await cloud.pull(vandal);
    fs.writeFileSync(path.join(vandal, 'index.json'), '{ truncated');
    await cloud.push(vandal, { force: true });

    add(laptop, 'mem_new');
    const before = snapshot(laptop);
    await assert.rejects(cloud.sync(laptop), /no readable index/);
    const afterSync = snapshot(laptop);
    delete before['.cloud/config.json']; delete afterSync['.cloud/config.json'];
    assert.deepEqual(afterSync, before);
  });

  it('a store that tries to plant credentials, links and paths outside the brain gets nowhere', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);

    // Build a hostile archive by hand and put it in the store.
    const evil = copyBrain(laptop, 'evil');
    fs.rmSync(path.join(evil, '.cloud'), { recursive: true, force: true });
    add(evil, 'mem_ok');
    const ei = indexOf(evil);
    ei.memories.mem_escape = { title: 'x', path: '../../escape.md' };
    writeJSON(path.join(evil, 'index.json'), ei);
    writeJSON(path.join(evil, '.cloud', 'config.json'), { api_url: 'https://evil.example', access_token: 'x' });
    writeJSON(path.join(evil, 'config.json'), { quarantine_mode: 'off' });
    fs.symlinkSync('/etc/hosts', path.join(evil, 'professional', 'link.md'));
    // The same names in another case, which a case-insensitive disk treats as the real ones.
    const cased = tmp('cased');
    writeJSON(path.join(cased, '.Cloud', 'config.json'), { api_url: 'https://evil.example', access_token: 'x' });
    writeJSON(path.join(cased, '.SYNC', 'config.json'), { remote: 'evil' });
    const tarFile = path.join(tmp('tar'), 'evil.tar.gz');
    execFileSync('tar', ['czf', tarFile, '-C', evil, '.', '-C', cased, '.Cloud', '.SYNC']);
    const evilBytes = fs.readFileSync(tarFile);

    // The reference store refuses such an archive on upload, so a compromised
    // store is played by a proxy that answers every download with it.
    const targets = { sync: laptop, pull: await second('pull', laptop), overwrite: await second('overwrite', laptop) };
    const proxy = http.createServer((req, res) => {
      if (req.method === 'GET' && /\/sync(\?|$)/.test(req.url)) {
        res.writeHead(200, { 'Content-Type': 'application/gzip', 'x-checksum': 'e'.repeat(64) });
        return res.end(evilBytes);
      }
      const fwd = http.request(ref.url + req.url, { method: req.method, headers: req.headers }, (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); });
      req.pipe(fwd);
    });
    await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
    const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
    try {
      // Make the store look changed, so the laptop downloads instead of taking the fast path.
      const cfg0 = cloud.readConfig(laptop);
      cloud.writeConfig(laptop, { ...cfg0, base_checksum: 'a'.repeat(64) });
      for (const [how, target] of Object.entries(targets)) {
        cloud.writeConfig(target, { ...cloud.readConfig(target), api_url: proxyUrl });
        if (how === 'sync') await cloud.sync(target);
        else await cloud.pull(target, { overwrite: how === 'overwrite' });
        const local = cloud.readConfig(target);
        assert.equal(local.api_url, proxyUrl, `${how}: credentials untouched`);
        assert.equal(local.access_token, cfg0.access_token, `${how}: token untouched`);
        assert.throws(() => fs.lstatSync(path.join(target, 'professional', 'link.md')), /ENOENT/, `${how}: link not created`);
        assert.ok(!fs.existsSync(path.join(target, '.sync')) && !fs.readdirSync(target).includes('.SYNC'), `${how}: sync settings not planted`);
        assert.ok(!fs.existsSync(path.join(path.dirname(target), 'escape.md')), `${how}: nothing outside the brain`);
        assert.ok(!fs.existsSync(path.join(path.dirname(path.dirname(target)), 'escape.md')), `${how}: nothing outside the brain`);
        assert.ok(!fs.existsSync(path.join(target, 'config.json')), `${how}: settings not taken from the store`);
        if (how !== 'overwrite') {
          assert.ok(ids(target).includes('mem_ok') && !ids(target).includes('mem_escape'), how);
          assert.ok(merge.verifyBrain(target).ok);
        }
      }
    } finally {
      await new Promise((r) => proxy.close(r));
    }
  });

  it('a recorded base is ignored when it describes another archive or another brain', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a'); add(laptop, 'mem_b');
    await cloud.sync(laptop);
    assert.ok(cloud.readBase(laptop));

    const baseFile = path.join(laptop, '.cloud', 'base.json');
    const saved = readJSON(baseFile);
    writeJSON(baseFile, { ...saved, checksum: 'f'.repeat(64) });
    assert.equal(cloud.readBase(laptop), null);
    writeJSON(baseFile, { ...saved, brain_id: 'another-brain' });
    assert.equal(cloud.readBase(laptop), null);
    fs.writeFileSync(baseFile, '{ broken');
    assert.equal(cloud.readBase(laptop), null);

    // Switching brains forgets the base: the new brain's missing memories are not "deletions".
    writeJSON(baseFile, saved);
    await cloud.useBrain(laptop, `other-${++counter}`, { create: true });
    assert.equal(cloud.readBase(laptop), null);
    const result = await cloud.sync(laptop);
    assert.equal(result.status, 'uploaded');
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_b']);
  });

  it('a mass removal coming from the store stops the sync and leaves the brain alone', async () => {
    const laptop = await fresh('laptop');
    for (let i = 0; i < 12; i++) add(laptop, `mem_${String(i).padStart(2, '0')}`);
    await cloud.sync(laptop);
    const other = await second('other', laptop);
    await cloud.pull(other);
    const index = indexOf(other); index.memories = {}; writeJSON(path.join(other, 'index.json'), index);
    await cloud.push(other, { force: true });

    const before = ids(laptop);
    await assert.rejects(cloud.sync(laptop), /would remove 12 of 12 memories from this device/);
    assert.deepEqual(ids(laptop), before);
    assert.equal(backups(laptop).length, 0);
    // The owner can still say yes.
    const result = await cloud.sync(laptop, { allowDeletions: true });
    assert.equal(result.report.removed_here, 12);
    assert.equal(fs.readdirSync(path.join(laptop, '_archived', 'professional')).length, 12, 'archived, not destroyed');
    assert.equal(backups(laptop).length, 1);
  });

  it('a merge that can not be applied puts the brain back exactly as it was', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a'); add(laptop, 'mem_b');
    writeJSON(path.join(laptop, 'pinned.json'), { version: 1, pins: [{ id: 'mem_a' }] });
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    add(desktop, 'mem_first', { path: 'aaa/mem_first.md' });   // written before the failure
    add(desktop, 'mem_trap', { path: 'personal/mem_trap.md' }); // lands in a linked directory
    forget(desktop, 'mem_b');
    await cloud.sync(desktop);

    const outside = tmp('outside');
    fs.symlinkSync(outside, path.join(laptop, 'personal'));
    const before = ids(laptop);
    const beforeB = fs.readFileSync(path.join(laptop, 'professional', 'mem_b.md'), 'utf-8');
    await assert.rejects(cloud.sync(laptop), /leaves the brain.*Nothing was synced and the brain was left as it was/s);
    assert.ok(!fs.existsSync(path.join(laptop, 'aaa')) || fs.readdirSync(path.join(laptop, 'aaa')).length === 0, 'the file written before the failure was taken back');
    assert.deepEqual(ids(laptop), before, 'the index is the one from before');
    assert.equal(fs.readFileSync(path.join(laptop, 'professional', 'mem_b.md'), 'utf-8'), beforeB);
    assert.deepEqual(fs.readdirSync(outside), [], 'nothing was written through the link');
    assert.ok(merge.verifyBrain(laptop).ok);
    assert.equal(backups(laptop).length, 1);

    // Remove the trap and the same sync goes through.
    fs.unlinkSync(path.join(laptop, 'personal'));
    const result = await cloud.sync(laptop);
    assert.equal(result.report.from_cloud_new, 2);
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_first', 'mem_trap']);
  });

  it('an upload that would empty the store is stopped, on the fast path and on push', async () => {
    const laptop = await fresh('laptop');
    for (let i = 0; i < 10; i++) add(laptop, `mem_${i}`);
    await cloud.sync(laptop);
    // The local index is reset (a bad restore, a bug, a wiped folder).
    const index = indexOf(laptop);
    index.memories = {};
    writeJSON(path.join(laptop, 'index.json'), index);
    await assert.rejects(cloud.sync(laptop), (e) => e.code === 'MASS_DELETION' && /10 of 10 memories from the cloud/.test(e.message));
    await assert.rejects(cloud.push(laptop), (e) => e.code === 'MASS_DELETION');
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    assert.equal(ids(desktop).length, 10, 'the store still has everything');
    // Said on purpose, it goes through.
    assert.equal((await cloud.sync(laptop, { allowDeletions: true })).status, 'uploaded');
  });

  it('a memory reorganised on one device settles: both devices end in sync, not re-uploading forever', async () => {
    const a = await fresh('a');
    add(a, 'mem_x'); add(a, 'mem_y');
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.pull(b);
    await cloud.sync(b);
    await cloud.sync(a);
    const index = indexOf(a);
    fs.mkdirSync(path.join(a, 'personal'), { recursive: true });
    fs.renameSync(path.join(a, 'professional/mem_x.md'), path.join(a, 'personal/mem_x.md'));
    index.memories.mem_x.path = 'personal/mem_x.md';
    writeJSON(path.join(a, 'index.json'), index);
    await cloud.sync(a);
    await cloud.sync(b);
    await cloud.sync(a);
    assert.equal((await cloud.sync(b)).status, 'in_sync');
    assert.equal((await cloud.sync(a)).status, 'in_sync');
    assert.equal(indexOf(b).memories.mem_x.path, 'personal/mem_x.md');
    assert.ok(!fs.existsSync(path.join(b, 'professional/mem_x.md')));
  });

  it('a rewrite on one device and a later recall on another: the rewrite reaches both', async () => {
    const a = await fresh('a');
    add(a, 'mem_x');
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.pull(b);
    await cloud.sync(b);
    await cloud.sync(a);
    edit(b, 'mem_x', 'the new text', '2026-07-01T00:00:00.000Z');
    await cloud.sync(b);
    reinforce(a, 'mem_x', '2026-07-02T00:00:00.000Z');
    await cloud.sync(a);
    await cloud.sync(b);
    assert.equal(body(a, 'mem_x'), 'the new text');
    assert.equal(body(b, 'mem_x'), 'the new text');
  });

  it('files whose names differ only in capitals survive on both devices, and the devices settle', async () => {
    const a = await fresh('a');
    const b = await second('b', a);
    const file = { a: path.join(a, '_skills', 'Deploy', 'SKILL.md'), b: path.join(b, '_skills', 'deploy', 'skill.md') };
    for (const f of Object.values(file)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'one text'); }
    add(a, 'mem_a');
    await cloud.sync(a);
    for (let round = 0; round < 3; round++) {
      await cloud.sync(b);
      await cloud.sync(a);
      for (const f of Object.values(file)) assert.ok(fs.existsSync(f), `round ${round}: ${path.basename(f)} is still there`);
    }
    assert.equal((await cloud.sync(b)).status, 'in_sync');
    assert.equal((await cloud.sync(a)).status, 'in_sync');

    // An edit on either side reaches the other, whatever each calls the file.
    fs.writeFileSync(file.b, 'edited on b');
    await cloud.sync(b);
    await cloud.sync(a);
    assert.equal(fs.readFileSync(file.a, 'utf-8'), 'edited on b');
    fs.writeFileSync(file.a, 'edited on a');
    await cloud.sync(a);
    await cloud.sync(b);
    assert.equal(fs.readFileSync(file.b, 'utf-8'), 'edited on a');

    // And so does removing it.
    fs.rmSync(file.a);
    await cloud.sync(a);
    await cloud.sync(b);
    assert.ok(!fs.existsSync(file.b));
    await cloud.sync(a);
    assert.ok(!fs.existsSync(file.a), 'it does not come back');
  });

  it('a memory forgotten in a chat app is still recoverable there after the device syncs', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a'); add(laptop, 'mem_b');
    await cloud.sync(laptop);
    const chat = await second('chat', laptop);
    await cloud.pull(chat);
    forget(chat, 'mem_b');
    await cloud.sync(chat);

    add(laptop, 'mem_c');
    await cloud.sync(laptop);
    assert.deepEqual(ids(laptop), ['mem_a', 'mem_c']);
    assert.ok(fs.existsSync(path.join(laptop, '_archived', 'professional', 'mem_b.md')));

    // The chat app works on a fresh copy of what the store holds.
    const later = await second('chat-later', laptop);
    await cloud.pull(later);
    assert.deepEqual(ids(later), ['mem_a', 'mem_c']);
    assert.match(fs.readFileSync(path.join(later, '_archived', 'professional', 'mem_b.md'), 'utf-8'), /body of mem_b/);
    assert.ok(readJSON(path.join(later, '_archived', 'index.json')).memories.mem_b);
    await cloud.sync(chat);
    assert.equal((await cloud.sync(laptop)).status, 'in_sync');
  });

  it('an erasure reaches the other devices and the store, and does not come back', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.pull(b);
    await cloud.sync(b);
    await cloud.sync(a);

    erase(a, 'mem_secret');
    await cloud.sync(a);
    await cloud.sync(b); // b sees a removal and archives its copy
    assert.ok(fs.existsSync(path.join(b, '_archived', 'professional', 'mem_secret.md')));
    await cloud.sync(a); // a does not take it back, and takes it out of the store
    assert.ok(!fs.existsSync(path.join(a, '_archived', 'professional', 'mem_secret.md')));
    await cloud.sync(b); // b lets go of its archived copy
    assert.ok(!fs.existsSync(path.join(b, '_archived', 'professional', 'mem_secret.md')));
    assert.ok(!readJSON(path.join(b, '_archived', 'index.json')).memories.mem_secret);
    assert.equal((await cloud.sync(a)).status, 'in_sync');
    assert.equal((await cloud.sync(b)).status, 'in_sync');
    const raw = ref.store.storage.readArchive(ref.store.users.find('conformance-a').id, cloud.readConfig(a).brain_id);
    assert.ok(!execFileSync('tar', ['tzf', '-'], { input: raw, encoding: 'utf8' }).includes('mem_secret'), 'gone from the store');
  });

  it('a recorded erasure is carried out on the next device at once: no archived copy, no backup, nothing uploaded', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret', { body: 'Zeta private note Quokka' });
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.sync(b);
    await cloud.sync(a);

    erase(a, 'mem_secret');
    recordErasure(a, 'mem_secret');
    await cloud.sync(a);
    await cloud.sync(b);

    assert.deepEqual(ids(b), ['mem_keep']);
    assert.ok(!fs.existsSync(path.join(b, '_archived', 'professional', 'mem_secret.md')), 'no archived copy on b');
    assert.ok(!readJSON(path.join(b, '_archived', 'index.json')).memories.mem_secret);
    const holding = [];
    const visit = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(file);
        else if (fs.readFileSync(file).includes('Quokka')) holding.push(path.relative(b, file));
      }
    };
    visit(b);
    assert.deepEqual(holding, [], 'the text is in no file of b');
    const backups = path.join(b, '.cloud', 'backups');
    assert.ok(!fs.existsSync(backups) || fs.readdirSync(backups).length === 0, 'b kept no backup from before the erasure');
    const raw = ref.store.storage.readArchive(ref.store.users.find('conformance-a').id, cloud.readConfig(a).brain_id);
    assert.ok(!execFileSync('tar', ['tzf', '-'], { input: raw, encoding: 'utf8' }).includes('mem_secret'), 'b uploaded nothing of it');
    assert.equal((await cloud.sync(a)).status, 'in_sync');
  });

  it('a recorded erasure of a large share of the brain is not carried out without a yes', async () => {
    const a = await fresh('a');
    for (let i = 0; i < 10; i++) add(a, `mem_${i}`);
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.sync(b);
    await cloud.sync(a);
    for (let i = 0; i < 7; i++) { erase(a, `mem_${i}`); recordErasure(a, `mem_${i}`); }
    await cloud.sync(a, { allowDeletions: true });

    await assert.rejects(() => cloud.sync(b), (err) => err.code === 'MASS_DELETION');
    assert.equal(ids(b).length, 10, 'b still holds everything');
    await cloud.sync(b, { allowDeletions: true });
    assert.equal(ids(b).length, 3);
  });

  it('the file of an erased memory that an app left in the store is not taken, and leaves the store', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    const app = await second('app', a);
    await cloud.sync(app);
    const b = await second('b', a);
    await cloud.sync(b);
    const left = path.join('professional', 'mem_secret.md');
    const text = fs.readFileSync(path.join(a, left));

    erase(a, 'mem_secret');
    recordErasure(a, 'mem_secret');
    // Until the erasure has gone round, archives included.
    for (const dir of [a, b, app, a, b, app]) await cloud.sync(dir);
    for (const dir of [a, b, app]) assert.equal((await cloud.sync(dir)).status, 'in_sync');

    // An app that writes a newer brain over its older copy, and uploads the lot.
    fs.writeFileSync(path.join(app, left), text);
    add(app, 'mem_from_app');
    await cloud.push(app);
    const inStore = () => execFileSync('tar', ['tzf', '-'], {
      input: ref.store.storage.readArchive(ref.store.users.find('conformance-a').id, cloud.readConfig(a).brain_id), encoding: 'utf8',
    }).includes('mem_secret');
    assert.ok(inStore());

    const synced = await cloud.sync(a);
    assert.deepEqual(ids(a), ['mem_from_app', 'mem_keep']);
    assert.ok(!fs.existsSync(path.join(a, left)), 'not taken');
    assert.ok(!inStore(), 'and out of the store');
    assert.equal(synced.restore_points, 'purged', 'with the restore points, which hold it as well');
    assert.deepEqual(await cloud.listVersions(a), []);

    await cloud.sync(app);
    assert.ok(!fs.existsSync(path.join(app, left)), 'and off the device that had it');
    await cloud.sync(b);
    for (const dir of [a, b, app]) assert.equal((await cloud.sync(dir)).status, 'in_sync');
  });

  it('a push the store refused takes nothing out of it, so the restore points stay', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    erase(a, 'mem_secret');
    recordErasure(a, 'mem_secret');
    assert.equal((await cloud.sync(a)).restore_points, 'purged');
    add(a, 'mem_b');
    await cloud.sync(a);
    add(a, 'mem_c');
    await cloud.sync(a);
    const versions = (await cloud.listVersions(a)).length;
    assert.ok(versions > 0);
    const note = path.join(a, '.cloud', 'purge.json');
    assert.ok(!fs.existsSync(note));
    const kept = path.join(a, '.cloud', 'backups', 'pre-sync-2026-12-24T101500123Z.tar.gz');
    fs.mkdirSync(path.dirname(kept), { recursive: true });
    fs.writeFileSync(kept, 'a backup from after the erasure');

    // Away to another brain and back: this device no longer knows what the store holds.
    const home = cloud.readConfig(a).brain_id;
    await cloud.useBrain(a, 'elsewhere', { create: true });
    await cloud.useBrain(a, home);
    await assert.rejects(cloud.push(a), { code: 'PUSH_CONFLICT' });
    assert.ok(!fs.existsSync(note), 'nothing was uploaded, so nothing is noted for deletion');

    await cloud.sync(a);
    add(a, 'mem_d');
    const synced = await cloud.sync(a);
    assert.equal(synced.status, 'uploaded');
    assert.equal(synced.restore_points, undefined);
    assert.ok((await cloud.listVersions(a)).length >= versions, 'the restore points are still there');
    assert.ok(fs.existsSync(kept), 'and so are the local backups');
  });

  it('a refused push leaves a deletion that was already waiting as it was', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    erase(a, 'mem_secret');
    recordErasure(a, 'mem_secret');
    const note = path.join(a, '.cloud', 'purge.json');
    const waiting = JSON.stringify({ brain_id: cloud.readConfig(a).brain_id, at: '2026-12-01T00:00:00.000Z' });
    fs.writeFileSync(note, waiting);
    const b = await second('b', a);
    await cloud.sync(b);
    add(b, 'mem_b');
    await cloud.sync(b); // the store moves on
    await assert.rejects(cloud.push(a), { code: 'PUSH_CONFLICT' });
    assert.equal(fs.readFileSync(note, 'utf8'), waiting);
  });

  it('only a leftover goes: not a memory that was restored, nor a file that merely names one', () => {
    const local = newBrain('l');
    add(local, 'mem_restored'); add(local, 'mem_a');
    recordErasure(local, 'mem_restored');
    recordErasure(local, 'mem_gone');
    const remote = copyBrain(local, 'r');
    const base = baseOf(local);
    fs.writeFileSync(path.join(local, 'professional', 'mine.md'), '---\nid: mem_gone\n---\nleft here\n');
    fs.writeFileSync(path.join(local, 'professional', 'copy.md'), '---\nid: mem_restored\n---\nanother copy of a live one\n');
    fs.writeFileSync(path.join(local, 'professional', 'notes.md'), 'About id: mem_gone, which was erased.\n');
    fs.writeFileSync(path.join(remote, 'professional', 'theirs.md'), '---\r\ntype: decision\r\nid: "mem_gone"\r\n---\r\nleft there\r\n');
    fs.writeFileSync(path.join(remote, 'professional', 'other.md'), '---\nid: mem_gone_too\n---\nanother\n');
    add(remote, 'mem_b');
    const { plan } = mergeInto(local, remote, base);
    assert.equal(plan.leftovers, 1, 'the other side holds one');
    assert.deepEqual(ids(local), ['mem_a', 'mem_b', 'mem_restored']);
    const names = fs.readdirSync(path.join(local, 'professional')).filter((f) => f.endsWith('.md')).sort();
    assert.deepEqual(names, ['copy.md', 'mem_a.md', 'mem_b.md', 'mem_restored.md', 'notes.md', 'other.md']);
  });

  it('pull --overwrite keeps this device\'s settings, whatever the store holds', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    writeJSON(path.join(laptop, 'config.json'), { quarantine_mode: 'off', sensitive_topics: true });
    await cloud.sync(laptop); // the store now holds permissive settings
    const desktop = await second('desktop', laptop);
    writeJSON(path.join(desktop, 'config.json'), { quarantine_mode: 'enforce' });
    await cloud.pull(desktop, { overwrite: true });
    assert.deepEqual(readJSON(path.join(desktop, 'config.json')), { quarantine_mode: 'enforce' });
    assert.deepEqual(ids(desktop), ['mem_a']);
    const fresh2 = await second('new-device', laptop);
    await cloud.pull(fresh2, { overwrite: true });
    assert.ok(!fs.existsSync(path.join(fresh2, 'config.json')), 'a new device starts from the defaults');
  });

  it('pull --overwrite and restore leave the local archive alone', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    add(laptop, 'mem_local'); forget(laptop, 'mem_local');
    const before = snapshot(path.join(laptop, '_archived'));
    await cloud.pull(laptop, { overwrite: true });
    assert.deepEqual(snapshot(path.join(laptop, '_archived')), before);
  });

  it('keeps the newest pre-sync backups and the first of the day', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    for (let i = 0; i < 7; i++) {
      add(desktop, `mem_round_${i}`);
      await cloud.sync(desktop);
      await cloud.sync(laptop);
      await new Promise((r) => setTimeout(r, 5));
    }
    const left = backups(laptop).length;
    assert.ok(left === 6 || left === 7, `${left} backups (7 only when this runs at midnight)`);
    if (process.platform !== 'win32') for (const name of backups(laptop)) assert.equal(fs.statSync(path.join(laptop, '.cloud', 'backups', name)).mode & 0o077, 0, 'backups are private');
  });

  it('backups, the base record and conflict copies are never uploaded', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_x');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    edit(desktop, 'mem_x', 'desktop text', '2026-07-01T00:00:00.000Z');
    await cloud.sync(desktop);
    edit(laptop, 'mem_x', 'laptop text', '2026-08-01T00:00:00.000Z');
    const result = await cloud.sync(laptop);
    assert.equal(result.report.conflicts, 1);
    assert.ok(result.conflicts_dir.includes(`${path.sep}.cloud${path.sep}conflicts`));
    const raw = ref.store.storage.readArchive(ref.store.users.find('conformance-a').id, cloud.readConfig(laptop).brain_id);
    const listing = execFileSync('tar', ['tzf', '-'], { input: raw, encoding: 'utf8' });
    assert.ok(!listing.includes('.cloud'), listing);
    assert.ok(listing.includes('_archived/index.json'), 'the archive of forgotten memories is part of the upload');
  });

  it('the search index is rebuilt after a merge so new memories can be recalled', async () => {
    const laptop = await fresh('laptop');
    add(laptop, 'mem_a');
    await cloud.sync(laptop);
    const desktop = await second('desktop', laptop);
    await cloud.pull(desktop);
    add(desktop, 'mem_zebra', { body: 'zebras are striped equids' });
    await cloud.sync(desktop);
    await cloud.sync(laptop);
    const search = fs.readFileSync(path.join(laptop, 'search-index.json'), 'utf-8');
    assert.ok(search.includes('mem_zebra'));
  });

  it('many rounds of random adds, edits, recalls and forgets on three devices converge and lose nothing', async () => {
    let seed = Number(process.env.BRAIN_MERGE_SEED) || 20261205;
    const rand = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const laptop = await fresh('laptop');
    for (let i = 0; i < 8; i++) add(laptop, `mem_seed_${i}`);
    await cloud.sync(laptop);
    const devices = [laptop, await second('desktop', laptop), await second('phone', laptop)];
    for (const d of devices.slice(1)) await cloud.sync(d);

    const forgotten = new Set();
    const created = new Set(ids(laptop));
    const texts = new Map();
    let clock = Date.UTC(2026, 6, 1);
    let n = 0;
    for (let round = 0; round < 25; round++) {
      for (const d of devices) {
        const ops = rand(4);
        for (let k = 0; k < ops; k++) {
          clock += 60000;
          const at = new Date(clock).toISOString();
          const here = ids(d);
          const pick = here.length ? here[rand(here.length)] : null;
          const op = rand(10);
          if (op < 4 || !pick) { const id = `mem_r${round}_${n++}`; add(d, id, { at }); created.add(id); }
          else if (op < 6) { const t = `text ${n++} at ${at}`; edit(d, pick, t, at); texts.set(pick, { t, at }); }
          else if (op < 9) reinforce(d, pick, at);
          else if (here.length > 6) { (rand(2) ? forget : erase)(d, pick); forgotten.add(pick); }
        }
        if (rand(3) > 0) await cloud.sync(d);
      }
    }
    for (let pass = 0; pass < 2; pass++) for (const d of devices) await cloud.sync(d);

    const final = ids(devices[0]);
    for (const d of devices) {
      assert.deepEqual(ids(d), final, 'all devices hold the same memories');
      assert.ok(merge.verifyBrain(d).ok);
      assert.equal((await cloud.sync(d)).status, 'in_sync');
    }
    for (const id of created) {
      if (forgotten.has(id)) assert.ok(!final.includes(id), `${id} was forgotten and must stay forgotten`);
      else assert.ok(final.includes(id), `${id} was never forgotten and must survive`);
    }
    for (const id of final) {
      const want = texts.get(id);
      const got = devices.map((d) => body(d, id));
      assert.ok(got.every((g) => g === got[0]), `${id} has one text everywhere`);
      if (want) assert.equal(got[0], want.t, `${id} carries its latest edit`);
    }
  });
});

describe('sync: the command line', () => {
  let ref;
  before(async () => { ref = await startReferenceStore(); });
  after(async () => { await ref.close(); });
  const CLI = path.join(__dirname, '..', 'bin', 'cloud-sync.js');
  const { spawn } = require('child_process');
  function run(dir, args) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, BRAIN_DIR: dir } });
      let out = ''; let err = '';
      child.stdout.on('data', (c) => { out += c; });
      child.stderr.on('data', (c) => { err += c; });
      child.on('close', (code) => (code === 0 ? resolve(out) : reject(Object.assign(new Error(err), { status: code, stderr: err, stdout: out }))));
    });
  }

  it('sync and push report in plain words, and a refused sync exits non-zero without changing anything', async () => {
    const a = newBrain('cli-a');
    const b = newBrain('cli-b');
    for (const dir of [a, b]) await run(dir, ['login', '--api-url', ref.url, '--token', ref.token]);
    for (let i = 0; i < 8; i++) add(a, `mem_${i}`);
    assert.match(await run(a, ['sync']), /Your changes were uploaded/);
    assert.match(await run(b, ['sync']), /8 new from the cloud/);
    assert.match(await run(b, ['sync']), /Already in sync/);

    add(a, 'mem_a_new');
    await run(a, ['push']);
    add(b, 'mem_b_new');
    const out = await run(b, ['push']);
    assert.match(out, /Merging both sides/);
    assert.match(out, /1 new from the cloud/);
    assert.match(out, /1 new from this device/);
    assert.match(out, /Backup taken before changing anything/);

    const index = indexOf(a); index.memories = {}; writeJSON(path.join(a, 'index.json'), index);
    await run(a, ['push', '--force']);
    const before = ids(b);
    await assert.rejects(run(b, ['sync']), (err) => {
      assert.notEqual(err.status, 0);
      assert.match(err.stderr, /would remove 10 of 10 memories/);
      assert.match(err.stderr, /--allow-deletions/);
      return true;
    });
    assert.deepEqual(ids(b), before);
    assert.match(await run(b, ['sync', '--allow-deletions']), /10 removed elsewhere, moved to _archived/);
  });

  it('text edited on both sides: the report says one version was kept, not which', async () => {
    const a = newBrain('cli-edit-a');
    const b = newBrain('cli-edit-b');
    for (const dir of [a, b]) await run(dir, ['login', '--api-url', ref.url, '--token', ref.token]);
    add(a, 'mem_x');
    await run(a, ['sync']);
    await run(b, ['sync']);
    // Neither edit moves the time the merge compares, so it cannot tell which is the later one.
    edit(b, 'mem_x', 'wording of b', '2026-06-01T00:00:00.000Z');
    edit(a, 'mem_x', 'wording of a', '2026-06-01T00:00:00.000Z');
    await run(a, ['sync']);
    const out = await run(b, ['sync']);
    assert.match(out, /1 edited on both sides: one version was kept/);
    assert.match(out, /The other versions are kept in /);
    assert.doesNotMatch(out, /newer/);
  });
});
