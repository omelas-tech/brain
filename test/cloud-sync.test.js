const { describe, it, beforeEach, afterEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const cloud = require('../src/cloud-sync');

// ---------------------------------------------------------------------------
// A local stub of the Brain Cloud API. Because `request()`/`downloadFile()` use
// the plain `http` module for http:// URLs, we can exercise the ENTIRE cloud
// flow (device auth, token refresh, push, pull, status) end-to-end against a
// real server — no mocking of internals required.
// ---------------------------------------------------------------------------
let server;
let apiUrl;
let routes; // mutable per-test handler map: { 'METHOD /path': (req,res,bodyBuf) => void }

function send(res, status, json, headers = {}) {
  const body = typeof json === 'string' ? json : JSON.stringify(json);
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(body);
}

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      // Strip query string for routing, keep dynamic :id segments matched loosely.
      const url = req.url.split('?')[0];
      const exact = routes[`${req.method} ${url}`];
      if (exact) return exact(req, res, body);
      // Loose match for /api/brains/<id> and /api/brains/<id>/sync
      const syncMatch = url.match(/^\/api\/brains\/[^/]+\/sync$/);
      if (syncMatch && routes[`${req.method} /api/brains/:id/sync`]) {
        return routes[`${req.method} /api/brains/:id/sync`](req, res, body);
      }
      const brainMatch = url.match(/^\/api\/brains\/[^/]+$/);
      if (brainMatch && routes[`${req.method} /api/brains/:id`]) {
        return routes[`${req.method} /api/brains/:id`](req, res, body);
      }
      send(res, 404, { error: 'not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  apiUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
});

let brainDir;
function setup() {
  brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-cloud-'));
  routes = {};
}
function teardown() {
  fs.rmSync(brainDir, { recursive: true, force: true });
}

// A config that makes getValidToken pass without a refresh round-trip.
function loggedInConfig(extra = {}) {
  return {
    api_url: apiUrl,
    access_token: 'access-1',
    refresh_token: 'refresh-1',
    expires_at: Math.floor(Date.now() / 1000) + 3600, // 1h out → valid
    brain_id: 'brain-123',
    user_email: 'me@example.com',
    connected_at: new Date().toISOString(),
    ...extra,
  };
}

describe('the session file', () => {
  it('is readable by its owner only, also when an earlier version wrote it', { skip: process.platform === 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-mode-'));
    try {
      fs.mkdirSync(path.join(dir, '.cloud'), { mode: 0o755 });
      fs.writeFileSync(path.join(dir, '.cloud', 'config.json'), '{}', { mode: 0o644 });
      cloud.writeConfig(dir, { access_token: 'x' });
      assert.equal(fs.statSync(path.join(dir, '.cloud', 'config.json')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(dir, '.cloud')).mode & 0o777, 0o700);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('cloud-sync: config round-trip & error handling', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('writeConfig creates .cloud dir; readConfig round-trips', () => {
    assert.equal(cloud.readConfig(brainDir), null); // missing → null
    cloud.writeConfig(brainDir, { api_url: apiUrl, access_token: 'x' });
    const { cloudDir, configPath } = cloud.resolvePaths(brainDir);
    assert.ok(fs.existsSync(cloudDir));
    assert.ok(fs.existsSync(configPath));
    assert.equal(cloud.readConfig(brainDir).access_token, 'x');
  });

  it('readConfig returns null on corrupt JSON (never throws)', () => {
    const { cloudDir, configPath } = cloud.resolvePaths(brainDir);
    fs.mkdirSync(cloudDir, { recursive: true });
    fs.writeFileSync(configPath, '{ this is not json');
    assert.equal(cloud.readConfig(brainDir), null);
  });

  it('logout removes the entire .cloud directory; safe when absent', () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    const { cloudDir } = cloud.resolvePaths(brainDir);
    assert.ok(fs.existsSync(cloudDir));
    cloud.logout(brainDir);
    assert.ok(!fs.existsSync(cloudDir));
    // Idempotent — logging out again must not throw.
    assert.doesNotThrow(() => cloud.logout(brainDir));
  });

  it('logout says which backups and conflict copies it kept', () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    const { cloudDir } = cloud.resolvePaths(brainDir);
    assert.deepEqual(cloud.logout(brainDir), { backups: 0, conflicts: 0 });

    cloud.writeConfig(brainDir, loggedInConfig());
    fs.mkdirSync(path.join(cloudDir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(cloudDir, 'backups', 'pre-sync-2026-12-25T013000463Z.tar.gz'), 'x');
    fs.writeFileSync(path.join(cloudDir, 'pre-restore-2026-12-25T013000463Z.tar.gz'), 'x');
    fs.mkdirSync(path.join(cloudDir, 'conflicts', '20261225T000000Z', 'professional'), { recursive: true });
    fs.writeFileSync(path.join(cloudDir, 'conflicts', '20261225T000000Z', 'professional', 'x.md'), 'x');
    assert.deepEqual(cloud.logout(brainDir), { backups: 2, conflicts: 1 });
    assert.deepEqual(fs.readdirSync(cloudDir).sort(), ['backups', 'conflicts', 'pre-restore-2026-12-25T013000463Z.tar.gz']);
    fs.rmSync(cloudDir, { recursive: true });

    const { spawnSync } = require('child_process');
    const cli = (dir) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'cloud-sync.js'), 'logout'], { env: { ...process.env, BRAIN_DIR: dir }, encoding: 'utf8' }).stdout;
    // A store that cannot be reached: the logout does not wait for it (test/cloud-logout.test.js has the rest).
    const offline = { api_url: 'http://127.0.0.1:9' };
    cloud.writeConfig(brainDir, loggedInConfig(offline));
    assert.equal(cli(brainDir).split('\n')[0], '✓ Logged out. Credentials cleared.');
    cloud.writeConfig(brainDir, loggedInConfig(offline));
    fs.mkdirSync(path.join(cloudDir, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(cloudDir, 'backups', 'pre-sync-2026-12-25T013000463Z.tar.gz'), 'x');
    assert.match(cli(brainDir), /Credentials cleared\.\n.*1 sync backup was kept in /);
  });
});

describe('cloud-sync: packBrain / unpackBrain', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('round-trips brain files with the archive, and excludes .sync/.cloud/.DS_Store', () => {
    fs.mkdirSync(path.join(brainDir, 'professional'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{"memory_count":1}');
    fs.writeFileSync(path.join(brainDir, 'professional', 'm.md'), 'keepme');
    // Excluded payloads
    fs.mkdirSync(path.join(brainDir, '.sync'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '.sync', 'secret'), 'nope');
    fs.mkdirSync(path.join(brainDir, '.cloud'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '.cloud', 'config.json'), 'nope');
    fs.mkdirSync(path.join(brainDir, '_archived'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '_archived', 'old.md'), 'nope');
    fs.writeFileSync(path.join(brainDir, '.DS_Store'), 'nope');

    const tar = cloud.packBrain(brainDir);
    try {
      assert.ok(fs.existsSync(tar));
      const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-unpack-'));
      try {
        cloud.unpackBrain(tar, dest);
        assert.equal(fs.readFileSync(path.join(dest, 'professional', 'm.md'), 'utf8'), 'keepme');
        assert.ok(fs.existsSync(path.join(dest, 'index.json')));
        assert.ok(!fs.existsSync(path.join(dest, '.sync')), '.sync excluded');
        assert.ok(!fs.existsSync(path.join(dest, '.cloud')), '.cloud excluded');
        assert.equal(fs.readFileSync(path.join(dest, '_archived', 'old.md'), 'utf8'), 'nope', 'the archive of forgotten memories travels');
        assert.ok(!fs.existsSync(path.join(dest, '.DS_Store')), '.DS_Store excluded');
      } finally {
        fs.rmSync(dest, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tar, { force: true });
    }
  });

  it('a memory with accents in its path arrives under the spelling index.json uses', () => {
    const rel = 'personal/toplant\u0131-notlar\u0131-caf\u00e9-\u00fc.md'; // composed (NFC)
    fs.mkdirSync(path.join(brainDir, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, rel), '---\nid: mem_accent\n---\nbody');
    fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({ version: 1, memory_count: 1, memories: { mem_accent: { path: rel, title: 't', type: 'learning' } } }));
    const tar = cloud.packBrain(brainDir);
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-unpack-'));
    try {
      cloud.unpackBrain(tar, dest);
      const names = fs.readdirSync(path.join(dest, 'personal'));
      assert.deepEqual(names, [path.basename(rel)], 'the file name is the composed spelling');
      const side = require('../src/cloud-merge').loadSide(dest, { untrusted: true });
      assert.deepEqual(side.invalid, []);
      assert.ok(side.memories.has('mem_accent'));
    } finally {
      fs.rmSync(dest, { recursive: true, force: true });
      cloud.rmTmp ? cloud.rmTmp(tar) : fs.rmSync(path.dirname(tar), { recursive: true, force: true });
    }
  });

  it('unpackBrain throws on a missing tar file', () => {
    assert.throws(() => cloud.unpackBrain(path.join(brainDir, 'nope.tar.gz'), brainDir));
  });
});

describe('cloud-sync: getValidToken', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('throws "Not logged in" when there is no config', async () => {
    await assert.rejects(cloud.getValidToken(brainDir), /Not logged in/);
  });

  it('returns the stored token while it is still valid', async () => {
    cloud.writeConfig(brainDir, loggedInConfig({ access_token: 'still-good' }));
    assert.equal(await cloud.getValidToken(brainDir), 'still-good');
  });

  it('throws when expired and no refresh token is present', async () => {
    cloud.writeConfig(brainDir, loggedInConfig({
      expires_at: Math.floor(Date.now() / 1000) - 100,
      refresh_token: undefined,
    }));
    await assert.rejects(cloud.getValidToken(brainDir), /no refresh token/);
  });

  it('refreshes and persists new tokens when expired', async () => {
    cloud.writeConfig(brainDir, loggedInConfig({
      expires_at: Math.floor(Date.now() / 1000) - 100, // expired
    }));
    const newExp = Math.floor(Date.now() / 1000) + 7200;
    let refreshCalls = 0;
    routes['POST /auth/refresh'] = (req, res, body) => {
      refreshCalls++;
      assert.equal(JSON.parse(body).refresh_token, 'refresh-1');
      send(res, 200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_at: newExp });
    };
    const token = await cloud.getValidToken(brainDir);
    assert.equal(token, 'access-2');
    assert.equal(refreshCalls, 1);
    // Persisted to disk for next time.
    const cfg = cloud.readConfig(brainDir);
    assert.equal(cfg.access_token, 'access-2');
    assert.equal(cfg.refresh_token, 'refresh-2');
    assert.equal(cfg.expires_at, newExp);
  });

  it('throws when the refresh endpoint rejects', async () => {
    cloud.writeConfig(brainDir, loggedInConfig({ expires_at: Math.floor(Date.now() / 1000) - 100 }));
    routes['POST /auth/refresh'] = (req, res) => send(res, 401, { error: 'bad refresh' });
    await assert.rejects(cloud.getValidToken(brainDir), /refresh failed/i);
  });
});

describe('cloud-sync: device-code login flow', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('requestDeviceCode surfaces the code; non-200 throws', async () => {
    routes['POST /auth/device/request'] = (req, res) =>
      send(res, 200, { device_code: 'dev-1', user_code: 'ABCD', verify_url: `${apiUrl}/v`, expires_in: 600 });
    const info = await cloud.requestDeviceCode(apiUrl);
    assert.equal(info.user_code, 'ABCD');

    routes['POST /auth/device/request'] = (req, res) => send(res, 500, { error: 'down' });
    await assert.rejects(cloud.requestDeviceCode(apiUrl), /Failed to request device code/);
  });

  it('pollDeviceCode waits through "pending" then returns tokens on approval', async () => {
    let calls = 0;
    routes['POST /auth/device/poll'] = (req, res, body) => {
      assert.equal(JSON.parse(body).device_code, 'dev-1');
      calls++;
      if (calls < 2) return send(res, 200, { status: 'pending' });
      send(res, 200, { status: 'approved', tokens: { access_token: 'a', refresh_token: 'r', expires_at: 1 } });
    };
    const tokens = await cloud.pollDeviceCode(apiUrl, 'dev-1', 5 /*ms interval*/, 5000);
    assert.equal(tokens.access_token, 'a');
    assert.equal(calls, 2);
  });

  it('pollDeviceCode throws when the device code expired (404)', async () => {
    routes['POST /auth/device/poll'] = (req, res) => send(res, 404, { error: 'expired' });
    await assert.rejects(cloud.pollDeviceCode(apiUrl, 'dev-1', 5, 5000), /expired/i);
  });

  it('pollDeviceCode times out if never approved', async () => {
    routes['POST /auth/device/poll'] = (req, res) => send(res, 200, { status: 'pending' });
    await assert.rejects(cloud.pollDeviceCode(apiUrl, 'dev-1', 5, 40 /*ms deadline*/), /timed out/i);
  });

  it('login() then waitForApproval() persists tokens, user_email and brain_id', async () => {
    routes['POST /auth/device/request'] = (req, res) =>
      send(res, 200, { device_code: 'dev-1', user_code: 'WXYZ', verify_url: `${apiUrl}/v`, expires_in: 600 });
    routes['POST /auth/device/poll'] = (req, res) =>
      send(res, 200, { status: 'approved', tokens: { access_token: 'tok', refresh_token: 'ref', expires_at: 999 } });
    routes['GET /auth/me'] = (req, res) => {
      assert.equal(req.headers['authorization'], 'Bearer tok');
      send(res, 200, { user: { email: 'login@example.com' } });
    };
    routes['GET /api/brains'] = (req, res) => send(res, 200, [{ id: 'brain-xyz' }]);

    const { user_code, waitForApproval } = await cloud.login(brainDir, apiUrl);
    assert.equal(user_code, 'WXYZ');
    await waitForApproval();

    const cfg = cloud.readConfig(brainDir);
    assert.equal(cfg.access_token, 'tok');
    assert.equal(cfg.user_email, 'login@example.com');
    assert.equal(cfg.brain_id, 'brain-xyz');
    assert.equal(cfg.api_url, apiUrl);
  });

  it('login creates a "default" brain for an account that has none', async () => {
    routes['POST /auth/device/request'] = (req, res) =>
      send(res, 200, { device_code: 'dev-1', user_code: 'WXYZ', verify_url: 'x', expires_in: 600 });
    routes['POST /auth/device/poll'] = (req, res) =>
      send(res, 200, { status: 'approved', tokens: { access_token: 'tok', refresh_token: 'ref', expires_at: 1 } });
    routes['GET /auth/me'] = (req, res) => send(res, 200, { user: { email: 'a@b.c' } });
    routes['GET /api/brains'] = (req, res) => send(res, 200, []);
    routes['POST /api/brains'] = (req, res, body) => {
      assert.equal(JSON.parse(body).name, 'default');
      send(res, 201, { id: 'brain-new', name: 'default' });
    };

    const { waitForApproval } = await cloud.login(brainDir, apiUrl);
    const choice = await waitForApproval();
    assert.equal(choice.created, true);
    assert.equal(cloud.readConfig(brainDir).brain_id, 'brain-new');
    assert.equal(cloud.readConfig(brainDir).brain_name, 'default');
  });

  it('login --brain links the named brain, not the first', async () => {
    routes['POST /auth/device/request'] = (req, res) =>
      send(res, 200, { device_code: 'dev-1', user_code: 'WXYZ', verify_url: 'x', expires_in: 600 });
    routes['POST /auth/device/poll'] = (req, res) =>
      send(res, 200, { status: 'approved', tokens: { access_token: 'tok', refresh_token: 'ref', expires_at: 1 } });
    routes['GET /auth/me'] = (req, res) => send(res, 200, { user: { email: 'a@b.c' } });
    routes['GET /api/brains'] = (req, res) => send(res, 200, [
      { id: 'brain-1', name: 'default', created_at: '2026-09-30T00:00:00Z' },
      { id: 'brain-2', name: 'STUDIA МИРА', created_at: '2026-10-11T00:00:00Z' },
    ]);

    const { waitForApproval } = await cloud.login(brainDir, apiUrl, { brain: 'studia мира' });
    const choice = await waitForApproval();
    assert.equal(choice.created, false);
    assert.equal(cloud.readConfig(brainDir).brain_id, 'brain-2');
  });

  it('login() refuses plain HTTP to another host before any request, as a token login does', async () => {
    await assert.rejects(cloud.login(brainDir, 'http://store.example.invalid'), /Refusing to log in over plain HTTP to store\.example\.invalid/);
    assert.equal(cloud.readConfig(brainDir), null);
    // --allow-http lets it through: it then fails on the network, not on the check.
    await assert.rejects(cloud.login(brainDir, 'http://store.example.invalid', { allowHttp: true }), (err) => !/Refusing/.test(err.message));
  });
});

