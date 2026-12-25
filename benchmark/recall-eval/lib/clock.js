'use strict';
/**
 * A clock the evaluation controls.
 *
 * Recall depends on time: strength decays by the day, a validity window closes
 * on a date, "newest" is a date order. A suite that ran on the real clock
 * would give other numbers every week. So the brain is built and questioned at
 * fixed instants: every memory is stored at "NOW minus its age", and every
 * case is asked at NOW.
 *
 * The engine reads the time through `new Date()` and `Date.now()`; replacing
 * the global `Date` in this process is enough, and nothing in src/ changes.
 */

/** The instant every case is asked at. */
const NOW = Date.UTC(2027, 0, 15, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const RealDate = Date;
let current = null;

class EvalDate extends RealDate {
  constructor(...args) {
    if (args.length === 0 && current != null) super(current);
    else super(...args);
  }

  static now() {
    return current != null ? current : RealDate.now();
  }
}

function install() {
  globalThis.Date = EvalDate;
}

/** Set the clock to `age` days before NOW (0: the evaluation instant). */
function setAge(age) {
  current = NOW - age * DAY;
}

/** A random source that gives the same numbers on every run (memory ids use Math.random). */
function seedRandom(seed) {
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = { NOW, DAY, install, setAge, seedRandom };
