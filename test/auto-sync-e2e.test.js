/**
 * Automatic sync as a user gets it: the real `brain` command, real background
 * processes and hooks, against the reference store. Only the waits are shorter.
 */

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const auto = require('../src/auto-sync');
const cloud = require('../src/cloud-sync');
const { startReferenceStore } = require('../store/conformance/helpers');

const ROOT = path.join(__dirname, '..');
const TIMING = JSON.stringify({ quiet: 400, max_wait: 3000, min_gap: 200, poll: 50 });
// For tests in which other commands run while the background process waits: on a
// slow computer 400 ms are over before the next command has even started.
const WAITS = { env: { BRAIN_AUTO_SYNC_TIMING: JSON.stringify({ quiet: 60000, max_wait: 60000, min_gap: 100, poll: 50 }) } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

let ref;
let tmp;
let uploads; // commits the store accepted
let n = 0;

before(async () => {
  ref = await startReferenceStore({ maxBrains: 0 });
  const { storage } = ref.store;
  const real = storage.commitArchive;
  storage.commitArchive = async function (...a) { const r = await real.apply(this, a); uploads++; return r; };
});
after(() => ref.close());
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-e2e-')); uploads = 0; n++; });
afterEach(async () => {
  // Let background processes finish before their brain disappears.
  for (const d of fs.readdirSync(tmp)) if (fs.existsSync(path.join(tmp, d, '.cloud'))) await idle(path.join(tmp, d)).catch(() => {});
  await remove(tmp);
});

/**
 * Windows keeps a folder busy for a moment after the last process that worked in
 * it has gone, and the background process works in the home folder, which is
 * `tmp` here. rmSync does not try again when the folder itself is busy.
 */
async function remove(dir) {
  for (let tries = 0; ; tries++) {
    try { return fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (err) {
      if (tries >= 100 || !['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(err.code)) throw err;
      await sleep(100);
    }
  }
}
/** How long this computer takes right now to start a process that does nothing. */
const startup = () => { const t = Date.now(); spawnSync(process.execPath, ['-e', '']); return Date.now() - t; };

function run(file, args, dir, { input, env } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const p = spawn(process.execPath, [path.join(ROOT, file), ...args], {
      env: { ...process.env, HOME: tmp, USERPROFILE: tmp, BRAIN_DIR: dir, BRAIN_AUTO_SYNC_TIMING: TIMING, BRAIN_STORE_TOKEN: ref.token, ...env },
    });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, ms: Date.now() - started }));
    p.stdin.on('error', () => {});
    p.stdin.end(input || '');
  });
}
const brain = async (dir, ...args) => {
  const r = await run('bin/brain.js', args, dir);
  assert.equal(r.code, 0, `brain ${args.join(' ')}: ${r.err}${r.out}`);
  return r.out;
};
const memory = (title) => JSON.stringify({ memories: [{ title, type: 'learning', cognitive_type: 'semantic', content: `${title} in full.`, tags: [title.split(' ')[0]], path: `professional/notes/${title.replace(/[^a-z0-9]+/gi, '-')}.md`, strength: 0.7, salience: 0.5, confidence: 0.8, origin: 'user' }] });
const memorize = async (dir, title, opts = {}) => {
  const r = await run('bin/brain.js', ['memorize'], dir, { ...opts, input: memory(title) });
  assert.equal(r.code, 0, r.err);
  return r;
};

