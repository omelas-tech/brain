/**
 * What syncing in the background asks of the sync engine: several processes at
 * once, logins that change halfway, and erased memories in older copies.
 */

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const cloud = require('../src/cloud-sync');
const merge = require('../src/cloud-merge');
const { tryLock } = require('../src/process-lock');
const { startReferenceStore } = require('../store/conformance/helpers');

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };

function newBrain(memories = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-bg-'));
  dirs.push(dir);
  writeJSON(path.join(dir, 'index.json'), { version: 2, memory_count: 0, memories: {} });
  writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, memories: {} });
  for (const id of memories) add(dir, id);
  return dir;
}
function add(dir, id, text = `text of ${id}`) {
  const index = readJSON(path.join(dir, 'index.json'));
  const rel = `professional/${id}.md`;
  fs.mkdirSync(path.join(dir, 'professional'), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), `---\nid: ${id}\n---\n\n${text}\n`);
  index.memories[id] = { title: id, path: rel, created: '2026-06-01T00:00:00.000Z', last_accessed: '2026-06-01T00:00:00.000Z', strength: 0.7 };
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(path.join(dir, 'index.json'), index);
}
function remove(dir, id) {
  const index = readJSON(path.join(dir, 'index.json'));
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  writeJSON(path.join(dir, 'index.json'), index);
}
/** What `/brain:forget --deep` leaves: no memory, and an event with only its id. */
function erase(dir, id) {
  remove(dir, id);
  fs.appendFileSync(path.join(dir, 'audit.log'), JSON.stringify({ ts: new Date().toISOString(), event: 'erase', id }) + '\n');
}
const ids = (dir) => Object.keys(readJSON(path.join(dir, 'index.json')).memories).sort();
const cfg = (dir) => path.join(dir, '.cloud', 'config.json');

