/** Asking for help must never run the command. */

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BIN = path.join(__dirname, '..', 'bin');
const COMMANDS = ['init', 'install', 'update', 'uninstall', '--claude', 'recall', 'read-memory', 'reinforce', 'supersede', 'memorize', 'cloud',
  'cloud sync', 'cloud push --force', 'cloud pull --overwrite', 'cloud logout', 'cloud login', 'cloud auto on', 'session-start', 'pin', 'unpin',
  'forget', 'skill add', 'import', 'audit --apply', 'verify approve', 'restore --to x', 'episodes ingest', 'keys sign-existing', 'port export', 'review',
  'uninstall --delete-data', 'sleep begin', 'sleep undo --yes', 'remind x', 'remind done'];

it('--help and -h print help, succeed and change nothing, for every command', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-help-'));
  const dir = path.join(home, '.brain');
  fs.mkdirSync(path.join(dir, '.cloud'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memories":{}}');
  fs.writeFileSync(path.join(dir, '.cloud', 'config.json'), '{"api_url":"http://127.0.0.1:1","token":"t","brain_id":"b"}');
  const snapshot = () => fs.readdirSync(home, { recursive: true }).map(String).sort()
    .map((f) => { const p = path.join(home, f); return fs.statSync(p).isFile() ? `${f}:${fs.readFileSync(p, 'utf8')}` : f; });
  const before = snapshot();
  const run = (file, args) => spawnSync(process.execPath, [path.join(BIN, file), ...args], { cwd: home, encoding: 'utf8', input: '', timeout: 30000, env: { ...process.env, HOME: home, USERPROFILE: home, BRAIN_DIR: dir } });
  try {
    for (const command of COMMANDS) for (const flag of ['--help', '-h']) {
      const r = run('brain.js', [...command.split(' '), flag]);
      assert.equal(r.status, 0, `${command} ${flag}: ${r.stderr}`);
      assert.match(r.stdout, command.startsWith('cloud') ? /Brain Cloud sync CLI/ : /Usage: brain <command>/, `${command} ${flag}`);
    }
    assert.match(run('cloud-sync.js', ['logout', '--help']).stdout, /Brain Cloud sync CLI/);
    assert.deepEqual(snapshot(), before);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
