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
      { title: 'Deploy to Fly', path: 'p/a.md', content: 'We deploy to Fly.io.', tags: ['deploy', 'hosting'], encoding_context: ctx },
      { title: 'Deploy to Fly (again)', path: 'p/b.md', content: 'We deploy to Fly.io.', tags: ['misc'], encoding_context: ctx },
    ]);
    const idx = readIndex(tmp);
    idx.memories[a.id].created = '2026-06-01T00:00:00.000Z';
    // the second one was a replayed copy written earlier
    idx.memories[b.id].created = '2026-05-01T00:00:00.000Z';
    writeIndex(idx, tmp);
    const [c] = memorize([{ title: 'Deploy to Render', path: 'p/c.md', content: 'We moved to Render.', tags: ['deploy', 'hosting'], encoding_context: ctx }]);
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
    assert.ok(r.faded.items.some((f) => f.id === d.id));
    assert.ok(!r.faded.items.some((f) => f.id === c.id));
    // `created` is signed: the two memories whose dates this test rewrote in
    // index.json no longer verify, which is exactly what review should report.
    assert.equal(r.signatures.counts.valid, 2);
    assert.deepEqual(r.signatures.invalid.map((x) => x.id).sort(), [a.id, b.id].sort());
    assert.equal(fs.readFileSync(path.join(getBrainDir(tmp), 'index.json'), 'utf-8'), before, 'read-only');
  });

  it('CLI prints the same report', () => {
    const out = JSON.parse(execFileSync('node', [path.join(BIN, 'review.js')], { env: env(), encoding: 'utf-8' }));
    assert.equal(out.memory_count, 0);
    assert.equal(out.duplicates.total, 0);
  });
});
