/**
 * Retry a file operation that Windows refuses for a moment.
 *
 * Windows will not open, replace or delete a file while another process has it
 * open, or while its deletion is still being finished: EPERM, EACCES or EBUSY.
 * It passes within milliseconds. Elsewhere these codes mean a real permission
 * problem, so there the first error counts.
 */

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

module.exports = { retryBusy };
