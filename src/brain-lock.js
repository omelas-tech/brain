/**
 * One writer at a time.
 *
 * Every command reads index.json and its sidecar files, changes them in memory
 * and writes them back whole. Two doing that at once means the second drops what
 * the first added. A sync in the background makes it likely: a memory merged in
 * from another device while `brain memorize` was running would vanish from the
 * index, and the next sync would carry that on as a deletion.
 *
 * So whoever rewrites the brain holds this lock from the first read to the last
 * write. It is held for file work only, never while waiting for input, the
 * network or another process. It lives in `.local/`, which never leaves the
 * device. An agent that edits the files directly does not take it; the merge
 * still checks that the index did not move (src/cloud-merge.js, applyPlan).
 */

const fs = require('fs');
const path = require('path');
const { tryLock } = require('./process-lock');

const WAIT_MS = 20 * 1000;
const STALE_MS = 5 * 60 * 1000;
const POLL_MS = 10;
// The brain cannot be written at all: let the command itself say so.
const NOT_WRITABLE = new Set(['EACCES', 'EROFS', 'ENOSPC', 'ENOTDIR', 'EPERM']);

const held = new Map(); // lock file → { lock, depth }, so nested calls in one process do not wait for themselves
let exitHook = false;

function lockFile(brainDir) {
  return path.join(brainDir, '.local', 'write.lock');
}

/**
 * Take the lock, waiting for whoever has it. Blocks the process.
 *
 * @param {string} brainDir
 * @param {{waitMs?: number}} [opts]
 * @returns {() => void} release; also runs when the process exits
 * @throws {Error} code BRAIN_BUSY when the lock stays taken; nothing was written
 */
function lockBrain(brainDir, opts = {}) {
  let root;
  try { root = fs.realpathSync(brainDir); } catch { return () => {}; } // no brain, nothing to protect
  const file = lockFile(root);
  let entry = held.get(file);
  if (entry) entry.depth++;
  else {
    const until = Date.now() + (opts.waitMs == null ? WAIT_MS : opts.waitMs);
    let lock;
    for (;;) {
      try { lock = tryLock(file, { staleMs: STALE_MS }); } catch (err) {
        if (NOT_WRITABLE.has(err.code)) return () => {};
        throw err;
      }
      if (lock) break;
      if (Date.now() >= until) {
        const err = new Error('Another process is writing to the brain. Nothing was changed. Try again in a moment.');
        err.code = 'BRAIN_BUSY';
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
    }
    entry = { lock, depth: 1 };
    held.set(file, entry);
    if (!exitHook) {
      exitHook = true;
      process.on('exit', () => { for (const e of held.values()) e.lock.release(); });
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--entry.depth > 0) return;
    held.delete(file);
    entry.lock.release();
  };
}

/**
 * Release every lock this process still holds. A command that stops early
 * (process.exit on an error path) leaves its lock to the exit hook above. A
 * process that outlives its commands, such as the connector's engine worker,
 * has no exit to rely on: without this the lock file would stay behind, and the
 * next command for that brain in the same process would count as nested and
 * write without holding it. Returns how many were released.
 */
function releaseAll() {
  const n = held.size;
  for (const e of held.values()) {
    try { e.lock.release(); } catch { /* the file is already gone */ }
  }
  held.clear();
  return n;
}

/** Run `fn` (synchronous) while holding the lock. */
function withBrainLock(brainDir, fn, opts) {
  const release = lockBrain(brainDir, opts);
  try { return fn(); } finally { release(); }
}

module.exports = { lockBrain, withBrainLock, releaseAll, lockFile };
