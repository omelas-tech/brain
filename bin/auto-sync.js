#!/usr/bin/env node

/**
 * The background half of automatic sync: started by `brain` commands and session
 * hooks when the user has turned it on (src/auto-sync.js), never by hand. It has
 * no output; `brain cloud auto` reports how it went.
 */

const { runWorker } = require('../src/auto-sync');
const { getBrainDir } = require('../src/index-manager');

// Tests shorten the waits. Only numbers get through, and only known names.
function timingFromEnv() {
  try { return Object.fromEntries(Object.entries(JSON.parse(process.env.BRAIN_AUTO_SYNC_TIMING || '{}')).filter(([, v]) => Number.isFinite(v))); } catch { return {}; }
}

runWorker(getBrainDir(), { timing: timingFromEnv() }).then(() => process.exit(0), () => process.exit(0));
