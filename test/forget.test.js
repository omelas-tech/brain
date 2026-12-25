const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

// Smoke tests for the `bin/forget.js` CLI (archive primitive). Seeds a temp
// brain via the memorize CLI, then asserts forget archives a memory and clears
// it from BOTH index.json and search-index.json — the latter being the
// regression guard for the readSearchIndex/writeSearchIndex import fix.

const FORGET = path.join(__dirname, '..', 'bin', 'forget.js');
const MEMORIZE = path.join(__dirname, '..', 'bin', 'memorize.js');

let tmpDir;
let brainDir;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-forget-'));
  brainDir = path.join(tmpDir, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
}
function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function initBrain() {
  fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({
    version: '2.0',
    memory_count: 0,
    memories: {},
    last_updated: new Date().toISOString(),
  }, null, 2));
}

/** Drive bin/memorize.js to seed memories. Returns the parsed JSON result. */
function seed(memories) {
  const stdout = execFileSync('node', [MEMORIZE], {
    input: JSON.stringify({ memories }),
    env: { ...process.env, BRAIN_DIR: brainDir },
    encoding: 'utf-8',
  });
  return JSON.parse(stdout);
}

/**
 * Drive bin/forget.js as a subprocess. Returns { status, stdout, stderr, json }.
 * Never throws — a non-zero exit is captured so error cases can be asserted.
 */
function forget(args) {
  try {
    const stdout = execFileSync('node', [FORGET, ...args], {
      env: { ...process.env, BRAIN_DIR: brainDir },
      encoding: 'utf-8',
    });
    return { status: 0, stdout, stderr: '', json: JSON.parse(stdout) };
  } catch (err) {
    let json = null;
    try { json = JSON.parse((err.stderr || '').trim()); } catch { /* not JSON */ }
    return { status: err.status ?? 1, stdout: err.stdout || '', stderr: err.stderr || '', json };
  }
}

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(brainDir, rel), 'utf-8'));

const baseMem = (over = {}) => ({
  title: 'A learning',
  type: 'learning',
  cognitive_type: 'semantic',
  path: 'professional/notes/learn.md',
  content: 'Something worth remembering about databases and pooling.',
  tags: ['database'],
  salience: 0.5,
  ...over,
});

describe('forget CLI: archive + cleanup', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('archives a memory and removes it from index.json AND search-index.json', () => {
    initBrain();
    const id = seed([baseMem()]).stored[0].id;

    // Precondition: present in both the live index and the search index.
    assert.ok(readJson('index.json').memories[id], 'seeded into index.json');
    assert.ok(readJson('search-index.json').documents[id], 'seeded into search-index.json');

    const r = forget([id]);
    assert.equal(r.status, 0);
    assert.equal(r.json.archived, true);
    assert.equal(r.json.id, id);

    // Removed from the live index.
    assert.equal(readJson('index.json').memories[id], undefined, 'gone from index.json');

    // Removed from the search index — the regression this fix targets.
    assert.equal(readJson('search-index.json').documents[id], undefined, 'gone from search-index.json');

    // Recorded in the archive index and the file moved under _archived/.
    assert.ok(readJson('_archived/index.json').memories[id], 'recorded in archive index');
    assert.ok(
      fs.existsSync(path.join(brainDir, '_archived', 'professional/notes/learn.md')),
      'memory file moved into _archived/'
    );
  });

  it('refuses to archive a high-salience memory without --force, then archives with it', () => {
    initBrain();
    // Salience >= 0.7 is prune-exempt, so only a user-origin memory may claim
    // it — an agent-inferred one is capped below the threshold on write.
    const id = seed([baseMem({ origin: 'user', salience: 0.9 })]).stored[0].id;

    const blocked = forget([id]);
    assert.equal(blocked.status, 1);
    assert.equal(blocked.json.protected, true);
    // Still live in both indexes — nothing was touched.
    assert.ok(readJson('index.json').memories[id], 'still in index.json');
    assert.ok(readJson('search-index.json').documents[id], 'still in search-index.json');

    const forced = forget([id, '--force']);
    assert.equal(forced.status, 0);
    assert.equal(forced.json.archived, true);
    assert.equal(readJson('index.json').memories[id], undefined);
    assert.equal(readJson('search-index.json').documents[id], undefined);
  });

  it('is reachable as `brain forget`, and clears the review queue under either list name', () => {
    initBrain();
    const id = seed([baseMem()]).stored[0].id;
    for (const field of ['queue', 'items']) {
      fs.writeFileSync(path.join(brainDir, 'review-queue.json'), JSON.stringify({ version: 1, [field]: [{ memory_id: id }, { memory_id: 'mem_other' }] }));
      if (field === 'queue') {
        const out = execFileSync('node', [path.join(__dirname, '..', 'bin', 'brain.js'), 'forget', id], {
          env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf-8',
        });
        assert.equal(JSON.parse(out).archived, true);
      } else {
        const { removeFromReviewQueue } = require('../src/index-manager');
        const q = JSON.parse(fs.readFileSync(path.join(brainDir, 'review-queue.json'), 'utf8'));
        fs.writeFileSync(path.join(brainDir, 'review-queue.json'), JSON.stringify(removeFromReviewQueue(q, id)));
      }
      const left = JSON.parse(fs.readFileSync(path.join(brainDir, 'review-queue.json'), 'utf8'))[field];
      assert.deepEqual(left.map((q) => q.memory_id), ['mem_other'], field);
    }
  });

  it('exits non-zero for an unknown memory id', () => {
    initBrain();
    const r = forget(['mem_does_not_exist']);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /not found/i);
  });

  it('exits non-zero when no id is provided', () => {
    initBrain();
    const r = forget([]);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /Usage/);
  });
});

