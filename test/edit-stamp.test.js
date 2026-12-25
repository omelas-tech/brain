/**
 * The edit stamp: `updated`, the time a memory's text was last written, or
 * found edited outside brain (then: the time of its file). It counts only for
 * the text it was taken for (`updated_hash`). When a memory was rewritten on
 * two devices and both carry a stamp that counts, the later edit wins the
 * text, whichever device recalled the memory last. When either side has none
 * (an older version wrote or edited it), the rule from before the stamp
 * applies, unchanged.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const merge = require('../src/cloud-merge');
const cloud = require('../src/cloud-sync');
const { textHash, noteTextEdits } = require('../src/integrity');
const { startReferenceStore } = require('../store/conformance/helpers');

const BIN = (name) => path.join(__dirname, '..', 'bin', `${name}.js`);

const dirs = [];
function tmp(label) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `brain-stamp-${label}-`));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
const indexOf = (dir) => readJSON(path.join(dir, 'index.json'));
const entryOf = (dir, id) => indexOf(dir).memories[id];
const fileOf = (dir, id) => fs.readFileSync(path.join(dir, entryOf(dir, id).path), 'utf-8');
const bodyIn = (dir, id) => merge.bodyOf(fileOf(dir, id));
const stampInFile = (dir, id) => (/^updated:[ \t]*"?([^"\n]+)"?$/m.exec(fileOf(dir, id)) || [])[1];

// ---------------------------------------------------------------------------
// The merge rule, on two hand-built sides
// ---------------------------------------------------------------------------

const T0 = '2026-06-01T00:00:00.000Z';

function newBrain(label) {
  const dir = tmp(label);
  writeJSON(path.join(dir, 'index.json'), { version: 2, created: T0, memory_count: 0, memories: {}, config: { max_depth: 6 } });
  writeJSON(path.join(dir, 'associations.json'), { version: 1, edges: {} });
  writeJSON(path.join(dir, 'contexts.json'), { version: 1, sessions: [] });
  writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, archived_count: 0, memories: {} });
  return dir;
}

function fileText(id, body, { accessed, updated }) {
  return `---\nid: ${id}\nlast_accessed: ${accessed}\n${updated ? `updated: "${updated}"\n` : ''}---\n\n${body}\n`;
}

/**
 * Set one memory's state on one side. `updated: undefined` leaves the side
 * without a stamp; `stampFor` is the text the stamp was taken for (default:
 * the text the side has).
 */
function put(dir, id, { body, accessed = T0, updated, stampFor }) {
  const rel = `professional/${id}.md`;
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), fileText(id, body, { accessed, updated }));
  const index = indexOf(dir);
  index.memories[id] = { title: id, path: rel, type: 'learning', created: T0, last_accessed: accessed, access_count: 0, strength: 0.7, tags: [], ...(updated ? { updated, updated_hash: textHash(stampFor === undefined ? body : stampFor) } : {}) };
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(path.join(dir, 'index.json'), index);
}

/**
 * One memory, rewritten on both sides since they last agreed. Returns which
 * text this device ends with and which one was set aside.
 */
function bothEdited(local, remote, baseStamp) {
  const l = newBrain('l');
  put(l, 'mem_x', { body: 'first wording', updated: baseStamp });
  const r = tmp('r');
  fs.cpSync(l, r, { recursive: true });
  const base = merge.manifestOf(merge.loadSide(l));
  put(l, 'mem_x', { body: 'local wording', ...local });
  put(r, 'mem_x', { body: 'remote wording', ...remote });
  const plan = merge.planMerge({ localDir: l, remoteDir: r, base });
  const applied = merge.applyPlan(plan);
  assert.equal(plan.report.conflicts, 1, 'counted as edited on both sides');
  return {
    dir: l,
    kept: bodyIn(l, 'mem_x'),
    aside: merge.bodyOf(fs.readFileSync(path.join(applied.conflicts_dir, 'professional', 'mem_x.md'), 'utf-8')),
  };
}

