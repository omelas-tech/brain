const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { writeIndex, readIndex } = require('../src/index-manager');

const BIN = (name) => path.join(__dirname, '..', 'bin', name);

let tmpDir;
let brainDir;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-supersede-win-'));
  brainDir = path.join(tmpDir, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
  writeIndex({ version: '2.0', memory_count: 0, memories: {} }, tmpDir);
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const env = () => ({ ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, BRAIN_DIR: brainDir });

function run(bin, args, input) {
  const r = spawnSync('node', [BIN(bin), ...args], { env: env(), encoding: 'utf-8', input });
  let json = null;
  try { json = JSON.parse(r.stdout || r.stderr); } catch (_) { /* not JSON */ }
  return { status: r.status, json, stdout: r.stdout, stderr: r.stderr };
}

let n = 0;
function memorize(title, over = {}) {
  n += 1;
  const r = run('memorize.js', [], JSON.stringify({ memories: [{
    type: 'decision', cognitive_type: 'semantic', origin: 'user',
    title, content: `${title}.`, path: `professional/notes/m${n}.md`,
    tags: ['rotation'], salience: 0.5, confidence: 0.9, ...over,
  }] }));
  assert.equal(r.status, 0, r.stderr);
  return r.json.stored[0].id;
}
const entry = (id) => readIndex(tmpDir).memories[id];
const supersede = (...args) => run('supersede.js', args);

describe('brain supersede: windows and chains', () => {
  it('refuses a replacement that would close a circle of three', () => {
    const a = memorize('Fact A');
    const b = memorize('Fact B');
    const c = memorize('Fact C');
    assert.equal(supersede(a, '--by', b).status, 0);
    assert.equal(supersede(b, '--by', c).status, 0);
    const r = supersede(c, '--by', a);
    assert.deepEqual(r.json.superseded, []);
    assert.equal(r.json.skipped[0].reason, 'would form a cycle');
    assert.equal(entry(c).superseded_by, undefined);
  });

  it('fails when --valid-until or --by has no value', () => {
    const a = memorize('Fact A');
    const b = memorize('Fact B');
    assert.equal(supersede(a, '--by', b, '--valid-until').status, 1);
    assert.equal(supersede(a, '--by', b, '--valid-until', '--dry-run').status, 1);
    assert.equal(supersede(a, '--valid-until', '2026-08-15', '--by').status, 1);
    assert.equal(entry(a).superseded_by, undefined);
  });

  it('skips a target whose window would end before it starts', () => {
    const a = memorize('Fact A', { valid_from: '2026-10-01' });
    const b = memorize('Fact B');
    const r = supersede(a, '--by', b, '--valid-until', '2026-02-01');
    assert.deepEqual(r.json.superseded, []);
    assert.match(r.json.skipped[0].reason, /valid_from/);
    assert.equal(entry(a).superseded_by, undefined);
    assert.equal(entry(a).valid_until, undefined);
  });

  it('a given --valid-until replaces an automatic end date', () => {
    const a = memorize('Fact A');
    const b = memorize('Fact B');
    assert.equal(supersede(a, '--by', b).status, 0);
    assert.equal(entry(a).valid_until_auto, true);
    const r = supersede(a, '--by', b, '--valid-until', '2026-08-15');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(entry(a).valid_until, '2026-08-15T00:00:00.000Z');
    assert.equal(r.json.superseded[0].valid_until, '2026-08-15T00:00:00.000Z');
    assert.equal(r.json.superseded[0].valid_until_kept, undefined);
  });

  it('says so when the target keeps the end date its author gave it', () => {
    const a = memorize('Fact A', { valid_until: '2026-03-01' });
    const b = memorize('Fact B');
    const r = supersede(a, '--by', b, '--valid-until', '2026-08-15');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.superseded[0].valid_until_kept, true);
    assert.equal(Date.parse(entry(a).valid_until), Date.parse('2026-03-01'));
  });
});
