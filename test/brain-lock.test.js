/**
 * Two writers must not lose each other's memories. Real processes, because that
 * is where it happens: agents in several windows, hooks, and a sync in the
 * background all write one brain.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { lockBrain, withBrainLock, releaseAll, lockFile } = require('../src/brain-lock');
const { tryLock } = require('../src/process-lock');
const cloud = require('../src/cloud-sync');
const { startReferenceStore } = require('../store/conformance/helpers');

const ROOT = path.join(__dirname, '..');
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
let dir;
const index = () => readJSON(path.join(dir, 'index.json'));
const titles = () => Object.values(index().memories).map((m) => m.title).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-write-'));
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function run(file, args = [], input = '') {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, file), ...args], { env: { ...process.env, HOME: dir, USERPROFILE: dir, BRAIN_DIR: dir, BRAIN_AUTO_SYNC: '0' } });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
const payload = (title, over = {}) => JSON.stringify({ memories: [{ title, type: 'learning', cognitive_type: 'semantic', content: `${title} in full.`, tags: [title.replace(/ /g, '-')], path: `professional/${title.replace(/ /g, '-')}.md`, origin: 'user', ...over }] });
const memorize = async (title, over) => {
  const r = await run('bin/memorize.js', [], payload(title, over));
  assert.equal(r.code, 0, r.err);
  return JSON.parse(r.out).stored[0].id;
};

describe('the write lock', () => {
  it('is held once per process, however often it is nested, and then free', () => {
    const a = lockBrain(dir);
    const b = lockBrain(dir);
    a();
    a(); // releasing twice counts once
    assert.ok(fs.existsSync(lockFile(fs.realpathSync(dir))));
    b();
    assert.ok(!fs.existsSync(lockFile(fs.realpathSync(dir))));
  });

  it('is released when the work fails', () => {
    assert.throws(() => withBrainLock(dir, () => { throw new Error('boom'); }), /boom/);
    assert.equal(withBrainLock(dir, () => 7), 7);
  });

  it('says so, and changes nothing, when it stays taken', () => {
    const other = tryLock(lockFile(dir));
    assert.throws(() => lockBrain(dir, { waitMs: 30 }), (e) => e.code === 'BRAIN_BUSY' && /Nothing was changed/.test(e.message));
    other.release();
    lockBrain(dir)();
  });

  it('is taken over from a process that died', () => {
    fs.mkdirSync(path.join(dir, '.local'));
    fs.writeFileSync(lockFile(dir), JSON.stringify({ pid: spawnSync(process.execPath, ['-e', '']).pid, host: os.hostname(), token: 'x' }));
    lockBrain(dir, { waitMs: 1000 })();
  });

  it('does not stand in the way where there is no brain, or it cannot be written', { skip: process.platform === 'win32' || process.getuid() === 0 }, () => {
    lockBrain(path.join(dir, 'nope'))();
    assert.ok(!fs.existsSync(path.join(dir, 'nope')));
    fs.chmodSync(dir, 0o500);
    try { lockBrain(dir)(); } finally { fs.chmodSync(dir, 0o700); }
  });
});

describe('writers at the same time', () => {
  it('twelve memories saved at once are all kept', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `fact ${String(i).padStart(2, '0')}`);
    await Promise.all(names.map((n) => memorize(n)));
    assert.deepEqual(titles(), names);
    assert.equal(index().memory_count, 12);
    assert.equal(Object.keys(readJSON(path.join(dir, 'search-index.json')).documents || readJSON(path.join(dir, 'search-index.json')).docs).length, 12);
    assert.ok(!fs.existsSync(lockFile(dir)));
  });

  it('every command that changes the brain takes its turn', async () => {
    const ids = {};
    for (const n of ['pin me', 'forget me', 'old', 'new', 'use me', 'use me too', 'unpin me']) ids[n] = await memorize(n);
    ids.pending = await memorize('pending', { origin: 'external' });
    ids.rejected = await memorize('rejected', { origin: 'external' });
    assert.equal((await run('bin/pin.js', [ids['unpin me']])).code, 0);
    const jobs = [
      run('bin/pin.js', [ids['pin me']]), run('bin/unpin.js', [ids['unpin me']]), run('bin/forget.js', [ids['forget me'], '--force']),
      run('bin/supersede.js', [ids.old, '--by', ids.new]), run('bin/reinforce.js', [ids['use me'], ids['use me too']]),
      run('bin/verify.js', ['approve', ids.pending]), run('bin/verify.js', ['reject', ids.rejected]), run('bin/audit.js', ['--rebaseline']),
      run('bin/skill.js', ['add'], '{"name":"first","description":"d","body":"b"}'), run('bin/skill.js', ['add'], '{"name":"second","description":"d","body":"b"}'),
      run('bin/memorize.js', [], payload('meanwhile')),
    ];
    for (const r of await Promise.all(jobs)) assert.equal(r.code, 0, r.err);
    const m = index().memories;
    assert.equal(m[ids['pin me']].pinned, true);
    assert.equal(m[ids['unpin me']].pinned, false);
    assert.equal(m[ids['forget me']], undefined);
    assert.equal(m[ids.old].superseded_by, ids.new);
    assert.equal(m[ids['use me']].access_count, 1);
    assert.equal(m[ids['use me too']].access_count, 1);
    assert.ok(!m[ids.pending].quarantined);
    assert.equal(m[ids.rejected], undefined);
    assert.ok(titles().includes('meanwhile'));
    assert.deepEqual(readJSON(path.join(dir, 'pinned.json')).pins.map((p) => p.id), [ids['pin me']]);
    assert.deepEqual(readJSON(path.join(dir, 'skills-index.json')).skills.map((s) => s.name).sort(), ['first', 'second']);
  });

  it('a session that ends while the brain is busy is recorded all the same', async () => {
    const other = tryLock(lockFile(dir));
    const r = await run('hooks/session-end.mjs', [], '{"session_id":"one"}');
    other.release();
    assert.equal(r.out, '{}');
    assert.equal(r.err, '');
    await run('hooks/session-end.mjs', [], '{"session_id":"two"}');
    assert.deepEqual(readJSON(path.join(dir, 'contexts.json')).sessions.map((s) => s.session_id.replace(/^\d+-/, '')), ['one', 'two']);
  });

  it('a command waiting for its input does not block the others', async () => {
    const slow = spawn(process.execPath, [path.join(ROOT, 'bin/memorize.js')], { env: { ...process.env, BRAIN_DIR: dir } });
    await new Promise((r) => setTimeout(r, 400));
    const started = Date.now();
    await memorize('quick');
    assert.ok(Date.now() - started < 5000);
    slow.kill();
    await new Promise((r) => slow.on('close', r));
  });

  it('reading never waits', async () => {
    await memorize('render deploys');
    const other = tryLock(lockFile(dir));
    for (const [file, args] of [['bin/recall.js', ['render']], ['bin/session-start.js', []], ['bin/review.js', []], ['bin/verify.js', ['list']]]) {
      const started = Date.now();
      assert.equal((await run(file, args)).code, 0, file);
      assert.ok(Date.now() - started < 8000, file);
    }
    other.release();
  });

  it('a sync waits for a slow writer that has already read the index', async () => {
    const ref = await startReferenceStore();
    const far = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-far-'));
    try {
      fs.writeFileSync(path.join(far, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
      for (const d of [dir, far]) await cloud.loginWithToken(d, ref.url, ref.token, { brain: 'slow' });
      await cloud.sync(dir);
      const here = dir;
      dir = far;
      await memorize('from far away');
      await cloud.sync(far);
      dir = here;
      // Reads the index, takes its time, writes it back: any command on a slow disk.
      const script = `
        const fs = require('fs');
        const { withBrainLock } = require(${JSON.stringify(path.join(ROOT, 'src', 'brain-lock.js'))});
        const file = process.argv[1] + '/index.json';
        withBrainLock(process.argv[1], () => {
          const index = JSON.parse(fs.readFileSync(file, 'utf8'));
          process.stdout.write('read');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
          index.note = 'slow';
          fs.writeFileSync(file, JSON.stringify(index));
        });`;
      const slow = spawn(process.execPath, ['-e', script, here]);
      const closed = new Promise((r) => slow.on('close', r));
      await new Promise((r) => slow.stdout.once('data', r));
      await cloud.sync(here);
      await closed;
      assert.deepEqual(titles(), ['from far away']);
      assert.equal(index().note, 'slow');
      await cloud.sync(here);
      await cloud.sync(far);
      assert.equal(Object.keys(readJSON(path.join(far, 'index.json')).memories).length, 1, 'and it was not carried on as a deletion');
    } finally {
      await ref.close();
      fs.rmSync(far, { recursive: true, force: true });
    }
  });

  it('memories that arrive by sync while others are being saved are all kept, here and in the cloud', async () => {
    const ref = await startReferenceStore({ maxBrains: 0 });
    const far = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-far-'));
    try {
      fs.writeFileSync(path.join(far, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
      for (const d of [dir, far]) await cloud.loginWithToken(d, ref.url, ref.token, { brain: 'shared' });
      await cloud.sync(dir);
      const here = dir;
      const expected = [];
      for (let round = 0; round < 6; round++) {
        dir = far;
        await memorize(`far ${round}`);
        await cloud.sync(far);
        dir = here;
        expected.push(`far ${round}`);
        // Saves start before, during and after the merge.
        const saves = [0, 1, 2, 3].map(async (i) => {
          await new Promise((r) => setTimeout(r, i * 30));
          expected.push(`near ${round} ${i}`);
          await memorize(`near ${round} ${i}`);
        });
        await Promise.all([cloud.sync(here), ...saves]);
      }
      await cloud.sync(here);
      assert.deepEqual(titles(), expected.sort());
      await cloud.sync(far);
      assert.deepEqual(Object.values(readJSON(path.join(far, 'index.json')).memories).map((m) => m.title).sort(), expected);
      for (const m of Object.values(index().memories)) assert.ok(fs.existsSync(path.join(here, m.path)), m.path);
    } finally {
      await ref.close();
      fs.rmSync(far, { recursive: true, force: true });
    }
  });
});

describe('a process that outlives its commands', () => {
  it('releaseAll gives back a lock a command left behind, so the next one is not nested', () => {
    lockBrain(dir); // a command that stopped early: never released
    assert.ok(fs.existsSync(lockFile(fs.realpathSync(dir))));
    assert.equal(releaseAll(), 1);
    assert.ok(!fs.existsSync(lockFile(fs.realpathSync(dir))), 'the lock file is gone');
    assert.equal(releaseAll(), 0);
    // Taken afresh, and released by its own release: not counted as nested.
    const release = lockBrain(dir);
    assert.ok(fs.existsSync(lockFile(fs.realpathSync(dir))));
    release();
    assert.ok(!fs.existsSync(lockFile(fs.realpathSync(dir))));
  });

  it('memorize exports main(input), which runs without stdin', async () => {
    const { main } = require('../bin/memorize.js');
    const saved = { dir: process.env.BRAIN_DIR, argv: process.argv, log: console.log, home: process.env.HOME };
    const out = [];
    process.env.BRAIN_DIR = dir;
    process.env.HOME = dir;
    process.argv = [process.execPath, 'memorize.js'];
    console.log = (s) => out.push(s);
    try {
      await main(payload('in process'));
    } finally {
      console.log = saved.log;
      process.argv = saved.argv;
      if (saved.dir === undefined) delete process.env.BRAIN_DIR; else process.env.BRAIN_DIR = saved.dir;
      if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
      releaseAll();
    }
    assert.equal(JSON.parse(out.join('')).stored.length, 1);
    assert.deepEqual(titles(), ['in process']);
  });
});
