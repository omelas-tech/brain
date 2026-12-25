// `brain audit` reports a memory file that changed outside brain. Pinning a
// memory and recalling it are brain's own writes, and must not be reported.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BIN = path.join(__dirname, '..', 'bin');
let home, brainDir;

function cli(script, args, input) {
  const r = spawnSync(process.execPath, [path.join(BIN, 'brain.js'), script, ...args], {
    encoding: 'utf8', input, env: { ...process.env, HOME: home, BRAIN_DIR: brainDir },
  });
  return r;
}
const drift = () => {
  const out = JSON.parse(cli('audit', ['--window', '7d']).stdout);
  return (out.findings || []).filter((f) => f.kind === 'content_drift').map((f) => f.id);
};

describe("audit: brain's own pin and recall are not drift", () => {
  let id;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-own-writes-'));
    brainDir = path.join(home, '.brain');
    assert.equal(cli('init', []).status, 0);
    const r = cli('memorize', [], JSON.stringify({ memories: [{ title: 'Deploys go out on Tuesday', content: 'The team deploys on Tuesday mornings.', type: 'preference', origin: 'user', path: 'professional/deploys.md' }] }));
    assert.equal(r.status, 0, r.stderr);
    id = Object.keys(JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8')).memories)[0];
    assert.deepEqual(drift(), []);
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('pin, unpin and reinforce leave no drift', () => {
    assert.equal(cli('pin', [id]).status, 0);
    assert.deepEqual(drift(), [], 'after pin');
    assert.equal(cli('unpin', [id]).status, 0);
    assert.deepEqual(drift(), [], 'after unpin');
    assert.equal(cli('reinforce', [id]).status, 0);
    assert.deepEqual(drift(), [], 'after reinforce');
  });

  it('an edit made by another program is still reported after them', () => {
    const file = path.join(brainDir, 'professional', 'deploys.md');
    fs.appendFileSync(file, 'added by another program\n');
    cli('pin', [id]);
    cli('reinforce', [id]);
    assert.deepEqual(drift(), [id]);
  });
});
