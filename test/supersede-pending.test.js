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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-supersede-cli-'));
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

describe('brain supersede: a successor that waits for review', () => {
  it('replaces nothing until it is approved', () => {
    const trusted = memorize('Ibis key rotation is monthly');
    const pending = memorize('Ibis key rotation is yearly', { origin: 'external' });
    assert.equal(entry(pending).quarantined, true);

    const r = supersede(trusted, '--by', pending);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /pending verification/);
    assert.equal(entry(trusted).superseded_by, undefined);
    assert.equal(entry(trusted).valid_until, undefined);

    assert.equal(run('verify.js', ['approve', pending]).status, 0);
    const after = supersede(trusted, '--by', pending);
    assert.equal(after.status, 0, after.stderr);
    assert.equal(entry(trusted).superseded_by, pending);
  });

  it('replaces nothing while the successor is a hidden sensitive memory', () => {
    const trusted = memorize('Clinic visits are monthly');
    const sensitive = memorize('Clinic visits are yearly', { sensitivity: 'sensitive' });
    const r = supersede(trusted, '--by', sensitive);
    assert.equal(r.status, 1);
    assert.equal(entry(trusted).superseded_by, undefined);
  });
});
