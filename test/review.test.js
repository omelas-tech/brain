const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { getBrainDir, writeIndex, readIndex } = require('../src/index-manager');
const { computeReview } = require('../src/review');

let tmp;
const BIN = path.join(__dirname, '..', 'bin');
function env() { const e = { ...process.env, HOME: tmp, USERPROFILE: tmp }; delete e.BRAIN_DIR; return e; }
function memorize(mems) {
  return JSON.parse(execFileSync('node', [path.join(BIN, 'memorize.js')], {
    input: JSON.stringify({ memories: mems.map((m) => ({ type: 'decision', cognitive_type: 'semantic', ...m })) }), env: env(), encoding: 'utf-8',
  })).stored;
}

const FLY = 'The shop API deploys to Fly.io from the main branch. Releases run through the deploy script, which builds the image and waits for the health check before it switches traffic.';
const RENDER = 'The shop API deploys to Render from the main branch. Releases run through the deploy script, which builds the image and waits for the health check before it switches traffic. Fly.io is no longer used.';

describe('brain review', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-review-'));
    fs.mkdirSync(path.join(tmp, '.brain'));
    writeIndex({ version: '2.0', memory_count: 0, memories: {}, last_updated: new Date().toISOString() }, tmp);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('proposes duplicates, supersessions and faded memories, and changes nothing', () => {
    const ctx = { project: 'shop', topics: [], task_type: '' };
    const [a, b] = memorize([
      { title: 'Deploy to Fly', path: 'p/a.md', content: FLY, tags: ['deploy', 'hosting'], encoding_context: ctx },
      { title: 'Deploy to Fly (again)', path: 'p/b.md', content: FLY, tags: ['misc'], encoding_context: ctx },
    ]);
    const idx = readIndex(tmp);
    idx.memories[a.id].created = '2026-06-01T00:00:00.000Z';
    // the second one was a replayed copy written earlier
    idx.memories[b.id].created = '2026-05-01T00:00:00.000Z';
    writeIndex(idx, tmp);
    const [c] = memorize([{ title: 'Deploy to Render', path: 'p/c.md', content: RENDER, tags: ['deploy', 'hosting'], encoding_context: ctx }]);
    const [d] = memorize([{ title: 'Old note', path: 'p/d.md', content: 'Something minor.', type: 'observation', tags: ['x'] }]);
    const idx2 = readIndex(tmp);
    idx2.memories[d.id].last_accessed = '2025-01-01T00:00:00.000Z';
    writeIndex(idx2, tmp);
    const before = fs.readFileSync(path.join(getBrainDir(tmp), 'index.json'), 'utf-8');

    const r = computeReview(getBrainDir(tmp), readIndex(tmp), {});
    assert.equal(r.duplicates.total, 1);
    assert.equal(r.duplicates.items[0].keep.id, b.id, 'the oldest copy is kept');
    assert.deepEqual(r.duplicates.items[0].apply, [`brain forget ${a.id}`]);
    const sup = r.supersession_candidates.items.find((s) => s.newer.id === c.id);
    assert.ok(sup, 'Render memory proposed as ending the Fly one');
    assert.equal(sup.older.id, a.id);
    assert.equal(sup.apply, `brain supersede ${a.id} --by ${c.id}`);
    assert.ok(sup.overlap >= 0.25, 'carries the share of words the two bodies have in common');
    assert.ok(r.faded.items.some((f) => f.id === d.id));
    assert.ok(!r.faded.items.some((f) => f.id === c.id));
    // `created` is signed: the two memories whose dates this test rewrote in
    // index.json no longer verify, which is exactly what review should report.
    assert.equal(r.signatures.counts.valid, 2);
    assert.deepEqual(r.signatures.invalid.map((x) => x.id).sort(), [a.id, b.id].sort());
    assert.equal(fs.readFileSync(path.join(getBrainDir(tmp), 'index.json'), 'utf-8'), before, 'read-only');
  });

  it('lists a rewrite and leaves out memories that only share tags', () => {
    const ctx = { project: 'shop', topics: [], task_type: '' };
    const [old] = memorize([{ title: 'Goal: move hosting', type: 'goal', path: 'p/g.md', content: FLY, tags: ['deploy', 'hosting'], encoding_context: ctx }]);
    const [related] = memorize([{ title: 'Postgres backups', path: 'p/pg.md', content: 'Backups of the shop database are taken nightly with pg_dump and kept for thirty days in object storage.', tags: ['deploy', 'hosting'], encoding_context: ctx }]);
    const idx = readIndex(tmp);
    idx.memories[old.id].created = '2026-05-01T00:00:00.000Z';
    idx.memories[related.id].created = '2026-05-02T00:00:00.000Z';
    writeIndex(idx, tmp);
    // a different type, a different project and one shared tag: still a rewrite
    const [next] = memorize([{ title: 'Hosting moved', path: 'p/n.md', content: RENDER, tags: ['hosting'], encoding_context: { ...ctx, project: 'shop-api' } }]);

    const items = computeReview(getBrainDir(tmp), readIndex(tmp), {}).supersession_candidates.items;
    assert.deepEqual(items.map((s) => [s.older.id, s.newer.id]), [[old.id, next.id]]);
    assert.equal(items[0].authority, 'other-type');
    assert.deepEqual(items[0].shared_tags, ['hosting']);
  });

  /** Rewrite a stored memory's body, as if it predated today's categories. */
  function setBody(id, text) {
    const brainDir = getBrainDir(tmp);
    const rel = readIndex(tmp).memories[id].path;
    const raw = fs.readFileSync(path.join(brainDir, rel), 'utf-8');
    const end = raw.indexOf('---', 3) + 3;
    fs.writeFileSync(path.join(brainDir, rel), `${raw.slice(0, end)}\n${text}\n`);
  }
  const verify = (...args) => JSON.parse(execFileSync('node', [path.join(BIN, 'verify.js'), ...args], { env: env(), encoding: 'utf-8' }));

  it('proposes old standard memories that now read as sensitive or blocked, blocked first', () => {
    const [u, g, s, plain] = memorize([
      { title: 'Work note', path: 'p/u.md', content: 'placeholder one' },
      { title: 'Family note', path: 'p/g.md', content: 'placeholder two' },
      { title: 'Payroll', path: 'p/s.md', content: 'placeholder three' },
      { title: 'Stack', path: 'p/n.md', content: 'We use a union type for API errors.' },
    ]);
    setBody(u.id, 'She is a union member and on the strike committee.');
    setBody(g.id, 'Genetic test results showed a higher risk of heart disease.');
    setBody(s.id, 'Client SSN is 123-45-6789.');
    const r = computeReview(getBrainDir(tmp), readIndex(tmp), {});
    const items = r.sensitivity_candidates.items;
    assert.equal(r.sensitivity_candidates.total, 3);
    assert.deepEqual(items[0], { id: s.id, title: 'Payroll', level: 'blocked', categories: ['government_id'], apply: `/brain:forget --deep ${s.id}` });
    const byId = Object.fromEntries(items.map((i) => [i.id, i]));
    assert.deepEqual(byId[u.id].categories, ['trade_union']);
    assert.equal(byId[u.id].apply, `brain verify requeue ${u.id} --sensitive`);
    assert.deepEqual(byId[g.id].categories, ['genetic']);
    assert.ok(!byId[plain.id], 'engineering notes are not proposed');
    assert.ok(!JSON.stringify(items).includes('123-45-6789'), 'the text is never quoted');
  });

  it('requeue --sensitive marks the memory, hides it, and keeps its title out of the trail', () => {
    const [u] = memorize([{ title: 'Union note', path: 'p/u.md', content: 'placeholder' }]);
    setBody(u.id, 'She is a union member and on the strike committee.');
    const out = verify('requeue', u.id, '--sensitive');
    assert.deepEqual(out.requeued, [u.id]);
    const entry = readIndex(tmp).memories[u.id];
    assert.equal(entry.sensitivity, 'sensitive');
    assert.equal(entry.quarantined, true);
    assert.ok(entry.quarantine_reasons.includes('sensitive_opt_out'));
    const file = fs.readFileSync(path.join(getBrainDir(tmp), 'p/u.md'), 'utf-8');
    assert.match(file, /^sensitivity: "sensitive"$/m);
    const last = fs.readFileSync(path.join(getBrainDir(tmp), 'audit.log'), 'utf-8').trim().split('\n').pop();
    const rec = JSON.parse(last);
    assert.equal(rec.event, 'verify_requeue');
    assert.equal(rec.marked_sensitive, true);
    assert.equal(rec.title, undefined);
    const r = computeReview(getBrainDir(tmp), readIndex(tmp), {});
    assert.equal(r.sensitivity_candidates.total, 0, 'no longer proposed');
  });

  it('requeue --sensitive refuses a pinned memory without touching it', () => {
    const [p] = memorize([{ title: 'Pinned', path: 'p/p.md', content: 'placeholder', pinned: true, origin: 'user' }]);
    let err = null;
    try { verify('requeue', p.id, '--sensitive'); } catch (e) { err = e; }
    assert.ok(err, 'exits non-zero');
    assert.match(String(err.stderr), /pinned/);
    assert.equal(readIndex(tmp).memories[p.id].sensitivity, undefined);
    assert.doesNotMatch(fs.readFileSync(path.join(getBrainDir(tmp), 'p/p.md'), 'utf-8'), /^sensitivity:/m);
  });

  it('CLI prints the same report', () => {
    const out = JSON.parse(execFileSync('node', [path.join(BIN, 'review.js')], { env: env(), encoding: 'utf-8' }));
    assert.equal(out.memory_count, 0);
    assert.equal(out.duplicates.total, 0);
  });

  it('answers a damaged index.json with an error, not a stack trace', () => {
    fs.writeFileSync(path.join(tmp, '.brain', 'index.json'), '{"version": "2.0", "memor');
    const r = require('child_process').spawnSync('node', [path.join(BIN, 'review.js')], { env: env(), encoding: 'utf-8' });
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stderr).error, /Corrupt index\.json/);
  });

  it('brain read-memory answers a damaged index.json with an error, not a stack trace', () => {
    fs.writeFileSync(path.join(tmp, '.brain', 'index.json'), '{"version": "2.0", "memor');
    const r = require('child_process').spawnSync('node', [path.join(BIN, 'brain.js'), 'read-memory', '--id', 'mem_x'], { env: env(), encoding: 'utf-8' });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.match(JSON.parse(r.stderr).error, /Corrupt index\.json/);
  });
});
