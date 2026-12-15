/**
 * Retry a file operation that Windows refuses for a moment.
 *
 * Windows will not open, replace or delete a file while another process has it
 * open, or while its deletion is still being finished: EPERM, EACCES or EBUSY.
 * It passes within milliseconds. Elsewhere these codes mean a real permission
 * problem, so there the first error counts.
 */

const fs = require('fs');
const path = require('path');

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * @param {() => T} fn  a synchronous file operation
 * @param {{platform?: string, totalMs?: number}} [opts]
 * @returns {T}
 * @template T
 */
function retryBusy(fn, opts = {}) {
  const until = Date.now() + (opts.totalMs == null ? 1000 : opts.totalMs);
  for (let wait = 2; ; wait = Math.min(wait * 2, 50)) {
    try {
      return fn();
    } catch (err) {
      if ((opts.platform || process.platform) !== 'win32' || !BUSY.has(err.code) || Date.now() >= until) throw err;
      pause(wait);
    }
  }
}

/**
 * Read a file that others replace by renaming a new one over it. On Windows the
 * name can be missing for a moment while that happens, so there "missing" is
 * believed only after a few more looks.
 */
function readReplaced(file, opts = {}) {
  const read = opts.read || (() => fs.readFileSync(file, 'utf8'));
  const looks = (opts.platform || process.platform) === 'win32' ? 8 : 1;
  for (let i = 1; ; i++) {
    try {
      return retryBusy(read, opts);
    } catch (err) {
      if (err.code !== 'ENOENT' || i >= looks || !fs.existsSync(path.dirname(file))) throw err;
      pause(5);
    }
  }
}

module.exports = { retryBusy, readReplaced };