describe('cloud-sync: push', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('throws "Not logged in" with no config', async () => {
    await assert.rejects(cloud.push(brainDir), /Not logged in/);
  });

  it('throws "No brain linked" when brain_id is missing', async () => {
    cloud.writeConfig(brainDir, loggedInConfig({ brain_id: null }));
    await assert.rejects(cloud.push(brainDir), /No brain linked/);
  });

  it('uploads the packed brain and records last_push', async () => {
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{"memory_count":0}');
    cloud.writeConfig(brainDir, loggedInConfig());
    let uploadedBytes = 0;
    routes['PUT /api/brains/:id/sync'] = (req, res, body) => {
      uploadedBytes = body.length;
      assert.equal(req.headers['authorization'], 'Bearer access-1');
      assert.match(req.headers['content-type'], /multipart\/form-data/);
      send(res, 200, { size_bytes: 123, file_count: 1, checksum: 'sha-abc' });
    };
    const r = await cloud.push(brainDir);
    assert.equal(r.size_bytes, 123);
    assert.equal(r.checksum, 'sha-abc');
    assert.ok(typeof r.local_size === 'number' && r.local_size > 0);
    assert.ok(uploadedBytes > 0, 'server received a non-empty multipart body');
    assert.ok(cloud.readConfig(brainDir).last_push, 'last_push timestamp written');
  });

  it('a push that had to renew the session keeps the renewed tokens', async () => {
    // The server hands out a new refresh token each time and refuses a used
    // one. A push that wrote back the config it read before renewing would save
    // the used token, and the next command would be told to log in again.
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{"memory_count":0}');
    cloud.writeConfig(brainDir, loggedInConfig({ expires_at: Math.floor(Date.now() / 1000) - 100 }));
    let current = 'refresh-1';
    let n = 1;
    routes['POST /auth/refresh'] = (req, res, body) => {
      if (JSON.parse(body).refresh_token !== current) return send(res, 401, { error: 'invalid refresh token' });
      n++;
      current = `refresh-${n}`;
      send(res, 200, { access_token: `access-${n}`, refresh_token: current, expires_at: Math.floor(Date.now() / 1000) - 100 });
    };
    routes['PUT /api/brains/:id/sync'] = (req, res) => {
      assert.equal(req.headers['authorization'], 'Bearer access-2');
      send(res, 200, { size_bytes: 1, file_count: 1, checksum: 'sha-abc' });
    };
    await cloud.push(brainDir);
    const cfg = cloud.readConfig(brainDir);
    assert.equal(cfg.refresh_token, 'refresh-2', 'the renewed refresh token was kept');
    assert.equal(cfg.access_token, 'access-2');
    assert.ok(cfg.last_push && cfg.base_checksum === 'sha-abc');
    // The next command can renew again.
    assert.equal(await cloud.getValidToken(brainDir), 'access-3');
  });

  it('surfaces a server-side push error', async () => {
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{}');
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['PUT /api/brains/:id/sync'] = (req, res) => send(res, 413, { error: 'too big' });
    await assert.rejects(cloud.push(brainDir), /Push failed \(413\): too big/);
  });

  it('cleans up the temp tarball even when upload fails', async () => {
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{}');
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['PUT /api/brains/:id/sync'] = (req, res) => send(res, 500, { error: 'boom' });
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('brain-upload-'));
    await assert.rejects(cloud.push(brainDir));
    const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('brain-upload-'));
    assert.deepEqual(after, before, 'no brain-upload-*.tar.gz left behind');
  });
});

