'use strict';

/**
 * Which saved copies of a brain to keep.
 *
 * "The last five" was enough while people synced by hand. With automatic sync
 * five copies can all come from one afternoon, so a mistake noticed the next day
 * would have nothing to go back to. This keeps the last few AND the first copy
 * of each recent day: the brain as it stood when that day began. The first, not
 * the latest, because it never changes again however often the day syncs.
 *
 * Days are UTC, so the choice does not depend on the machine's time zone.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {Array<{name: string, time: number|null, size?: number}>} copies
 * @param {Object} opts
 * @param {number} opts.recent    newest copies always kept
 * @param {number} [opts.days=0]  how many days, today included, keep their first copy
 * @param {number} [opts.maxDailyBytes=Infinity] room for the daily copies; the oldest days go first
 * @param {number} [opts.now]
 * @returns {{keep: string[], daily: string[], drop: string[]}} names, each list oldest first;
 *          `daily` is the part of `keep` that is there only for its day
 */
function planRetention(copies, opts) {
  const now = opts.now == null ? Date.now() : opts.now;
  const days = opts.days || 0;
  const maxBytes = opts.maxDailyBytes == null ? Infinity : opts.maxDailyBytes;
  const sorted = [...copies].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const recent = new Set(sorted.slice(Math.max(0, sorted.length - opts.recent)).map((c) => c.name));

  const today = Math.floor(now / DAY_MS);
  const firstOfDay = new Map();
  for (const c of sorted) {
    if (!Number.isFinite(c.time)) continue;
    const day = Math.floor(c.time / DAY_MS);
    // A copy dated after today comes from a clock that was wrong.
    if (day > today || day <= today - days) continue;
    const first = firstOfDay.get(day);
    if (!first || c.time < first.time) firstOfDay.set(day, c);
  }

  const daily = new Set();
  let bytes = 0;
  for (const day of [...firstOfDay.keys()].sort((a, b) => b - a)) {
    const c = firstOfDay.get(day);
    if (recent.has(c.name)) continue; // kept anyway, costs nothing extra
    bytes += c.size || 0;
    if (bytes > maxBytes) break;
    daily.add(c.name);
  }

  const names = sorted.map((c) => c.name);
  return {
    keep: names.filter((n) => recent.has(n) || daily.has(n)),
    daily: names.filter((n) => daily.has(n)),
    drop: names.filter((n) => !recent.has(n) && !daily.has(n)),
  };
}

module.exports = { planRetention, DAY_MS };
