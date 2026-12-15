/**
 * A lock file shared by processes on one machine.
 *
 * Automatic sync made this necessary: a background sync, a manual `brain cloud
 * sync` and several agent sessions can now all reach for the same brain at the
 * same moment. A lock left by a process that died is taken over, so a crash or
 * a power cut never blocks syncing for good.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { retryBusy } = require('./fs-retry');

const DEFAULT_STALE_MS = 30 * 60 * 1000;
const UNREADABLE_GRACE_MS = 10 * 1000; // created, contents not written yet
const GUARD_STALE_MS = 10 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** True when the lock at `file` belongs to nobody who is still running. */
function isStale(file, staleMs = DEFAULT_STALE_MS, now = Date.now()) {
  let stat;
  try { stat = fs.statSync(file); } catch { return false; } // gone: nothing to take over
  const age = now - stat.mtimeMs;
  let holder = null;
  try { holder = JSON.parse(retryBusy(() => fs.readFileSync(file, 'utf8'))); } catch { /* half written, or damaged */ }
  if (!holder || !Number.isInteger(holder.pid) || holder.pid <= 0) return age > UNREADABLE_GRACE_MS;
  // A process id means something only on the machine that wrote it (a brain can
  // sit on a shared drive). Elsewhere only the age can be judged.
  if (holder.host === os.hostname() && !alive(holder.pid)) return true;
  return age > staleMs;
}

/** Remove a stale lock; a guard file keeps two processes from both doing it. */
function takeOver(file, staleMs) {
  const guard = `${file}.takeover`;
  let fd;
  try {
    fd = retryBusy(() => fs.openSync(guard, 'wx', 0o600));
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    try { if (Date.now() - fs.statSync(guard).mtimeMs > GUARD_STALE_MS) retryBusy(() => fs.rmSync(guard, { force: true })); } catch { /* gone */ }
    return;
  }
  try {
    // Look again under the guard: another process may have replaced it already.
    if (isStale(file, staleMs)) retryBusy(() => fs.rmSync(file, { force: true }));
  } finally {
    fs.closeSync(fd);
    retryBusy(() => fs.rmSync(guard, { force: true }));
  }
}

/**
 * Take the lock if it is free. Returns null when somebody holds it.
 *
 * @param {string} file
 * @param {{staleMs?: number}} [opts]
 * @returns {{release: () => void, touch: () => void}|null}
 */
function tryLock(file, opts = {}) {
  const staleMs = opts.staleMs || DEFAULT_STALE_MS;
  const token = crypto.randomBytes(8).toString('hex');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const body = JSON.stringify({ pid: process.pid, host: os.hostname(), token, at: new Date().toISOString() });
      retryBusy(() => fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 }));
      return {
        release() {
          // Only our own lock: it may have been taken over, or removed by a logout.
          try {
            if (JSON.parse(retryBusy(() => fs.readFileSync(file, 'utf8'))).token === token) retryBusy(() => fs.rmSync(file, { force: true }));
          } catch { /* gone */ }
        },
        touch() { try { const t = new Date(); retryBusy(() => fs.utimesSync(file, t, t)); } catch { /* gone */ } },
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      if (attempt > 0 || !isStale(file, staleMs)) return null;
      takeOver(file, staleMs);
    }
  }
  return null;
}

/** Take the lock, waiting up to `waitMs` for it. Returns null when it stays taken. */
async function waitLock(file, opts = {}) {
  const until = Date.now() + (opts.waitMs == null ? 60000 : opts.waitMs);
  for (;;) {
    const lock = tryLock(file, opts);
    if (lock) return lock;
    if (Date.now() >= until) return null;
    await sleep(Math.min(opts.pollMs || 100, Math.max(1, until - Date.now())));
  }
}

/** Whether a running process holds the lock. */
function isHeld(file, opts = {}) {
  return fs.existsSync(file) && !isStale(file, opts.staleMs || DEFAULT_STALE_MS);
}

module.exports = { tryLock, waitLock, isHeld, isStale };
