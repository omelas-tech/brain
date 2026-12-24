/** A signing key that cannot be used: a clear answer, nothing stored, and a way out. */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', 'bin', 'brain.js');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brain-key-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const MEMORY = JSON.stringify({ memories: [{ title: 'Note', type: 'learning', path: 'work/note.md', content: 'The body', origin: 'user' }] });

let made = 0;
function newBrain() {
  const dir = path.join(home, `b${++made}`);
  fs.mkdirSync(path.join(dir, '.local'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
  const run = (args, { input, ...more } = {}) => {
    const env = { ...process.env, HOME: home, BRAIN_DIR: dir, ...more };
    if (!more.BRAIN_SIGNING_KEY) delete env.BRAIN_SIGNING_KEY;
    const r = spawnSync(process.execPath, [CLI, ...args], { input, env, encoding: 'utf-8' });
    assert.doesNotMatch(r.stderr, /node:internal|\n\s+at /, 'no stack trace');
    return { ...r, json: JSON.parse(r.status === 0 ? r.stdout : r.stderr) };
  };
  return { dir, key: path.join(dir, '.local', 'signing-key.pem'), run };
}
const stored = (dir) => Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8')).memories).length;
const SECRET = 'MC4CAQAwBQYDK2VwBCIEIsecretsecretsecretsecretsecretsecretse';

describe('a signing key that cannot be used', () => {
  const DAMAGED = {
    empty: '', 'cut off': `-----BEGIN PRIVATE KEY-----\n${SECRET}`, 'another text': 'hello', 'bytes that are no text': Buffer.from([0, 255, 1, 2]),
    'a public key': crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }),
  };
  for (const [name, bytes] of Object.entries(DAMAGED)) {
    it(`${name}: says which file and what to do, and stores nothing`, () => {
      const b = newBrain();
      fs.writeFileSync(b.key, bytes);
      for (const [args, input] of [[['memorize'], MEMORY], [['keys', 'show']], [['keys', 'list']], [['keys', 'sign-existing']]]) {
        const r = b.run(args, { input });
        assert.equal(r.status, 1, args.join(' '));
        assert.ok(r.json.error.includes(`The signing key is damaged: ${b.key}. Nothing was stored.`), r.json.error);
        assert.match(r.json.error, /move it away.*brain keys sign-existing/);
        assert.ok(!r.stderr.includes(SECRET.slice(0, 12)), 'never what is in the file');
      }
      assert.equal(stored(b.dir), 0);
      assert.ok(!fs.existsSync(path.join(b.dir, 'work')));
      assert.deepEqual(fs.readFileSync(b.key), Buffer.from(bytes), 'the file is left as it is');
    });
  }

  it('reading goes on, and the way out works', () => {
    const b = newBrain();
    const { id } = b.run(['memorize'], { input: MEMORY }).json.stored[0];
    const good = fs.readFileSync(b.key);
    fs.writeFileSync(b.key, 'damaged');
    assert.equal(b.run(['recall', 'body']).json[0].id, id);
    assert.equal(b.run(['session-start']).status, 0);
    // Put back:
    fs.writeFileSync(b.key, good);
    assert.equal(b.run(['recall', 'body']).json[0].signature, 'valid');
    // Or moved away:
    fs.renameSync(b.key, `${b.key}.old`);
    assert.ok(b.run(['memorize'], { input: MEMORY.replace('The body', 'Another body') }).json.stored);
    assert.equal(b.run(['recall', 'the body', '--top', '1']).json[0].signature, 'untrusted-signer');
    assert.equal(b.run(['keys', 'sign-existing']).json.signed, 1);
    assert.deepEqual(b.run(['keys', 'status']).json.counts, { valid: 2, unsigned: 0, invalid: 0, 'untrusted-signer': 0 });
  });

  it('a folder in its place, or no right to read it, is said as that', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
    const b = newBrain();
    fs.mkdirSync(b.key);
    assert.match(b.run(['memorize'], { input: MEMORY }).json.error, /cannot be read \(EISDIR\)/);
    fs.rmdirSync(b.key);
    fs.writeFileSync(b.key, 'x', { mode: 0 });
    const { error } = b.run(['memorize'], { input: MEMORY }).json;
    assert.match(error, /cannot be read \(EACCES\)/);
    assert.doesNotMatch(error, /move it away/, 'a key that may be fine is not to be replaced');
  });

  it('a key set by whoever runs a server: its place is not told', () => {
    const b = newBrain();
    const file = path.join(home, 'service.pem');
    fs.writeFileSync(file, 'damaged');
    const { error } = b.run(['memorize'], { input: MEMORY, BRAIN_SIGNING_KEY: file }).json;
    assert.match(error, /BRAIN_SIGNING_KEY points to cannot be used/);
    assert.ok(!error.includes(home));
  });
});
