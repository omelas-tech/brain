/**
 * After a memory was erased for good, an upload that takes it out of the store
 * also deletes the store's restore points and this device's sync backups: they
 * still hold it. When this device does not know what the store holds, it used
 * to delete them on every such upload, for ever.
 *
 * It now keeps a record with its login, per brain and account, of the erasures
 * it has seen through, with the checksum of an archive known to hold none of them. An
 * upload that replaces exactly that archive deletes nothing. Everything else
 * deletes as before.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cloud = require('../src/cloud-sync');
const { recordErasure } = require('../src/audit');
const { startReferenceStore } = require('../store/conformance/helpers');

const dirs = [];
function tmp(label) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `brain-purged-${label}-`));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };
const indexOf = (dir) => readJSON(path.join(dir, 'index.json'));
const ids = (dir) => Object.keys(indexOf(dir).memories).sort();

let clock = Date.parse('2026-06-01T00:00:00.000Z');
const tick = () => new Date(clock += 60000).toISOString();

function newBrain(label) {
  const dir = tmp(label);
  writeJSON(path.join(dir, 'index.json'), { version: 2, memory_count: 0, memories: {} });
  writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, archived_count: 0, memories: {} });
  return dir;
}

function add(dir, id) {
  const rel = `professional/${id}.md`;
  const at = tick();
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), `---\nid: ${id}\nlast_accessed: ${at}\n---\n\nThe text of ${id}.\n`);
  const index = indexOf(dir);
  index.memories[id] = { title: id, path: rel, type: 'learning', created: at, last_accessed: at, access_count: 0, strength: 0.7, tags: [] };
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(path.join(dir, 'index.json'), index);
}

/** What `brain forget --deep` leaves: no file, no entry, and the erasure on record. */
function erase(dir, id) {
  const index = indexOf(dir);
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(path.join(dir, 'index.json'), index);
  recordErasure(dir, id);
}