describe('cloud-sync: when the upload says it is meant to replace what the store holds', () => {
  beforeEach(setup);
  afterEach(teardown);

  // The store refuses an upload that would empty a brain unless the request
  // carries ?force=true. Only a choice the user typed may send it.
  function recordUploads() {
    const seen = [];
    routes['PUT /api/brains/:id/sync'] = (req, res) => {
      seen.push(req.url);
      send(res, 200, { size_bytes: 1, file_count: 1, checksum: 'sha-abc' });
    };
    routes['GET /api/brains/:id'] = (req, res) => send(res, 200, { id: 'brain-123', checksum: null });
    return seen;
  }
  function start() {
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{"memories":{}}');
    cloud.writeConfig(brainDir, loggedInConfig());
  }

  it('an ordinary push does not say so', async () => {
    start();
    const seen = recordUploads();
    await cloud.push(brainDir);
    assert.deepEqual(seen, ['/api/brains/brain-123/sync']);
  });

  it('push --force says so', async () => {
    start();
    const seen = recordUploads();
    await cloud.push(brainDir, { force: true });
    assert.deepEqual(seen, ['/api/brains/brain-123/sync?force=true']);
  });

  it('a push the user ran with --allow-deletions says so', async () => {
    start();
    const seen = recordUploads();
    await cloud.push(brainDir, { allowDeletions: true, confirmedDeletions: true });
    assert.deepEqual(seen, ['/api/brains/brain-123/sync?force=true']);
  });

  it('an ordinary sync does not say so', async () => {
    start();
    const seen = recordUploads();
    await cloud.sync(brainDir);
    assert.deepEqual(seen, ['/api/brains/brain-123/sync']);
  });

  it('a sync the user ran with --allow-deletions says so', async () => {
    start();
    const seen = recordUploads();
    await cloud.sync(brainDir, { allowDeletions: true, confirmedDeletions: true });
    assert.deepEqual(seen, ['/api/brains/brain-123/sync?force=true']);
  });

  it('a sync that only lets deletions through, as turning automatic sync on does, does not say so', async () => {
    start();
    const seen = recordUploads();
    await cloud.sync(brainDir, { allowDeletions: true, strictLocal: true });
    assert.deepEqual(seen, ['/api/brains/brain-123/sync']);
  });

  it('the command line passes the choice only for push and sync the user ran', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'bin', 'cloud-sync.js'), 'utf8');
    assert.match(src, /confirmedDeletions: allowed/);
    assert.equal((src.match(/(?<!function )deletions\(args\)/g) || []).length, 3, 'push, the merge a refused push falls back to, and sync');
    const auto = fs.readFileSync(path.join(__dirname, '..', 'src', 'auto-sync.js'), 'utf8');
    assert.doesNotMatch(auto, /confirmedDeletions|force=true/);
  });
});

