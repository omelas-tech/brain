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

const { appendAudit, redactText } = require('./audit');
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
    // A memory erased for good since the backup stays erased. The erasure can
    // have arrived from another device, where nothing took it out of the
    // backups: the audit log kept above, and the ledger, say which ones.
    const erased = require('./cloud-merge').erasedIds(brainDir);
    const leftOut = erased.size > 0 ? eraseFrom(brainDir, erased) : [];
    if (leftOut.length > 0) dropErased(brainDir, leftOut);
    keepReminders(reminders, brainDir);
    fs.rmSync(path.join(brainDir, RUN_FILE), { force: true });
    appendAudit(brainDir, { ts: now.toISOString(), event: 'sleep_undo', backup: chosen.name, moved_aside: path.basename(aside) });
    return { ...plan, restored: true, moved_aside: aside, ...(leftOut.length > 0 ? { erased_left_out: leftOut } : {}) };
  });
}

/**
 * Take memories that were erased for good out of a copy of the brain: their
 * index entries and files, their reminder state, and their titles and paths in
 * the copy's audit log. The copy's search index lists their words, so it goes
 * as well; recall builds a new one when it is missing.
 *
 * @param {string} dir - a brain, or a copy of one
 * @param {Set<string>} erased
 * @returns {string[]} the ids that were found there
 */
function eraseFrom(dir, erased) {
  const merge = require('./cloud-merge');
  const found = new Set();
  for (const [rel, pathKey, countKey] of [['index.json', 'path', 'memory_count'], [path.join('_archived', 'index.json'), 'archived_path', 'archived_count']]) {
    const file = path.join(dir, rel);
    const index = readJson(file);
    if (!index || !index.memories || typeof index.memories !== 'object' || Array.isArray(index.memories)) continue;
    const held = Object.keys(index.memories).filter((id) => erased.has(id));
    if (held.length === 0) continue;
    for (const id of held) {
      const entry = index.memories[id];
      const where = entry && typeof entry[pathKey] === 'string' ? entry[pathKey].split(path.sep).join('/') : null;
      if (where && merge.safeRelPath(where)) fs.rmSync(path.join(dir, ...where.split('/')), { force: true });
      delete index.memories[id];
      found.add(id);
    }
    if (countKey in index) index[countKey] = Object.keys(index.memories).length;
    writeJson(file, index);
  }
  // A file that is no longer listed, or was moved, still names its memory.
  const visit = (at) => {
    let entries;
    try { entries = fs.readdirSync(at, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      const file = path.join(at, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { visit(file); continue; }
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      let id = null;
      try { id = merge.memoryIdOf(fs.readFileSync(file, 'utf-8')); } catch (_) { id = null; }
      if (id && erased.has(id)) { fs.rmSync(file, { force: true }); found.add(id); }
    }
  };
  for (const name of brainEntries(dir)) { // never the device's own state: sync repositories, sessions, backups
    const top = path.join(dir, name);
    let st = null;
    try { st = fs.lstatSync(top); } catch (_) { st = null; }
    if (st && st.isDirectory()) visit(top);
  }
  const { dropState } = require('./reminders');
  for (const id of erased) if (dropState(dir, id) > 0) found.add(id);
  const auditFile = path.join(dir, 'audit.log');
  try {
    const text = fs.readFileSync(auditFile, 'utf-8');
    const next = redactText(text, erased);
    if (next !== text) fs.writeFileSync(auditFile, next, { mode: 0o600 });
  } catch (_) { /* this copy has no audit log */ }
  if (found.size > 0) fs.rmSync(path.join(dir, 'search-index.json'), { force: true });
  return [...found].sort();
}

/**
 * The sleep part of erasing memories for good: every sleep backup is a copy of
 * the whole brain, so the memories are taken out of each. The rest of a backup
 * stays, and `brain sleep undo` still works.
 *
 * @param {string} brainDir
 * @param {string[]} ids
 * @returns {number} how many backups held one of them
 */
function dropErased(brainDir, ids) {
  const erased = new Set(ids);
  if (erased.size === 0) return 0;
  const dir = path.join(brainDir, BACKUP_DIR);
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return 0; }
  let changed = 0;
  for (const name of names) {
    let isDir = false;
    try { isDir = fs.lstatSync(path.join(dir, name)).isDirectory(); } catch (_) { isDir = false; }
    if (isDir && eraseFrom(path.join(dir, name), erased).length > 0) changed++;
  }
  return changed;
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

module.exports = { begin, end, undo, status, listBackups, dropErased, BACKUP_DIR, RUN_FILE, LOG_FILE, KEEP_BACKUPS };
