/**
 * Brain Memory — merge for cloud sync and Git sync
 *
 * Push and pull used to move the whole brain as one archive, so whichever side
 * wrote last replaced the other: a pull dropped local memories from the index,
 * a forced push discarded what a chat app had saved. This module merges the two
 * sides memory by memory instead.
 *
 * It is a three-way merge when this brain has a record of the state it last
 * shared with the store (the "base", kept in .cloud/base.json): a memory missing
 * on one side is then known to be either new on the other or deleted here. With
 * no base (first sync after an upgrade, or a fresh login) it is a union, and
 * nothing is deleted on either side.
 *
 * Git sync uses the same merge: there the other side is the remote's commit,
 * and the base is the last commit both sides have (src/git-sync.js).
 *
 * Safety rules, in order of precedence:
 *   - Nothing local is ever destroyed. A memory removed elsewhere is moved to
 *     _archived/ here; a file that loses a both-sides-edited conflict is kept in
 *     .cloud/conflicts/ (Git sync: .sync/conflicts/). The caller also takes a full backup before applying.
 *   - The other side is untrusted input. Ids and paths are validated, symlinks
 *     are never followed or written through, and .cloud/.sync/.local/_archived
 *     and config.json are never taken from it.
 *   - A merge that would remove an implausible share of the brain stops.
 *   - A reminder, or a file with its state, that is missing on one side was not
 *     removed there. Only a record that it was forgotten or erased removes it:
 *     an older copy put back into the store must not lose one or reopen one.
 *
 * Zero external dependencies.
 */

const fs = require('fs');
const path = require('path');
const { retryBusy } = require('./fs-retry');
const crypto = require('crypto');
const { erasedIdsIn, redactText } = require('./audit');
const { isReminder, stateFileId } = require('./reminders');

// Top-level entries that never travel (mirrors TAR_EXCLUDES in cloud-sync.js).
const LOCAL_ONLY_TOP = new Set(['.sync', '.cloud', '.local']);

// The archive travels: forgotten memories stay recoverable on every device and
// in the chat apps. It has its own index and its own merge.
const ARCHIVE_DIR = '_archived';
const ARCHIVE_INDEX = '_archived/index.json';

// Files with their own merge, or none.
const INDEX_FILE = 'index.json';
const ASSOC_FILE = 'associations.json';
const CONTEXTS_FILE = 'contexts.json';
const PINNED_FILE = 'pinned.json';
const QUEUE_FILE = 'review-queue.json';
const SKILLS_FILE = 'skills-index.json';
const SEARCH_FILE = 'search-index.json'; // derived: rebuilt, never merged
const SETTINGS_FILE = 'config.json'; // device settings: never taken from the store
const AUDIT_FILE = 'audit.log';
const STRUCTURED = new Set([
  INDEX_FILE, ASSOC_FILE, CONTEXTS_FILE, PINNED_FILE, QUEUE_FILE, SKILLS_FILE,
  SEARCH_FILE, SETTINGS_FILE, AUDIT_FILE, ARCHIVE_INDEX,
]);

const MAX_CONTEXT_SESSIONS = 100;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// How messages name the other side. Git sync passes its own.
const CLOUD_WORDING = {
  other: 'the cloud',
  damaged: 'Restore it with `brain restore --from cloud`, or overwrite it with `brain cloud push --force`.',
  allow: 'If that is intended, run `brain cloud sync --allow-deletions`.',
  removed: 'removed on another device (cloud sync)',
};

class MergeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'MergeError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/**
 * How a path compares on a file system that ignores case and Unicode form
 * (the macOS and Windows defaults). ".Cloud/config.json" from an archive IS
 * ".cloud/config.json" there, so every check on untrusted names uses this.
 */
const fold = (s) => String(s).normalize('NFC').toLowerCase();

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** JSON with sorted keys, so equal objects hash equally whatever their key order. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

const hashOf = (value) => sha(stable(value));

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function safeKey(k) {
  return typeof k === 'string' && k.length > 0 && !FORBIDDEN_KEYS.has(k);
}

function safeId(id) {
  return typeof id === 'string' && ID_RE.test(id) && !FORBIDDEN_KEYS.has(id);
}

function skippedName(name) {
  return name === '.DS_Store' || name.startsWith('._') || name.endsWith('.lock') || /\.tmp\.[0-9a-f]{8}$/.test(name);
}

/**
 * A path from the other side that is safe to use inside a brain: relative,
 * forward-slashed, already normal, and outside every local-only directory.
 */
function safeRelPath(rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > 1024) return false;
  if (rel.includes('\0') || rel.includes('\\')) return false;
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return false;
  const parts = rel.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') return false;
    if (skippedName(part)) return false;
  }
  if (LOCAL_ONLY_TOP.has(fold(parts[0]))) return false;
  return true;
}

/** A structured file under another spelling ("Config.json"): never a plain file. */
function shadowsStructured(rel) {
  const f = fold(rel);
  return STRUCTURED.has(f) && rel !== f;
}

const inArchive = (rel) => fold(rel).startsWith(`${ARCHIVE_DIR}/`);

function safeMemoryPath(rel) {
  return safeRelPath(rel) && rel.endsWith('.md') && rel.includes('/') && !STRUCTURED.has(fold(rel)) && !inArchive(rel);
}

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch { return null; }
}

/** The memory text without its frontmatter, so reinforcement alone is not an "edit". */
function bodyOf(text) {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return (m ? text.slice(m[0].length) : text).trim();
}

/** The id in a memory file's front matter, or null. */
function memoryIdOf(text) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const id = front && /^id:[ \t]*["']?([^\s"']+)/m.exec(front[1]);
  return id ? id[1] : null;
}

function entryTime(entry, keys = ['last_accessed', 'updated', 'modified', 'created']) {
  let t = 0;
  for (const key of keys) {
    const v = Date.parse(entry && entry[key]);
    if (Number.isFinite(v) && v > t) t = v;
  }
  return t;
}

/**
 * The edit stamp of one side's memory: when its text was last written or found
 * edited (`updated`), or 0 when it has none that counts. It counts only while
 * the text is the one it was taken for (`updated_hash`): a version from before
 * the stamp edits the text and leaves both fields as they were, and that must
 * read as "no stamp", not as an old edit. See src/integrity.js.
 */
