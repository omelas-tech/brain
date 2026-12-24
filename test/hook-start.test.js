/**
 * Every hook answers when it is started through a linked folder: a plugin folder is
 * often a link, for example when someone keeps their settings in another place.
 */

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brain-hook-start-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const FOLDERS = ['hooks', 'integrations/copilot/plugin/hooks', 'integrations/cursor/hooks'];
const scripts = FOLDERS.flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.mjs') && f !== 'lib.mjs').map((f) => `${dir}/${f}`));

let run = 0;
function start(script) {
  const env = { ...process.env, HOME: home, BRAIN_DIR: path.join(home, 'none'), PATH: path.join(home, 'nothing') };
  const r = spawnSync(process.execPath, [script], { input: JSON.stringify({ session_id: `start-${process.pid}-${++run}`, cwd: home }), env, encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

describe('hooks started through a link', { skip: process.platform === 'win32' }, () => {
  before(() => {
    fs.symlinkSync(ROOT, path.join(home, 'linked folder'));
    fs.symlinkSync(path.join(ROOT, 'hooks', 'session-start.mjs'), path.join(home, 'one-file.mjs'));
  });

  it('all of them are covered', () => assert.ok(scripts.length >= 8, scripts.join(', ')));

  for (const script of scripts) {
    it(`${script} answers the same as when started directly`, () => {
      const direct = start(path.join(ROOT, script));
      assert.doesNotThrow(() => JSON.parse(direct), 'it answers with JSON');
      assert.equal(start(path.join(home, 'linked folder', script)), direct);
    });
  }

  it('a link to the file itself works too', () => assert.equal(start(path.join(home, 'one-file.mjs')), '{}'));

  it('a file that is only imported does not start', () => {
    const other = path.join(home, 'other.mjs');
    fs.writeFileSync(other, scripts.map((s) => `await import(${JSON.stringify(pathToFileURL(path.join(ROOT, s)).href)});`).join('\n'));
    assert.equal(start(other), '');
  });
});
