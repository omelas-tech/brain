/**
 * The edit stamp: `updated`, the time a memory's text was last written through
 * brain. When a memory was rewritten on two devices and both carry the stamp,
 * the later edit wins the text, whichever device recalled the memory last.
 * When either side has no stamp (an older version wrote it, or dropped it), the
 * rule from before the stamp applies, unchanged.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const merge = require('../src/cloud-merge');
const cloud = require('../src/cloud-sync');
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

/** Set one memory's state on one side. `updated: undefined` leaves the side without a stamp. */
function put(dir, id, { body, accessed = T0, updated }) {
  const rel = `professional/${id}.md`;
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), fileText(id, body, { accessed, updated }));
  const index = indexOf(dir);
  index.memories[id] = { title: id, path: rel, type: 'learning', created: T0, last_accessed: accessed, access_count: 0, strength: 0.7, tags: [], ...(updated ? { updated } : {}) };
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

  it('replacing a memory stamps the one that was replaced, in the index and in its file', async () => {
    const { home, brainDir } = device('supersede');
    const old = memorize(home, { title: 'Deploys go to Fly', content: 'We deploy to Fly.', path: 'professional/fly.md' });
    const next = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/render.md' });
    const before = entryOf(brainDir, old.id).updated;
    await new Promise((r) => setTimeout(r, 5));
    cli(home, 'supersede', [old.id, '--by', next.id]);
    const after = entryOf(brainDir, old.id);
    assert.equal(after.superseded_by, next.id);
    assert.ok(isTime(after.updated) && after.updated > before, `${after.updated} is later than ${before}`);
    assert.equal(stampInFile(brainDir, old.id), after.updated);
  });

  it('a memory that replaces another when it is stored stamps the replaced one too', async () => {
    const { home, brainDir } = device('supersede-at-write');
    const old = memorize(home, { title: 'Deploys go to Fly', content: 'We deploy to Fly.', path: 'professional/fly.md' });
    const before = entryOf(brainDir, old.id).updated;
    await new Promise((r) => setTimeout(r, 5));
    const next = memorize(home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/render.md', supersedes: [old.id] });
    const after = entryOf(brainDir, old.id);
    assert.equal(after.superseded_by, next.id);
    assert.ok(after.updated > before);
    assert.equal(stampInFile(brainDir, old.id), after.updated);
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
// End to end: two devices and a store
// ---------------------------------------------------------------------------

describe('the edit stamp across two devices', () => {
  let ref;
  before(async () => { ref = await startReferenceStore(); });
  after(async () => { await ref.close(); });

  /**
   * A rewrite of a memory's text that carries the stamp. No brain command
   * rewrites an existing memory's text today, so the test writes what such a
   * write leaves behind: the new text, and the time, in the file and the index.
   */
  function rewrite(brainDir, id, body) {
    const at = new Date().toISOString();
    const index = indexOf(brainDir);
    const e = index.memories[id];
    const file = path.join(brainDir, e.path);
    const text = fs.readFileSync(file, 'utf-8');
    const head = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)[0].replace(/^updated:.*$/m, `updated: "${at}"`);
    fs.writeFileSync(file, `${head}\n${body}\n`);
    e.updated = at;
    writeJSON(path.join(brainDir, 'index.json'), index);
    return at;
  }

  it('the stamp reaches the other device, stays through a sync with nothing to do, and the later edit wins after a recall on the other device', async () => {
    const a = device('a');
    const b = device('b');
    await cloud.loginWithToken(a.brainDir, ref.url, ref.token);
    await cloud.loginWithToken(b.brainDir, ref.url, ref.token);

    const m = memorize(a.home, { title: 'Deploys go to Render', content: 'We deploy to Render.', path: 'professional/deploy.md' });
    const written = entryOf(a.brainDir, m.id).updated;
    await cloud.sync(a.brainDir);
    await cloud.sync(b.brainDir);
    assert.equal(entryOf(b.brainDir, m.id).updated, written, 'the other device has the stamp');
    assert.equal(stampInFile(b.brainDir, m.id), written);

    // Nothing changed anywhere: both say so, and the stamp is where it was.
    assert.equal((await cloud.sync(a.brainDir)).status, 'in_sync');
    assert.equal((await cloud.sync(b.brainDir)).status, 'in_sync');
    assert.equal(entryOf(a.brainDir, m.id).updated, written);
    assert.equal(entryOf(b.brainDir, m.id).updated, written);

    // A rewrites first, B rewrites later, then A recalls the memory: A is the
    // device that touched it last.
    const first = rewrite(a.brainDir, m.id, 'EARLIER edit, on A');
    await new Promise((r) => setTimeout(r, 10));
    const later = rewrite(b.brainDir, m.id, 'LATER edit, on B');
    await new Promise((r) => setTimeout(r, 10));
    cli(a.home, 'reinforce', [m.id]);
    assert.equal(entryOf(a.brainDir, m.id).updated, first, 'the recall did not move the stamp');
    assert.ok(entryOf(a.brainDir, m.id).last_accessed > later, 'A touched the memory after B rewrote it');

    await cloud.sync(a.brainDir);
    const onB = await cloud.sync(b.brainDir);
    await cloud.sync(a.brainDir);

    assert.equal(onB.report.conflicts, 1);
    assert.equal(bodyIn(a.brainDir, m.id), 'LATER edit, on B');
    assert.equal(bodyIn(b.brainDir, m.id), 'LATER edit, on B');
    assert.equal(entryOf(a.brainDir, m.id).updated, later);
    assert.equal(entryOf(b.brainDir, m.id).updated, later);
    // The earlier text was set aside on the device that merged.
    assert.match(fs.readFileSync(path.join(onB.conflicts_dir, 'professional', 'deploy.md'), 'utf-8'), /EARLIER edit, on A/);
    assert.equal((await cloud.sync(b.brainDir)).status, 'in_sync');
  });
});