describe('cloud-sync: pull', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('throws "Not logged in" / "No brain linked" guards', async () => {
    await assert.rejects(cloud.pull(brainDir), /Not logged in/);
    cloud.writeConfig(brainDir, loggedInConfig({ brain_id: null }));
    await assert.rejects(cloud.pull(brainDir), /No brain linked/);
  });

  it('downloads, unpacks into the brain dir, and records last_pull', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    // Build a real tarball the server will hand back.
    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-remote-'));
    fs.mkdirSync(path.join(srcDir, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'personal', 'note.md'), 'pulled-content');
    fs.writeFileSync(path.join(srcDir, 'index.json'), JSON.stringify({ memories: {} }));
    const remoteTar = cloud.packBrain(srcDir);
    const tarBytes = fs.readFileSync(remoteTar);
    routes['GET /api/brains/:id/sync'] = (req, res) => {
      assert.equal(req.headers['authorization'], 'Bearer access-1');
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'x-checksum': 'sum-999' });
      res.end(tarBytes);
    };
    try {
      const r = await cloud.pull(brainDir);
      assert.equal(r.checksum, 'sum-999');
      assert.ok(r.size_bytes > 0);
      assert.equal(fs.readFileSync(path.join(brainDir, 'personal', 'note.md'), 'utf8'), 'pulled-content');
      assert.ok(cloud.readConfig(brainDir).last_pull, 'last_pull timestamp written');
    } finally {
      fs.rmSync(remoteTar, { force: true });
      fs.rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it('a download cut in the middle is an error, for pull, pull --overwrite and sync', { timeout: 20000 }, async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({ version: 2, memory_count: 0, memories: {} }));
    let cuts = 0;
    routes['GET /api/brains/:id/sync'] = (req, res) => {
      cuts++;
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Length': '100000' });
      res.write(Buffer.alloc(1000, 1));
      setTimeout(() => res.socket.destroy(), 20);
    };
    routes['GET /api/brains/:id'] = (req, res) => send(res, 200, { brain: { id: 'brain-123', checksum: 'sum-1', file_count: 1, size_bytes: 10 } });
    const settled = (p) => Promise.race([
      p.then(() => 'resolved', (e) => e),
      new Promise((r) => setTimeout(() => r('never settled'), 4000)),
    ]);
    for (const run of [() => cloud.pull(brainDir), () => cloud.pull(brainDir, { overwrite: true }), () => cloud.sync(brainDir)]) {
      const out = await settled(run());
      assert.ok(out instanceof Error, `expected an error, got: ${out}`);
      assert.match(out.message, /download|aborted|socket|ECONNRESET/i);
    }
    assert.ok(cuts >= 3);
    assert.ok(!fs.existsSync(path.join(brainDir, '.cloud', 'sync.lock')), 'the sync lock is released');
  });

  it('propagates a non-200 download error and cleans up the temp file', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/:id/sync'] = (req, res) => send(res, 404, { error: 'gone' });
    const before = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('brain-download-'));
    await assert.rejects(cloud.pull(brainDir), /Download failed \(404\)/);
    const after = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('brain-download-'));
    assert.deepEqual(after, before, 'no brain-download-*.tar.gz left behind');
  });
});