describe('cloud sync: restore points and sync backups after an erasure, when the store\'s state is not known', () => {
  let ref;
  let counter = 0;
  before(async () => { ref = await startReferenceStore({ maxBrains: 0 }); });
  after(async () => { await ref.close(); });

  async function fresh(label, token = ref.token) {
    const dir = newBrain(label);
    await cloud.loginWithToken(dir, ref.url, token);
    await cloud.useBrain(dir, `p${++counter}`, { create: true });
    return dir;
  }
  async function second(label, of) {
    const dir = newBrain(label);
    await cloud.loginWithToken(dir, ref.url, ref.token);
    await cloud.useBrain(dir, cloud.readConfig(of).brain_id);
    return dir;
  }
  const record = (dir) => {
    const config = cloud.readConfig(dir);
    return (config && config.purged && config.purged[config.brain_id]) || null;
  };
  /** Change the record as it is kept on disk. */
  const tamper = (dir, change) => {
    const file = path.join(dir, '.cloud', 'config.json');
    const config = readJSON(file);
    change(config);
    writeJSON(file, config);
  };
  const each = (config, change) => { for (const k of Object.keys(config.purged)) change(config.purged[k]); };
  const versions = async (dir) => (await cloud.listVersions(dir)).length;
  const forgetShared = (dir) => fs.rmSync(path.join(dir, '.cloud', 'base.json'), { force: true });
  const inStore = (dir, name) => execFileSync('tar', ['tzf', '-'], {
    input: ref.store.storage.readArchive(ref.store.users.find('conformance-a').id, cloud.readConfig(dir).brain_id), encoding: 'utf8',
  }).includes(name);
  function keepBackup(dir) {
    const file = path.join(dir, '.cloud', 'backups', 'pre-sync-2026-12-24T101500123Z.tar.gz');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'a backup from after the erasure');
    return file;
  }

  /** A device that erased `mem_secret`, saw the deletion through, and synced twice more. */
  async function erasedAndPurged(label) {
    const a = await fresh(label);
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    erase(a, 'mem_secret');
    assert.equal((await cloud.sync(a)).restore_points, 'purged');
    add(a, 'mem_b');
    await cloud.sync(a);
    add(a, 'mem_c');
    await cloud.sync(a);
    assert.ok(await versions(a) > 0);
    return a;
  }

  it('the deletion is put on record once the store confirmed it, for this brain and account', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    assert.equal(record(a), null, 'nothing was erased yet');
    erase(a, 'mem_secret');
    const synced = await cloud.sync(a);
    assert.equal(synced.restore_points, 'purged');
    const config = cloud.readConfig(a);
    assert.deepEqual(record(a), {
      api_url: config.api_url, user_email: config.user_email, brain_id: config.brain_id,
      erasures: ['mem_secret'], checksum: synced.checksum,
    });
    assert.deepEqual(fs.readdirSync(path.join(a, '.cloud')).sort(), ['base.json', 'config.json', 'removed.json'], 'kept with the login, in no file of its own');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(a, '.cloud', 'config.json')).mode & 0o777, 0o600);
    // Every later upload of this device moves the checksum along.
    add(a, 'mem_b');
    const next = await cloud.sync(a);
    assert.equal(record(a).checksum, next.checksum);
  });

  it('a push that replaces the archive this device uploaded itself deletes nothing, although the shared state is not on record', async () => {
    const a = await erasedAndPurged('a');
    const before = await versions(a);
    const kept = keepBackup(a);
    forgetShared(a);
    add(a, 'mem_d');
    const pushed = await cloud.push(a);
    assert.equal(pushed.restore_points, undefined);
    assert.ok(await versions(a) >= before, 'the restore points are still there');
    assert.ok(fs.existsSync(kept), 'and so are the local backups');
    assert.ok(!fs.existsSync(path.join(a, '.cloud', 'purge.json')));
    assert.equal(record(a).checksum, pushed.checksum);
  });

  it('another device that still held the memory pushed in between: the push is refused, and the sync that follows deletes', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.sync(b);
    erase(a, 'mem_secret');
    assert.equal((await cloud.sync(a)).restore_points, 'purged');
    // B never heard of the erasure and puts its copy over the store's.
    add(b, 'mem_from_b');
    await cloud.push(b, { force: true });
    assert.ok(inStore(a, 'mem_secret'));

    forgetShared(a);
    add(a, 'mem_d');
    await assert.rejects(cloud.push(a), { code: 'PUSH_CONFLICT' });
    assert.ok(inStore(a, 'mem_secret'), 'nothing was uploaded');
    const synced = await cloud.sync(a);
    assert.ok(!ids(a).includes('mem_secret'));
    assert.ok(!inStore(a, 'mem_secret'));
    assert.equal(synced.restore_points, 'purged');
    assert.equal(await versions(a), 0);
  });

  it('the same after this device downloaded that archive: its push replaces an archive that holds the memory, and deletes', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    const b = await second('b', a);
    await cloud.sync(b);
    erase(a, 'mem_secret');
    assert.equal((await cloud.sync(a)).restore_points, 'purged');
    add(b, 'mem_from_b');
    await cloud.push(b, { force: true });

    await cloud.pull(a); // merges, uploads nothing: the store still holds the memory
    assert.ok(inStore(a, 'mem_secret'));
    forgetShared(a);
    const kept = keepBackup(a);
    const pushed = await cloud.push(a);
    assert.equal(pushed.restore_points, 'purged');
    assert.ok(!inStore(a, 'mem_secret'));
    assert.equal(await versions(a), 0);
    assert.ok(!fs.existsSync(kept));
  });

  it('a forced push replaces whatever the store holds, so it deletes as before', async () => {
    const a = await erasedAndPurged('a');
    const kept = keepBackup(a);
    forgetShared(a);
    const pushed = await cloud.push(a, { force: true });
    assert.equal(pushed.restore_points, 'purged');
    assert.equal(await versions(a), 0);
    assert.ok(!fs.existsSync(kept));
    // And with the shared state on record too.
    add(a, 'mem_e');
    await cloud.sync(a);
    forgetShared(a);
    assert.equal((await cloud.push(a, { force: true })).restore_points, 'purged');
  });

  it('an erasure that is not on the record deletes, and is then on it', async () => {
    const a = await erasedAndPurged('a');
    const kept = keepBackup(a);
    erase(a, 'mem_b');
    forgetShared(a);
    const pushed = await cloud.push(a);
    assert.equal(pushed.restore_points, 'purged');
    assert.equal(await versions(a), 0);
    assert.ok(!fs.existsSync(kept));
    assert.deepEqual(record(a).erasures.slice().sort(), ['mem_b', 'mem_secret']);
    assert.equal(record(a).checksum, pushed.checksum);

    // Now both are on it.
    add(a, 'mem_f');
    await cloud.sync(a);
    const again = keepBackup(a);
    forgetShared(a);
    add(a, 'mem_g');
    assert.equal((await cloud.push(a)).restore_points, undefined);
    assert.ok(fs.existsSync(again));
  });

  for (const [name, damage] of [
    ['a record that is not one', (c) => { c.purged = 'yes'; }],
    ['no record', (c) => { delete c.purged; }],
    ['a record made for another account', (c) => each(c, (r) => { r.user_email = 'someone@else.test'; })],
    ['a record made for another store', (c) => each(c, (r) => { r.api_url = 'https://other.example'; })],
    ['a record filed under another brain', (c) => { const [k] = Object.keys(c.purged); c.purged.other = c.purged[k]; delete c.purged[k]; }],
    ['a record whose brain does not match where it is filed', (c) => each(c, (r) => { r.brain_id = 'other'; })],
    ['a record for another archive', (c) => each(c, (r) => { r.checksum = 'f'.repeat(64); })],
    ['a record without its list', (c) => each(c, (r) => { delete r.erasures; })],
    ['a login that does not say whose it is', (c) => { c.user_email = ''; each(c, (r) => { r.user_email = ''; }); }],
  ]) {
    it(`${name}: deletes as before`, async () => {
      const a = await erasedAndPurged('a');
      const kept = keepBackup(a);
      tamper(a, damage);
      forgetShared(a);
      add(a, 'mem_d');
      const pushed = await cloud.push(a);
      assert.equal(pushed.restore_points, 'purged');
      assert.equal(await versions(a), 0);
      assert.ok(!fs.existsSync(kept));
    });
  }

  it('another brain of the account does not inherit the record: the first push into it deletes as before', async () => {
    const a = await erasedAndPurged('a');
    const home = cloud.readConfig(a).brain_id;
    const kept = keepBackup(a);
    await cloud.useBrain(a, `p${++counter}`, { create: true });
    assert.equal(record(a), null);
    const pushed = await cloud.push(a);
    assert.equal(pushed.restore_points, 'purged');
    assert.ok(!fs.existsSync(kept));
    // Each brain has its own entry, and the first one is still there.
    assert.deepEqual(Object.keys(cloud.readConfig(a).purged).sort(), [home, cloud.readConfig(a).brain_id].sort());
  });

  it('a store that did not confirm the deletion: nothing is put on record', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    erase(a, 'mem_secret');
    const storage = ref.store.storage;
    storage.deleteVersions = async () => { throw new Error('disk'); };
    try {
      assert.equal((await cloud.sync(a)).restore_points, 'pending');
      assert.equal(record(a), null);
    } finally { delete storage.deleteVersions; }
    assert.equal((await cloud.sync(a)).restore_points, 'purged');
    assert.deepEqual(record(a).erasures, ['mem_secret']);
  });

  it('a store that cannot delete restore points: nothing is put on record, and the next such push deletes the backups again', async () => {
    const a = await fresh('a');
    add(a, 'mem_keep'); add(a, 'mem_secret');
    await cloud.sync(a);
    erase(a, 'mem_secret');
    const storage = ref.store.storage;
    const { NotFound } = require('../store/lib/storage');
    storage.deleteVersions = async () => { throw new NotFound('not found'); };
    try {
      assert.equal((await cloud.sync(a)).restore_points, 'unsupported');
      assert.equal(record(a), null);
      const kept = keepBackup(a);
      forgetShared(a);
      add(a, 'mem_d');
      assert.equal((await cloud.push(a)).restore_points, 'unsupported');
      assert.ok(!fs.existsSync(kept));
    } finally { delete storage.deleteVersions; }
  });

  it('a memory on the record that is on this device again is taken off it', async () => {
    const a = await erasedAndPurged('a');
    // Put back by hand, from a copy kept elsewhere; the erasure is still on file.
    add(a, 'mem_secret');
    await cloud.sync(a);
    assert.deepEqual(record(a), null, 'it holds no erasure any more');
    erase(a, 'mem_secret');
    forgetShared(a);
    const kept = keepBackup(a);
    const pushed = await cloud.push(a);
    assert.equal(pushed.restore_points, 'purged');
    assert.ok(!fs.existsSync(kept));
  });

  it('logging out removes the record with the login, and a new login starts without one', async () => {
    const a = await erasedAndPurged('a');
    const brain = cloud.readConfig(a).brain_id;
    assert.ok(record(a));
    await cloud.logout(a);
    assert.equal(cloud.readConfig(a), null);
    await cloud.loginWithToken(a, ref.url, ref.token, { brain });
    assert.equal(record(a), null);
  });
});