describe('one login, several processes', () => {
  let server;
  let url;
  let handler;
  before(async () => {
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => handler(req, res, Buffer.concat(chunks).toString()));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => { server.close(r); server.closeAllConnections?.(); }));
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const expired = () => {
    const dir = newBrain();
    cloud.writeConfig(dir, { api_url: url, access_token: 'old', refresh_token: 'r1', expires_at: 1, brain_id: 'b' });
    return dir;
  };

  it('a refresh token is used once, however many processes need one', async () => {
    const dir = expired();
    let current = 'r1';
    let refreshes = 0;
    handler = (req, res, body) => {
      const used = JSON.parse(body).refresh_token;
      refreshes++;
      if (used !== current) return json(res, 401, { error: 'reused: session ended' });
      current = `r${refreshes + 1}`;
      return setTimeout(() => json(res, 200, { access_token: `a${refreshes}`, refresh_token: current, expires_at: Math.floor(Date.now() / 1000) + 3600 }), 100);
    };
    const script = `require(${JSON.stringify(require.resolve('../src/cloud-sync'))}).getValidToken(process.argv[1]).then((t) => console.log(t), (e) => { console.log('FAILED ' + e.message); })`;
    const run = () => new Promise((resolve) => {
      const p = spawn(process.execPath, ['-e', script, dir]);
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('close', () => resolve(out.trim()));
    });
    const tokens = await Promise.all(Array.from({ length: 6 }, run));
    assert.deepEqual(tokens, Array(6).fill('a1'));
    assert.equal(refreshes, 1);
    assert.equal(cloud.readConfig(dir).refresh_token, 'r2');
  });

  it('a server in trouble is not a lost session', async () => {
    for (const status of [429, 500, 503]) {
      handler = (req, res) => json(res, status, { error: 'x' });
      await assert.rejects(cloud.getValidToken(expired()), (e) => e.status === status && e.code !== 'NEEDS_LOGIN');
    }
    for (const status of [400, 401, 403]) {
      handler = (req, res) => json(res, status, { error: 'x' });
      await assert.rejects(cloud.getValidToken(expired()), (e) => e.code === 'NEEDS_LOGIN');
    }
    handler = (req, res) => { res.writeHead(502); res.end('<html>'); };
    await assert.rejects(cloud.getValidToken(expired()), (e) => e.code !== 'NEEDS_LOGIN');
  });

  it('says it is busy when another process holds the renewal, and asks nobody to log in', async () => {
    const dir = expired();
    const lock = tryLock(path.join(dir, '.cloud', 'token.lock'));
    handler = () => assert.fail('a second refresh was sent');
    const realNow = Date.now;
    const skip = setInterval(() => { const t = Date.now() + 5000; Date.now = () => t; }, 20); // do not wait for real
    try {
      await assert.rejects(cloud.getValidToken(dir), (e) => e.code === 'SYNC_BUSY');
    } finally { clearInterval(skip); Date.now = realNow; lock.release(); }
  });

  it('a logout during the refresh stays a logout', async () => {
    const dir = expired();
    handler = (req, res) => { cloud.logout(dir); json(res, 200, { access_token: 'a', refresh_token: 'r', expires_at: 9e9 }); };
    await assert.rejects(cloud.getValidToken(dir), (e) => e.code === 'NEEDS_LOGIN');
    assert.equal(fs.existsSync(cfg(dir)), false);
  });

  it('a logout succeeds while another process is writing in the same folder', async () => {
    const script = `
      const fs = require('fs');
      const end = Date.now() + 250;
      process.stdout.write('go');
      for (let i = 0; Date.now() < end; i++) try { fs.writeFileSync(process.argv[1] + '/.cloud/f' + (i % 50), 'x'); } catch {}`;
    for (let i = 0; i < 8; i++) {
      const dir = expired();
      const busy = spawn(process.execPath, ['-e', script, dir]);
      const closed = new Promise((r) => busy.on('close', r));
      await new Promise((r) => busy.stdout.once('data', r));
      cloud.logout(dir);
      assert.equal(cloud.readConfig(dir), null);
      await closed;
      assert.equal(fs.existsSync(path.join(dir, '.cloud')), false);
    }
  });

  it('a new login during the refresh wins', async () => {
    const dir = expired();
    handler = (req, res) => {
      cloud.writeConfig(dir, { api_url: url, access_token: 'new', refresh_token: 'new-r', expires_at: 9e9, brain_id: 'b' });
      json(res, 200, { access_token: 'stale', refresh_token: 'stale-r', expires_at: 9e9 });
    };
    assert.equal(await cloud.getValidToken(dir), 'new');
    assert.equal(cloud.readConfig(dir).refresh_token, 'new-r');
  });

  it('a reader never sees half a login file', async () => {
    const dir = newBrain();
    const config = { api_url: url, access_token: 'x'.repeat(50000), brain_id: 'b' };
    cloud.writeConfig(dir, config);
    const script = `const c = require(${JSON.stringify(require.resolve('../src/cloud-sync'))}); for (let i = 0; i < 300; i++) c.writeConfig(process.argv[1], { api_url: 'x', access_token: 'x'.repeat(50000), brain_id: 'b' });`;
    const p = spawn(process.execPath, ['-e', script, dir]);
    let done = false;
    let code;
    p.on('close', (c) => { code = c; done = true; });
    let reads = 0;
    while (!done) {
      assert.ok(cloud.readConfig(dir), `read ${reads} saw no login`);
      if (++reads % 50 === 0) await new Promise((r) => setImmediate(r));
    }
    assert.equal(code, 0, 'a reader never makes a write fail');
    assert.ok(reads > 100);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.cloud')), ['config.json']);
  });
});

