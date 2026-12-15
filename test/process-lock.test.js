const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { retryBusy, readReplaced } = require('../src/fs-retry');
const { tryLock, waitLock, isHeld, isStale } = require('../src/process-lock');

const MODULE = path.join(__dirname, '..', 'src', 'process-lock.js');

describe('process lock', () => {
  let dir;
  let file;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-lock-')); file = path.join(dir, 'sub', 'x.lock'); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const plant = (holder, ageMs = 0) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof holder === 'string' ? holder : JSON.stringify(holder));
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(file, t, t);
  };
  const deadPid = () => spawnSync(process.execPath, ['-e', '']).pid;

  it('is held once, and free again after release', () => {
    assert.equal(isHeld(file), false);
    const a = tryLock(file);
    assert.ok(a);
    assert.equal(isHeld(file), true);
    assert.equal(tryLock(file), null);
    a.release();
    assert.equal(fs.existsSync(file), false);
    const b = tryLock(file);
    assert.ok(b);
    a.release(); // releasing twice must not free somebody else's lock
    assert.equal(isHeld(file), true);
    b.release();
  });

  it('takes over from a process that died, at once', () => {
    plant({ pid: deadPid(), host: os.hostname(), token: 'x' });
    assert.equal(isHeld(file), false);
    const lock = tryLock(file);
    assert.ok(lock);
    lock.release();
  });

  it('respects a running process until the lock is very old', () => {
    plant({ pid: process.pid, host: os.hostname(), token: 'x' }, 60_000);
    assert.equal(tryLock(file), null);
    plant({ pid: process.pid, host: os.hostname(), token: 'x' }, 3_600_000);
    assert.ok(tryLock(file), 'a process id can be reused after a restart');
  });

  it('judges a lock from another machine by its age only', () => {
    const pid = deadPid();
    plant({ pid, host: 'another-machine', token: 'x' }, 60_000);
    assert.equal(tryLock(file), null);
    plant({ pid, host: 'another-machine', token: 'x' }, 3_600_000);
    assert.ok(tryLock(file));
  });

  it('waits a moment for a half-written lock, then takes it over', () => {
    for (const text of ['', '{"pid":', 'null', '[]', '{"pid":"7"}', '{"pid":-1}']) {
      plant(text);
      assert.equal(isStale(file), false, JSON.stringify(text));
      plant(text, 60_000);
      const lock = tryLock(file);
      assert.ok(lock, JSON.stringify(text));
      lock.release();
    }
  });

  it('touch keeps a long-running holder from looking abandoned', () => {
    const lock = tryLock(file);
    const old = new Date(Date.now() - 3_600_000);
    fs.utimesSync(file, old, old);
    assert.equal(isHeld(file), false);
    lock.touch();
    assert.equal(isHeld(file), true);
    lock.release();
    assert.doesNotThrow(() => { lock.touch(); lock.release(); });
  });

  it('waitLock gets the lock when it is released, and gives up in time when it is not', async () => {
    const a = tryLock(file);
    const started = Date.now();
    assert.equal(await waitLock(file, { waitMs: 80, pollMs: 10 }), null);
    assert.ok(Date.now() - started < 2000);
    setTimeout(() => a.release(), 50);
    const b = await waitLock(file, { waitMs: 5000, pollMs: 10 });
    assert.ok(b);
    b.release();
  });

  it('recovers from a takeover that was itself interrupted', async () => {
    plant({ pid: deadPid(), host: os.hostname(), token: 'x' });
    fs.writeFileSync(`${file}.takeover`, '');
    assert.equal(tryLock(file), null, 'somebody may be busy taking it over');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.takeover`, old, old);
    const lock = await waitLock(file, { waitMs: 2000, pollMs: 10 });
    assert.ok(lock);
    lock.release();
  });

  it('never lets two processes in at once, also while taking over a dead lock', async () => {
    plant({ pid: deadPid(), host: os.hostname(), token: 'x' });
    const log = path.join(dir, 'log');
    const script = `
      const { waitLock } = require(${JSON.stringify(MODULE)});
      const fs = require('fs');
      (async () => {
        for (let i = 0; i < 15; i++) {
          const l = await waitLock(${JSON.stringify(file)}, { waitMs: 60000, pollMs: 1 });
          fs.appendFileSync(${JSON.stringify(log)}, 'in ' + process.pid + '\\n');
          await new Promise((r) => setTimeout(r, Math.random() * 3));
          fs.appendFileSync(${JSON.stringify(log)}, 'out ' + process.pid + '\\n');
          l.release();
        }
      })();`;
    const codes = await Promise.all(Array.from({ length: 8 }, () => new Promise((r) => spawn(process.execPath, ['-e', script], { stdio: 'inherit' }).on('exit', r))));
    assert.deepEqual(codes, Array(8).fill(0));
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(lines.length, 8 * 15 * 2);
    for (let i = 0; i < lines.length; i += 2) assert.equal(lines[i + 1], lines[i].replace('in', 'out'), `overlap at line ${i}`);
  });
});

describe('files Windows refuses for a moment', () => {
  const failing = (times, code) => { let n = 0; const fn = () => { if (n++ < times) throw Object.assign(new Error(code), { code }); return n; }; fn.calls = () => n; return fn; };

  it('tries again on Windows until it passes', () => {
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) assert.equal(retryBusy(failing(4, code), { platform: 'win32' }), 5);
  });
  it('a file being replaced is looked for again on Windows, a missing one is missing', () => {
    const here = path.join(__dirname, 'x');
    assert.equal(readReplaced(here, { platform: 'win32', read: failing(3, 'ENOENT') }), 4);
    const never = failing(Infinity, 'ENOENT');
    assert.throws(() => readReplaced(here, { platform: 'win32', read: never }), { code: 'ENOENT' });
    assert.equal(never.calls(), 8);
    const once = failing(1, 'ENOENT');
    assert.throws(() => readReplaced(here, { platform: 'linux', read: once }), { code: 'ENOENT' });
    assert.equal(once.calls(), 1);
    const noFolder = failing(1, 'ENOENT');
    assert.throws(() => readReplaced(path.join(__dirname, 'nope', 'x'), { platform: 'win32', read: noFolder }), { code: 'ENOENT' });
    assert.equal(noFolder.calls(), 1);
  });
  it('gives up in time when it does not pass', () => {
    const fn = failing(Infinity, 'EPERM');
    assert.throws(() => retryBusy(fn, { platform: 'win32', totalMs: 40 }), { code: 'EPERM' });
    assert.ok(fn.calls() > 1);
  });
  it('other errors, and other systems, fail at once', () => {
    for (const [code, platform] of [['ENOENT', 'win32'], ['EEXIST', 'win32'], ['EPERM', 'linux'], ['EBUSY', 'darwin']]) {
      const fn = failing(1, code);
      assert.throws(() => retryBusy(fn, { platform }), { code });
      assert.equal(fn.calls(), 1);
    }
  });
});
