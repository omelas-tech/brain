#!/usr/bin/env node

/**
 * brain audit — anomalous-write scan over audit.log + index + associations.
 *
 * The deterministic forensics pass (OWASP ASI06): finds write bursts,
 * co-tagged low-trust cliques, and quietly-reinforced low-trust memories,
 * and can quarantine what it finds. Run standalone or as sleep Phase 0
 * (the agent runs it and internalizes the JSON, session-start style).
 *
 * Usage:
 *   brain audit [--window 24h|7d] [--apply] [--max-apply N]
 *   brain audit --rebaseline
 *   brain audit --erase <memory_id>
 *
 * --apply flags at most N (default 20) proposed memories per run — an audit
 * can propose broadly but never mass-quarantine; `truncated: true` reports
 * the cut. Every applied flag is itself audited (event: audit_quarantine).
 *
 * --erase is the audit-log step of `/brain:forget --deep`: it strips the
 * erased memory's title and path from every earlier record and appends an
 * `erase` event naming only the id. Sync reads that event so the memory is
 * never taken back from another device, and redacts the other side's copy of
 * the log the same way (src/cloud-merge.js).
 *
 * Output: JSON. Honors BRAIN_DIR.
 */

const fs = require('fs');
const path = require('path');

const { getBrainDir, readIndex, writeIndex, readAssociations } = require('../src/index-manager');
const { lockBrain } = require('../src/brain-lock');
const { appendAudit, recordErasure } = require('../src/audit');
const { runAudit } = require('../src/anomaly');
const { rebaseline } = require('../src/integrity');

/** Parse "24h" / "7d" / bare hours into hours. */
function parseWindow(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d+)(h|d)?$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return m[2] === 'd' ? n * 24 : n;
}

function parseArgs(argv) {
  const args = { windowHours: 24, apply: false, maxApply: 20, rebaseline: false, erase: null };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--window': {
        const value = argv[++i];
        const parsed = parseWindow(value);
        if (parsed) args.windowHours = parsed;
        else args.error = `--window needs a number of hours or days above 0, such as 24h or 7d (got ${JSON.stringify(value === undefined ? '' : value)})`;
        break;
      }
      case '--apply': args.apply = true; break;
      case '--max-apply': {
        const value = argv[++i];
        if (/^\d+$/.test(String(value)) && parseInt(value, 10) > 0) args.maxApply = parseInt(value, 10);
        else args.error = `--max-apply needs a whole number above 0 (got ${JSON.stringify(value === undefined ? '' : value)}); leave --apply out to change nothing`;
        break;
      }
      case '--rebaseline': args.rebaseline = true; break;
      case '--erase': args.erase = argv[++i] || ''; break;
      default: break;
    }
  }
  return args;
}

function main(argv) {
  const args = parseArgs(argv || process.argv.slice(2));
  const brainDir = getBrainDir();

  if (args.error) {
    console.error(JSON.stringify({ error: args.error }));
    process.exit(1);
  }

  if (!fs.existsSync(path.join(brainDir, 'index.json'))) {
    console.error(JSON.stringify({ error: 'Brain not initialized.' }));
    process.exit(1);
  }

  if (args.erase !== null || args.rebaseline || args.apply) lockBrain(brainDir); // released on exit

  if (args.erase !== null) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(args.erase)) {
      console.error(JSON.stringify({ error: 'Usage: brain audit --erase <memory_id>' }));
      process.exit(1);
    }
    // This is the last step of erasing a memory for good. One that is still
    // in the index is not erased by it, and the erase event would tell sync to
    // remove it on the other devices.
    let held;
    try {
      const live = readIndex();
      held = Boolean(live && live.memories && typeof live.memories === 'object' && Object.hasOwn(live.memories, args.erase));
    } catch (err) {
      console.error(JSON.stringify({ error: `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup. Nothing was changed.` }));
      process.exit(1);
    }
    if (held) {
      console.error(JSON.stringify({ error: `This memory still exists: ${args.erase}. brain audit --erase only cleans the audit trail of a memory that is already gone; erase it with /brain:forget --deep. Nothing was changed.` }));
      process.exit(1);
    }
    const { redacted } = recordErasure(brainDir, args.erase);
    require('../src/reminders').dropState(brainDir, args.erase); // done, snoozed…: only a reminder has these
    const { history } = require('../src/git-sync').dropErased(brainDir, [args.erase]);
    // A sleep backup is a copy of the whole brain, this memory included.
    const sleepBackups = require('../src/sleep-run').dropErased(brainDir, [args.erase]);
    console.log(JSON.stringify({
      erased: args.erase, redacted_records: redacted,
      ...(sleepBackups ? { sleep_backups_cleaned: sleepBackups } : {}),
      ...(history ? { git_history: 'The next Git push replaces the whole history of the repository, because earlier commits can hold this memory.' } : {}),
    }, null, 2));
    return;
  }

  let index;
  try {
    index = readIndex();
  } catch (err) {
    console.error(JSON.stringify({
      error: `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.`,
    }));
    process.exit(1);
  }

  let associations;
  try {
    associations = readAssociations() || { version: 1, edges: {} };
  } catch (_) {
    associations = { version: 1, edges: {} };
  }

  // --rebaseline records the CURRENT bytes as the trusted baseline for every
  // memory, then exits without auditing. Run it after a legitimate bulk
  // rewrite (a sleep cycle, a restore, a sync pull) so the next audit compares
  // against what the brain actually agreed with, not a pre-maintenance ghost.
  // It is deliberately a separate run: re-baselining as a side effect of an
  // audit would erase the very drift the audit exists to surface.
  if (args.rebaseline) {
    const { baselined, unreadable } = rebaseline(brainDir, index);
    writeIndex(index);
    appendAudit(brainDir, { event: 'integrity_rebaseline', count: baselined, unreadable });
    console.log(JSON.stringify({ rebaselined: baselined, unreadable }, null, 2));
    return;
  }

  const result = runAudit(
    brainDir,
    { index, associations, appendAudit, writeIndex },
    { windowHours: args.windowHours, apply: args.apply, maxApply: args.maxApply }
  );

  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { main, parseArgs, parseWindow };