function editStamp(m) {
  const entry = m && m.entry;
  if (!entry || typeof entry.updated !== 'string' || typeof entry.updated_hash !== 'string' || entry.updated_hash !== m.b) return 0;
  const v = Date.parse(entry.updated);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/**
 * The hash a merge compares entries by. `text_seen` is each device's own note
 * of the text it last saw (src/integrity.js): two entries that differ in
 * nothing else are the same entry. An entry without it hashes as it always did.
 */
function entryHash(entry) {
  if (!isPlainObject(entry) || !Object.prototype.hasOwnProperty.call(entry, 'text_seen')) return hashOf(entry);
  const { text_seen: _own, ...rest } = entry;
  return hashOf(rest);
}

/**
 * The entry taken from the other side, with this device's note of the text
 * that comes with it where the file written for it could otherwise be taken
 * for an edit made here: when the entry carries a note for another text, or
 * when the last shared state (`was`) had another text.
 */
function seenAs(entry, body, was) {
  if (isReminder(entry) || typeof body !== 'string' || entry.text_seen === body) return entry;
  const noted = typeof entry.text_seen === 'string';
  if (!noted && (typeof was !== 'string' || was === body)) return entry;
  return { ...entry, text_seen: body };
}

/** Every regular file under dir, as sorted forward-slash relative paths. Symlinks are not followed. */
function walk(dir) {
  const out = [];
  const visit = (abs, rel) => {
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (skippedName(entry.name)) continue;
      if (!rel && LOCAL_ONLY_TOP.has(fold(entry.name))) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(abs, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(childAbs, childRel);
      else if (entry.isFile()) out.push(childRel);
    }
  };
  visit(dir, '');
  return out.sort();
}

// ---------------------------------------------------------------------------
// Reading one side
// ---------------------------------------------------------------------------

/**
 * Read a brain directory into the shape the merge works on.
 *
 * @param {string} dir
 * @param {Object} [opts]
 * @param {boolean} [opts.untrusted] validate ids and paths, and drop what fails
 * @returns {{dir, files: Map, index: Object|null, memories: Map, invalid: string[]}}
 */
function loadSide(dir, opts = {}) {
  const files = new Map();
  const folded = new Map(); // folded path → the path as spelled
  for (const rel of walk(dir)) {
    if (opts.untrusted) {
      if (!safeRelPath(rel) || shadowsStructured(rel)) continue;
      if (folded.has(fold(rel))) continue; // two spellings of one file: the first only
    }
    files.set(rel, sha(fs.readFileSync(path.join(dir, rel))));
    if (!folded.has(fold(rel))) folded.set(fold(rel), rel);
  }

  const index = files.has(INDEX_FILE) ? readJSON(path.join(dir, INDEX_FILE)) : null;
  const memories = new Map();
  // Local entries the merge does not understand (an odd path, a shared file).
  // They are the user's: carried through untouched, never merged or removed.
  const opaque = new Map();
  const invalid = [];
  const invalidIds = new Set();
  const seenPaths = new Set();
  if (index && isPlainObject(index.memories)) {
    for (const id of Object.keys(index.memories)) {
      const entry = index.memories[id];
      const reject = () => {
        if (opts.untrusted) { invalid.push(String(id).slice(0, 80)); invalidIds.add(id); } else if (safeKey(id)) opaque.set(id, entry);
      };
      if (!safeId(id) || !isPlainObject(entry) || !safeMemoryPath(entry.path)) { reject(); continue; }
      // Two ids claiming one file.
      if (seenPaths.has(fold(entry.path))) { reject(); continue; }
      const fileHash = files.get(entry.path) || null;
      // An entry with no file behind it can not be recalled; from the other side it is damage.
      if (!fileHash && opts.untrusted) { reject(); continue; }
      seenPaths.add(fold(entry.path));
      let body = null;
      if (fileHash) body = sha(bodyOf(fs.readFileSync(path.join(dir, entry.path), 'utf-8')));
      memories.set(id, { entry, e: entryHash(entry), f: fileHash, b: body, p: entry.path });
    }
  }
  return { dir, files, folded, index, memories, opaque, invalid, invalidIds };
}

function keyedHashes(list, keyOf) {
  const out = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const key = isPlainObject(item) ? keyOf(item) : null;
    if (safeKey(key)) out[key] = hashOf(item);
  }
  return out;
}

const pinsOf = (dir) => { const j = readJSON(path.join(dir, PINNED_FILE)); return j && Array.isArray(j.pins) ? j : null; };
// The queue's entries live under `items` (a new brain) or `queue` (written during sleep).
const queueField = (j) => (Array.isArray(j.items) && Array.isArray(j.queue) ? (j.queue.length > j.items.length ? 'queue' : 'items') : Array.isArray(j.items) ? 'items' : Array.isArray(j.queue) ? 'queue' : null);
const queueOf = (dir) => { const j = readJSON(path.join(dir, QUEUE_FILE)); return j && isPlainObject(j) && queueField(j) ? j : null; };
const skillsOf = (dir) => { const j = readJSON(path.join(dir, SKILLS_FILE)); return j && Array.isArray(j.skills) ? j : null; };

/**
 * The record of a shared state: enough to tell, next time, what changed on
 * each side. Holds hashes only — no memory text.
 */
function manifestOf(side) {
  const memories = {};
  for (const [id, m] of side.memories) memories[id] = { e: m.e, f: m.f, b: m.b, p: m.p };
  for (const [id, entry] of side.opaque || []) memories[id] = { e: entryHash(entry), f: null, b: null, p: isPlainObject(entry) && typeof entry.path === 'string' ? entry.path : null };
  const files = {};
  for (const [rel, hash] of side.files) {
    // Structured files are rewritten by a merge (key order, timestamps), so
    // their bytes say nothing; what they mean is recorded below instead.
    if (STRUCTURED.has(rel)) continue;
    files[rel] = hash;
  }
  const assoc = side.files.has(ASSOC_FILE) ? readJSON(path.join(side.dir, ASSOC_FILE)) : null;
  const ctx = side.files.has(CONTEXTS_FILE) ? readJSON(path.join(side.dir, CONTEXTS_FILE)) : null;
  let auditLines = [];
  if (side.files.has(AUDIT_FILE)) {
    try { auditLines = fs.readFileSync(path.join(side.dir, AUDIT_FILE), 'utf-8').split('\n').filter((l) => l.length > 0); } catch { /* unreadable: treated as empty */ }
  }
  const pins = pinsOf(side.dir);
  const queue = queueOf(side.dir);
  const skills = skillsOf(side.dir);
  const archive = {};
  const arch = archiveOf(side.dir, side.files, true);
  if (arch) for (const id of Object.keys(arch)) archive[id] = archiveHash(arch[id]);
  return {
    version: 1,
    memories,
    files,
    archive,
    carries_archive: arch !== null,
    pins: keyedHashes(pins && pins.pins, (p) => p.id),
    queue: keyedHashes(queue && queue[queueField(queue)], (q) => q.memory_id),
    skills: keyedHashes(skills && skills.skills, (s) => s.name),
    aux: {
      edges: hashOf(assoc && isPlainObject(assoc.edges) ? assoc.edges : {}),
      sessions: hashOf(keyedHashes(ctx && ctx.sessions, (x) => x.session_id)),
      audit: sha([...new Set(auditLines)].sort().join('\n')),
    },
  };
}

/** File hashes by folded path. A list each, since a device may hold two spellings. */
function byFoldedPath(files) {
  const out = Object.create(null);
  for (const rel of Object.keys(files)) (out[fold(rel)] = out[fold(rel)] || []).push(files[rel]);
  for (const key of Object.keys(out)) out[key].sort();
  return out;
}

/**
 * Whether two sides hold the same brain (derived files aside). How a file name
 * is capitalised is each device's own: counted as a difference, two devices
 * that spell one file differently would upload over each other for ever.
 */
function sameContent(a, b) {
  const view = (x) => ({ m: x.memories, f: byFoldedPath(x.files), p: x.pins || {}, q: x.queue || {}, s: x.skills || {}, a: x.aux || {}, r: x.archive || {} });
  return stable(view(a)) === stable(view(b));
}

/**
 * Stop an upload that would take a large share of the shared memories out of
 * the store. Used on the paths that upload without merging.
 */
