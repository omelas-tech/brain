#!/usr/bin/env node

/**
 * brain sleep — the record around a sleep cycle. It does not run the cycle:
 * that is the agent's work, from commands/brain/sleep.md.
 *
 * Usage:
 *   brain sleep begin [--scope <path>]     Back the brain up before the cycle
 *   brain sleep end [--phases a,b,c]       Record that the cycle finished
 *   brain sleep undo [--backup <name>] [--yes]
 *                                          Put a backup back (without --yes: show what would happen)
 *   brain sleep status                     Past runs and backups on this device
 *
 * Output: JSON.
 */

const { getBrainDir } = require('../src/index-manager');
const sleepRun = require('../src/sleep-run');

const USAGE = 'Usage: brain sleep <begin [--scope P] | end [--phases a,b,c] | undo [--backup NAME] [--yes] | status>';

function parseArgs(argv) {
  const args = { sub: null, scope: null, phases: [], backup: null, yes: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--scope') args.scope = argv[++i] || null;
    else if (a === '--phases') args.phases.push(...String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--backup') args.backup = argv[++i] || null;
    else if (a === '--yes') args.yes = true;
    else if (!a.startsWith('--') && !args.sub) args.sub = a;
  }
  return args;
}

function fail(msg, code) {
  console.error(JSON.stringify({ error: msg, ...(code ? { code } : {}) }));
  process.exit(1);
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const brainDir = getBrainDir();
  try {
    let out;
    if (args.sub === 'begin') out = sleepRun.begin(brainDir, { scope: args.scope || undefined });
    else if (args.sub === 'end') out = sleepRun.end(brainDir, { phases: args.phases });
    else if (args.sub === 'status') out = sleepRun.status(brainDir);
    else if (args.sub === 'undo') {
      if (args.yes) {
        // A brain put back lacks what sleep wrote. To automatic sync that looks
        // like deletions, so it waits for a sync the user runs (as `brain restore` does).
        const auto = require('../src/auto-sync');
        sleepRun.undo(brainDir, { backup: args.backup || undefined }); // throws before pausing if there is nothing to restore
        const before = auto.readState(brainDir).paused;
        const paused = auto.pause(brainDir, { reason: 'restore' });
        try {
          out = sleepRun.undo(brainDir, { backup: args.backup || undefined, apply: true });
        } catch (err) {
          if (paused) auto.patchState(brainDir, (s) => { if (before) s.paused = before; else delete s.paused; });
          throw err;
        }
      } else {
        out = sleepRun.undo(brainDir, { backup: args.backup || undefined });
        out.hint = 'Nothing was changed. Run again with --yes to restore this backup.';
      }
    } else fail(USAGE);
    console.log(JSON.stringify(out, null, 2));
  } catch (err) {
    fail(err.message, err.code);
  }
}

if (require.main === module) main();

module.exports = { main, parseArgs };