describe('cloud-sync: a refusal from the store comes with what to do next', () => {
  beforeEach(setup);
  afterEach(teardown);
  const index = () => fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({ version: 2, memory_count: 0, memories: {} }));

  it('pull from a brain nothing was uploaded to', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/:id/sync'] = (req, res) => send(res, 404, { error: 'brain archive not found' });
    for (const opts of [{}, { overwrite: true }]) {
      await assert.rejects(cloud.pull(brainDir, opts), (err) => {
        assert.match(err.message, /^Download failed \(404\): brain archive not found\. /);
        assert.match(err.message, /nothing to download.*`brain cloud push`/);
        assert.equal(err.status, 404);
        return true;
      });
    }
  });

  it('a version that is not in the list', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/:id/sync'] = (req, res) => send(res, 404, { error: 'version not found' });
    await assert.rejects(cloud.restoreVersion(brainDir, 'nosuch'), /^Error: Download failed \(404\): version not found\. .*`brain restore --list --from cloud`/);
  });

  it('a brain that was deleted in the store: push and sync', async () => {
    index();
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/:id'] = (req, res) => send(res, 404, { error: 'brain not found' });
    routes['GET /api/brains/:id/sync'] = (req, res) => send(res, 404, { error: 'brain not found' });
    routes['PUT /api/brains/:id/sync'] = (req, res) => send(res, 404, { error: 'brain not found' });
    await assert.rejects(cloud.push(brainDir), /^Error: Push failed \(404\): brain not found\. .*`brain cloud brains`/);
    await assert.rejects(cloud.sync(brainDir), (err) => {
      assert.match(err.message, /^Sync upload failed \(404\): brain not found\. .*`brain cloud brains`/);
      assert.equal(err.status, 404);
      return true;
    });
  });

  it('an upload the store finds too large says how large it was', async () => {
    index();
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/:id'] = (req, res) => send(res, 200, { brain: { id: 'brain-123', checksum: null } });
    routes['PUT /api/brains/:id/sync'] = (req, res) => send(res, 413, { error: 'request body too large' });
    await assert.rejects(cloud.push(brainDir), /^Error: Push failed \(413\): request body too large\. The upload is \d+(\.\d)? (B|KB), more than the store accepts/);
    await assert.rejects(cloud.sync(brainDir), /^Error: Sync upload failed \(413\): request body too large\. The upload is \d+(\.\d)? (B|KB), more than the store accepts/);
    // Full unpacked: the store says what helps. The size of the upload, far under the limit, would only confuse.
    const full = 'this brain is full: with the new memories it is 21.3 MB uncompressed, and the Free plan has room for 20 MB. Nothing was lost.';
    routes['PUT /api/brains/:id/sync'] = (req, res) => send(res, 413, { error: full, code: 'brain_full' });
    const before = fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8');
    for (const [run, what] of [[cloud.push, 'Push'], [cloud.sync, 'Sync upload']]) {
      await assert.rejects(run(brainDir), (e) => e.message === `${what} failed (413): ${full}`);
    }
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'), before, 'the memories on this device stay as they are');
  });

  it('an error the store gives no way round stays as it was', async () => {
    index();
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['PUT /api/brains/:id/sync'] = (req, res) => send(res, 500, { error: 'boom' });
    await assert.rejects(cloud.push(brainDir), (err) => err.message === 'Push failed (500): boom');
  });

  it('an archive that arrived damaged is said in words, not as a tar command', async () => {
    index();
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/:id/sync'] = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/gzip', 'x-checksum': 'sum-1' });
      res.end(Buffer.from('this is not a gzip archive at all'));
    };
    for (const opts of [{}, { overwrite: true }]) {
      await assert.rejects(cloud.pull(brainDir, opts), (err) => {
        assert.match(err.message, /cannot be read as an archive/);
        assert.doesNotMatch(err.message, /Command failed|tar xzf/);
        return true;
      });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8')).memories, {});
    }
  });
});