describe('forget CLI: two memories archived from the same path', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('keeps both archived files', () => {
    initBrain();
    const first = seed([baseMem({ title: 'First ocelot note', content: 'first ocelot body', path: 'professional/o/note.md' })]).stored[0].id;
    assert.equal(forget([first, '--force']).status, 0);
    const second = seed([baseMem({ title: 'Second ocelot note', content: 'second ocelot body', path: 'professional/o/note.md' })]).stored[0].id;
    assert.equal(forget([second, '--force']).status, 0);

    const arch = readJson('_archived/index.json').memories;
    assert.notEqual(arch[first].archived_path, arch[second].archived_path);
    assert.match(fs.readFileSync(path.join(brainDir, arch[first].archived_path), 'utf-8'), /first ocelot body/);
    assert.match(fs.readFileSync(path.join(brainDir, arch[second].archived_path), 'utf-8'), /second ocelot body/);
  });
});

describe('forget CLI: repeated call', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('reports an already-archived memory as archived, not as missing', () => {
    initBrain();
    const id = seed([baseMem()]).stored[0].id;
    assert.equal(forget([id]).status, 0);

    const again = forget([id]);
    assert.equal(again.status, 0);
    assert.equal(again.json.archived, true);
    assert.equal(again.json.already_archived, true);
    assert.equal(again.json.title, 'A learning');
  });

  it('still fails for an id that never existed', () => {
    initBrain();
    const r = forget(['mem_20260101_000000']);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /Memory not found/);
  });
});

describe('forget CLI: several ids and unknown flags', () => {
  beforeEach(setup);
  afterEach(teardown);

  const lines = (text) => text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const two = () => {
    initBrain();
    return seed([
      baseMem({ title: 'Lynx one', path: 'professional/x/one.md' }),
      baseMem({ title: 'Lynx two', path: 'professional/x/two.md' }),
    ]).stored.map((m) => m.id);
  };

  it('archives every id it is given, one result line each', () => {
    const [a, b] = two();
    const r = spawnSync('node', [FORGET, a, b], { env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf-8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(lines(r.stdout).map((o) => [o.id, o.archived]), [[a, true], [b, true]]);
    assert.deepEqual(Object.keys(readJson('index.json').memories), []);
  });

  it('archives the ids it can and exits non-zero when one is unknown', () => {
    const [a] = two();
    const r = spawnSync('node', [FORGET, 'mem_does_not_exist', a], { env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf-8' });
    assert.equal(r.status, 1);
    assert.deepEqual(lines(r.stdout).map((o) => o.id), [a]);
    assert.match(lines(r.stderr)[0].error, /not found/i);
  });

  it('refuses --deep and any other unknown flag, and archives nothing', () => {
    const [a] = two();
    const deep = forget([a, '--deep']);
    assert.equal(deep.status, 1);
    assert.match(deep.json.error, /\/brain:forget --deep/);
    const other = forget([a, '--forse']);
    assert.equal(other.status, 1);
    assert.match(other.json.error, /Unknown option --forse/);
    assert.equal(Object.keys(readJson('index.json').memories).length, 2);
    assert.ok(!fs.existsSync(path.join(brainDir, '_archived', 'professional', 'x', 'one.md')));
  });
});

describe('forget CLI: a damaged file stops it before anything is changed', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('leaves the memory in place when associations.json cannot be read', () => {
    initBrain();
    const id = seed([baseMem()]).stored[0].id;
    fs.writeFileSync(path.join(brainDir, 'associations.json'), '{broken');
    const r = forget([id]);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /associations\.json/);
    assert.match(r.json.error, /Nothing was changed/);
    assert.ok(readJson('index.json').memories[id], 'still in the index');
    assert.ok(fs.existsSync(path.join(brainDir, 'professional/notes/learn.md')), 'file not moved');
    assert.ok(!fs.existsSync(path.join(brainDir, '_archived', 'index.json')), 'no archive record');
  });

  it('answers a damaged index.json with an error, not a stack trace', () => {
    initBrain();
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{"version": "2.0", "memor');
    const r = forget(['mem_x']);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /Corrupt index\.json/);
  });
});

describe('forget CLI: a pinned memory', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('is taken out of pinned.json', () => {
    initBrain();
    const [a, b] = seed([baseMem(), baseMem({ title: 'Other', path: 'professional/notes/other.md' })]).stored.map((m) => m.id);
    const PIN = path.join(__dirname, '..', 'bin', 'pin.js');
    for (const id of [a, b]) execFileSync('node', [PIN, id], { env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf-8' });
    assert.deepEqual(readJson('pinned.json').pins.map((p) => p.id).sort(), [a, b].sort());
    assert.equal(forget([a]).status, 0);
    assert.deepEqual(readJson('pinned.json').pins.map((p) => p.id), [b]);
  });
});
