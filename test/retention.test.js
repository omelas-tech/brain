const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { planRetention, DAY_MS } = require('../store/lib/retention');

const NOW = Date.parse('2026-12-15T13:00:00Z');
const at = (time, size = 1) => ({ name: new Date(time).toISOString(), time, size });
const plan = (copies, o = {}) => planRetention(copies, { recent: 5, days: 14, now: NOW, ...o });

describe('which copies of a brain to keep', () => {
  it('keeps everything while there is little', () => {
    assert.deepEqual(plan([]), { keep: [], daily: [], drop: [] });
    const old = [1, 2, 3].map((i) => at(NOW - i * 400 * DAY_MS));
    assert.deepEqual(plan(old).drop, []);
  });

  it('a busy day leaves its first copy and the newest five', () => {
    const copies = Array.from({ length: 200 }, (_, i) => at(NOW - (200 - i) * 60000));
    const { keep, daily, drop } = plan(copies);
    assert.deepEqual(keep, [copies[0], ...copies.slice(-5)].map((c) => c.name));
    assert.deepEqual(daily, [copies[0].name]);
    assert.equal(drop.length, 194);
  });

  it('after weeks of heavy use every one of the last 14 days can be gone back to', () => {
    let copies = [];
    let now;
    for (let h = 0; h <= 40 * 24; h++) {
      now = Date.parse('2026-11-01T00:00:00Z') + h * 3600000;
      copies.push(at(now));
      const { keep } = plan(copies, { now });
      copies = copies.filter((c) => keep.includes(c.name));
      assert.ok(copies.length <= 19);
    }
    const starts = copies.filter((c) => c.time % DAY_MS === 0).map((c) => c.time / DAY_MS);
    assert.deepEqual(starts, Array.from({ length: 14 }, (_, i) => Math.floor(now / DAY_MS) - 13 + i));
  });

  it('counts days in UTC, today included', () => {
    const recent = [5, 4, 3, 2, 1].map((i) => at(NOW - i * 60000));
    const first = Date.parse('2026-12-02T00:00:00Z');
    assert.deepEqual(plan([at(first - 1), at(first), ...recent]).daily, [at(first).name]);
  });

  it('drops the oldest days first when the daily copies get too big', () => {
    const days = Array.from({ length: 10 }, (_, i) => at(NOW - (12 - i) * DAY_MS, 100));
    const recent = [5, 4, 3, 2, 1].map((i) => at(NOW - i * 60000, 1e12));
    assert.deepEqual(plan([...days, ...recent], { maxDailyBytes: 250 }).daily, days.slice(-2).map((c) => c.name));
    assert.deepEqual(plan([...days, ...recent], { maxDailyBytes: 0 }).daily, []);
  });

  it('days: 0 is the plain "last N" rule, and recent: 0 keeps only daily ones', () => {
    const copies = Array.from({ length: 9 }, (_, i) => at(NOW - (9 - i) * 60000));
    assert.equal(plan(copies, { days: 0 }).keep.length, 5);
    assert.deepEqual(plan(copies, { recent: 0 }).keep, [copies[0].name]);
  });

  it('copies without a date, or dated in the future, are not kept for a day', () => {
    const recent = [5, 4, 3, 2, 1].map((i) => at(NOW - i * 60000));
    const odd = [{ name: '0-odd', time: null, size: 1 }, { name: '1-odd', time: NaN }, { name: '2-future', time: NOW + 2 * DAY_MS }];
    assert.deepEqual(plan([...odd, ...recent]).drop, odd.map((c) => c.name));
  });

  it('leaves its input alone and does not care about the order', () => {
    const copies = Array.from({ length: 12 }, (_, i) => at(NOW - i * 7 * 3600000));
    const before = JSON.stringify(copies);
    const a = plan(copies);
    assert.equal(JSON.stringify(copies), before);
    assert.deepEqual(plan([...copies].reverse()), a);
  });
});
