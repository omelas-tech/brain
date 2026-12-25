/**
 * The record around a sleep cycle: a backup before, a log entry after, and a
 * way back.
 *
 * Sleep is a prompt the agent carries out (commands/brain/sleep.md), so its
 * edits pass through no command of ours. Until this module, that meant a cycle
 * that merged or archived the wrong memories left nothing to restore from, and
 * nothing in audit.log to say it had run. The agent now brackets the cycle:
 *
 *   brain sleep begin   copy the brain to .local/sleep-backups/<stamp>/
 *   …the phases…
 *   brain sleep end     write sleep-log.json and an audit event
 *   brain sleep undo    put the latest backup back
 *
 * Backups live in `.local/`, which never leaves the device: a copy of the
 * whole brain inside the synced tree would be uploaded with it.
 */

const fs = require('fs');
const path = require('path');

const { appendAudit } = require('./audit');
const { withBrainLock } = require('./brain-lock');
const { holdReminders, keepReminders } = require('./reminders');

const BACKUP_DIR = path.join('.local', 'sleep-backups');
const RUN_FILE = path.join('.local', 'sleep-run.json');
const LOG_FILE = 'sleep-log.json';
const KEEP_BACKUPS = 3;
const KEEP_RUNS = 50;

/** Top-level entries that are part of the brain: no dot-directories, no older backups. */
function brainEntries(brainDir) {
  return fs.readdirSync(brainDir).filter((name) => !name.startsWith('.') && name !== '_sleep_backups');
}

function stamp(date) {
  return date.toISOString().replace(/[:.]/g, '-');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (_) { return null; }
}

function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function memoryCount(brainDir) {
  const index = readJson(path.join(brainDir, 'index.json'));
  return index && index.memories ? Object.keys(index.memories).length : null;
}

/** Backups made by `begin`, newest first. Those `undo` leaves behind are not listed. */
function listBackups(brainDir) {
  const dir = path.join(brainDir, BACKUP_DIR);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names
    .filter((n) => /^\d{4}-\d{2}-\d{2}T[\d-]+Z$/.test(n) && fs.statSync(path.join(dir, n)).isDirectory())
    .sort()
    .reverse()
    .map((name) => ({ name, path: path.join(dir, name) }));
}

/** The copies `undo` moved aside (`<stamp>-before-undo`), newest first. */
function listUndoCopies(brainDir) {
  const dir = path.join(brainDir, BACKUP_DIR);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  return names
    .filter((n) => /^\d{4}-\d{2}-\d{2}T[\d-]+Z-before-undo$/.test(n) && fs.statSync(path.join(dir, n)).isDirectory())
    .sort()
    .reverse()
    .map((name) => ({ name, path: path.join(dir, name) }));
}

/**
 * Copy the brain aside before a sleep cycle changes it.
 *
 * @param {string} brainDir
 * @param {{scope?: string, now?: Date}} [opts]
 * @returns {{started: string, backup: string, backup_path: string, memories: number|null, pruned_backups: string[]}}
 */