function checkLocalRemovals(mine, base, allowDeletions) {
  if (allowDeletions || !validBase(base) || !mine) return;
  const total = Object.keys(base.memories).length;
  let gone = 0;
  for (const id of Object.keys(base.memories)) if (!Object.prototype.hasOwnProperty.call(mine.memories, id)) gone++;
  if (gone > 5 && gone > Math.ceil(total * 0.2)) {
    throw new MergeError(
      `This upload would remove ${gone} of ${total} memories from the cloud, so nothing was changed. ` +
      'If that is intended, run `brain cloud sync --allow-deletions`.',
      'MASS_DELETION',
    );
  }
}

function validBase(base) {
  return isPlainObject(base) && base.version === 1 && isPlainObject(base.memories) && isPlainObject(base.files);
}

// ---------------------------------------------------------------------------
// Keyed three-way merge (pins, review queue, skills index)
// ---------------------------------------------------------------------------

/**
 * @param {Object|null} baseHashes key → hash at the last shared state, or null
 * @param {Array} local
 * @param {Array} remote
 * @param {Function} keyOf
 * @param {Function} [keep] filter applied to the result
 */
function mergeKeyedList(baseHashes, local, remote, keyOf, keep) {
  const l = new Map();
  const r = new Map();
  for (const item of Array.isArray(local) ? local : []) { const k = isPlainObject(item) ? keyOf(item) : null; if (safeKey(k)) l.set(k, item); }
  for (const item of Array.isArray(remote) ? remote : []) { const k = isPlainObject(item) ? keyOf(item) : null; if (safeKey(k)) r.set(k, item); }
  const out = [];
  const hasBase = isPlainObject(baseHashes);
  const baseOf = (k) => (hasBase && Object.prototype.hasOwnProperty.call(baseHashes, k) ? baseHashes[k] : null);
  for (const [k, item] of l) {
    const other = r.get(k);
    const b = baseOf(k);
    if (other === undefined) {
      if (b && b === hashOf(item)) continue; // removed elsewhere, untouched here
      out.push(item);
    } else if (b && b === hashOf(item) && b !== hashOf(other)) {
      out.push(other); // changed only elsewhere
    } else {
      out.push(item); // equal, changed only here, or changed on both: here wins
    }
  }
  for (const [k, item] of r) {
    if (l.has(k)) continue;
    if (baseOf(k)) continue; // removed here
    out.push(item);
  }
  return keep ? out.filter(keep) : out;
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/**
 * The archive index of one side as id → entry, or null when the side has none
 * (an upload from a client that does not carry the archive). Entries from the
 * other side are checked: an unsafe id is dropped, and an `archived_path` that
 * does not point inside the archive is cleared.
 */
function archiveOf(dir, files, untrusted) {
  if (files && !files.has(ARCHIVE_INDEX)) return null;
  const raw = readJSON(path.join(dir, ARCHIVE_DIR, 'index.json'));
  if (!raw || !isPlainObject(raw.memories)) return files ? {} : null;
  const out = {};
  for (const id of Object.keys(raw.memories)) {
    const entry = raw.memories[id];
    if (!safeId(id) || !isPlainObject(entry)) continue;
    if (untrusted && entry.archived_path != null) {
      const ap = entry.archived_path;
      const ok = typeof ap === 'string' && safeRelPath(ap) && inArchive(ap) && !STRUCTURED.has(fold(ap));
      out[id] = ok ? entry : { ...entry, archived_path: null };
    } else out[id] = entry;
  }
  return out;
}

/** Two devices archive the same memory under their own file names; that alone is not a difference. */
function archiveHash(entry) {
  const { archived_path: _ignored, ...rest } = entry;
  return hashOf(rest);
}

/**
 * Merge the archive indexes.
 *
 * Absence in the store removes an entry here only when the last shared state
 * had it AND the store carries an archive at all: an upload from an older
 * client has no archive, and that must never empty this one.
 */
function mergeArchive({ lArch, rArch, baseArch, tombs, activeIds, archivingIds }) {
  const out = {};
  const skipFiles = new Set(); // archived files in the store's copy not to take
  const dropFiles = new Set(); // archived files here that go with a removed entry
  let removed = 0;
  const carries = rArch !== null;
  const r = rArch || {};
  const l = lArch || {};
  const baseOf = (id) => (isPlainObject(baseArch) && Object.prototype.hasOwnProperty.call(baseArch, id) ? baseArch[id] : null);
  const order = (e) => `${typeof e.archived_date === 'string' ? e.archived_date : ''}\u0000${stable(e)}`;
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  for (const id of Object.keys(l)) {
    const mine = l[id];
    if (!own(r, id)) {
      const b = baseOf(id);
      if (carries && b && b === archiveHash(mine)) {
        removed++;
        if (typeof mine.archived_path === 'string') dropFiles.add(mine.archived_path.split(path.sep).join('/'));
        continue; // restored or erased elsewhere
      }
      out[id] = mine;
      continue;
    }
    const theirs = r[id];
    const lh = archiveHash(mine);
    const rh = archiveHash(theirs);
    const b = baseOf(id);
    let pick = mine;
    if (lh !== rh) {
      if (b && b === lh) pick = theirs;
      else if (b && b === rh) pick = mine;
      else pick = order(theirs) < order(mine) ? theirs : mine; // one answer on both sides
    }
    // The file stays where this device has it.
    out[id] = pick === mine ? mine : { ...pick, archived_path: mine.archived_path !== undefined ? mine.archived_path : pick.archived_path };
    if (typeof theirs.archived_path === 'string' && theirs.archived_path !== mine.archived_path && typeof mine.archived_path === 'string') skipFiles.add(theirs.archived_path);
  }
  for (const id of Object.keys(r)) {
    if (own(l, id)) continue;
    const theirs = r[id];
    const skip = () => { if (typeof theirs.archived_path === 'string') skipFiles.add(theirs.archived_path); };
    if (baseOf(id)) { skip(); continue; } // removed here (restored or erased)
    if (tombs.has(id)) { skip(); continue; } // erased here: it does not come back
    if (activeIds.has(id)) { skip(); continue; } // in use: not archived
    if (archivingIds.has(id)) { skip(); out[id] = theirs; continue; } // this device archives its own copy now
    out[id] = theirs;
  }
  return { out, skipFiles, dropFiles, removed };
}

function archivedIds(localDir) {
  const ids = new Set();
  const arch = readJSON(path.join(localDir, '_archived', 'index.json'));
  if (arch && isPlainObject(arch.memories)) for (const id of Object.keys(arch.memories)) ids.add(id);
  try {
    for (const line of fs.readFileSync(path.join(localDir, AUDIT_FILE), 'utf-8').split('\n')) {
      if (!line.includes('"forget"') && !line.includes('"erase"')) continue;
      try {
        const ev = JSON.parse(line);
        if ((ev.event === 'forget' || ev.event === 'erase' || ev.event === 'verify_reject') && typeof ev.id === 'string') ids.add(ev.id);
      } catch { /* not a JSON line */ }
    }
  } catch { /* no audit log */ }
  for (const e of erasureLedger(localDir)) ids.add(e.id);
  return ids;
}

/**
 * Ids `/brain:forget --deep` recorded in `_erased.json` (the ledger that
 * predates `erase` audit events). Without them, a merge with no base would
 * take an erased memory back from the other side.
 *
 * @returns {{ id: string, ts: string|null }[]}
 */
function erasureLedger(localDir) {
  const ledger = readJSON(path.join(localDir, '_erased.json'));
  if (!ledger || !Array.isArray(ledger.erasures)) return [];
  const out = [];
  for (const e of ledger.erasures) {
    if (!isPlainObject(e) || typeof e.erased_id !== 'string' || !safeId(e.erased_id)) continue;
    out.push({ id: e.erased_id, ts: typeof e.erased_date === 'string' ? e.erased_date : null });
  }
  return out;
}

/** Every id this brain erased for good: `erase` events in the audit log and the `_erased.json` ledger. */
function erasedIds(localDir) {
  const ids = new Set(erasureLedger(localDir).map((e) => e.id));
  try { for (const id of erasedIdsIn(fs.readFileSync(path.join(localDir, AUDIT_FILE), 'utf-8'))) ids.add(id); } catch { /* no audit log */ }
  return ids;
}

/**
 * Union of two audit logs, oldest first. Records about an erased memory (an
 * `erase` event on either side, or an entry in this device's `_erased.json`)
 * lose their title and path on both sides before the union, so the other
 * side's original line can not bring the erased text back. Erasures known
 * only from `_erased.json` gain an `erase` event, so other devices learn them.
 *
 * @param {string} localText
 * @param {string} remoteText
 * @param {{ id: string, ts: string|null }[]} [ledger] - this device's _erased.json
 * @returns {string|null} The merged log, or null when the local log is unchanged
 */
function mergeAuditLog(localText, remoteText, ledger = []) {
  const erased = new Set([...erasedIdsIn(localText), ...erasedIdsIn(remoteText)]);
  const missing = ledger.filter((e) => !erased.has(e.id));
  for (const e of ledger) erased.add(e.id);
  const localLines = redactText(localText, erased).split('\n').filter((l) => l.length > 0);
  for (const e of missing) {
    localLines.push(JSON.stringify({ ts: e.ts || new Date(0).toISOString(), event: 'erase', id: e.id, source: 'erased_ledger' }));
  }
  const seen = new Set(localLines);
  const extra = redactText(remoteText, erased).split('\n').filter((l) => l.length > 0 && l.length < 65536 && !seen.has(l));
  const localChanged = localLines.join('\n') !== localText.split('\n').filter((l) => l.length > 0).join('\n');
  if (extra.length === 0 && !localChanged) return null;
  const all = localLines.concat([...new Set(extra)]);
  const stamped = all.map((line, i) => {
    let ts = NaN;
    try { ts = Date.parse(JSON.parse(line).ts); } catch { /* keep position */ }
    return { line, i, ts };
  });
  if (stamped.every((s) => Number.isFinite(s.ts))) stamped.sort((a, b) => a.ts - b.ts || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
  return stamped.map((s) => s.line).join('\n') + '\n';
}

function mergeEdges(localAssoc, remoteAssoc, liveIds) {
  const out = Object.create(null);
  const take = (assoc, preferExisting) => {
    if (!assoc || !isPlainObject(assoc.edges)) return;
    for (const from of Object.keys(assoc.edges)) {
      if (!safeId(from) || !liveIds.has(from) || !isPlainObject(assoc.edges[from])) continue;
      for (const to of Object.keys(assoc.edges[from])) {
        const edge = assoc.edges[from][to];
        if (!safeId(to) || !liveIds.has(to) || !isPlainObject(edge)) continue;
        if (!out[from]) out[from] = Object.create(null);
        const have = out[from][to];
        if (!have) { out[from][to] = edge; continue; }
        if (preferExisting) {
          // Both sides must reach the same answer, or they would overwrite each
          // other forever: later use wins, and a tie is broken by content.
          const a = Date.parse(have.last_activated) || 0;
          const b = Date.parse(edge.last_activated) || 0;
          if (b > a || (b === a && stable(edge) > stable(have))) out[from][to] = edge;
        }
      }
    }
  };
  take(localAssoc, false);
  take(remoteAssoc, true);
  const edges = {};
  for (const from of Object.keys(out).sort()) {
    edges[from] = {};
    for (const to of Object.keys(out[from])) edges[from][to] = out[from][to];
  }
  return edges;
}

/**
 * Decide what a merge of `remoteDir` into `localDir` would do. Reads only.
 *
 * @param {Object} args
 * @param {string} args.localDir
 * @param {string} args.remoteDir extracted archive from the store (untrusted)
 * @param {Object|null} args.base manifest of the last shared state, or null
 * @param {Object} [args.opts]
 * @param {boolean} [args.opts.allowDeletions] skip the mass-deletion stop
 * @param {Set} [args.opts.erased] ids the other side erased for good: removed here with no base too
 * @param {Object} [args.opts.wording] see CLOUD_WORDING
 * @returns {Object} plan
 */
function planMerge({ localDir, remoteDir, base, opts = {} }) {
  const wording = opts.wording || CLOUD_WORDING;
  const local = loadSide(localDir);
  const remote = loadSide(remoteDir, { untrusted: true });

  const readable = (side) => isPlainObject(side.index) && isPlainObject(side.index.memories);
  if (remote.files.size > 0 && !readable(remote)) {
    throw new MergeError(`The copy in ${wording.other} has no readable index, so nothing was changed. ${wording.damaged}`, 'REMOTE_DAMAGED');
  }
  if (local.files.has(INDEX_FILE) && !readable(local)) {
    throw new MergeError('The local index.json can not be read, so nothing was changed.', 'LOCAL_DAMAGED');
  }

  const hasBase = validBase(base);
  const baseMem = hasBase ? base.memories : {};
  const baseFiles = hasBase ? base.files : {};
  const inBase = (obj, k) => (Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : null);
  const forgotten = archivedIds(localDir);
  let forgottenThere = null;
  const removedThere = (id) => (forgottenThere = forgottenThere || archivedIds(remoteDir)).has(id);

  const report = {
    three_way: hasBase,
    from_cloud_new: 0, from_cloud_updated: 0,
    to_cloud_new: 0, to_cloud_updated: 0,
    removed_here: 0, removed_in_cloud: 0,
    conflicts: 0, skipped: remote.invalid.length,
    files_from_cloud: 0, files_removed_here: 0,
  };

  const merged = new Map(); // id → entry
  const writes = []; // { rel, from } copy from the remote extraction
  const moves = []; // { from, to } a memory that moved on the other side
  const archives = []; // { id, entry } move local memory into _archived/
  const conflicts = []; // { rel, from } keep the losing file aside
  const memoryPaths = new Set();
  for (const m of local.memories.values()) memoryPaths.add(m.p);
  for (const m of remote.memories.values()) memoryPaths.add(m.p);
  for (const entry of local.opaque.values()) if (isPlainObject(entry) && typeof entry.path === 'string') memoryPaths.add(entry.path);
  for (const id of Object.keys(baseMem)) if (isPlainObject(baseMem[id]) && typeof baseMem[id].p === 'string') memoryPaths.add(baseMem[id].p);

  const pathOwner = new Map(); // folded path → id, for the merged result
  const claim = (id, entry) => {
    const key = fold(entry.path);
    const owner = pathOwner.get(key);
    if (owner && owner !== id) return false;
    pathOwner.set(key, id);
    merged.set(id, entry);
    return true;
  };
  // A path nothing here uses yet, under any spelling.
  const free = (rel) => !pathOwner.has(fold(rel)) && !local.folded.has(fold(rel));
  const same = (a, b) => !!a && !!b && a.e === b.e && a.f === b.f;
  const newer = (r, l) => entryTime(r.entry) > entryTime(l.entry);
  // `a` says the memory was replaced by a newer one and `o` does not. Either
  // `a` replaced it ('ended'), or `o` (whose side is `oSide`) lifted the
  // replacement by removing the replacing memory it once had ('lifted').
  const replacement = (a, o, oSide) => {
    const by = a.entry.superseded_by;
    if (typeof by !== 'string' || !by || o.entry.superseded_by) return null;
    return inBase(baseMem, by) && !oSide.memories.has(by) ? 'lifted' : 'ended';
  };

  // Entries this side holds that the merge does not understand stay as they are.
  for (const [id, entry] of local.opaque) {
    merged.set(id, entry);
    if (remote.memories.has(id)) report.skipped++;
  }

  // Local memories first: they keep their paths unless the other side moved them.
  for (const [id, l] of local.memories) {
    const r = remote.memories.get(id);
    const b = inBase(baseMem, id);
    if (!r) {
      const gone = b && (!isReminder(l.entry) || removedThere(id));
      if ((gone || (opts.erased && opts.erased.has(id))) && !remote.invalidIds.has(id)) {
        // Removed elsewhere: archive it here. Recoverable, and whatever was
        // edited here in the meantime is in the archived file.
        archives.push({ id, entry: l.entry });
        report.removed_here++;
        continue;
      }
      claim(id, l.entry);
      if (!b) report.to_cloud_new++; else report.to_cloud_updated++;
      continue;
    }
    if (same(l, r)) { claim(id, l.entry); continue; }

    let takeRemote;
    if (b && same(l, b)) takeRemote = true;
    else if (b && same(r, b)) takeRemote = false;
    else if (l.b === r.b) {
      // Same text: counters and dates differ, and the later state wins. But a
      // side that only recalled the memory must not undo what the other side
      // did on purpose (replaced it, or lifted a replacement), however late
      // the recall was.
      const mine = replacement(l, r, remote);
      const theirs = replacement(r, l, local);
      if (mine) takeRemote = mine === 'lifted';
      else if (theirs) takeRemote = theirs === 'ended';
      else takeRemote = newer(r, l);
    }
    else {
      // The text differs. A side that merely recalled the memory must never
      // beat the side that rewrote it, whatever the clocks say.
      const lEdited = !b || l.b !== b.b;
      const rEdited = !b || r.b !== b.b;
      if (lEdited && !rEdited) takeRemote = false;
      else if (rEdited && !lEdited) takeRemote = true;
      else {
        // Rewritten on both sides. When both carry an edit stamp that counts,
        // the later edit wins, whichever side recalled the memory last.
        // Without one on either side the times of the entries decide, as they
        // did before the stamp existed; with the same stamp on both, the same
        // times without the stamp, which says nothing then.
        const lAt = editStamp(l);
        const rAt = editStamp(r);
        const touched = (m) => entryTime(m.entry, ['last_accessed', 'modified', 'created']);
        if (lAt && rAt) takeRemote = lAt !== rAt ? rAt > lAt : touched(r) > touched(l);
        else takeRemote = newer(r, l);
        report.conflicts++;
        if (!takeRemote) conflicts.push({ rel: r.p, from: path.join(remoteDir, r.p) });
        else conflicts.push({ rel: l.p, from: path.join(localDir, l.p) });
      }
    }

    // Where the file lives. Both sides must reach the same answer, or each
    // would keep its own path and re-upload over the other forever.
    let finalPath = l.p;
    if (l.p !== r.p) {
      let want;
      if (b && b.p === l.p) want = r.p; // moved elsewhere
      else if (b && b.p === r.p) want = l.p; // moved here
      else want = l.p < r.p ? l.p : r.p; // moved on both, or no history
      if (want !== l.p && free(want)) finalPath = want;
    }
    if (finalPath !== l.p) { moves.push({ from: l.p, to: finalPath }); memoryPaths.add(finalPath); }

    const chosen = takeRemote ? r : l;
    const kept = takeRemote ? seenAs(r.entry, r.b, b ? b.b : null) : l.entry;
    claim(id, kept.path === finalPath ? kept : { ...kept, path: finalPath });
    if (takeRemote) {
      if (l.f !== r.f) writes.push({ rel: finalPath, from: path.join(remoteDir, r.p) });
      report.from_cloud_updated++;
    } else {
      report.to_cloud_updated++;
    }
  }

  // Memories only the store has.
  for (const [id, r] of remote.memories) {
    if (local.memories.has(id) || local.opaque.has(id)) continue;
    const b = inBase(baseMem, id);
    if ((b && !isReminder(r.entry)) || forgotten.has(id)) { report.removed_in_cloud++; continue; } // removed here: stays removed
    let entry = seenAs(r.entry, r.b, b ? b.b : null);
    const here = local.files.get(entry.path);
    const occupied = pathOwner.has(fold(entry.path)) || (here !== undefined && here !== r.f) || (here === undefined && local.folded.has(fold(entry.path)));
    if (occupied) {
      const suffix = id.replace(/[^A-Za-z0-9]/g, '').slice(-8) || 'cloud';
      entry = { ...entry, path: entry.path.replace(/\.md$/, `-${suffix}.md`) };
      if (!safeMemoryPath(entry.path) || !free(entry.path)) { report.skipped++; continue; }
    }
    claim(id, entry);
    memoryPaths.add(entry.path);
    if (local.files.get(entry.path) !== r.f) writes.push({ rel: entry.path, from: path.join(remoteDir, r.p) });
    report.from_cloud_new++;
  }

  // A merge that removes an implausible share of the brain is more likely a
  // damaged or wrong copy than an intention.
  const guard = (count, total, where) => {
    if (opts.allowDeletions) return;
    if (count > 5 && count > Math.ceil(total * 0.2)) {
      throw new MergeError(
        `This sync would remove ${count} of ${total} memories ${where}, so nothing was changed. ` +
        wording.allow,
        'MASS_DELETION',
      );
    }
  };
  guard(report.removed_here, local.memories.size, 'from this device');
  guard(report.removed_in_cloud, remote.memories.size, `from ${wording.other}`);

  // The archive index.
  const tombs = opts.tombs instanceof Set ? opts.tombs : new Set(Array.isArray(opts.tombs) ? opts.tombs : []);
  const lArch = archiveOf(localDir, null, false) || {};
  const rArch = archiveOf(remoteDir, remote.files, true);
  const archivingIds = new Set(archives.map((a) => a.id));
  const arch = mergeArchive({
    lArch, rArch, baseArch: hasBase && isPlainObject(base.archive) ? base.archive : null,
    tombs, activeIds: new Set(merged.keys()), archivingIds,
  });
  for (const a of archives) arch.skipFiles.add(`${ARCHIVE_DIR}/${a.entry.path}`);
  if (!opts.allowDeletions) {
    const total = Object.keys(lArch).length;
    if (arch.removed > 5 && arch.removed > Math.ceil(total * 0.2)) {
      throw new MergeError(
        `This sync would remove ${arch.removed} of ${total} archived memories from this device, so nothing was changed. ` +
        wording.allow,
        'MASS_DELETION',
      );
    }
  }
  const wantedArchiveFiles = new Set();
  for (const id of Object.keys(arch.out)) if (typeof arch.out[id].archived_path === 'string') wantedArchiveFiles.add(arch.out[id].archived_path.split(path.sep).join('/'));
  const archiveChanged = stable(arch.out) !== stable(lArch);
  const carriesArchive = rArch !== null;

  // A file that holds a memory erased for good, with no entry for it: left by a
  // copy that was updated without removing what is gone. Nobody can recall it,
  // but the text is there. It is never taken, and removed where it is found.
  const erased = new Set([...erasedIds(localDir), ...erasedIds(remoteDir)]);
  const leftoversOf = (side) => {
    const out = new Set();
    if (erased.size === 0) return out;
    const owned = new Set([...side.memories.values()].map((m) => m.p));
    for (const rel of side.files.keys()) {
      if (!rel.endsWith('.md') || owned.has(rel) || inArchive(rel)) continue;
      const id = memoryIdOf(fs.readFileSync(path.join(side.dir, rel), 'utf-8'));
      if (id !== null && erased.has(id) && !merged.has(id)) out.add(rel);
    }
    return out;
  };
  // What happened to a reminder goes with the reminder only when that is erased.
  const stateOfErased = (id) => id !== null && erased.has(id) && !merged.has(id);
  const leftHere = leftoversOf(local);
  const leftThere = leftoversOf(remote);

  // Every other file: three-way by content hash.
  const deletes = [];
  const generic = (rel) => !STRUCTURED.has(fold(rel)) && !memoryPaths.has(rel);
  // "Foo.md" here and "foo.md" there are one file: a file system that ignores
  // case can hold only one of them. Taken for two, each device would see its own
  // as removed by the other. The file keeps the name it has here. Where a side
  // has several spellings it is not known which is meant, so none is matched.
  // Archived files go with their entry, by exact name.
  const spellings = (names) => {
    const out = new Map();
    for (const rel of names) {
      if (!generic(rel) || inArchive(rel)) continue;
      const key = fold(rel);
      if (out.has(key)) out.get(key).push(rel); else out.set(key, [rel]);
    }
    return out;
  };
  const localNames = spellings(local.files.keys());
  const remoteNames = spellings(remote.files.keys());
  const baseNames = spellings(Object.keys(baseFiles));
  const only = (names, rel) => { const all = names.get(fold(rel)); return all && all.length === 1 ? all[0] : null; };
  const matched = new Set(); // files of the other side that are one here under another spelling
  for (const [rel, lh] of local.files) {
    if (!generic(rel)) continue;
    const stateId = stateFileId(rel);
    if (leftHere.has(rel) || stateOfErased(stateId)) { deletes.push(rel); report.files_removed_here++; continue; }
    if (stateId !== null && !remote.files.has(rel)) continue; // missing there is not removed there
    let theirs = rel;
    let bh = inBase(baseFiles, rel);
    if (only(localNames, rel)) {
      if (!remote.files.has(rel) && only(remoteNames, rel)) { theirs = only(remoteNames, rel); matched.add(theirs); }
      if (!bh && only(baseNames, rel)) bh = baseFiles[only(baseNames, rel)];
    }
    if (leftThere.has(theirs)) continue;
    const rh = remote.files.get(theirs);
    if (rh === undefined) {
      // An archived file leaves only with its entry, and never because the
      // store's copy has no archive at all.
      if (inArchive(rel)) {
        if (carriesArchive && bh && bh === lh && arch.dropFiles.has(rel)) { deletes.push(rel); report.files_removed_here++; }
        continue;
      }
      if (remote.folded.has(fold(rel))) continue; // there under another spelling: not removed
      if (bh && bh === lh) { deletes.push(rel); report.files_removed_here++; }
      continue;
    }
    if (rh === lh) continue;
    if (bh && bh === lh) { writes.push({ rel, from: path.join(remoteDir, theirs) }); report.files_from_cloud++; continue; }
    if (bh && bh === rh) continue;
    // Changed on both sides. Here wins; the other copy is kept aside, except
    // for directory summaries, which are derived.
    if (path.posix.basename(rel) !== '_meta.json') conflicts.push({ rel, from: path.join(remoteDir, theirs) });
  }
  // The same stop for other files: a store copy that lost a large share of them
  // (a client that does not carry them, a damaged upload) must not empty this side.
  if (!opts.allowDeletions) {
    let genericCount = 0;
    for (const rel of local.files.keys()) if (generic(rel)) genericCount++;
    if (deletes.length > 20 && deletes.length > Math.ceil(genericCount * 0.2)) {
      throw new MergeError(
        `This sync would remove ${deletes.length} of ${genericCount} supporting files (skills, summaries, backups) from this device, so nothing was changed. ` +
        wording.allow,
        'MASS_DELETION',
      );
    }
  }
  for (const [rel, rh] of remote.files) {
    if (!generic(rel) || local.files.has(rel) || matched.has(rel) || leftThere.has(rel)) continue;
    const stateId = stateFileId(rel);
    if (stateId !== null ? stateOfErased(stateId) : inBase(baseFiles, rel)) continue; // removed here
    // Removed here under another spelling. With another text it may be a new file: taken.
    if (stateId === null && !inArchive(rel) && !local.folded.has(fold(rel)) && only(baseNames, rel) && baseFiles[only(baseNames, rel)] === rh) continue;
    if (arch.skipFiles.has(rel)) continue; // an archived copy this device does not take
    if (inArchive(rel) && !wantedArchiveFiles.has(rel)) continue; // an archived file no entry accounts for
    // Another spelling of a file that exists here would overwrite it on a
    // file system that ignores case.
    if (local.folded.has(fold(rel)) || pathOwner.has(fold(rel))) { report.skipped++; continue; }
    writes.push({ rel, from: path.join(remoteDir, rel) });
    report.files_from_cloud++;
  }

  // Structured files.
  const liveIds = new Set(merged.keys());
  const json = []; // { rel, data }
  const text = []; // { rel, data, mode }

  const localIndex = local.index && isPlainObject(local.index) ? local.index : null;
  const remoteIndex = remote.index;
  const indexOut = { ...(localIndex || {}) };
  if (!localIndex && remoteIndex) {
    for (const key of ['version', 'created', 'config']) if (remoteIndex[key] !== undefined) indexOut[key] = remoteIndex[key];
  }
  indexOut.memories = {};
  for (const id of [...merged.keys()].sort()) if (safeKey(id)) indexOut.memories[id] = merged.get(id);
  indexOut.memory_count = merged.size;
  const localIndexChanged = !localIndex || stable(localIndex.memories || {}) !== stable(indexOut.memories);
  if (localIndexChanged) json.push({ rel: INDEX_FILE, data: indexOut });

  const lAssoc = readJSON(path.join(localDir, ASSOC_FILE));
  const rAssoc = remote.files.has(ASSOC_FILE) ? readJSON(path.join(remoteDir, ASSOC_FILE)) : null;
  if (lAssoc || rAssoc) {
    const edges = mergeEdges(lAssoc, rAssoc, liveIds);
    if (!lAssoc || stable(lAssoc.edges || {}) !== stable(edges)) json.push({ rel: ASSOC_FILE, data: { ...(lAssoc || { version: 1 }), edges } });
  }

  const lCtx = readJSON(path.join(localDir, CONTEXTS_FILE));
  const rCtx = remote.files.has(CONTEXTS_FILE) ? readJSON(path.join(remoteDir, CONTEXTS_FILE)) : null;
  if (rCtx && Array.isArray(rCtx.sessions)) {
    const mine = lCtx && Array.isArray(lCtx.sessions) ? lCtx.sessions : [];
    const when = (s) => Date.parse(s && (s.ended || s.started)) || 0;
    const byId = new Map();
    const loose = []; // local sessions with no usable id are kept as they are
    for (const s of mine) {
      if (isPlainObject(s) && safeKey(s.session_id)) byId.set(s.session_id, s); else loose.push(s);
    }
    for (const s of rCtx.sessions) {
      if (!isPlainObject(s) || !safeKey(s.session_id)) continue;
      const have = byId.get(s.session_id);
      // One answer on both sides: the later record, a tie broken by content.
      if (!have || when(s) > when(have) || (when(s) === when(have) && stable(s) > stable(have))) byId.set(s.session_id, s);
    }
    const sorted = loose.concat([...byId.values()])
      .sort((a, b) => when(a) - when(b) || (stable(a) < stable(b) ? -1 : stable(a) > stable(b) ? 1 : 0))
      .slice(-MAX_CONTEXT_SESSIONS);
    // Rewrite only when the sessions themselves differ; a different order alone
    // is not worth touching the file (and taking a backup) for.
    const bag = (list) => list.map((x) => stable(x)).sort().join('\n');
    if (!lCtx || bag(mine) !== bag(sorted)) json.push({ rel: CONTEXTS_FILE, data: { ...(lCtx || { version: 1 }), sessions: sorted } });
  }

  const keyed = (file, field, reader, keyOf, baseHashes, keep) => {
    const l = reader(localDir);
    const r = remote.files.has(file) ? reader(remoteDir) : null;
    if (!l && !r) return;
    // `field` may be a function of the file, for the one list with two names;
    // the result keeps the name this device's file already uses.
    const nameIn = (j) => (typeof field === 'function' ? field(j) : field);
    const mergedList = mergeKeyedList(hasBase ? baseHashes : null, l && l[nameIn(l)], r && r[nameIn(r)], keyOf, keep);
    const out = nameIn(l || r);
    if (!l || stable(l[out]) !== stable(mergedList)) json.push({ rel: file, data: { ...(l || r), [out]: mergedList } });
  };
  keyed(PINNED_FILE, 'pins', pinsOf, (p) => p.id, hasBase ? base.pins : null, (p) => liveIds.has(p.id));
  keyed(QUEUE_FILE, queueField, queueOf, (q) => q.memory_id, hasBase ? base.queue : null, (q) => liveIds.has(q.memory_id));
  keyed(SKILLS_FILE, 'skills', skillsOf, (s) => s.name, hasBase ? base.skills : null, null);

  if (remote.files.has(AUDIT_FILE)) {
    let mine = '';
    try { mine = fs.readFileSync(path.join(localDir, AUDIT_FILE), 'utf-8'); } catch { /* none yet */ }
    const mergedLog = mergeAuditLog(mine, fs.readFileSync(path.join(remoteDir, AUDIT_FILE), 'utf-8'), erasureLedger(localDir));
    if (mergedLog !== null) text.push({ rel: AUDIT_FILE, data: mergedLog, mode: 0o600 });
  }

  const archiveIndex = archiveChanged ? arch.out : null;
  const changesLocal = writes.length + moves.length + archives.length + deletes.length + json.length + text.length + (archiveIndex ? 1 : 0) > 0;
  return { localDir, remoteDir, report, writes, moves, archives, archiveIndex, deletes, conflicts, json, text, changesLocal, leftovers: leftThere.size, leftovers_here: leftHere.size, localIndexHash: local.files.get(INDEX_FILE) || null };
}

// ---------------------------------------------------------------------------
// Applying a plan
// ---------------------------------------------------------------------------

/**
 * Resolve `rel` inside `root` for writing. Refuses a path whose existing parent
 * resolves outside the brain (a symlinked directory).
 */
function destFor(root, rel) {
  if (!safeRelPath(rel) && !(rel.startsWith('_archived/') && safeRelPath(rel.slice('_archived/'.length)))) {
    throw new MergeError(`Refusing to write outside the brain: ${rel}`, 'UNSAFE_PATH');
  }
  const realRoot = fs.realpathSync(root);
  const dest = path.join(realRoot, ...rel.split('/'));
  let probe = path.dirname(dest);
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const realProbe = fs.realpathSync(probe);
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) {
    throw new MergeError(`Refusing to write through a link that leaves the brain: ${rel}`, 'UNSAFE_PATH');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let st = null;
  try { st = fs.lstatSync(dest); } catch { st = null; }
  if (st && st.isDirectory()) throw new MergeError(`A directory is in the way of ${rel}`, 'UNSAFE_PATH');
  return dest;
}

/**
 * File operations that remember how to undo themselves. A merge that fails
 * part-way takes back exactly what it did — not a whole-brain restore, which
 * would also take back what another session wrote in the meantime.
 */
function journal() {
  const done = [];
  return {
    write(dest, data, mode) {
      let st = null;
      try { st = fs.lstatSync(dest); } catch { st = null; }
      if (st && st.isSymbolicLink()) {
        // Never write through a link: replace it.
        done.push({ op: 'link', dest, target: fs.readlinkSync(dest) });
        fs.rmSync(dest, { force: true });
      } else if (st) {
        done.push({ op: 'write', dest, prev: fs.readFileSync(dest), mode: st.mode & 0o777 });
      } else {
        done.push({ op: 'create', dest });
      }
      const tmp = `${dest}.tmp.${crypto.randomBytes(4).toString('hex')}`;
      fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
      retryBusy(() => fs.renameSync(tmp, dest));
    },
    rename(from, to) {
      retryBusy(() => fs.renameSync(from, to));
      done.push({ op: 'rename', from, to });
    },
    remove(target) {
      const prev = fs.readFileSync(target);
      const mode = fs.lstatSync(target).mode & 0o777;
      retryBusy(() => fs.rmSync(target, { force: true }));
      done.push({ op: 'remove', dest: target, prev, mode });
    },
    tree(dir) { done.push({ op: 'tree', dir }); },
    undo() {
      for (const step of done.reverse()) {
        try {
          if (step.op === 'write' || step.op === 'remove') {
            fs.mkdirSync(path.dirname(step.dest), { recursive: true });
            fs.writeFileSync(step.dest, step.prev, { mode: step.mode });
          } else if (step.op === 'create') fs.rmSync(step.dest, { force: true });
          else if (step.op === 'link') { fs.rmSync(step.dest, { force: true }); fs.symlinkSync(step.target, step.dest); }
          else if (step.op === 'rename') retryBusy(() => fs.renameSync(step.to, step.from));
          else if (step.op === 'tree') fs.rmSync(step.dir, { recursive: true, force: true });
        } catch { /* keep undoing the rest */ }
      }
      done.length = 0;
    },
  };
}

function indexHash(localDir) {
  try { return sha(fs.readFileSync(path.join(localDir, INDEX_FILE))); } catch { return null; }
}

/**
 * Carry out a plan on the local brain. The caller has already taken a backup.
 * Order: memory and other files first, the index last, so the index never
 * names a file that is not there yet. If anything fails, every step already
 * taken is undone before the error is thrown.
 *
 * @param {Object} plan
 * @param {Object} [opts]
 * @param {string} [opts.stateDir] where conflicts/ goes: `.cloud`, or `.sync` for Git sync
 * @param {Object} [opts.wording] see CLOUD_WORDING
 * @returns {{conflicts_dir: string|null, undo: Function}}
 */
function applyPlan(plan, opts = {}) {
  const { localDir } = plan;
  const now = opts.now || new Date().toISOString();
  const moved = () => new MergeError('The brain changed while syncing.', 'LOCAL_MOVED');

  // The local index moved since the plan was made (another session wrote).
  if (indexHash(localDir) !== plan.localIndexHash) throw moved();

  // Read every source before writing anything: a missing source aborts cleanly.
  const sources = plan.writes.map((w) => {
    const st = fs.lstatSync(w.from);
    if (!st.isFile()) throw new MergeError(`Not a regular file in the downloaded copy: ${w.rel}`, 'UNSAFE_PATH');
    return { rel: w.rel, data: fs.readFileSync(w.from) };
  });

  const j = journal();
  let conflictsDir = null;
  try {
    if (plan.conflicts.length > 0) {
      conflictsDir = path.join(localDir, opts.stateDir || '.cloud', 'conflicts', now.replace(/[:.]/g, ''));
      j.tree(conflictsDir);
      for (const c of plan.conflicts) {
        if (!safeRelPath(c.rel)) continue;
        const dest = path.join(conflictsDir, ...c.rel.split('/'));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, fs.readFileSync(c.from), { mode: 0o600 });
      }
    }

    for (const m of plan.moves || []) {
      const from = path.join(fs.realpathSync(localDir), ...m.from.split('/'));
      let ok = false;
      try { ok = fs.lstatSync(from).isFile(); } catch { ok = false; }
      if (!ok) continue; // nothing to move; a write below may still create the file
      const to = destFor(localDir, m.to);
      if (fs.existsSync(to)) throw new MergeError(`Something is already at ${m.to}`, 'UNSAFE_PATH');
      j.rename(from, to);
    }

    for (const s of sources) j.write(destFor(localDir, s.rel), s.data);

    if (plan.archives.length > 0 || plan.archiveIndex) {
      const archPath = path.join(localDir, '_archived', 'index.json');
      const arch = readJSON(archPath) || { version: 1, archived_count: 0, memories: {} };
      if (!isPlainObject(arch.memories)) arch.memories = {};
      if (plan.archiveIndex) {
        arch.memories = {};
        for (const id of Object.keys(plan.archiveIndex).sort()) if (safeKey(id)) arch.memories[id] = plan.archiveIndex[id];
      }
      for (const { id, entry } of plan.archives) {
        let archivedPath = null;
        const src = path.join(fs.realpathSync(localDir), ...entry.path.split('/'));
        let isFile = false;
        try { isFile = fs.lstatSync(src).isFile(); } catch { isFile = false; }
        if (isFile) {
          let rel = `_archived/${entry.path}`;
          if (fs.existsSync(path.join(localDir, ...rel.split('/')))) rel = rel.replace(/\.md$/, `-${now.replace(/[^0-9]/g, '')}.md`);
          const dest = destFor(localDir, rel);
          if (fs.existsSync(dest)) throw new MergeError(`The archive already holds ${rel}`, 'ARCHIVE_TAKEN');
          j.rename(src, dest);
          archivedPath = rel;
        }
        // The other side's record of the same removal is kept, so both agree.
        if (isPlainObject(arch.memories[id])) { arch.memories[id] = { ...arch.memories[id], archived_path: archivedPath }; continue; }
        arch.memories[id] = {
          path: entry.path, archived_path: archivedPath, title: entry.title, type: entry.type,
          cognitive_type: entry.cognitive_type, strength: entry.strength, salience: entry.salience,
          confidence: entry.confidence, tags: entry.tags || [], archived_date: now,
          archived_reason: (opts.wording || CLOUD_WORDING).removed,
        };
      }
      arch.archived_count = Object.keys(arch.memories).length;
      fs.mkdirSync(path.dirname(archPath), { recursive: true });
      j.write(archPath, JSON.stringify(arch, null, 2) + '\n');
    }

    for (const rel of plan.deletes) {
      if (!safeRelPath(rel)) continue;
      const target = path.join(fs.realpathSync(localDir), ...rel.split('/'));
      let isFile = false;
      try { isFile = fs.lstatSync(target).isFile(); } catch { isFile = false; }
      if (isFile) j.remove(target);
    }

    for (const t of plan.text) j.write(destFor(localDir, t.rel), t.data, t.mode);
    for (const item of plan.json.filter((x) => x.rel !== INDEX_FILE)) {
      j.write(destFor(localDir, item.rel), JSON.stringify(item.data, null, 2) + '\n');
    }
    // The index goes last, and only if no other session wrote it meanwhile:
    // ours was computed from the one we read, and would drop what they added.
    const indexItem = plan.json.find((x) => x.rel === INDEX_FILE);
    if (indexHash(localDir) !== plan.localIndexHash) throw moved();
    if (indexItem) j.write(destFor(localDir, INDEX_FILE), JSON.stringify({ ...indexItem.data, last_updated: now }, null, 2) + '\n');
  } catch (err) {
    j.undo();
    throw err;
  }

  return { conflicts_dir: conflictsDir, undo: () => j.undo() };
}

/** The indexed memories that have no file. */
function verifyBrain(dir, known) {
  const index = readJSON(path.join(dir, INDEX_FILE));
  if (!index || !isPlainObject(index.memories)) return { ok: false, missing: [], reason: 'index.json is not readable' };
  const missing = [];
  for (const id of Object.keys(index.memories)) {
    const p = index.memories[id] && index.memories[id].path;
    let ok = false;
    try { ok = typeof p === 'string' && fs.lstatSync(path.join(dir, ...p.split('/'))).isFile(); } catch { ok = false; }
    if (!ok) missing.push(id);
  }
  // Entries that were already without a file before the merge are not its doing.
  const fresh = known ? missing.filter((id) => !known.has(id)) : missing;
  return { ok: fresh.length === 0, missing, reason: fresh.length ? `${fresh.length} indexed memories have no file` : null };
}

module.exports = {
  MergeError,
  LOCAL_ONLY_TOP,
  loadSide,
  manifestOf,
  sameContent,
  validBase,
  checkLocalRemovals,
  archiveOf,
  erasedIds,
  memoryIdOf,
  mergeArchive,
  fold,
  planMerge,
  applyPlan,
  verifyBrain,
  // exported for tests
  safeRelPath,
  safeMemoryPath,
  safeId,
  mergeKeyedList,
  mergeAuditLog,
  bodyOf,
};