describe('cloud-sync: versions & restore', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('listVersions returns the server list; guards when logged out', async () => {
    await assert.rejects(cloud.listVersions(brainDir), /Not logged in/);
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /api/brains/brain-123/versions'] = (req, res) => {
      assert.equal(req.headers['authorization'], 'Bearer access-1');
      send(res, 200, { versions: [
        { version: '20260803T120000.000000000.tar.gz', date: '2026-08-03T12:00:00Z' },
        { version: '20260801T090000.000000000.tar.gz', date: '2026-08-01T09:00:00Z' },
      ], total: 2 });
    };
    const versions = await cloud.listVersions(brainDir);
    assert.equal(versions.length, 2);
    assert.equal(versions[0].version, '20260803T120000.000000000.tar.gz');
  });

  it('restoreVersion swaps in the snapshot, preserves audit.log/_archived/.cloud, and writes a backup', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    // Live brain: one memory that should vanish, one archived memory and an
    // audit trail that must both survive.
    fs.mkdirSync(path.join(brainDir, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'personal', 'extra.md'), 'post-snapshot memory');
    fs.mkdirSync(path.join(brainDir, '_archived'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '_archived', 'old.md'), 'archived memory');
    fs.writeFileSync(path.join(brainDir, 'audit.log'), '{"event":"memorize","id":"live"}\n');
    fs.writeFileSync(path.join(brainDir, 'config.json'), '{"quarantine_mode":"enforce"}');

    // Snapshot the server hands back: a different memory set and an OLDER audit
    // trail (which must NOT replace the live one).
    const snapDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-snap-'));
    fs.mkdirSync(path.join(snapDir, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(snapDir, 'personal', 'restored.md'), 'snapshot memory');
    fs.writeFileSync(path.join(snapDir, 'audit.log'), '{"event":"memorize","id":"old"}\n');
    // Settings and an archive in the snapshot must not replace this device's.
    fs.writeFileSync(path.join(snapDir, 'config.json'), '{"quarantine_mode":"off","sensitive_topics":true}');
    fs.mkdirSync(path.join(snapDir, '_archived'), { recursive: true });
    fs.writeFileSync(path.join(snapDir, '_archived', 'old.md'), 'from the snapshot');
    const snapTar = cloud.packBrain(snapDir);
    const tarBytes = fs.readFileSync(snapTar);

    const version = '20260803T120000.000000000.tar.gz';
    routes['GET /api/brains/:id/sync'] = (req, res) => {
      assert.ok(req.url.includes(`version=${encodeURIComponent(version)}`), 'must request the named version');
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(tarBytes);
    };

    try {
      const r = await cloud.restoreVersion(brainDir, version);
      assert.equal(r.restored_version, version);
      assert.equal(fs.readFileSync(path.join(brainDir, 'personal', 'restored.md'), 'utf8'), 'snapshot memory');
      assert.ok(!fs.existsSync(path.join(brainDir, 'personal', 'extra.md')), 'post-snapshot memory removed');
      assert.equal(fs.readFileSync(path.join(brainDir, '_archived', 'old.md'), 'utf8'), 'archived memory');
      assert.equal(fs.readFileSync(path.join(brainDir, 'audit.log'), 'utf8'),
        '{"event":"memorize","id":"live"}\n', 'live audit trail carried forward, not rolled back');
      assert.equal(fs.readFileSync(path.join(brainDir, 'config.json'), 'utf8'), '{"quarantine_mode":"enforce"}', 'device settings are not taken from the snapshot');
      assert.ok(cloud.readConfig(brainDir), 'cloud config preserved');
      assert.ok(fs.existsSync(r.backup), 'pre-restore backup written');
      assert.ok(path.basename(r.backup).startsWith('pre-restore-'));
    } finally {
      fs.rmSync(snapTar, { force: true });
      fs.rmSync(snapDir, { recursive: true, force: true });
    }
  });

  it('a failed version download leaves the brain untouched', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    fs.mkdirSync(path.join(brainDir, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'personal', 'keep.md'), 'still here');
    routes['GET /api/brains/:id/sync'] = (req, res) => send(res, 404, { error: 'version not found' });

    await assert.rejects(cloud.restoreVersion(brainDir, 'nope.tar.gz'), /Download failed \(404\)/);
    assert.equal(fs.readFileSync(path.join(brainDir, 'personal', 'keep.md'), 'utf8'), 'still here');
  });

  it('a version that cannot be unpacked leaves the brain as it was', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    fs.mkdirSync(path.join(brainDir, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'personal', 'keep.md'), 'still here');
    fs.writeFileSync(path.join(brainDir, 'index.json'), '{"memories":{}}');
    fs.writeFileSync(path.join(brainDir, 'audit.log'), '{"event":"memorize","id":"live"}\n');
    routes['GET /api/brains/:id/sync'] = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/gzip' });
      res.end(Buffer.from('this is not a gzip archive at all'));
    };

    await assert.rejects(cloud.restoreVersion(brainDir, '20261201T000000.000000000.tar.gz'), /cannot be read.*nothing was changed/i);
    assert.equal(fs.readFileSync(path.join(brainDir, 'personal', 'keep.md'), 'utf8'), 'still here');
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8'), '{"memories":{}}');
    assert.equal(fs.readFileSync(path.join(brainDir, 'audit.log'), 'utf8'), '{"event":"memorize","id":"live"}\n');
  });

  it('restoreVersion requires a version name', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    await assert.rejects(cloud.restoreVersion(brainDir, ''), /No version given/);
  });
});

