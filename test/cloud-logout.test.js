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
