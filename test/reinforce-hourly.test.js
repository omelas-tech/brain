const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const { reinforceMemories } = require('../src/reinforce');

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2031-03-01T10:00:00.000Z');
const at = (ms) => new Date(T0 + ms);

let tmpDir;
let brainDir;
let savedDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-hourly-'));
  brainDir = path.join(tmpDir, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
  fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({ version: 1, memories: {} }));
  fs.writeFileSync(path.join(brainDir, 'associations.json'), JSON.stringify({ version: 1, edges: {} }));
  savedDir = process.env.BRAIN_DIR;
  process.env.BRAIN_DIR = brainDir;
});
afterEach(() => {
  if (savedDir === undefined) delete process.env.BRAIN_DIR; else process.env.BRAIN_DIR = savedDir;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function cli(script, args, input) {
  const r = spawnSync('node', [path.join(REPO, 'bin', script), ...args], {
    env: { ...process.env, BRAIN_DIR: brainDir }, input, encoding: 'utf-8',
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function seed(names) {
  const r = cli('memorize.js', [], JSON.stringify({
    memories: names.map((n) => ({
      title: `Hourly ${n}`, type: 'learning', path: `personal/learning/hourly-${n}.md`,
      content: `A memory to reinforce, ${n}.`, tags: ['hourly'], origin: 'user',
    })),
  }));
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).stored.map((s) => s.id);
}

const index = () => JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
const entry = (id) => index().memories[id];
const file = (id) => fs.readFileSync(path.join(brainDir, entry(id).path), 'utf-8');
const edge = (a, b) => (JSON.parse(fs.readFileSync(path.join(brainDir, 'associations.json'), 'utf-8')).edges[a] || {})[b];
const kept = (e) => [e.strength, e.decay_rate, e.access_count, e.last_accessed, e.recall_history];

describe('reinforce: a memory is strengthened at most once per hour', () => {
  it('a second reinforce within the hour changes nothing and is reported as skipped', () => {
    const [id] = seed(['a']);
    const first = reinforceMemories([id], { now: at(0), brainDir });
    assert.deepEqual(first.reinforced.map((r) => r.id), [id]);
    assert.deepEqual(first.skipped_recent, []);
    const before = kept(entry(id));
    const text = file(id);

    for (const ms of [1000, 30 * 60 * 1000, HOUR - 1]) {
      const again = reinforceMemories([id], { now: at(ms), brainDir });
      assert.deepEqual(again.reinforced, []);
      assert.deepEqual(again.skipped_recent, [id]);
      assert.equal(again.edges_reinforced, 0);
      assert.deepEqual(kept(entry(id)), before);
      assert.equal(file(id), text, 'the file is as it was');
    }
  });

  it('strengthens again once an hour has passed', () => {
    const [id] = seed(['a']);
    reinforceMemories([id], { now: at(0), brainDir });
    const after = reinforceMemories([id], { now: at(HOUR), brainDir });
    assert.deepEqual(after.reinforced.map((r) => r.id), [id]);
    assert.deepEqual(after.skipped_recent, []);
    assert.equal(entry(id).access_count, 2);
    assert.equal(entry(id).recall_history.length, 2);
  });

  it('twelve calls in a row no longer take a memory to full strength', () => {
    const [id] = seed(['a']);
    reinforceMemories([id], { now: at(0), brainDir });
    const once = entry(id).strength;
    assert.ok(once < 1, String(once));
    for (let i = 1; i < 12; i++) reinforceMemories([id], { now: at(i * 1000), brainDir });
    assert.equal(entry(id).access_count, 1);
    assert.equal(entry(id).strength, once);
  });

  it('a new memory is strengthened by its first recall, however soon after it was stored', () => {
    const [id] = seed(['a']);
    const r = reinforceMemories([id], { now: new Date(), brainDir });
    assert.deepEqual(r.reinforced.map((x) => x.id), [id]);
  });

  it('in a mixed call only the memories not strengthened in the last hour change, and only their links', () => {
    const [a, b, c] = seed(['a', 'b', 'c']);
    reinforceMemories([a], { now: at(0), brainDir });
    const before = kept(entry(a));
    const r = reinforceMemories([a, b, c], { now: at(60000), brainDir });
    assert.deepEqual(r.reinforced.map((x) => x.id).sort(), [b, c].sort());
    assert.deepEqual(r.skipped_recent, [a]);
    assert.deepEqual(kept(entry(a)), before);
    assert.equal(r.edges_reinforced, 1);
    assert.ok(edge(b, c));
    assert.equal(edge(a, b), undefined);
    // The same pair again within the hour: the link is not strengthened again.
    const link = JSON.stringify(edge(b, c));
    const again = reinforceMemories([b, c], { now: at(120000), brainDir });
    assert.equal(again.edges_reinforced, 0);
    assert.equal(JSON.stringify(edge(b, c)), link);
  });

  it('a memory from an older version without recall history is judged by its last access', () => {
    const [id] = seed(['a']);
    const idx = index();
    Object.assign(idx.memories[id], { access_count: 3, last_accessed: at(0).toISOString() });
    delete idx.memories[id].recall_history;
    fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify(idx));
    assert.deepEqual(reinforceMemories([id], { now: at(60000), brainDir }).skipped_recent, [id]);
    assert.deepEqual(reinforceMemories([id], { now: at(HOUR + 1), brainDir }).reinforced.map((x) => x.id), [id]);
  });

  it('a last strengthening dated in the future (another device, clock ahead) does not lock the memory', () => {
    const [id] = seed(['a']);
    reinforceMemories([id], { now: at(5 * HOUR), brainDir });
    assert.deepEqual(reinforceMemories([id], { now: at(0), brainDir }).reinforced.map((x) => x.id), [id]);
  });

  it('brain reinforce exits 0 and lists the skipped id next to the fields it always had', () => {
    const [id] = seed(['a']);
    const one = cli('reinforce.js', [id]);
    assert.equal(one.status, 0, one.stderr);
    assert.deepEqual(JSON.parse(one.stdout).skipped_recent, []);
    const two = cli('reinforce.js', [id]);
    assert.equal(two.status, 0, two.stderr);
    assert.deepEqual(JSON.parse(two.stdout), { reinforced: [], edges_reinforced: 0, skipped_recent: [id] });
    assert.equal(entry(id).access_count, 1);
    // An unknown id is neither strengthened nor "skipped".
    assert.deepEqual(JSON.parse(cli('reinforce.js', ['mem_nope']).stdout), { reinforced: [], edges_reinforced: 0, skipped_recent: [] });
  });
});