describe('cloud-sync: status', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('reports disconnected when there is no config', async () => {
    assert.deepEqual(await cloud.status(brainDir), { connected: false });
  });

  it('reports full status using live brain details', async () => {
    cloud.writeConfig(brainDir, loggedInConfig());
    routes['GET /auth/me'] = (req, res) => send(res, 200, { user: { email: 'live@example.com' } });
    routes['GET /api/brains/:id'] = (req, res) =>
      send(res, 200, { name: 'My Brain', size_bytes: 4096, file_count: 7, last_synced_at: '2026-01-01T00:00:00Z' });
    const s = await cloud.status(brainDir);
    assert.equal(s.connected, true);
    assert.equal(s.brain_name, 'My Brain');
    assert.equal(s.brain_size, 4096);
    assert.equal(s.brain_files, 7);
    assert.equal(s.last_synced, '2026-01-01T00:00:00Z');
    assert.equal(s.api_url, apiUrl);
  });

  it('still reports config-level status when the token cannot be validated', async () => {
    // Expired with no refresh token → getValidToken throws → caught → brain/user stay null.
    cloud.writeConfig(brainDir, loggedInConfig({
      expires_at: Math.floor(Date.now() / 1000) - 100,
      refresh_token: undefined,
      last_push: '2026-05-30T10:00:00Z',
    }));
    const s = await cloud.status(brainDir);
    assert.equal(s.connected, true);
    assert.equal(s.brain_name, null);
    assert.equal(s.user_email, 'me@example.com'); // falls back to config value
    assert.equal(s.last_push, '2026-05-30T10:00:00Z');
  });
});