describe('syncing in the background', () => {
  let ref;
  let home; // the store's account is shared; each test uses its own brain in it
  let n = 0;
  before(async () => { ref = await startReferenceStore({ maxBrains: 0 }); });
  after(() => ref.close());
  beforeEach(() => { home = `brain-${++n}`; });
  const device = async (memories) => { const d = newBrain(memories); await cloud.loginWithToken(d, ref.url, ref.token, { brain: home }); return d; };
  const versions = async (dir) => (await cloud.listVersions(dir)).length;

  it('two syncs of one brain take turns', async () => {
    const dir = await device(['a']);
    const results = await Promise.all([cloud.sync(dir), cloud.sync(dir), cloud.push(dir), cloud.pull(dir)]);
    assert.equal(results[0].status, 'uploaded');
    assert.equal(results[1].status, 'in_sync');
    assert.equal(fs.existsSync(path.join(dir, '.cloud', 'sync.lock')), false);
  });

  it('says so when another sync does not finish, and frees the lock after an error', async () => {
    const dir = await device(['a']);
    const lock = tryLock(path.join(dir, '.cloud', 'sync.lock'));
    await assert.rejects(cloud.sync(dir, { lockWaitMs: 20 }), (e) => e.code === 'SYNC_BUSY');
    lock.release();
    await assert.rejects(cloud.sync(dir, { before() { throw new Error('off'); } }), /off/);
    assert.equal((await cloud.sync(dir, { lockWaitMs: 20 })).status, 'uploaded');
  });

  it('onlyIfRemoteChanged: one small request when there is no news, a full merge when there is', async () => {
    const laptop = await device(['a']);
    await cloud.sync(laptop);
    const desktop = await device();
    await cloud.sync(desktop);
    add(laptop, 'local_only');
    const before = await versions(laptop);
    assert.equal((await cloud.sync(laptop, { onlyIfRemoteChanged: true })).status, 'unchanged');
    assert.equal(await versions(laptop), before);
    add(desktop, 'news');
    await cloud.sync(desktop);
    assert.equal((await cloud.sync(laptop, { onlyIfRemoteChanged: true })).status, 'merged');
    assert.deepEqual(ids(laptop), ['a', 'local_only', 'news']);
  });

  it('strictLocal: a brain that cannot be read is never uploaded', async () => {
    const dir = await device(['a', 'b']);
    await cloud.sync(dir);
    const good = fs.readFileSync(path.join(dir, 'index.json'));
    for (const damage of [() => fs.writeFileSync(path.join(dir, 'index.json'), '{"memor'), () => fs.writeFileSync(path.join(dir, 'index.json'), '{}'), () => fs.rmSync(path.join(dir, 'index.json'))]) {
      damage();
      await assert.rejects(cloud.sync(dir, { strictLocal: true }), (e) => e.code === 'LOCAL_UNREADABLE');
    }
    fs.writeFileSync(path.join(dir, 'index.json'), good);
    assert.equal((await cloud.sync(dir, { strictLocal: true })).status, 'in_sync');
  });

  it('failures carry the status a caller needs', async () => {
    const dir = await device(['a']);
    cloud.writeConfig(dir, { ...cloud.readConfig(dir), access_token: 'bst_wrong' });
    await assert.rejects(cloud.sync(dir), (e) => e.status === 401);
    cloud.writeConfig(dir, { ...cloud.readConfig(dir), access_token: ref.token, brain_id: '00000000-0000-4000-8000-000000000000' });
    await assert.rejects(cloud.sync(dir), (e) => e.status === 404);
  });

  for (const [what, act, check] of [
    ['a logout', (d) => cloud.logout(d), (d) => assert.equal(fs.existsSync(cfg(d)), false, 'no credentials come back')],
    ['a switch to another brain', (d) => cloud.writeConfig(d, { ...cloud.readConfig(d), brain_id: 'other', base_checksum: undefined }), (d) => {
      assert.equal(cloud.readConfig(d).brain_id, 'other');
      assert.equal(cloud.readConfig(d).base_checksum, undefined, 'the old brain\'s state is not recorded as the new one\'s');
    }],
  ]) {
    for (const op of ['sync', 'push', 'pull']) {
      it(`${what} halfway through a ${op} is respected`, async () => {
        const seed = await device(['a']);
        await cloud.sync(seed);
        const dir = await device(op === 'push' ? [] : ['mine']);
        if (op === 'push') { await cloud.sync(dir); add(dir, 'mine'); }
        // Act at the moment the archive reaches, or leaves, the store.
        const storage = ref.store.storage;
        const name = op === 'pull' ? 'readArchive' : 'commitArchive';
        const real = storage[name];
        storage[name] = function (...a) { act(dir); return real.apply(this, a); };
        try {
          await assert.rejects(cloud[op](dir), (e) => e.code === 'LINK_CHANGED');
        } finally { delete storage[name]; assert.equal(storage[name], real); }
        check(dir);
        assert.ok(ids(dir).includes('mine'), 'local memories are untouched');
      });
    }
  }

  describe('erasing for good', () => {
    const holds = async (dir, text) => { // which stored copies contain this text
      const found = [];
      for (const v of await cloud.listVersions(dir)) {
        const into = newBrain();
        fs.writeFileSync(path.join(into, 'v.tgz'), ref.store.storage.readVersion(...owner(dir), v.version));
        cloud.unpackBrain(path.join(into, 'v.tgz'), into);
        if (fs.readdirSync(path.join(into, 'professional')).some((f) => fs.readFileSync(path.join(into, 'professional', f), 'utf8').includes(text))) found.push(v.version);
      }
      return found;
    };
    const owner = (dir) => { const id = cloud.readConfig(dir).brain_id; const users = fs.readdirSync(path.join(ref.dataDir, 'brains')); return [users.find((u) => fs.existsSync(path.join(ref.dataDir, 'brains', u, id))), id]; };

    it('also deletes the earlier copies, in the cloud and here', async () => {
      const dir = await device(['keep']);
      add(dir, 'secret', 'password hunter2');
      await cloud.sync(dir);
      add(dir, 'later');
      await cloud.sync(dir);
      cloud.backupBrain(dir, 'pre-sync');
      fs.writeFileSync(path.join(dir, '.cloud', 'pre-restore-x.tar.gz'), 'old');
      assert.ok((await holds(dir, 'hunter2')).length > 0);
      erase(dir, 'secret');
      const result = await cloud.sync(dir);
      assert.equal(result.restore_points, 'purged');
      assert.equal(await versions(dir), 0);
      assert.deepEqual(fs.readdirSync(path.join(dir, '.cloud')).sort(), ['base.json', 'config.json', 'removed.json']);
      // Once. The next syncs build up new restore points as usual.
      add(dir, 'more');
      assert.equal((await cloud.sync(dir)).restore_points, undefined);
      assert.equal(await versions(dir), 1);
      assert.deepEqual(await holds(dir, 'hunter2'), []);
    });

    it('works through a plain push too', async () => {
      const dir = await device(['a', 'secret']);
      await cloud.push(dir);
      add(dir, 'b');
      await cloud.push(dir);
      erase(dir, 'secret');
      assert.equal((await cloud.push(dir)).restore_points, 'purged');
      assert.equal(await versions(dir), 0);
    });

    it('covers a memory that was forgotten first and erased later', async () => {
      const dir = await device(['a', 'secret']);
      await cloud.sync(dir);
      remove(dir, 'secret');
      writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, memories: { secret: { title: 'secret' } } });
      assert.equal((await cloud.sync(dir)).restore_points, undefined, 'an ordinary forget can be undone');
      writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, memories: {} });
      writeJSON(path.join(dir, '_erased.json'), { version: 1, erasures: [{ erased_id: 'secret' }] });
      assert.equal((await cloud.sync(dir)).restore_points, 'purged');
    });

    it('leaves restore points alone when the memory never reached the cloud', async () => {
      const dir = await device(['a']);
      await cloud.sync(dir);
      add(dir, 'b');
      await cloud.sync(dir);
      add(dir, 'draft');
      erase(dir, 'draft');
      assert.equal((await cloud.sync(dir)).restore_points, undefined);
      assert.equal(await versions(dir), 2);
    });

    it('another device that learns of it does not delete them again', async () => {
      const laptop = await device(['a', 'secret']);
      await cloud.sync(laptop);
      const desktop = await device();
      await cloud.sync(desktop);
      erase(laptop, 'secret');
      assert.equal((await cloud.sync(laptop)).restore_points, 'purged');
      add(laptop, 'b');
      await cloud.sync(laptop);
      const before = await versions(laptop);
      add(desktop, 'c');
      const result = await cloud.sync(desktop);
      assert.equal(result.status, 'merged');
      assert.ok(!ids(desktop).includes('secret'));
      assert.equal(result.restore_points, undefined);
      assert.equal(await versions(laptop), before + 1);
    });

    it('tries again when the deletion did not get through', async () => {
      const dir = await device(['a', 'secret']);
      await cloud.sync(dir);
      erase(dir, 'secret');
      const storage = ref.store.storage;
      storage.deleteVersions = async () => { throw new Error('disk'); };
      const first = await cloud.sync(dir);
      assert.equal(first.status, 'uploaded', 'the sync itself is fine');
      assert.equal(first.restore_points, 'pending');
      delete storage.deleteVersions;
      const second = await cloud.sync(dir); // nothing new to upload
      assert.equal(second.status, 'in_sync');
      assert.equal(second.restore_points, 'purged');
      assert.equal(await versions(dir), 0);
    });

    it('a failed upload deletes nothing', async () => {
      const dir = await device(['a', 'secret']);
      await cloud.sync(dir);
      add(dir, 'b');
      await cloud.sync(dir);
      erase(dir, 'secret');
      const storage = ref.store.storage;
      storage.commitArchive = async () => { throw new Error('disk'); };
      await assert.rejects(cloud.sync(dir), (e) => e.status === 500);
      delete storage.commitArchive;
      assert.equal(await versions(dir), 1);
      assert.equal((await cloud.sync(dir)).restore_points, 'purged');
    });

    it('an older store says it cannot, once', async () => {
      const dir = await device(['a', 'secret']);
      await cloud.sync(dir);
      erase(dir, 'secret');
      const storage = ref.store.storage;
      const { NotFound } = require('../store/lib/storage');
      storage.deleteVersions = async () => { throw new NotFound('not found'); };
      assert.equal((await cloud.sync(dir)).restore_points, 'unsupported');
      delete storage.deleteVersions;
      assert.equal((await cloud.sync(dir)).restore_points, undefined);
    });

    it('a note about one brain never deletes another one\'s restore points', async () => {
      const dir = await device(['a']);
      await cloud.sync(dir);
      add(dir, 'b');
      await cloud.sync(dir);
      writeJSON(path.join(dir, '.cloud', 'purge.json'), { brain_id: 'some-other-brain' });
      assert.equal((await cloud.sync(dir)).restore_points, undefined);
      assert.equal(await versions(dir), 1);
    });
  });

  it('erasedIds reads both records and survives damaged ones', () => {
    const dir = newBrain();
    assert.equal(merge.erasedIds(dir).size, 0);
    fs.writeFileSync(path.join(dir, 'audit.log'), 'garbage\n{"event":"erase","id":"one"}\n{"event":"forget","id":"not_this"}\n{"event":"erase"}\n');
    writeJSON(path.join(dir, '_erased.json'), { erasures: [{ erased_id: 'two' }, null, { erased_id: 7 }] });
    assert.deepEqual([...merge.erasedIds(dir)].sort(), ['one', 'two']);
    fs.writeFileSync(path.join(dir, '_erased.json'), '{');
    assert.deepEqual([...merge.erasedIds(dir)], ['one']);
  });

  it('local backups keep the newest five and the first of each of the last seven days', async () => {
    const dir = await device(['a']);
    const folder = path.join(dir, '.cloud', 'backups');
    fs.mkdirSync(folder, { recursive: true });
    const name = (daysAgo, hour) => `pre-sync-${new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10)}T${hour}0000000Z.tar.gz`;
    for (const d of [9, 7, 6, 1]) for (const h of ['01', '02']) fs.writeFileSync(path.join(folder, name(d, h)), 'x');
    fs.writeFileSync(path.join(folder, 'pre-pull-mine.tar.gz'), 'x');
    for (let i = 0; i < 8; i++) { cloud.backupBrain(dir, 'pre-sync'); await new Promise((r) => setTimeout(r, 3)); }
    const left = fs.readdirSync(folder);
    assert.ok(left.includes(name(6, '01')) && left.includes(name(1, '01')));
    for (const gone of [name(9, '01'), name(7, '01'), name(6, '02'), name(1, '02')]) assert.ok(!left.includes(gone), gone);
    assert.ok(left.includes('pre-pull-mine.tar.gz'), 'other kinds are counted separately');
    assert.ok(left.filter((f) => f.startsWith('pre-sync-')).length <= 5 + 7);
  });
});