function begin(brainDir, opts = {}) {
  const now = opts.now || new Date();
  return withBrainLock(brainDir, () => {
    if (!fs.existsSync(path.join(brainDir, 'index.json'))) {
      throw Object.assign(new Error('Brain not initialized.'), { code: 'NO_BRAIN' });
    }
    // A backup is what `undo` goes back to: a brain whose index cannot be
    // read is not copied over the backups that can still be restored.
    if (readJson(path.join(brainDir, 'index.json')) === null) {
      throw Object.assign(new Error('index.json cannot be read, so no backup was made and nothing was changed. Fix the JSON or restore it (brain sleep undo, or sync) before a sleep cycle.'), { code: 'BAD_INDEX' });
    }
    const name = stamp(now);
    const dest = path.join(brainDir, BACKUP_DIR, name);
    const partial = `${dest}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true });
    for (const entry of brainEntries(brainDir)) {
      fs.cpSync(path.join(brainDir, entry), path.join(partial, entry), { recursive: true, preserveTimestamps: true });
    }
    fs.renameSync(partial, dest); // a backup that exists is a whole one

    // The copies an undo left behind are whole brains too: the newest stay.
    const pruned = [...listBackups(brainDir).slice(KEEP_BACKUPS), ...listUndoCopies(brainDir).slice(KEEP_BACKUPS)].map((b) => {
      fs.rmSync(b.path, { recursive: true, force: true });
      return b.name;
    });

    const memories = memoryCount(brainDir);
    const run = { started: now.toISOString(), backup: name, memories_before: memories, ...(opts.scope ? { scope: opts.scope } : {}) };
    writeJson(path.join(brainDir, RUN_FILE), run);
    appendAudit(brainDir, { ts: now.toISOString(), event: 'sleep_begin', backup: name, memories, ...(opts.scope ? { scope: opts.scope } : {}) });
    return { started: run.started, backup: name, backup_path: dest, memories, pruned_backups: pruned };
  });
}

/**
 * Record that a sleep cycle finished.
 *
 * Works without a matching `begin` (an agent that skipped it still leaves a
 * record), and says so in the result.
 *
 * @param {string} brainDir
 * @param {{phases?: string[], now?: Date}} [opts]
 */
function end(brainDir, opts = {}) {
  const now = opts.now || new Date();
  const phases = (opts.phases || []).map(String).filter(Boolean).slice(0, 40);
  return withBrainLock(brainDir, () => {
    if (!fs.existsSync(path.join(brainDir, 'index.json'))) {
      throw Object.assign(new Error('Brain not initialized.'), { code: 'NO_BRAIN' });
    }
    const runFile = path.join(brainDir, RUN_FILE);
    const run = readJson(runFile);
    const memories = memoryCount(brainDir);
    const entry = {
      started: run ? run.started : null,
      ended: now.toISOString(),
      phases_run: phases,
      backup: run ? run.backup : null,
      memories_before: run ? run.memories_before : null,
      memories_after: memories,
      ...(run && run.scope ? { scope: run.scope } : {}),
    };
    const logFile = path.join(brainDir, LOG_FILE);
    const previous = readJson(logFile);
    const runs = [...(previous && Array.isArray(previous.runs) ? previous.runs : []), entry].slice(-KEEP_RUNS);
    // `last_sleep` and `phases_run` stay at the top: session start reads them.
    writeJson(logFile, { last_sleep: entry.ended, phases_run: phases, runs });
    fs.rmSync(runFile, { force: true });
    appendAudit(brainDir, {
      ts: entry.ended,
      event: 'sleep_end',
      phases,
      backup: entry.backup,
      memories_before: entry.memories_before,
      memories_after: memories,
    });
    return { ...entry, had_begin: !!run };
  });
}

/**
 * Put a backup back. What is there now is moved aside first, so an undo can
 * itself be undone by hand.
 *
 * @param {string} brainDir
 * @param {{backup?: string, apply?: boolean, now?: Date}} [opts]
 */
function undo(brainDir, opts = {}) {
  const now = opts.now || new Date();
  const backups = listBackups(brainDir);
  const chosen = opts.backup ? backups.find((b) => b.name === opts.backup) : backups[0];
  if (!chosen) {
    throw Object.assign(new Error(opts.backup ? `No sleep backup named ${opts.backup}.` : 'No sleep backup to restore.'), { code: 'NO_BACKUP' });
  }
  const backupIndex = readJson(path.join(chosen.path, 'index.json'));
  const plan = {
    backup: chosen.name,
    memories_now: memoryCount(brainDir),
    memories_in_backup: backupIndex && backupIndex.memories ? Object.keys(backupIndex.memories).length : null,
  };
  if (!opts.apply) return { dry_run: true, ...plan };
  if (!backupIndex || !backupIndex.memories) {
    throw Object.assign(new Error(`Sleep backup ${chosen.name} has no readable index. Nothing was changed.`), { code: 'BAD_BACKUP' });
  }

  return withBrainLock(brainDir, () => {
    // What the audit log has seen since the backup must survive going back.
    const auditNow = (() => { try { return fs.readFileSync(path.join(brainDir, 'audit.log')); } catch (_) { return null; } })();
    const reminders = holdReminders(brainDir);
    const aside = path.join(brainDir, BACKUP_DIR, `${stamp(now)}-before-undo`);
    fs.mkdirSync(aside, { recursive: true });
    for (const entry of brainEntries(brainDir)) fs.renameSync(path.join(brainDir, entry), path.join(aside, entry));
    for (const entry of fs.readdirSync(chosen.path)) {
      fs.cpSync(path.join(chosen.path, entry), path.join(brainDir, entry), { recursive: true, preserveTimestamps: true });
    }
    if (auditNow) fs.writeFileSync(path.join(brainDir, 'audit.log'), auditNow, { mode: 0o600 });
    keepReminders(reminders, brainDir);
    fs.rmSync(path.join(brainDir, RUN_FILE), { force: true });
    appendAudit(brainDir, { ts: now.toISOString(), event: 'sleep_undo', backup: chosen.name, moved_aside: path.basename(aside) });
    return { ...plan, restored: true, moved_aside: aside };
  });
}

/** What is known about sleep runs on this device. Reads only. */
function status(brainDir) {
  const log = readJson(path.join(brainDir, LOG_FILE));
  const run = readJson(path.join(brainDir, RUN_FILE));
  return {
    last_sleep: log && log.last_sleep ? log.last_sleep : null,
    runs: log && Array.isArray(log.runs) ? log.runs : [],
    in_progress: run || null,
    backups: listBackups(brainDir).map((b) => b.name),
  };
}

module.exports = { begin, end, undo, status, listBackups, BACKUP_DIR, RUN_FILE, LOG_FILE, KEEP_BACKUPS };