describe('merge: a memory rewritten on both sides, both carrying the edit stamp', () => {
  it('the later edit wins although the other device recalled the memory last', () => {
    // Edited here in July, there in August; this device recalled it in September.
    const out = bothEdited(
      { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' },
      { updated: '2026-08-01T00:00:00.000Z', accessed: '2026-08-01T00:00:00.000Z' },
      T0,
    );
    assert.equal(out.kept, 'remote wording');
    assert.equal(out.aside, 'local wording');
    assert.equal(entryOf(out.dir, 'mem_x').updated, '2026-08-01T00:00:00.000Z', 'the stamp of the text that was kept');
    assert.equal(stampInFile(out.dir, 'mem_x'), '2026-08-01T00:00:00.000Z');
  });

  it('and the other way round: the later edit here wins although the store copy was recalled last', () => {
    const out = bothEdited(
      { updated: '2026-08-01T00:00:00.000Z', accessed: '2026-08-01T00:00:00.000Z' },
      { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' },
      T0,
    );
    assert.equal(out.kept, 'local wording');
    assert.equal(out.aside, 'remote wording');
    assert.equal(entryOf(out.dir, 'mem_x').updated, '2026-08-01T00:00:00.000Z');
  });

  it('both devices reach the same text, whichever syncs second', () => {
    const a = { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' };
    const b = { updated: '2026-08-01T00:00:00.000Z', accessed: '2026-08-01T00:00:00.000Z' };
    // Same two versions, seen from each device: "local" and "remote" swap.
    assert.equal(bothEdited(a, b, T0).kept, 'remote wording');
    assert.equal(bothEdited(b, a, T0).kept, 'local wording');
  });

  it('the same stamp on both sides decides nothing: the rule from before applies', () => {
    const same = '2026-07-01T00:00:00.000Z';
    assert.equal(bothEdited({ updated: same, accessed: '2026-09-01T00:00:00.000Z' }, { updated: same, accessed: '2026-08-01T00:00:00.000Z' }, T0).kept, 'local wording');
    assert.equal(bothEdited({ updated: same, accessed: '2026-08-01T00:00:00.000Z' }, { updated: same, accessed: '2026-09-01T00:00:00.000Z' }, T0).kept, 'remote wording');
  });

  it('a stamp taken for another text counts as no stamp: an older version edited the text and left the stamp', () => {
    // The store copy was edited in August by a version that knows no stamp;
    // its entry still says July, for the text from before. This device edited
    // in July too, a day later, and recalled the memory in September.
    const stale = { updated: '2026-07-01T00:00:00.000Z', stampFor: 'first wording' };
    assert.equal(bothEdited({ updated: '2026-07-02T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' }, { ...stale, accessed: '2026-08-01T00:00:00.000Z' }, T0).kept, 'local wording');
    // With the two stamps deciding, this device's later one would win here too.
    // They do not decide: the store copy was touched last, and is kept.
    assert.equal(bothEdited({ updated: '2026-07-02T00:00:00.000Z', accessed: '2026-07-02T00:00:00.000Z' }, { ...stale, accessed: '2026-08-01T00:00:00.000Z' }, T0).kept, 'remote wording');
  });

  it('a stamp without the text it belongs to counts as no stamp', () => {
    const l = newBrain('l');
    put(l, 'mem_x', { body: 'first wording' });
    const r = tmp('r');
    fs.cpSync(l, r, { recursive: true });
    const base = merge.manifestOf(merge.loadSide(l));
    put(l, 'mem_x', { body: 'local wording', updated: '2026-08-01T00:00:00.000Z', accessed: '2026-08-01T00:00:00.000Z' });
    put(r, 'mem_x', { body: 'remote wording', updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' });
    const index = indexOf(r);
    delete index.memories.mem_x.updated_hash;
    writeJSON(path.join(r, 'index.json'), index);
    merge.applyPlan(merge.planMerge({ localDir: l, remoteDir: r, base }));
    assert.equal(bodyIn(l, 'mem_x'), 'remote wording', 'the store copy was touched last: the rule from before');
  });

  it('the note of the text a device last saw is its own: two entries that differ in nothing else are the same', () => {
    const l = newBrain('l');
    put(l, 'mem_x', { body: 'first wording', updated: T0 });
    const r = tmp('r');
    fs.cpSync(l, r, { recursive: true });
    const base = merge.manifestOf(merge.loadSide(l));
    const index = indexOf(l);
    index.memories.mem_x.text_seen = textHash('first wording');
    writeJSON(path.join(l, 'index.json'), index);
    const plan = merge.planMerge({ localDir: l, remoteDir: r, base });
    assert.equal(plan.changesLocal, false);
    assert.equal(plan.report.to_cloud_updated, 0);
    assert.equal(merge.sameContent(merge.manifestOf(merge.loadSide(l)), base), true);
  });

  it('a memory taken from the other side is noted as seen, so the file written for it is not taken for an edit made here', () => {
    const l = newBrain('l');
    put(l, 'mem_x', { body: 'first wording' });
    const r = tmp('r');
    fs.cpSync(l, r, { recursive: true });
    const base = merge.manifestOf(merge.loadSide(l));
    put(r, 'mem_x', { body: 'remote wording', accessed: '2026-09-01T00:00:00.000Z' });
    put(r, 'mem_y', { body: 'only there' });
    merge.applyPlan(merge.planMerge({ localDir: l, remoteDir: r, base }));
    assert.equal(entryOf(l, 'mem_x').text_seen, textHash('remote wording'));
    assert.equal('text_seen' in entryOf(l, 'mem_y'), false, 'new here: nothing on record could date it');
    // The upload after this merge failed, say: the shared state on record is
    // still the one from before. The texts that arrived are not dated.
    const again = indexOf(l);
    const shared = Object.fromEntries(Object.entries(base.memories).map(([id, m]) => [id, m.b]));
    assert.equal(noteTextEdits(l, again, { sharedText: shared }), 0);
    assert.equal('updated' in again.memories.mem_x, false);
  });

  it('a stamp that is not a time counts as no stamp', () => {
    for (const bad of ['yesterday', '']) {
      const out = bothEdited(
        { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' },
        { updated: bad || undefined, accessed: '2026-08-01T00:00:00.000Z' },
        T0,
      );
      assert.equal(out.kept, 'local wording');
    }
  });
});

// These outcomes were recorded with the merge as it was before the stamp was
// used: every case passed unchanged. A side without a stamp is a brain an older
// version wrote, or one whose stamp an older version dropped.
describe('merge: a memory rewritten on both sides, a stamp missing on either one', () => {
  const cases = [
    ['neither side stamped, this device touched it last', { accessed: '2026-09-01T00:00:00.000Z' }, { accessed: '2026-08-01T00:00:00.000Z' }, 'local wording'],
    ['neither side stamped, the other touched it last', { accessed: '2026-08-01T00:00:00.000Z' }, { accessed: '2026-09-01T00:00:00.000Z' }, 'remote wording'],
    ['neither side stamped, same times: this device keeps its own', { accessed: '2026-08-01T00:00:00.000Z' }, { accessed: '2026-08-01T00:00:00.000Z' }, 'local wording'],
    ['only this side stamped, with the earlier edit, and recalled last', { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' }, { accessed: '2026-08-01T00:00:00.000Z' }, 'local wording'],
    ['only this side stamped, the other touched it last', { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-07-01T00:00:00.000Z' }, { accessed: '2026-08-01T00:00:00.000Z' }, 'remote wording'],
    ['only the other side stamped, with the earlier edit, and recalled last', { accessed: '2026-08-01T00:00:00.000Z' }, { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' }, 'remote wording'],
    ['only the other side stamped, this device touched it last', { accessed: '2026-08-01T00:00:00.000Z' }, { updated: '2026-07-01T00:00:00.000Z', accessed: '2026-07-01T00:00:00.000Z' }, 'local wording'],
  ];
  for (const [name, local, remote, kept] of cases) {
    it(name, () => {
      const out = bothEdited(local, remote, undefined);
      assert.equal(out.kept, kept);
      assert.equal(out.aside, kept === 'local wording' ? 'remote wording' : 'local wording');
    });
  }
});

describe('merge: the stamp decides only a rewrite on both sides', () => {
  it('a rewrite on one side wins over a recall on the other, whatever the stamps say', () => {
    const l = newBrain('l');
    put(l, 'mem_x', { body: 'first wording', updated: '2026-08-01T00:00:00.000Z' });
    const r = tmp('r');
    fs.cpSync(l, r, { recursive: true });
    const base = merge.manifestOf(merge.loadSide(l));
    // Rewritten there by hand (the stamp did not move); recalled here later.
    put(l, 'mem_x', { body: 'first wording', updated: '2026-08-01T00:00:00.000Z', accessed: '2026-10-01T00:00:00.000Z' });
    put(r, 'mem_x', { body: 'remote wording', updated: '2026-08-01T00:00:00.000Z', accessed: '2026-09-01T00:00:00.000Z' });
    const plan = merge.planMerge({ localDir: l, remoteDir: r, base });
    merge.applyPlan(plan);
    assert.equal(plan.report.conflicts, 0);
    assert.equal(bodyIn(l, 'mem_x'), 'remote wording');
  });
});

// ---------------------------------------------------------------------------
// Where the stamp is written, and what leaves it alone
// ---------------------------------------------------------------------------

function cli(home, name, args = [], input) {
  const brainDir = path.join(home, '.brain');
  return execFileSync('node', [BIN(name), ...args], {
    input, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, HOME: home, USERPROFILE: home, BRAIN_DIR: brainDir, BRAIN_AUTO_SYNC: 'off' },
  });
}

function device(label) {
  const home = tmp(label);
  const brainDir = path.join(home, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
  writeJSON(path.join(brainDir, 'index.json'), { version: '2.0', memory_count: 0, memories: {} });
  return { home, brainDir };
}

function memorize(home, mem) {
  const out = JSON.parse(cli(home, 'memorize', [], JSON.stringify({ memories: [{
    type: 'decision', cognitive_type: 'semantic', origin: 'user', tags: ['stamp'], salience: 0.6, confidence: 0.9, ...mem,
  }] })));
  return out.memories ? out.memories[0] : (out.results || out.stored)[0];
}

const isTime = (v) => typeof v === 'string' && new Date(v).toISOString() === v;

describe('the edit stamp is written when a memory is written', () => {
  it('memorize stamps the index entry and the file with the time of the write', () => {
    const { home, brainDir } = device('write');
    const m = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    const entry = entryOf(brainDir, m.id);
    assert.ok(isTime(entry.updated), `an ISO time: ${entry.updated}`);
    assert.equal(entry.updated, entry.created);
    assert.equal(stampInFile(brainDir, m.id), entry.updated);
  });

  it('a second write with other text is its own memory with its own stamp; the first keeps its stamp', () => {
    const { home, brainDir } = device('again');
    const one = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    const first = entryOf(brainDir, one.id).updated;
    const two = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render, from main only.', path: 'professional/deploy.md' });
    assert.notEqual(two.id, one.id);
    assert.ok(isTime(entryOf(brainDir, two.id).updated));
    assert.equal(entryOf(brainDir, one.id).updated, first);
  });

  it('an identical repeat of a write changes nothing, the stamp included', () => {
    const { home, brainDir } = device('replay');
    const mem = { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' };
    const one = memorize(home, mem);
    const before = entryOf(brainDir, one.id).updated;
    const again = memorize(home, mem);
    assert.equal(again.id, one.id);
    assert.equal(entryOf(brainDir, one.id).updated, before);
  });

  it('memorize notes the text the stamp belongs to', () => {
    const { home, brainDir } = device('hash');
    const m = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    const entry = entryOf(brainDir, m.id);
    const text = textHash(fileOf(brainDir, m.id));
    assert.equal(entry.updated_hash, text);
    assert.equal(entry.text_seen, text);
    // The same value a merge compares texts by.
    assert.equal(merge.loadSide(brainDir).memories.get(m.id).b, text);
  });

  it('replacing a memory leaves the stamp of the replaced one: its text did not change', async () => {
    const { home, brainDir } = device('supersede');
    const old = memorize(home, { title: 'Deploys go to Fly', content: 'We deploy to Fly.', path: 'professional/fly.md' });
    const next = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/render.md' });
    const before = entryOf(brainDir, old.id).updated;
    await new Promise((r) => setTimeout(r, 5));
    cli(home, 'supersede', [old.id, '--by', next.id]);
    const after = entryOf(brainDir, old.id);
    assert.equal(after.superseded_by, next.id);
    assert.equal(after.updated, before);
    assert.equal(stampInFile(brainDir, old.id), before);
  });

  it('nor does a memory that replaces another when it is stored', async () => {
    const { home, brainDir } = device('supersede-at-write');
    const old = memorize(home, { title: 'Deploys go to Fly', content: 'We deploy to Fly.', path: 'professional/fly.md' });
    const before = entryOf(brainDir, old.id).updated;
    await new Promise((r) => setTimeout(r, 5));
    const next = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/render.md', supersedes: [old.id] });
    const after = entryOf(brainDir, old.id);
    assert.equal(after.superseded_by, next.id);
    assert.equal(after.updated, before);
    assert.equal(stampInFile(brainDir, old.id), before);
  });
});

describe('a reminder carries no edit stamp', () => {
  it('not when it is set, and not when it is replaced on purpose', () => {
    const { home, brainDir } = device('reminder');
    const r = memorize(home, { type: 'reminder', title: 'call the bank', content: 'call the bank', tags: [] });
    const next = memorize(home, { title: 'The bank was called', content: 'Called the bank on Monday.', path: 'professional/bank.md' });
    assert.equal(entryOf(brainDir, r.id).type, 'reminder');
    assert.equal('updated' in entryOf(brainDir, r.id), false);
    assert.equal(stampInFile(brainDir, r.id), undefined);
    cli(home, 'supersede', [r.id, '--by', next.id]);
    assert.equal(entryOf(brainDir, r.id).superseded_by, next.id);
    assert.equal('updated' in entryOf(brainDir, r.id), false);
    assert.equal(stampInFile(brainDir, r.id), undefined);
  });
});

describe('the edit stamp is left alone by everything that is not a write of the text', () => {
  it('recall, reinforce, pin, unpin and review do not move it', async () => {
    const { home, brainDir } = device('quiet');
    const m = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    const stamp = entryOf(brainDir, m.id).updated;
    await new Promise((r) => setTimeout(r, 5));

    cli(home, 'recall', ['Render deploy', '--top', '5']);
    cli(home, 'reinforce', [m.id]);
    assert.ok(entryOf(brainDir, m.id).last_accessed > stamp, 'the recall was recorded');
    assert.equal(entryOf(brainDir, m.id).access_count, 1);
    cli(home, 'pin', [m.id]);
    assert.equal(entryOf(brainDir, m.id).pinned, true);
    cli(home, 'unpin', [m.id]);
    try { cli(home, 'review', ['--json']); } catch { /* nothing due is fine */ }

    assert.equal(entryOf(brainDir, m.id).updated, stamp);
    assert.equal(stampInFile(brainDir, m.id), stamp);
  });
});

// ---------------------------------------------------------------------------
// An edit made outside brain: found by its text, dated by its file
// ---------------------------------------------------------------------------

/** Rewrite a memory's text the way an editor or an agent does: the file only, the index untouched. */
function handEdit(brainDir, id, body, at) {
  const file = path.join(brainDir, entryOf(brainDir, id).path);
  const head = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(fs.readFileSync(file, 'utf-8'))[0];
  fs.writeFileSync(file, `${head}\n${body}\n`);
  if (at) fs.utimesSync(file, new Date(at), new Date(at));
  return new Date(fs.statSync(file).mtimeMs).toISOString();
}

/** Run the dating step on a brain, as a sync does before it compares the two sides. */
function dateEdits(brainDir, opts) {
  const index = indexOf(brainDir);
  const changed = noteTextEdits(brainDir, index, opts);
  if (changed) writeJSON(path.join(brainDir, 'index.json'), index);
  return changed;
}

/** A memory as a version from before the stamp left it: none of the three fields. */
function asOldVersion(brainDir, id) {
  const index = indexOf(brainDir);
  for (const key of ['updated', 'updated_hash', 'text_seen']) delete index.memories[id][key];
  writeJSON(path.join(brainDir, 'index.json'), index);
}

const hoursAgo = (n) => new Date(Math.floor(Date.now() / 1000) * 1000 - n * 3600 * 1000).toISOString();

describe('a text edited outside brain is dated by its file', () => {
  const mem = { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' };

  it('the stamp becomes the time of the file, and the file is not touched', () => {
    const { home, brainDir } = device('dated');
    const m = memorize(home, mem);
    const at = handEdit(brainDir, m.id, 'We deploy to Render, from main only.', hoursAgo(3));
    const bytes = fileOf(brainDir, m.id);
    assert.equal(dateEdits(brainDir), 1);
    const entry = entryOf(brainDir, m.id);
    assert.equal(entry.updated, at);
    assert.equal(entry.updated_hash, textHash(bytes));
    assert.equal(entry.text_seen, textHash(bytes));
    assert.equal(fileOf(brainDir, m.id), bytes);
    assert.equal(new Date(fs.statSync(path.join(brainDir, entry.path)).mtimeMs).toISOString(), at);
    assert.equal(dateEdits(brainDir), 0, 'once: the text is known now');
  });

  it('never later than now, whatever the file says', () => {
    const { home, brainDir } = device('future');
    const m = memorize(home, mem);
    handEdit(brainDir, m.id, 'We deploy to Render, from main only.', new Date(Date.now() + 86400000).toISOString());
    const before = Date.now();
    dateEdits(brainDir);
    const at = Date.parse(entryOf(brainDir, m.id).updated);
    assert.ok(at >= before - 5 && at <= Date.now(), `${entryOf(brainDir, m.id).updated} is now`);
  });

  it('a change of the front matter alone is not an edit of the text', () => {
    const { home, brainDir } = device('front');
    const m = memorize(home, mem);
    const stamp = entryOf(brainDir, m.id).updated;
    const file = path.join(brainDir, entryOf(brainDir, m.id).path);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace(/^access_count: 0$/m, 'access_count: 7'));
    assert.equal(dateEdits(brainDir), 0);
    assert.equal(entryOf(brainDir, m.id).updated, stamp);
  });

  it('a memory from before the stamp is dated only when the last shared state proves the edit', () => {
    const { home, brainDir } = device('old');
    const m = memorize(home, mem);
    asOldVersion(brainDir, m.id);
    const was = textHash(fileOf(brainDir, m.id));
    const untouched = JSON.stringify(entryOf(brainDir, m.id));

    // Not edited: nothing is added to the entry, with or without a shared state.
    assert.equal(dateEdits(brainDir), 0);
    assert.equal(dateEdits(brainDir, { sharedText: { [m.id]: was } }), 0);
    assert.equal(JSON.stringify(entryOf(brainDir, m.id)), untouched);

    // Edited, and nothing to prove it by: no stamp.
    const at = handEdit(brainDir, m.id, 'We deploy to Render, from main only.', hoursAgo(2));
    assert.equal(dateEdits(brainDir), 0);
    assert.equal(JSON.stringify(entryOf(brainDir, m.id)), untouched);

    // The state both sides last agreed on had another text: an edit, dated by the file.
    assert.equal(dateEdits(brainDir, { sharedText: { [m.id]: was } }), 1);
    assert.equal(entryOf(brainDir, m.id).updated, at);
    assert.equal(entryOf(brainDir, m.id).updated_hash, textHash(fileOf(brainDir, m.id)));
  });

  it('a file written over by a copy from elsewhere is not an edit made here', () => {
    const { home, brainDir } = device('adopt');
    const m = memorize(home, mem);
    const stamp = entryOf(brainDir, m.id).updated;
    handEdit(brainDir, m.id, 'The text another device had.');
    assert.equal(dateEdits(brainDir, { adopt: true }), 1);
    assert.equal(entryOf(brainDir, m.id).updated, stamp, 'not dated');
    assert.equal(entryOf(brainDir, m.id).text_seen, textHash(fileOf(brainDir, m.id)));
    assert.equal(dateEdits(brainDir), 0);
    // The stamp belongs to the text from before, so a merge does not count it.
    const side = merge.loadSide(brainDir).memories.get(m.id);
    assert.notEqual(side.entry.updated_hash, side.b);
  });

  it('a reminder is left alone', () => {
    const { home, brainDir } = device('reminder-edit');
    const r = memorize(home, { type: 'reminder', title: 'call the bank', content: 'call the bank', tags: [] });
    handEdit(brainDir, r.id, 'call the other bank');
    assert.equal(dateEdits(brainDir, { sharedText: { [r.id]: 'x' } }), 0);
    assert.equal('updated' in entryOf(brainDir, r.id), false);
  });

  it('an edit followed by a recall is dated by the edit: the recall renews the file, not the stamp', () => {
    const { home, brainDir } = device('edit-then-recall');
    const m = memorize(home, mem);
    const at = handEdit(brainDir, m.id, 'We deploy to Render, from main only.', hoursAgo(5));
    cli(home, 'reinforce', [m.id]);
    assert.ok(fs.statSync(path.join(brainDir, entryOf(brainDir, m.id).path)).mtimeMs > Date.parse(at), 'the recall rewrote the file');
    assert.equal(entryOf(brainDir, m.id).updated, at);
    assert.equal(dateEdits(brainDir), 0);
    assert.equal(entryOf(brainDir, m.id).updated, at);
  });

  it('a pin after an edit dates it the same way', () => {
    const { home, brainDir } = device('edit-then-pin');
    const m = memorize(home, mem);
    const at = handEdit(brainDir, m.id, 'We deploy to Render, from main only.', hoursAgo(5));
    cli(home, 'pin', [m.id]);
    assert.equal(entryOf(brainDir, m.id).updated, at);
  });

  it('a memory from before the stamp is noted at a recall while its file matches its baseline, and an edit after that is dated', () => {
    const { home, brainDir } = device('old-recalled');
    const m = memorize(home, mem);
    asOldVersion(brainDir, m.id);
    cli(home, 'reinforce', [m.id]);
    assert.equal(entryOf(brainDir, m.id).text_seen, textHash(fileOf(brainDir, m.id)));
    assert.equal('updated' in entryOf(brainDir, m.id), false, 'nothing is known about when it was written');
    // A memory is strengthened at most once per hour, so the first recall is
    // moved two hours into the past before the second.
    const indexFile = path.join(brainDir, 'index.json');
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
    const before = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    index.memories[m.id].last_accessed = before;
    for (const row of index.memories[m.id].recall_history || []) row.at = before;
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n');
    const at = handEdit(brainDir, m.id, 'We deploy to Render, from main only.', new Date(Date.now() - 1000).toISOString());
    cli(home, 'reinforce', [m.id]);
    assert.equal(entryOf(brainDir, m.id).updated, at);
  });

  it('a memory from before the stamp whose file no longer matches its baseline is not noted at a recall: the edit may be the difference', () => {
    const { home, brainDir } = device('old-drifted');
    const m = memorize(home, mem);
    asOldVersion(brainDir, m.id);
    handEdit(brainDir, m.id, 'We deploy to Render, from main only.');
    cli(home, 'reinforce', [m.id]);
    assert.equal('text_seen' in entryOf(brainDir, m.id), false);
    assert.equal('updated' in entryOf(brainDir, m.id), false);
  });
});

describe('what brain reports as drift is the same with the stamp', () => {
  it('an edited file is still reported after a sync dated it, and a new baseline clears it and leaves the stamp', async () => {
    const ref = await startReferenceStore();
    try {
      const { home, brainDir } = device('drift');
      await cloud.loginWithToken(brainDir, ref.url, ref.token);
      const m = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
      await cloud.sync(brainDir);
      const drift = () => JSON.parse(cli(home, 'audit', [])).findings.filter((f) => f.kind === 'content_drift');
      assert.deepEqual(drift(), []);
      const baseline = entryOf(brainDir, m.id).content_hash;
      const at = handEdit(brainDir, m.id, 'We deploy to Render, from main only.', hoursAgo(1));
      const before = drift();
      assert.equal(before.length, 1);
      assert.equal(before[0].id, m.id);

      await cloud.sync(brainDir);
      assert.equal(entryOf(brainDir, m.id).updated, at);
      assert.equal(entryOf(brainDir, m.id).content_hash, baseline, 'the baseline is where it was');
      assert.deepEqual(drift(), before);

      cli(home, 'audit', ['--rebaseline']);
      assert.deepEqual(drift(), []);
      assert.equal(entryOf(brainDir, m.id).updated, at);
    } finally { await ref.close(); }
  });
});

// ---------------------------------------------------------------------------
// End to end: two devices and a store
// ---------------------------------------------------------------------------

describe('the edit stamp across two devices', () => {
  let ref;
  before(async () => { ref = await startReferenceStore(); });
  after(async () => { await ref.close(); });

  const pause = (ms = 15) => new Promise((r) => setTimeout(r, ms));

  /** Two devices on one brain of their own, holding the same memory. */
  async function pair(label) {
    const a = device(`${label}-a`);
    const b = device(`${label}-b`);
    await cloud.loginWithToken(a.brainDir, ref.url, ref.token, { brain: `stamp-${label}` });
    await cloud.loginWithToken(b.brainDir, ref.url, ref.token, { brain: `stamp-${label}` });
    const m = memorize(a.home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);
    return { a, b, id: m.id };
  }

  const aside = (dir) => fs.readFileSync(path.join(dir, 'professional', 'deploy.md'), 'utf-8');

  it('the stamp reaches the other device and stays through a sync with nothing to do', async () => {
    const { a, b, id } = await pair('quiet');
    const written = entryOf(a.brainDir, id).updated;
    assert.equal(entryOf(b.brainDir, id).updated, written);
    assert.equal(entryOf(b.brainDir, id).updated_hash, entryOf(a.brainDir, id).updated_hash);
    assert.equal(stampInFile(b.brainDir, id), written);
    assert.equal((await cloud.sync(a.brainDir)).status, 'in_sync');
    assert.equal((await cloud.sync(b.brainDir)).status, 'in_sync');
    assert.equal(entryOf(a.brainDir, id).updated, written);
    assert.equal(entryOf(b.brainDir, id).updated, written);
  });

  it('A edits by hand first, B later, then A recalls the memory: the later text is kept on both, the earlier is set aside', async () => {
    const { a, b, id } = await pair('later-b');
    const monday = handEdit(a.brainDir, id, 'MONDAY edit, on A');
    await pause();
    const tuesday = handEdit(b.brainDir, id, 'TUESDAY edit, on B');
    await pause();
    cli(a.home, 'reinforce', [id]); // A is the device that touched the memory last
    assert.ok(entryOf(a.brainDir, id).last_accessed > tuesday);
    assert.equal(entryOf(a.brainDir, id).updated, monday);

    await cloud.sync(a.brainDir);
    const onB = await cloud.sync(b.brainDir);
    await cloud.sync(a.brainDir);

    assert.equal(onB.report.conflicts, 1);
    assert.equal(bodyIn(a.brainDir, id), 'TUESDAY edit, on B');
    assert.equal(bodyIn(b.brainDir, id), 'TUESDAY edit, on B');
    assert.equal(entryOf(a.brainDir, id).updated, tuesday);
    assert.equal(entryOf(b.brainDir, id).updated, tuesday);
    assert.match(aside(onB.conflicts_dir), /MONDAY edit, on A/);
    assert.equal((await cloud.sync(b.brainDir)).status, 'in_sync');
    assert.equal((await cloud.sync(a.brainDir)).status, 'in_sync');
  });

  it('the same, with the device that edited first syncing second: it sets its own text aside', async () => {
    const { a, b, id } = await pair('later-b-first');
    handEdit(a.brainDir, id, 'MONDAY edit, on A');
    await pause();
    handEdit(b.brainDir, id, 'TUESDAY edit, on B');
    await pause();
    cli(a.home, 'reinforce', [id]);

    await cloud.sync(b.brainDir);
    const onA = await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);

    assert.equal(onA.report.conflicts, 1);
    assert.equal(bodyIn(a.brainDir, id), 'TUESDAY edit, on B');
    assert.equal(bodyIn(b.brainDir, id), 'TUESDAY edit, on B');
    assert.match(aside(onA.conflicts_dir), /MONDAY edit, on A/);
  });

  it('and the reverse: B edits first, A later, then B recalls: the text of A is kept on both', async () => {
    const { a, b, id } = await pair('later-a');
    handEdit(b.brainDir, id, 'MONDAY edit, on B');
    await pause();
    const tuesday = handEdit(a.brainDir, id, 'TUESDAY edit, on A');
    await pause();
    cli(b.home, 'reinforce', [id]);

    await cloud.sync(a.brainDir);
    const onB = await cloud.sync(b.brainDir);
    await cloud.sync(a.brainDir);

    assert.equal(onB.report.conflicts, 1);
    assert.equal(bodyIn(a.brainDir, id), 'TUESDAY edit, on A');
    assert.equal(bodyIn(b.brainDir, id), 'TUESDAY edit, on A');
    assert.equal(entryOf(b.brainDir, id).updated, tuesday);
    assert.match(aside(onB.conflicts_dir), /MONDAY edit, on B/);
  });

  it('a text that arrived by a sync is not taken for an edit made here, also when the record of the shared state is lost', async () => {
    const { a, b, id } = await pair('arrived');
    const edited = handEdit(a.brainDir, id, 'edited on A', hoursAgo(4));
    await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);
    // B wrote the file just now, and still says when A edited it.
    assert.equal(bodyIn(b.brainDir, id), 'edited on A');
    assert.equal(entryOf(b.brainDir, id).updated, edited);
    assert.equal(entryOf(b.brainDir, id).text_seen, textHash(fileOf(b.brainDir, id)));
    await pause();
    cli(b.home, 'reinforce', [id]);
    fs.rmSync(path.join(b.brainDir, '.cloud', 'base.json'));
    await cloud.sync(b.brainDir);
    await cloud.sync(a.brainDir);
    assert.equal(entryOf(b.brainDir, id).updated, edited);
    assert.equal(entryOf(a.brainDir, id).updated, edited);
  });

  it('memories from before the stamp: a sync with nothing edited adds nothing to them, and after an edit on both devices the later text is kept', async () => {
    const { a, b, id } = await pair('old');
    asOldVersion(a.brainDir, id);
    asOldVersion(b.brainDir, id);
    await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);
    cli(a.home, 'recall', ['Render deploy', '--top', '5']);
    await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);
    for (const d of [a, b]) {
      for (const key of ['updated', 'updated_hash', 'text_seen']) assert.equal(key in entryOf(d.brainDir, id), false, `${key} was added`);
    }

    handEdit(a.brainDir, id, 'MONDAY edit, on A');
    await pause();
    const tuesday = handEdit(b.brainDir, id, 'TUESDAY edit, on B');
    await pause();
    // A looks the memory up again, without a write that would note its text.
    const index = indexOf(a.brainDir);
    index.memories[id].last_accessed = new Date().toISOString();
    writeJSON(path.join(a.brainDir, 'index.json'), index);

    await cloud.sync(a.brainDir);
    const onB = await cloud.sync(b.brainDir);
    await cloud.sync(a.brainDir);
    assert.equal(onB.report.conflicts, 1);
    assert.equal(bodyIn(a.brainDir, id), 'TUESDAY edit, on B');
    assert.equal(bodyIn(b.brainDir, id), 'TUESDAY edit, on B');
    assert.equal(entryOf(a.brainDir, id).updated, tuesday);
  });

  it('recall, reinforce, pin, unpin, review, a replacement and the record of a sleep cycle leave the stamp where it is, through a sync too', async () => {
    const { a, b, id } = await pair('bookkeeping');
    const stamp = entryOf(a.brainDir, id).updated;
    const next = memorize(a.home, { title: 'Deploys go to Fly', content: 'We deploy to Fly now.', path: 'professional/fly.md' });
    await pause();
    cli(a.home, 'recall', ['Render deploy', '--top', '5']);
    cli(a.home, 'reinforce', [id]);
    cli(a.home, 'pin', [id]);
    cli(a.home, 'unpin', [id]);
    try { cli(a.home, 'review', ['--json']); } catch { /* nothing due is fine */ }
    cli(a.home, 'sleep', ['begin']);
    cli(a.home, 'sleep', ['end', '--phases', 'replay']);
    cli(a.home, 'supersede', [id, '--by', next.id]);
    assert.equal(entryOf(a.brainDir, id).superseded_by, next.id);
    assert.equal(entryOf(a.brainDir, id).access_count, 1);

    await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);
    assert.equal(entryOf(a.brainDir, id).updated, stamp);
    assert.equal(entryOf(b.brainDir, id).updated, stamp);
    assert.equal(entryOf(b.brainDir, id).superseded_by, next.id);
  });
});

describe('the edit stamp with Git sync', () => {
  const gitSync = require('../src/git-sync');
  const hasGit = gitSync.checkGitAvailable();

  it('an edit made outside brain is dated before a push, and the later of two edits is kept by the pull that merges them', { skip: !hasGit }, async () => {
    const remote = tmp('git-remote');
    execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'pipe' });
    const a = device('git-a');
    const b = device('git-b');
    const m = memorize(a.home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    for (const d of [a, b]) {
      gitSync.initSyncRepo(d.brainDir);
      gitSync.configureRemote(d.brainDir, remote);
      gitSync.writeSyncConfig(d.brainDir, { remote, encrypt: false });
    }
    gitSync.push(a.brainDir);
    assert.equal(gitSync.pull(b.brainDir).pulled, true);
    gitSync.push(b.brainDir);

    handEdit(a.brainDir, m.id, 'MONDAY edit, on A');
    await new Promise((r) => setTimeout(r, 15));
    const tuesday = handEdit(b.brainDir, m.id, 'TUESDAY edit, on B');
    await new Promise((r) => setTimeout(r, 15));
    cli(a.home, 'reinforce', [m.id]);

    assert.equal(gitSync.push(b.brainDir).pushed, true);
    const pulled = gitSync.pull(a.brainDir);
    assert.equal(pulled.report.conflicts, 1);
    assert.equal(bodyIn(a.brainDir, m.id), 'TUESDAY edit, on B');
    assert.equal(entryOf(a.brainDir, m.id).updated, tuesday);
    assert.match(fs.readFileSync(path.join(pulled.conflicts_dir, 'professional', 'deploy.md'), 'utf-8'), /MONDAY edit, on A/);
  });
});