async function until(what, check, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${typeof what === 'function' ? what() : what}`);
    await sleep(40);
  }
}
const idle = (dir) => until('the background process to finish', () => !fs.existsSync(path.join(dir, '.cloud', 'auto-worker.lock')));
const settled = (dir) => until(() => `everything to be uploaded: ${JSON.stringify([auto.readPending(dir), auto.readState(dir)])}`, () => !auto.readPending(dir) && !fs.existsSync(path.join(dir, '.cloud', 'auto-worker.lock')));
/** The process id of the background process, once it is there. */
const workerOf = (dir) => until('the background process to start', () => {
  try { return readJSON(path.join(dir, '.cloud', 'auto-worker.lock')).pid; } catch { return null; }
});
const running = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const titles = (dir) => Object.values(readJSON(path.join(dir, 'index.json')).memories).map((m) => m.title).sort();

/** What the store holds, as another device would see it. */
async function inCloud(dir) {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-probe-'));
  try {
    const { brain_id: id } = cloud.readConfig(dir);
    cloud.writeConfig(probe, { ...cloud.readConfig(dir), brain_id: id, base_checksum: undefined, last_pull: undefined, last_push: undefined });
    await cloud.pull(probe, { overwrite: true });
    return titles(probe);
  } finally { fs.rmSync(probe, { recursive: true, force: true }); }
}

async function device(name, { on = true } = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ version: 2, memory_count: 0, memories: {} }));
  await cloud.loginWithToken(dir, ref.url, ref.token, { brain: `e2e-${n}` });
  if (on) await brain(dir, 'cloud', 'auto', 'on');
  return dir;
}

describe('automatic sync, end to end', () => {
  it('sends nothing until it is turned on', async () => {
    const dir = await device('laptop', { on: false });
    await memorize(dir, 'private thought');
    await brain(dir, 'recall', 'thought');
    await sleep(800);
    assert.equal(uploads, 0);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.cloud')), ['config.json']);
    assert.match(await brain(dir, 'cloud', 'auto'), /^Automatic sync: off\n.*auto on/);
    assert.match(await brain(dir, 'cloud', 'status'), /Auto Sync: +off/);
  });

  it('turned on, a saved memory reaches the cloud by itself', async () => {
    const dir = await device('laptop');
    assert.equal(uploads, 1, 'turning it on syncs once');
    await memorize(dir, 'render deploys');
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['render deploys']);
    assert.match(await brain(dir, 'cloud', 'auto', 'status'), /Automatic sync: on, synced just now/);
  });

  it('and arrives on the other device when work starts there', async () => {
    const laptop = await device('laptop');
    const desktop = await device('desktop');
    await memorize(laptop, 'render deploys');
    await settled(laptop);
    auto.patchState(desktop, (s) => { s.last_check -= 16 * 60000; });
    await brain(desktop, 'recall', 'anything');
    await until(() => `the memory to arrive: ${JSON.stringify(auto.readState(desktop))}`, () => titles(desktop).includes('render deploys'));
    await idle(desktop);
    const before = uploads;
    await brain(desktop, 'recall', 'anything'); // looked a moment ago
    await sleep(300);
    assert.equal(uploads, before);
    assert.equal(fs.existsSync(path.join(desktop, '.cloud', 'auto-worker.lock')), false);
  });

  it('a burst of saves becomes one upload', async () => {
    const dir = await device('laptop');
    uploads = 0;
    for (let i = 0; i < 8; i++) await memorize(dir, `fact number ${i}`, WAITS);
    await workerOf(dir);
    assert.equal(uploads, 0, 'it waits while changes keep coming');
    await run('hooks/session-end.mjs', [], dir, { ...WAITS, input: '{"session_id":"s"}' });
    await settled(dir);
    assert.equal(uploads, 1);
    assert.equal((await inCloud(dir)).length, 8);
  });

  it('two devices saving at the same time both end up with everything', async () => {
    const a = await device('laptop');
    const b = await device('desktop');
    await Promise.all([0, 1, 2, 3].flatMap((i) => [[a, 'laptop'], [b, 'desktop']].map(([d, who]) => sleep(i * 250).then(() => memorize(d, `${who} fact ${i}`)))));
    await Promise.all([settled(a), settled(b)]);
    await brain(a, 'cloud', 'sync');
    await brain(b, 'cloud', 'sync');
    await brain(a, 'cloud', 'sync');
    assert.deepEqual(titles(a), titles(b));
    assert.deepEqual(await inCloud(a), titles(a));
    // Saves on ONE device ran one after another; none may be missing.
    assert.equal(titles(a).length, 8);
  });

  it('does not hold up the command, even when the store does not answer', async () => {
    const dir = await device('laptop');
    const { storage } = ref.store;
    const real = storage.commitArchive;
    let release;
    storage.commitArchive = async function (...a) { await new Promise((r) => { release = r; }); return real.apply(this, a); };
    try {
      await memorize(dir, 'first');
      await until('an upload to hang', () => release);
      const { ms } = await memorize(dir, 'second');
      assert.ok(ms < 3000, `took ${ms} ms`);
    } finally { storage.commitArchive = real; if (release) release(); }
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['first', 'second'], 'and the second one is not forgotten');
  });

  it('offline: keeps working, says nothing, catches up later', async () => {
    const dir = await device('laptop');
    const config = cloud.readConfig(dir);
    const offline = 'http://127.0.0.1:9'; // nothing listens there
    const point = (url) => {
      cloud.writeConfig(dir, { ...cloud.readConfig(dir), api_url: url });
      fs.writeFileSync(path.join(dir, '.cloud', 'auto.json'), JSON.stringify({ enabled: true, brain_id: config.brain_id, api_url: url }));
    };
    point(offline);
    const r = await memorize(dir, 'written on a train');
    assert.equal(r.err, '');
    await until('the attempt to fail', () => auto.readState(dir).error);
    await idle(dir);
    assert.equal(auto.readState(dir).error.kind, 'offline');
    assert.equal(JSON.parse(await brain(dir, 'session-start')).sync_attention, undefined);
    assert.ok(auto.readPending(dir));
    point(ref.url);
    auto.patchState(dir, (s) => { s.next_attempt = Date.now() - 1; }); // the minute has passed
    await brain(dir, 'recall', 'train');
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['written on a train']);
    assert.equal(auto.readState(dir).error, undefined);
  });

  it('signed out: says so once it needs the user, and works again after a login', async () => {
    const dir = await device('laptop');
    cloud.writeConfig(dir, { ...cloud.readConfig(dir), access_token: 'bst_revoked' });
    await memorize(dir, 'kept safe');
    await until('the attempt to fail', () => auto.readState(dir).error);
    await idle(dir);
    const payload = JSON.parse(await brain(dir, 'session-start'));
    assert.equal(payload.sync_attention.kind, 'login');
    assert.match(payload.sync_attention.message, /brain cloud login/);
    assert.match(await brain(dir, 'cloud', 'auto'), /stopped.*\n.*signed out/);
    const out = await brain(dir, 'cloud', 'login', '--api-url', ref.url, '--brain', `e2e-${n}`);
    assert.match(out, /Automatic sync is on/);
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['kept safe']);
    assert.equal(JSON.parse(await brain(dir, 'session-start')).sync_attention, undefined);
  });

  it('a background process killed halfway blocks nothing', async () => {
    const dir = await device('laptop');
    const { storage } = ref.store;
    const real = storage.commitArchive;
    let hanging = false;
    storage.commitArchive = async () => { hanging = true; await sleep(300); throw new Error('gone'); };
    await memorize(dir, 'first');
    await until('the upload to start', () => hanging);
    const { pid } = readJSON(path.join(dir, '.cloud', 'auto-worker.lock'));
    assert.notEqual(pid, process.pid);
    process.kill(pid, 'SIGKILL');
    storage.commitArchive = real;
    assert.ok(fs.existsSync(path.join(dir, '.cloud', 'sync.lock')), 'it died holding both locks');
    await memorize(dir, 'second');
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['first', 'second']);
  });

  it('switching brains never mixes them', async () => {
    const dir = await device('laptop');
    await memorize(dir, 'work secret');
    await settled(dir);
    const out = await brain(dir, 'cloud', 'use', `family-${n}`, '--create');
    assert.match(out, /off for this one/);
    await memorize(dir, 'another work secret');
    await sleep(700);
    const brains = await cloud.listBrains(dir);
    assert.equal(brains.find((b) => b.linked).checksum, null, 'nothing was sent to the new brain');
    assert.match(await brain(dir, 'cloud', 'auto'), /off for this brain/);
    await brain(dir, 'cloud', 'auto', 'on');
    assert.equal((await inCloud(dir)).length, 2, 'until the user says so');
  });

  it('a logout stops a waiting background process and leaves nothing behind', async () => {
    const dir = await device('laptop');
    uploads = 0;
    await memorize(dir, 'never sent', WAITS);
    const pid = await workerOf(dir);
    await brain(dir, 'cloud', 'logout');
    await until('the background process to stop', () => !running(pid));
    assert.equal(uploads, 0);
    assert.equal(fs.existsSync(path.join(dir, '.cloud')), false);
  });

  it('after a restore it waits for the user instead of deleting from the cloud', async () => {
    const dir = await device('laptop');
    await memorize(dir, 'old and good');
    await settled(dir);
    await memorize(dir, 'newer');
    await settled(dir);
    const points = JSON.parse(await brain(dir, 'restore', '--list', '--from', 'cloud')).restore_points;
    const result = JSON.parse(await brain(dir, 'restore', '--to', points[0].version, '--from', 'cloud'));
    assert.match(result.automatic_sync, /paused/);
    assert.deepEqual(titles(dir), ['old and good']);
    uploads = 0;
    await memorize(dir, 'after the restore');
    await run('hooks/session-end.mjs', [], dir, { input: '{"session_id":"s"}' });
    await sleep(900);
    assert.equal(uploads, 0);
    assert.deepEqual(await inCloud(dir), ['newer', 'old and good'], 'the cloud still has both');
    assert.equal(JSON.parse(await brain(dir, 'session-start')).sync_attention.kind, 'restored');
    await brain(dir, 'cloud', 'sync');
    assert.deepEqual(await inCloud(dir), ['after the restore', 'old and good']);
    await memorize(dir, 'business as usual');
    await settled(dir);
    assert.equal((await inCloud(dir)).length, 3);
  });

  it('a restore that fails leaves automatic sync running', async () => {
    const dir = await device('laptop');
    for (const args of [['--to', 'nope.tar.gz', '--from', 'cloud'], ['--to', 'abc123']]) {
      assert.equal((await run('bin/brain.js', ['restore', ...args], dir)).code, 1);
      assert.equal(auto.readState(dir).paused, undefined);
    }
  });

  it('a damaged brain is not uploaded over the good one', async () => {
    const dir = await device('laptop');
    await memorize(dir, 'precious');
    await settled(dir);
    fs.writeFileSync(path.join(dir, 'index.json'), '{"memories": {');
    auto.trigger(dir, 'end', { start: () => {} });
    await run('bin/auto-sync.js', [], dir);
    assert.equal(auto.readState(dir).error.kind, 'unreadable');
    assert.match(auto.attention(dir).message, /index\.json cannot be read/);
    assert.deepEqual(await inCloud(dir), ['precious']);
  });

  it('a brain that lost most of its memories is not carried to the cloud', async () => {
    const dir = await device('laptop');
    const index = readJSON(path.join(dir, 'index.json'));
    fs.mkdirSync(path.join(dir, 'professional'), { recursive: true });
    for (let i = 0; i < 20; i++) {
      fs.writeFileSync(path.join(dir, 'professional', `m${i}.md`), `---\nid: m${i}\n---\n\nx\n`);
      index.memories[`m${i}`] = { title: `m${i}`, path: `professional/m${i}.md`, created: '2026-06-01T00:00:00.000Z', strength: 0.7 };
    }
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    await brain(dir, 'cloud', 'sync');
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ version: 2, memories: {} }));
    auto.trigger(dir, 'end', { start: () => {} });
    await run('bin/auto-sync.js', [], dir);
    assert.equal(auto.readState(dir).error.kind, 'deletions');
    assert.equal((await inCloud(dir)).length, 20);
  });

  it('pause and resume', async () => {
    const dir = await device('laptop');
    assert.match(await brain(dir, 'cloud', 'auto', 'pause', '--for', '30m'), /paused for 30 minutes/);
    uploads = 0;
    await memorize(dir, 'in the middle of a cleanup');
    await sleep(800);
    assert.equal(uploads, 0);
    assert.match(await brain(dir, 'cloud', 'auto', 'resume'), /running again/);
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['in the middle of a cleanup']);
    for (const bad of ['soon', '0m', '25h', '-5m', '1.5h', '']) {
      assert.equal((await run('bin/brain.js', ['cloud', 'auto', 'pause', '--for', bad], dir)).code, 1, bad);
    }
    assert.match(await brain(dir, 'cloud', 'auto', 'off'), /is off/);
    assert.match(await brain(dir, 'cloud', 'auto', 'off'), /already off/);
    assert.match(await brain(dir, 'cloud', 'auto', 'pause'), /nothing to pause/);
    assert.match(await brain(dir, 'cloud', 'auto', 'resume'), /nothing to resume/);
    assert.equal((await run('bin/brain.js', ['cloud', 'auto', 'sideways'], dir)).code, 1);
  });

  it('login --auto turns it on; a plain login only mentions it', async () => {
    const dir = path.join(tmp, 'fresh');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memories":{}}');
    const login = ['cloud', 'login', '--api-url', ref.url, '--brain', `login-${n}`];
    assert.match(await brain(dir, ...login), /brain cloud auto on/);
    assert.equal(auto.mode(dir), 'off');
    const out = await brain(dir, ...login, '--auto');
    assert.match(out, /✓ Automatic sync is on/);
    assert.match(out, /127\.0\.0\.1/, 'it names where memories go');
    assert.equal(auto.mode(dir), 'on');
  });

  it('auto on without a login fails and turns nothing on', async () => {
    const dir = path.join(tmp, 'nologin');
    fs.mkdirSync(dir);
    const r = await run('bin/brain.js', ['cloud', 'auto', 'on'], dir);
    assert.equal(r.code, 1);
    assert.match(r.err, /Not logged in/);
    assert.equal(fs.existsSync(path.join(dir, '.cloud')), false);
  });

  it('a command that failed starts nothing; BRAIN_AUTO_SYNC=0 neither', async () => {
    const dir = await device('laptop');
    assert.notEqual((await run('bin/brain.js', ['memorize'], dir, { input: 'not json' })).code, 0);
    assert.equal(auto.readPending(dir), null);
    await memorize(dir, 'from a CI job', { env: { BRAIN_AUTO_SYNC: '0' } });
    assert.equal(auto.readPending(dir), null);
    assert.equal(fs.existsSync(path.join(dir, '.cloud', 'auto-worker.lock')), false);
  });

  it('erasing a memory for good also clears the restore points, by itself', async () => {
    const dir = await device('laptop');
    await memorize(dir, 'password hunter2');
    await settled(dir);
    await memorize(dir, 'harmless');
    await settled(dir);
    const index = readJSON(path.join(dir, 'index.json'));
    const id = Object.keys(index.memories).find((k) => index.memories[k].title === 'password hunter2');
    fs.rmSync(path.join(dir, index.memories[id].path));
    delete index.memories[id];
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    await brain(dir, 'audit', '--erase', id);
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['harmless']);
    assert.deepEqual(await cloud.listVersions(dir), []);
  });
});

describe('automatic sync through the session hooks', () => {
  it('a session end uploads without waiting for quiet, and the hook returns at once', async () => {
    const dir = await device('laptop');
    await memorize(dir, 'just before closing', WAITS);
    // A busy test machine can take a second to start any process: that is not the hook's time.
    const empty = startup();
    const r = await run('hooks/session-end.mjs', [], dir, { ...WAITS, input: '{"session_id":"s1","cwd":"/x/proj"}' });
    assert.equal(r.code, 0);
    assert.equal(r.out, '{}');
    assert.ok(r.ms - empty < 1500, `the host allows 1.5 s for this hook, it took ${r.ms} ms (${empty} ms of them to start a process)`);
    await settled(dir);
    assert.deepEqual(await inCloud(dir), ['just before closing']);
  });

  it('a session start fetches news in the background and shows what needs the user', async () => {
    const laptop = await device('laptop');
    const desktop = await device('desktop');
    await memorize(laptop, 'from the laptop');
    await settled(laptop);
    auto.patchState(desktop, (s) => { s.last_check -= 3 * 60000; });
    const quiet = await run('hooks/session-start.mjs', [], desktop, { input: '{}' });
    assert.ok(!quiet.out.includes('☁️'));
    await until('the memory to arrive', () => titles(desktop).includes('from the laptop'));
    await idle(desktop);
    auto.noteFailure(desktop, Object.assign(new Error('full'), { status: 413 }));
    const loud = JSON.parse((await run('hooks/session-start.mjs', [], desktop, { input: '{}' })).out);
    assert.match(loud.hookSpecificOutput.additionalContext, /☁️ Automatic sync stopped because Brain Cloud is full/);
  });

  it('with automatic sync off the hooks do not touch the network or the folder', async () => {
    const dir = await device('laptop', { on: false });
    await run('hooks/session-start.mjs', [], dir, { input: '{}' });
    await run('hooks/session-end.mjs', [], dir, { input: '{}' });
    await sleep(500);
    assert.equal(uploads, 0);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.cloud')), ['config.json']);
  });
});