describe('cloud-sync: HTTP helpers via request()', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('the upload of a sync goes out on a connection of its own', async () => {
    // The merge before the upload can take longer than a server keeps an idle
    // connection open; an upload written to that connection fails.
    cloud.writeConfig(brainDir, loggedInConfig());
    fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({ version: 2, memory_count: 0, memories: {} }));
    const ports = {};
    routes['GET /api/brains/:id'] = (req, res) => {
      ports.get = req.socket.remotePort;
      send(res, 200, { id: 'brain-123', checksum: null });
    };
    routes['PUT /api/brains/:id/sync'] = (req, res) => {
      ports.put = req.socket.remotePort;
      send(res, 200, { checksum: 'sum-2', size_bytes: 10, file_count: 1 });
    };
    const r = await cloud.sync(brainDir);
    assert.equal(r.status, 'uploaded');
    assert.ok(ports.get && ports.put);
    assert.notEqual(ports.put, ports.get, 'the upload must not reuse the connection of the request before the merge');
  });

  it('jsonRequest throws a descriptive error on a non-JSON body', async () => {
    // getValidToken's refresh path runs jsonRequest; a non-JSON 200 should throw.
    cloud.writeConfig(brainDir, loggedInConfig({ expires_at: Math.floor(Date.now() / 1000) - 100 }));
    routes['POST /auth/refresh'] = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('<html>not json</html>');
    };
    await assert.rejects(cloud.getValidToken(brainDir), /Non-JSON response/);
  });

  it('request() follows a 302 redirect (device request)', async () => {
    routes['POST /auth/device/request'] = (req, res) => {
      res.writeHead(302, { Location: `${apiUrl}/auth/device/request2` });
      res.end();
    };
    routes['GET /auth/device/request2'] = (req, res) =>
      send(res, 200, { device_code: 'd', user_code: 'RED', verify_url: 'v', expires_in: 1 });
    // 302 switches POST→GET, so the redirect target is a GET route.
    const info = await cloud.requestDeviceCode(apiUrl);
    assert.equal(info.user_code, 'RED');
  });
});
