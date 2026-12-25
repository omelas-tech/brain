/**
 * `brain cloud logout`: the session is ended on the server before the
 * credentials on this device are deleted. When the server cannot be reached,
 * refuses or has no such route, the logout still completes here and says so.
 */

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const cloud = require('../src/cloud-sync');

let server;
let apiUrl;
let handler;
let seen;

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const call = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(call);
      handler(call, res);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await new Promise((r) => server.close(r)); });

const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

let brainDir;
beforeEach(() => {
  brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-logout-'));
  seen = [];
  handler = (call, res) => json(res, 404, { error: 'not found' });
});
afterEach(() => { fs.rmSync(brainDir, { recursive: true, force: true }); });

function session(extra = {}) {
  return {
    api_url: apiUrl, access_token: 'access-1', refresh_token: 'refresh-1',
    expires_at: Math.floor(Date.now() / 1000) + 3600, brain_id: 'brain-123', user_email: 'me@example.com',
    connected_at: new Date().toISOString(), ...extra,
  };
}

/** Run the real command. Not spawnSync: the server it talks to lives in this process. */
function cli(dir, ...args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(__dirname, '..', 'bin', 'cloud-sync.js'), ...args], {
      env: { ...process.env, BRAIN_DIR: dir, BRAIN_AUTO_SYNC: 'off' }, encoding: 'utf8',
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

describe('cloud logout: the session on the server', () => {
  it('is ended with the refresh token, while the credentials are still on this device', async () => {
    cloud.writeConfig(brainDir, session());
    let credentialsThere = null;
    handler = (call, res) => {
      credentialsThere = cloud.readConfig(brainDir) !== null;
      json(res, 200, { status: 'logged_out' });
    };
    assert.equal(await cloud.endSession(brainDir), 'ended');
    assert.equal(seen.length, 1);
    assert.equal(`${seen[0].method} ${seen[0].url}`, 'POST /auth/logout');
    assert.deepEqual(JSON.parse(seen[0].body), { refresh_token: 'refresh-1' });
    assert.equal(credentialsThere, true);
    assert.ok(cloud.readConfig(brainDir), 'ending the session deletes nothing here');
  });

  for (const [name, answer] of [
    ['a store without the route', (call, res) => json(res, 404, { error: 'not found' })],
    ['a store that refuses', (call, res) => json(res, 400, { error: 'refresh_token is required' })],
    ['a store in trouble', (call, res) => json(res, 500, { error: 'internal' })],
    ['a store that is rate limiting', (call, res) => json(res, 429, { error: 'too many requests' })],
    ['an answer that is not JSON', (call, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>'); }],
    ['a connection that is closed', (call, res) => res.destroy()],
  ]) {
    it(`${name}: the session is reported as not ended, and nothing throws`, async () => {
      cloud.writeConfig(brainDir, session());
      handler = answer;
      assert.equal(await cloud.endSession(brainDir), 'not_ended');
    });
  }

  it('a store that does not answer is not waited for', async () => {
    cloud.writeConfig(brainDir, session());
    const open = [];
    handler = (call, res) => { open.push(res); };
    const started = Date.now();
    assert.equal(await cloud.endSession(brainDir, { timeoutMs: 150 }), 'not_ended');
    assert.ok(Date.now() - started < 5000);
    for (const res of open) res.destroy();
  });

  it('a store that cannot be reached', async () => {
    cloud.writeConfig(brainDir, session({ api_url: 'http://127.0.0.1:9' }));
    assert.equal(await cloud.endSession(brainDir), 'not_ended');
  });

  it('a static store token has no session: nothing is sent', async () => {
    cloud.writeConfig(brainDir, { api_url: apiUrl, token_type: 'static', access_token: 'store-token', brain_id: 'b', user_email: 'me' });
    assert.equal(await cloud.endSession(brainDir), 'none');
    assert.equal(seen.length, 0);
  });

  it('not logged in, or a login without a refresh token: nothing is sent', async () => {
    assert.equal(await cloud.endSession(brainDir), 'none');
    cloud.writeConfig(brainDir, session({ refresh_token: undefined }));
    assert.equal(await cloud.endSession(brainDir), 'none');
    assert.equal(seen.length, 0);
  });
});

describe('brain cloud logout', () => {
  it('ends the session, then clears the credentials, and says both', async () => {
    cloud.writeConfig(brainDir, session());
    let credentialsThere = null;
    handler = (call, res) => {
      credentialsThere = cloud.readConfig(brainDir) !== null;
      json(res, 200, { status: 'logged_out' });
    };
    const out = await cli(brainDir, 'logout');
    assert.equal(out.code, 0);
    assert.equal(out.stdout.trim(), '✓ Logged out. Credentials cleared.\n  The session was ended on the server.');
    assert.equal(credentialsThere, true, 'the server was told first');
    assert.equal(cloud.readConfig(brainDir), null);
    assert.deepEqual(seen.map((c) => `${c.method} ${c.url}`), ['POST /auth/logout']);
  });

  it('completes on this device when the server has no such route, and says the session was not ended', async () => {
    cloud.writeConfig(brainDir, session());
    const out = await cli(brainDir, 'logout');
    assert.equal(out.code, 0);
    assert.equal(out.stdout.trim(), '✓ Logged out. Credentials cleared.\n  The session could not be ended on the server. It will expire by itself.');
    assert.equal(cloud.readConfig(brainDir), null);
  });

  it('completes on this device when the server cannot be reached', async () => {
    cloud.writeConfig(brainDir, session({ api_url: 'http://127.0.0.1:9' }));
    const out = await cli(brainDir, 'logout');
    assert.equal(out.code, 0);
    assert.match(out.stdout, /Credentials cleared\.\n {2}The session could not be ended on the server\. It will expire by itself\./);
    assert.equal(cloud.readConfig(brainDir), null);
  });

  it('does not hang on a server that never answers', async () => {
    cloud.writeConfig(brainDir, session());
    const open = [];
    handler = (call, res) => { open.push(res); };
    const started = Date.now();
    const out = await cli(brainDir, 'logout');
    for (const res of open) res.destroy();
    assert.equal(out.code, 0);
    assert.match(out.stdout, /The session could not be ended on the server/);
    assert.ok(Date.now() - started < 30000, 'well under the minute an ordinary request may take');
    assert.equal(cloud.readConfig(brainDir), null);
  });

  it('with a static store token it says what it always said, and contacts nobody', async () => {
    cloud.writeConfig(brainDir, { api_url: apiUrl, token_type: 'static', access_token: 'store-token', brain_id: 'b', user_email: 'me' });
    const out = await cli(brainDir, 'logout');
    assert.equal(out.stdout.trim(), '✓ Logged out. Credentials cleared.');
    assert.equal(seen.length, 0);
    assert.equal(cloud.readConfig(brainDir), null);
  });

  it('when not logged in it says what it always said', async () => {
    const out = await cli(brainDir, 'logout');
    assert.equal(out.code, 0);
    assert.equal(out.stdout.trim(), '✓ Logged out. Credentials cleared.');
    assert.equal(seen.length, 0);
  });
});

describe('cloud logout: the sync backups and set-aside versions on this device', () => {
  const { execFileSync } = require('child_process');
  const { recordErasure } = require('../src/audit');
  const { startReferenceStore } = require('../store/conformance/helpers');
  const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
  const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
  const names = (dir) => { try { return fs.readdirSync(dir).sort(); } catch { return null; } };

  let ref;
  before(async () => { ref = await startReferenceStore({ maxBrains: 0 }); });
  after(async () => { await ref.close(); });

  function newBrain() {
    writeJSON(path.join(brainDir, 'index.json'), { version: 2, memory_count: 0, memories: {} });
    writeJSON(path.join(brainDir, '_archived', 'index.json'), { version: 1, archived_count: 0, memories: {} });
  }
  function add(id) {
    const rel = `professional/${id}.md`;
    const at = new Date().toISOString();
    fs.mkdirSync(path.dirname(path.join(brainDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(brainDir, rel), `---\nid: ${id}\nlast_accessed: ${at}\n---\n\nThe text of ${id}.\n`);
    const index = readJSON(path.join(brainDir, 'index.json'));
    index.memories[id] = { title: id, path: rel, type: 'learning', created: at, last_accessed: at, access_count: 0, strength: 0.7, tags: [] };
    index.memory_count = Object.keys(index.memories).length;
    writeJSON(path.join(brainDir, 'index.json'), index);
  }
  /** What `/brain:forget --deep` does to the brain itself, before its `brain audit --erase` step. */
  function remove(id) {
    const index = readJSON(path.join(brainDir, 'index.json'));
    fs.rmSync(path.join(brainDir, index.memories[id].path));
    delete index.memories[id];
    index.memory_count = Object.keys(index.memories).length;
    writeJSON(path.join(brainDir, 'index.json'), index);
  }
  /** Everything a sync leaves in .cloud/, as files. */
  function leaveCopies() {
    const dir = path.join(brainDir, '.cloud');
    cloud.backupBrain(brainDir, 'pre-sync');
    fs.writeFileSync(path.join(dir, 'pre-restore-2026-12-25T013000463Z.tar.gz'), 'a copy');
    for (const id of ['mem_keep', 'mem_secret']) {
      const file = path.join(dir, 'conflicts', '20261225T000000Z', 'professional', `${id}.md`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `---\nid: ${id}\n---\n\nThe other version of ${id}.\n`);
    }
    for (const name of ['base.json', 'removed.json', 'purge.json', 'auto.json', 'auto-state.json', 'auto-pending.json']) {
      fs.writeFileSync(path.join(dir, name), '{}');
    }
  }
  const audit = (...args) => execFileSync(process.execPath, [path.join(__dirname, '..', 'bin', 'audit.js'), ...args], {
    env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf8',
  });

  it('are kept; the credentials and everything that names the account or the brain go', () => {
    newBrain(); add('mem_keep'); add('mem_secret');
    cloud.writeConfig(brainDir, { api_url: apiUrl, token_type: 'static', access_token: 't', brain_id: 'b', user_email: 'me@example.com', purged: { b: {} } });
    leaveCopies();
    assert.deepEqual(cloud.logout(brainDir), { backups: 2, conflicts: 2 });
    const dir = path.join(brainDir, '.cloud');
    assert.deepEqual(names(dir), ['backups', 'conflicts', 'pre-restore-2026-12-25T013000463Z.tar.gz']);
    assert.equal(names(path.join(dir, 'backups')).length, 1);
    assert.deepEqual(names(path.join(dir, 'conflicts', '20261225T000000Z', 'professional')), ['mem_keep.md', 'mem_secret.md']);
    assert.equal(cloud.readConfig(brainDir), null);
    // Again, with nothing left to log out of: the copies stay.
    assert.deepEqual(cloud.logout(brainDir), { backups: 2, conflicts: 2 });
    assert.equal(names(dir).length, 3);
  });

  it('with none of them, the folder goes as before', () => {
    newBrain();
    cloud.writeConfig(brainDir, { api_url: apiUrl, token_type: 'static', access_token: 't', brain_id: 'b', user_email: 'me' });
    fs.writeFileSync(path.join(brainDir, '.cloud', 'base.json'), '{}');
    fs.mkdirSync(path.join(brainDir, '.cloud', 'conflicts', '20261225T000000Z'), { recursive: true }); // empty: nothing to keep
    fs.mkdirSync(path.join(brainDir, '.cloud', 'backups'));
    assert.deepEqual(cloud.logout(brainDir), { backups: 0, conflicts: 0 });
    assert.equal(fs.existsSync(path.join(brainDir, '.cloud')), false);
  });

  it('the command says what was kept and where', async () => {
    newBrain(); add('mem_keep'); add('mem_secret');
    cloud.writeConfig(brainDir, { api_url: apiUrl, token_type: 'static', access_token: 't', brain_id: 'b', user_email: 'me' });
    leaveCopies();
    const out = await cli(brainDir, 'logout');
    assert.equal(out.code, 0);
    assert.equal(out.stdout.trim(), [
      '✓ Logged out. Credentials cleared.',
      `  2 sync backups and 2 set-aside versions of memories edited on two devices were kept in ${path.join(brainDir, '.cloud')}.`,
      '  They are on this device only. Delete that folder if you do not want them. Your memories were not touched.',
    ].join('\n'));
    assert.match((await cli(brainDir, 'status')).stdout, /Not connected to Brain Cloud/);
  });

  it('erasing a memory for good while logged out clears the backups, and its set-aside version', () => {
    newBrain(); add('mem_keep'); add('mem_secret');
    cloud.writeConfig(brainDir, { api_url: apiUrl, token_type: 'static', access_token: 't', brain_id: 'b', user_email: 'me' });
    leaveCopies();
    cloud.logout(brainDir);
    remove('mem_secret');
    audit('--erase', 'mem_secret');
    const dir = path.join(brainDir, '.cloud');
    assert.deepEqual(names(dir), ['conflicts']);
    assert.deepEqual(names(path.join(dir, 'conflicts', '20261225T000000Z', 'professional')), ['mem_keep.md']);
  });

  it('erasing a memory for good while logged in clears this device\'s backups at once, and leaves the login alone', () => {
    newBrain(); add('mem_keep'); add('mem_secret');
    const config = { api_url: apiUrl, token_type: 'static', access_token: 't', brain_id: 'b', user_email: 'me' };
    cloud.writeConfig(brainDir, config);
    leaveCopies();
    remove('mem_secret');
    audit('--erase', 'mem_secret');
    const dir = path.join(brainDir, '.cloud');
    assert.deepEqual(names(dir), ['auto-pending.json', 'auto-state.json', 'auto.json', 'base.json', 'config.json', 'conflicts', 'purge.json', 'removed.json']);
    assert.deepEqual(names(path.join(dir, 'conflicts', '20261225T000000Z', 'professional')), ['mem_keep.md']);
    assert.equal(cloud.readConfig(brainDir).access_token, 't');
  });

  it('a brain that never used Brain Cloud is not given a .cloud folder by an erasure', () => {
    newBrain(); add('mem_secret');
    remove('mem_secret');
    audit('--erase', 'mem_secret');
    assert.equal(fs.existsSync(path.join(brainDir, '.cloud')), false);
  });

  it('a later login to another account uploads none of them, and its first erasure clears them', async () => {
    newBrain(); add('mem_keep'); add('mem_secret');
    await cloud.loginWithToken(brainDir, ref.url, ref.token, { brain: 'first' });
    await cloud.sync(brainDir);
    leaveCopies();
    const kept = names(path.join(brainDir, '.cloud', 'backups'));
    cloud.logout(brainDir);

    await cloud.loginWithToken(brainDir, ref.url, ref.token2, { brain: 'second' });
    const synced = await cloud.sync(brainDir);
    assert.equal(synced.status, 'uploaded');
    const other = ref.store.users.find('conformance-b').id;
    const listing = execFileSync('tar', ['tzf', '-'], { input: ref.store.storage.readArchive(other, cloud.readConfig(brainDir).brain_id), encoding: 'utf8' });
    assert.doesNotMatch(listing, /\.cloud|backups|pre-sync|pre-restore|conflicts/);
    assert.deepEqual(names(path.join(brainDir, '.cloud', 'backups')), kept, 'still here, untouched');
    assert.equal((await cloud.listVersions(brainDir)).length, 0, 'the other account has no restore point made from them');

    // Erased under the new login, through the sync path alone (no erase command ran).
    remove('mem_secret');
    recordErasure(brainDir, 'mem_secret');
    await cloud.sync(brainDir);
    assert.equal(names(path.join(brainDir, '.cloud', 'backups')), null);
    assert.ok(!names(path.join(brainDir, '.cloud')).some((n) => n.startsWith('pre-restore-')));
  });
});
