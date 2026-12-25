/**
 * Brain Memory — reminders
 *
 * A reminder is an ordinary memory of type `reminder`, with an optional date in
 * `due`. Storing, consent checks, signatures, search and forgetting are the ones
 * every memory has. Only its state (done, cancelled, moved, reopened) lives
 * outside the memory: each change adds one small file to `_reminders/`, written
 * once and never edited.
 *
 * ── Why the state is not a field in the memory ───────────────────────────
 * Sync keeps one whole version of a memory, the one used last. With the state
 * inside, a reminder finished on one computer and only *searched for* later on
 * another came back as open on both. Files that are only ever added cannot
 * undo each other: devices that hold the same files work out the same state,
 * whatever order the files arrived in and whatever their clocks say.
 *
 * ── What a reminder is not ───────────────────────────────────────────────
 * It is a note, never a permission. Showing one does not start the work it
 * describes. Nothing runs in the background and nothing notifies anyone: a due
 * reminder is shown when a session starts, and when someone asks.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { retryBusy } = require('./fs-retry');
const { withBrainLock } = require('./brain-lock');
const { readMemoryFile } = require('./memory-file');
const { atomicWriteSync, validateBrainPath } = require('./index-manager');
const { hidesPending } = require('./quarantine');
const { isSensitiveHidden } = require('./sensitivity');
const { loadOrCreateKey, signFields, verifyFields, verifyEntry, signatureMode, trustContext } = require('./signing');

const REMINDER_TYPE = 'reminder';
const STATE_DIR = '_reminders';
const STATE_VERSION = 1;
// Lower case only: macOS and Windows treat `A` and `a` as one name.
const STATE_NAME_RE = /^(mem_[0-9a-z_-]+)\.(done|cancel|snooze|reopen)\.[0-9a-z]{8}\.json$/;
// Any other id could never be finished, since no state file can carry its name. The id
// also ends up in the command an agent is told to run, so it holds nothing a shell reads.
const USABLE_ID = /^mem_[0-9a-z_-]{1,100}$/;
const EVENTS = ['done', 'cancel', 'snooze', 'reopen'];
const LIMITS = {
  title: 160,        // characters
  note: 4000,        // characters
  open: 200,         // open reminders in one brain
  years: 10,         // how far ahead a date may lie
  stateBytes: 4096,  // size of one state file
};
// A day without a time counts from its start: whoever opens a session early that
// morning sees the reminder too.
const DEFAULT_TIME = '00:00';
// What a session is shown when it starts.
const SHOWN = {
  max: 3,                      // reminders; the rest is counted
  elsewhere: 48 * 3600 * 1000, // overdue this long, one shows in every project
  title: 120,                  // characters in the line
  project: 40,
  note: 400,                   // characters of the note, for the agent only
  tokens: 400,                 // of the working-memory budget, all together
};

/** The memory a state file belongs to, from its path inside the brain; null for any other file. */
function stateFileId(rel) {
  const m = rel.toLowerCase().startsWith(`${STATE_DIR}/`) ? STATE_NAME_RE.exec(rel.slice(STATE_DIR.length + 1)) : null;
  return m ? m[1] : null;
}

// Characters nobody sees: they reverse the order of a line, or hide words in it.
// The joiners that emoji and some scripts need are not among them.
const HIDDEN = /[\u00ad\u200b\u2060-\u2064\u202a-\u202e\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g; // all but tab and line feed
const visible = (text) => text.replace(HIDDEN, '');

/** JSON for a terminal: what a title or a note may carry unseen is written as an escape. */
const toPrintable = (value, space) => JSON.stringify(value, null, space)
  .replace(HIDDEN, (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''))
  .replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

const isReminder = (entry) => Boolean(entry && entry.type === REMINDER_TYPE);

// --- Time --------------------------------------------------------------------

const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * True for a moment written the way `toISOString` writes it, and nothing else.
 * State files are also read outside JavaScript, so only this one form counts.
 */
function isInstant(value) {
  if (typeof value !== 'string' || !INSTANT_RE.test(value)) return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && new Date(t).toISOString() === value;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');
const clockOf = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
/** `4 Jan 2027`, in this computer's time zone. */
const dayOf = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
/** `Mon 4 Jan 2027, 09:00`, in this computer's time zone. */
const localTime = (d) => `${DAYS[d.getDay()]} ${dayOf(d)}, ${clockOf(d)}`;
/** True at the first moment of a day here. That is not always 00:00: some clocks go forward at midnight. */
const startsDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() === d.getTime();
/** When a reminder is due: `Mon 4 Jan 2027`, with the time only when it has one. */
const dueTime = (d) => (startsDay(d) ? `${DAYS[d.getDay()]} ${dayOf(d)}` : localTime(d));

function timeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'; } catch { return 'local time'; }
}

function clockParts(text) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text || ''));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** A local date and time, or null when the calendar has no such day. */
function localDate(year, month, day, hour, minute, second = 0) {
  const d = new Date(year, month - 1, day, hour, minute, second);
  // A clock change can move the hour (02:30 may not exist that night). The day must hold.
  const noon = new Date(year, month - 1, day, 12);
  if (noon.getFullYear() !== year || noon.getMonth() !== month - 1 || noon.getDate() !== day) return null;
  return d;
}

function checkRange(date, now) {
  const limit = new Date(now);
  limit.setFullYear(limit.getFullYear() + LIMITS.years);
  if (date > limit) throw new Error(`That is more than ${LIMITS.years} years ahead (now it is ${localTime(now)})`);
  return date;
}

/**
 * The moment a person means by `2027-01-04`, `2027-01-04 14:30` or a full ISO
 * time. Without a zone it is this computer's local time; without a time it is
 * `defaultTime` on that day.
 *
 * @param {string} text
 * @param {{now?: Date, defaultTime?: string, allowPast?: boolean}} [opts]
 * @returns {Date}
 * @throws {Error} a message for the person who typed it
 */
function parseWhen(text, opts = {}) {
  const now = opts.now || new Date();
  const input = String(text == null ? '' : text).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?\s?(Z|[+-]\d{2}:?\d{2})?)?$/i.exec(input);
  if (!m) {
    throw new Error(`Not a date brain can read: ${JSON.stringify(input.slice(0, 60))}. Use 2027-01-04, "2027-01-04 14:30" or 2027-01-04T14:30:00Z`);
  }
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const noSuch = () => new Error(`There is no such date or time: ${input}`);
  if (month < 1 || month > 12 || day < 1) throw noSuch();

  if (m[4] === undefined) {
    const [h, min] = clockParts(opts.defaultTime) || clockParts(DEFAULT_TIME);
    const date = localDate(year, month, day, h, min);
    if (!date) throw noSuch();
    // Today counts: it is then due at once.
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (!opts.allowPast && date < startOfToday) throw new Error(`${dayOf(date)} has passed (now it is ${localTime(now)})`);
    return checkRange(date, now);
  }

  const [hour, minute, second] = [Number(m[4]), Number(m[5]), Number(m[6] || 0)];
  if (hour > 23 || minute > 59 || second > 59) throw noSuch();
  let date;
  if (m[7]) {
    if (!localDate(year, month, day, 12, 0)) throw noSuch();
    // The space before the zone goes first: in the T form it is the only one.
    date = new Date(input.replace(/\s(?=(?:Z|[+-]\d{2}:?\d{2})$)/i, '').replace(' ', 'T').toUpperCase().replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    if (!Number.isFinite(date.getTime())) throw noSuch();
  } else {
    date = localDate(year, month, day, hour, minute, second);
    if (!date) throw noSuch();
  }
  // Typed to the minute, so the current minute has not passed yet.
  const from = m[6] === undefined ? Math.floor(now.getTime() / 60000) * 60000 : now.getTime();
  if (!opts.allowPast && date.getTime() < from) throw new Error(`${localTime(date)} has passed (now it is ${localTime(now)})`);
  return checkRange(date, now);
}

/**
 * `30m` and `4h` from now; `3d` and `2w` at the same local clock time, that many
 * calendar days later.
 *
 * @returns {Date}
 * @throws {Error}
 */
function parseDuration(text, opts = {}) {
  const now = opts.now || new Date();
  const m = /^(\d{1,7})(m|h|d|w)$/.exec(String(text == null ? '' : text).trim());
  if (!m || Number(m[1]) === 0) {
    throw new Error(`Not a duration brain can read: ${JSON.stringify(String(text).slice(0, 60))}. Use 30m, 4h, 3d or 2w`);
  }
  const n = Number(m[1]);
  const date = new Date(now);
  if (m[2] === 'm') date.setTime(now.getTime() + n * 60000);
  else if (m[2] === 'h') date.setTime(now.getTime() + n * 3600000);
  else date.setDate(date.getDate() + n * (m[2] === 'w' ? 7 : 1));
  if (!Number.isFinite(date.getTime())) throw new Error(`That is more than ${LIMITS.years} years ahead (now it is ${localTime(now)})`);
  return checkRange(date, now);
}

// --- State files -------------------------------------------------------------

/** The record without its signature, keys sorted: the bytes a signature covers. */
function stateBody(record) {
  const out = {};
  for (const k of Object.keys(record).sort()) if (k !== 'sig') out[k] = record[k];
  return JSON.stringify(out);
}

const stateFields = (record) => ({ id: record.id, type: 'reminder-state', body: stateBody(record) });

/** The record of one state file, or null when it does not hold to the format. */
function parseState(name, text) {
  const m = STATE_NAME_RE.exec(name);
  if (!m) return null;
  let rec;
  try { rec = JSON.parse(text); } catch { return null; }
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
  if (rec.v !== STATE_VERSION || rec.id !== m[1] || rec.event !== m[2] || !isInstant(rec.at)) return null;
  if (rec.event === 'snooze' && !isInstant(rec.until)) return null;
  if (rec.event === 'reopen' && !(Array.isArray(rec.withdraws) && rec.withdraws.every((w) => typeof w === 'string'))) return null;
  return rec;
}

/**
 * Every readable state file, by memory id. Never throws: a damaged file, a link
 * or a folder that is not one is skipped and counted.
 *
 * `unsigned` counts the files left out because `signature_mode` is `enforce` and
 * their signature is not valid.
 *
 * @returns {{ byId: Map<string, {name: string, record: Object}[]>, skipped: number, unsigned: number }}
 */
function readStateFiles(brainDir, config = {}) {
  const out = { byId: new Map(), skipped: 0, unsigned: 0 };
  const dir = path.join(brainDir, STATE_DIR);
  let names;
  try {
    if (!fs.lstatSync(dir).isDirectory()) { out.skipped++; return out; }
    names = fs.readdirSync(dir);
  } catch { return out; }
  const enforce = signatureMode(config) === 'enforce';
  let ctx = null;
  for (const name of names.sort()) {
    if (name.startsWith('.') || name.includes('.tmp.')) continue; // not a finished state file
    let record = null;
    try {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      if (STATE_NAME_RE.test(name) && stat.isFile() && stat.size <= LIMITS.stateBytes) {
        record = parseState(name, retryBusy(() => fs.readFileSync(file, 'utf-8')));
      }
    } catch { record = null; }
    if (!record) { out.skipped++; continue; }
    if (enforce) {
      ctx = ctx || trustContext(brainDir);
      if (verifyFields(brainDir, record.sig, stateFields(record), ctx) !== 'valid') { out.unsigned++; continue; }
    }
    const list = out.byId.get(record.id);
    if (list) list.push({ name, record }); else out.byId.set(record.id, [{ name, record }]);
  }
  return out;
}

/** Who made a change: one short word, whatever a file from elsewhere holds. */
const byOf = (record) => (typeof record.by === 'string' && /^[a-z0-9-]{1,30}$/.test(record.by) ? record.by : 'unknown');

/** The done and cancel files no reopen has named. */
function closingFiles(files) {
  const withdrawn = new Set();
  for (const { record } of files) if (record.event === 'reopen') for (const w of record.withdraws) withdrawn.add(w);
  return files.filter(({ name, record }) => (record.event === 'done' || record.event === 'cancel') && !withdrawn.has(name));
}

const isLater = (a, b) => a.record.at > b.record.at || (a.record.at === b.record.at && a.name > b.name);

/**
 * The state of a reminder, worked out from its files on every read. The order of
 * the files does not matter. `done` beats `snooze` whatever the clocks say, and a
 * reopen withdraws only the files it names, so a `done` it had not seen counts.
 *
 * The same rules exist outside this repository; test/fixtures/reminder-state.json
 * holds the cases both must pass.
 *
 * @param {Object} entry - index entry
 * @param {{name: string, record: Object}[]} [files]
 * @returns {{ status: 'open'|'done'|'cancelled'|'replaced', due: string|null, closed: string|null }}
 */
function stateOf(entry, files = []) {
  let snooze = null;
  for (const f of files) if (f.record.event === 'snooze' && (!snooze || isLater(f, snooze))) snooze = f;
  // A date that cannot be read counts as no date: the reminder still shows.
  const due = snooze ? snooze.record.until : isInstant(entry && entry.due) ? entry.due : null;
  if (entry && entry.superseded_by) return { status: 'replaced', due, closed: null };
  const closing = closingFiles(files);
  if (!closing.length) return { status: 'open', due, closed: null };
  const done = closing.filter((f) => f.record.event === 'done');
  const deciding = done.length ? done : closing;
  return {
    status: done.length ? 'done' : 'cancelled',
    due,
    closed: deciding.map((f) => f.record.at).sort()[0],
  };
}

/** Eight characters of a-z and 0-9. */
function randomPart() {
  let s = '';
  for (let i = 0; i < 8; i++) s += crypto.randomInt(36).toString(36);
  return s;
}

/**
 * Add one state file. Written under a temporary name first, so nobody reads half
 * of it and no sync picks it up.
 *
 * @param {string} brainDir
 * @param {string} id
 * @param {{event: string, until?: string, withdraws?: string[], after?: string, by?: string, now?: Date, config?: Object}} change
 *   `after`: a moment this change must come later than. The latest snooze wins, so
 *   without it a snooze made here would lose to one from a computer whose clock is ahead.
 * @returns {{ name: string, record: Object }}
 */
function addState(brainDir, id, change) {
  const { event, until, withdraws, after, by = 'cli', now = new Date(), config = {} } = change;
  const record = {
    v: STATE_VERSION, id, event, at: after && after >= now.toISOString() ? new Date(Date.parse(after) + 1).toISOString() : now.toISOString(),
    ...(event === 'snooze' ? { until } : {}),
    ...(event === 'reopen' ? { withdraws: [...(withdraws || [])].sort() } : {}),
    by,
  };
  const name = `${id}.${event}.${randomPart()}.json`;
  if (!parseState(name, JSON.stringify(record))) throw new Error(`Not a valid reminder change: ${event} on ${id}`);
  return withBrainLock(brainDir, () => {
    if (signatureMode(config) !== 'off') {
      try { record.sig = signFields(loadOrCreateKey(brainDir), stateFields(record)); } catch (err) {
        // An unsigned change counts, except under `enforce`: a damaged key must not
        // leave a reminder that comes back for ever.
        if (signatureMode(config) === 'enforce') throw new Error(`This change cannot be signed, and signature_mode is enforce: the signing key of this device cannot be read (${err.message})`);
      }
    }
    const text = JSON.stringify(record) + '\n';
    if (Buffer.byteLength(text) > LIMITS.stateBytes) throw new Error('This reminder was finished and reopened too often. Create a new one.');
    const dir = path.join(brainDir, STATE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`${STATE_DIR} in the brain folder is not a folder`);
    const file = path.join(dir, name);
    if (fs.existsSync(file)) throw new Error('A reminder change with this name exists. Try again.');
    const tmp = `${file}.tmp.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    try { retryBusy(() => fs.renameSync(tmp, file)); } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* already gone */ }
      throw err;
    }
    return { name, record };
  });
}

/** Remove the state files of a memory that is erased for good. Returns how many. */
function dropState(brainDir, id) {
  const dir = path.join(brainDir, STATE_DIR);
  let names;
  try {
    if (!fs.lstatSync(dir).isDirectory()) return 0;
    names = fs.readdirSync(dir);
  } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const m = STATE_NAME_RE.exec(name);
    if (!m || m[1] !== id) continue;
    retryBusy(() => fs.rmSync(path.join(dir, name), { force: true }));
    n++;
  }
  return n;
}

// --- Putting an older copy of the brain back ---------------------------------

/**
 * What an undo, a restore or an import must not take away: read this before the
 * brain is replaced, and give it to `keepReminders` afterwards, under one lock.
 * Never throws: a brain that cannot be read is what people restore from.
 */
function holdReminders(brainDir) {
  const read = (rel) => {
    try {
      const file = path.join(brainDir, rel);
      validateBrainPath(file, brainDir);
      return fs.lstatSync(file).isFile() ? fs.readFileSync(file) : null; // a pipe would never end
    } catch { return null; }
  };
  const entriesOf = (rel) => {
    try { return Object.entries(JSON.parse(read(rel).toString('utf-8')).memories).filter(([, e]) => isReminder(e)); } catch { return []; }
  };
  const held = { active: new Map(), archived: new Map(), erased: new Set(), state: new Map() };
  for (const [id, entry] of entriesOf('index.json')) held.active.set(id, { entry, file: read(String(entry.path)) });
  for (const [id, entry] of entriesOf('_archived/index.json')) held.archived.set(id, { entry, file: read(String(entry.archived_path)) });
  try { held.erased = require('./cloud-merge').erasedIds(brainDir); } catch { /* no record of any */ }
  let names = [];
  try { names = fs.readdirSync(path.join(brainDir, STATE_DIR)); } catch { /* none yet */ }
  for (const name of names) {
    const file = STATE_NAME_RE.test(name) ? read(`${STATE_DIR}/${name}`) : null;
    if (file) held.state.set(name, file);
  }
  return held;
}

/**
 * After an older copy was put in place: reminders made since are back with their
 * files, every change made since still counts, and one that was forgotten or
 * erased since stays that way. Everything else is as the older copy has it.
 */
function keepReminders(held, brainDir) {
  const write = (rel, data) => {
    const file = path.join(brainDir, rel);
    try { validateBrainPath(file, brainDir); } catch { return false; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicWriteSync(file, data);
    return true;
  };
  const indexAt = (rel) => {
    try {
      const index = JSON.parse(fs.readFileSync(path.join(brainDir, rel), 'utf-8'));
      return index && index.memories && typeof index.memories === 'object' ? index : null;
    } catch { return null; }
  };
  const save = (rel, index, count) => {
    index[count] = Object.keys(index.memories).length;
    write(rel, JSON.stringify(index, null, 2) + '\n');
  };

  for (const [name, data] of held.state) {
    if (!fs.existsSync(path.join(brainDir, STATE_DIR, name))) write(`${STATE_DIR}/${name}`, data);
  }
  const index = indexAt('index.json');
  if (!index) return; // the older copy has no index that can be read: nothing to add to
  const archive = indexAt('_archived/index.json') || { version: 1, archived_count: 0, memories: {} };
  let changed = false;
  let archiveChanged = false;

  for (const [id, { entry, file }] of held.active) {
    if (Object.hasOwn(index.memories, id) || !file || typeof entry.path !== 'string') continue;
    let rel = entry.path;
    // Another memory has this name in the older copy: this one gets its id in the name.
    const taken = Object.values(index.memories).some((e) => e && String(e.path).toLowerCase() === rel.toLowerCase());
    if (taken) rel = rel.replace(/\.md$/, `-${id.slice(-6)}.md`);
    if (!write(rel, file)) continue;
    index.memories[id] = { ...entry, path: rel };
    changed = true;
  }

  for (const [id, entry] of Object.entries(index.memories)) {
    const erased = held.erased.has(id);
    const forgotten = erased ? null : held.archived.get(id);
    if (!isReminder(entry) || held.active.has(id) || (!forgotten && !erased)) continue;
    if (forgotten && !Object.hasOwn(archive.memories, id)) {
      if (forgotten.file && !write(forgotten.entry.archived_path, forgotten.file)) continue;
      archive.memories[id] = forgotten.entry;
      archiveChanged = true;
    }
    delete index.memories[id];
    changed = true;
    try {
      const file = path.join(brainDir, String(entry.path));
      validateBrainPath(file, brainDir);
      retryBusy(() => fs.rmSync(file, { force: true }));
    } catch { /* outside the brain: not ours to remove */ }
  }
  for (const id of held.erased) if (!Object.hasOwn(index.memories, id)) dropState(brainDir, id);
  if (archiveChanged) save('_archived/index.json', archive, 'archived_count');
  if (changed) save('index.json', index, 'memory_count');
}

// --- Reading -----------------------------------------------------------------

const nameIn = (entry, field) => {
  const p = ((entry && entry.encoding_context) || {})[field];
  return typeof p === 'string' && p ? p : null;
};
const projectOf = (entry) => nameIn(entry, 'project');
// The second name of a reminder: the root of the repository it was set in, kept
// in `encoding_context.repository` when it differs from the folder. Only
// reminders have it, and one without it has the one name it always had.
const repositoryOf = (entry) => nameIn(entry, 'repository');

const sameFolder = (a, b) => {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return real(a) === real(b);
};

/**
 * The name of the repository a folder lies in: the folder that holds `.git`,
 * and for a linked Git worktree the main checkout, since a worktree is thrown
 * away when its task is done. Null outside a repository. Read from the files;
 * no program is started.
 *
 * The home folder never counts: with dotfiles kept in Git there, every folder
 * below it would belong to one project.
 *
 * @param {string} cwd
 * @param {string} [home]
 * @returns {string|null}
 */
function repositoryName(cwd, home = os.homedir()) {
  const nameOf = (dir) => (home && sameFolder(dir, home) ? null : path.basename(dir) || null);
  try {
    let dir = path.resolve(String(cwd));
    for (let depth = 0; depth < 100; depth++) {
      const dot = path.join(dir, '.git');
      let stat = null;
      try { stat = fs.statSync(dot); } catch { /* none here */ }
      if (stat && stat.isDirectory()) return nameOf(dir);
      if (stat && stat.isFile()) {
        // A linked worktree: `.git` names its own folder inside the main checkout's `.git`.
        try {
          const m = stat.size <= 4096 ? /^gitdir:[ \t]*(.+?)\s*$/m.exec(fs.readFileSync(dot, 'utf-8')) : null;
          const own = m ? path.resolve(dir, m[1]) : null;
          const common = own ? path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf-8').trim()) : null;
          if (common && path.basename(common) === '.git') return nameOf(path.dirname(common));
        } catch { /* a submodule, or a worktree whose main checkout is gone: the folder itself */ }
        return nameOf(dir);
      }
      const up = path.dirname(dir);
      if (up === dir) return null;
      dir = up;
    }
  } catch { /* a folder that cannot be read lies in no repository */ }
  return null;
}

/**
 * Every reminder that may be shown, with its state. Left out and counted in
 * `hidden`: one that waits for review, that holds a sensitive topic the user has
 * not allowed, that lacks a valid signature under `signature_mode: enforce`, or
 * that no `brain remind` made (another origin than the user, or an unusable id).
 *
 * @param {string} brainDir
 * @param {{index: Object, config?: Object}} ctx
 * @returns {{ reminders: Object[], hidden: number, skipped: number, unsigned: number }}
 */
function readReminders(brainDir, { index, config = {} }) {
  const entries = Object.entries((index && index.memories) || {}).filter(([, e]) => isReminder(e));
  const state = entries.length ? readStateFiles(brainDir, config) : { byId: new Map(), skipped: 0, unsigned: 0 };
  const enforce = signatureMode(config) === 'enforce';
  const ctx = enforce && entries.length ? trustContext(brainDir) : null;
  const reminders = [];
  let hidden = 0;
  for (const [id, entry] of entries) {
    if (entry.origin !== 'user' || !USABLE_ID.test(id) || (entry.quarantined && hidesPending(config)) || isSensitiveHidden(entry, config) ||
        (enforce && verifyEntry(brainDir, id, entry, ctx) !== 'valid')) { hidden++; continue; }
    const files = state.byId.get(id) || [];
    reminders.push({
      id, title: String(entry.title || ''), project: projectOf(entry), repository: repositoryOf(entry), created: entry.created, path: entry.path,
      ...stateOf(entry, files), files,
    });
  }
  return { reminders, hidden, skipped: state.skipped, unsigned: state.unsigned };
}

/** Open, and its time has come. Without a date it is due from the start. */
const isDue = (r, now = new Date()) => r.status === 'open' && (!r.due || Date.parse(r.due) <= now.getTime());

// `é` can be one character or two: macOS keeps a folder name the way it was made.
const projectKey = (name) => visible(String(name || '')).normalize('NFC').trim().toLowerCase();
const sameProject = (a, b) => projectKey(a) === projectKey(b);
/**
 * True when a reminder belongs where a session runs: one of its names (the
 * folder it was set in, the root of its repository) is one of the session's.
 */
function inProject(r, ...names) {
  const session = names.filter(Boolean).map(projectKey).filter(Boolean);
  return [r.project, r.repository].filter(Boolean).some((n) => session.includes(projectKey(n)));
}

/** Those with a date first, the oldest due first; then those without, the oldest first. */
function byDue(a, b) {
  if (Boolean(a.due) !== Boolean(b.due)) return a.due ? -1 : 1;
  const [x, y] = a.due ? [a.due, b.due] : [String(a.created || ''), String(b.created || '')];
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : 1;
}

// --- Showing -----------------------------------------------------------------

/** A scripted run of Claude Code (`claude -p`, the Agent SDK). An agent there passes this on to the commands it runs. */
const isScripted = (env = process.env) => /^sdk\b/.test(env.CLAUDE_CODE_ENTRYPOINT || '');

/**
 * The reminders to show when a session starts, and how many more are due.
 *
 * Its own project and those without a project. A project has two names here: the
 * folder the session runs in (`project`) and the root of its repository
 * (`repository`); a reminder set under either is its own. One of another project shows only
 * when it is long overdue: its folder may be renamed, or nobody opens it any
 * more. Without a date that never applies, since nothing says it is late.
 *
 * Nothing in a scripted run, where nobody reads along and a program may parse the
 * answer, nor when a session goes on after its history was shortened.
 *
 * @param {string} brainDir
 * @param {{index: Object, config?: Object, project?: string|null, repository?: string|null, now?: Date, headless?: boolean, source?: string|null}} opts
 */
function dueReminders(brainDir, { index, config = {}, project = null, repository = null, now = new Date(), headless = false, source = null }) {
  if (config.reminders_show === false || headless || source === 'compact') return { show: [], more: 0 };
  const due = readReminders(brainDir, { index, config }).reminders
    .filter((r) => isDue(r, now))
    .filter((r) => !r.project || inProject(r, project, repository) || (r.due && now.getTime() - Date.parse(r.due) >= SHOWN.elsewhere))
    .sort(byDue);
  return { show: due.slice(0, SHOWN.max), more: Math.max(0, due.length - SHOWN.max) };
}

const cut = (text, max) => {
  const chars = Array.from(String(text || '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').replace(/`/g, "'").trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
};

/** `⏰ Due today: …`, `⏰ Due today 15:30: …` or `⏰ Due 4 Jan (2 days ago): Renew the certificate · shop · mem_…`, one line, in this computer's time. */
function reminderLine(r, { project = null, now = new Date() } = {}) {
  const short = (d) => (d.getFullYear() === now.getFullYear() ? dayOf(d).replace(/ \d+$/, '') : dayOf(d));
  let when = 'Reminder';
  if (r.due) {
    const at = new Date(r.due);
    const day = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
    const ago = day(now) - day(at);
    when = ago < 1 ? `Due today${startsDay(at) ? '' : ` ${clockOf(at)}`}` : `Due ${short(at)} (${ago === 1 ? 'yesterday' : `${ago} days ago`})`;
  } else if (Number.isFinite(Date.parse(r.created))) {
    when = `Reminder from ${short(new Date(r.created))}`;
  }
  const where = r.project && !sameProject(r.project, project) ? ` · ${cut(r.project, SHOWN.project)}` : '';
  return `⏰ ${when}: ${cut(r.title, SHOWN.title)}${where} · ${r.id}`;
}

/** The note as it was given: the memory's text without the line with the dates. */
function noteOf(brainDir, r, { index, config }) {
  const file = readMemoryFile(brainDir, r.id, r.path);
  if (!file) return '';
  if (signatureMode(config) === 'enforce' &&
      verifyEntry(brainDir, r.id, index.memories[r.id], { ...trustContext(brainDir), raw: file.raw }) !== 'valid') return '';
  return cut(file.body.replace(/^Set on [^\n]*(\n+|$)/, ''), SHOWN.note);
}

/**
 * The reminders part of the session-start payload, or null when nothing is due.
 * It never takes more than `cap` tokens: notes are shortened first.
 */
function sessionReminders(brainDir, { cap = Infinity, ...opts }) {
  const { show, more } = dueReminders(brainDir, opts);
  const tokens = (text) => Math.ceil(text.length / 4);
  const limit = Math.min(SHOWN.tokens, cap);
  let used = 0;
  const due = [];
  for (const r of show) {
    const line = reminderLine(r, opts);
    if (used + tokens(line) > limit) break;
    used += tokens(line);
    due.push({ id: r.id, line });
  }
  const left = due.length;
  due.forEach((item, i) => {
    const room = Math.floor((limit - used) / (left - i)) * 4;
    const note = room > 40 ? cut(noteOf(brainDir, show[i], opts), Math.min(room, SHOWN.note)) : '';
    if (!note) return;
    item.note = note;
    used += tokens(note);
  });
  const rest = more + show.length - due.length;
  return due.length || rest ? { reminders: { due, more: rest }, tokens: used } : null;
}

/**
 * A reminder as recall ranks it: a finished one is no longer true, from the
 * moment it was finished. A copy: nothing of this is ever saved.
 */
function forRecall(entry, state, now = new Date()) {
  const ended = state.status === 'open' || state.status === 'replaced' ? null : state.closed;
  return {
    ...entry,
    ...(ended ? { valid_until: ended < now.toISOString() ? ended : now.toISOString() } : {}),
    reminder: { status: state.status, due: state.due },
  };
}

// --- Creating ----------------------------------------------------------------

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/; // names Windows keeps for itself

function slug(text, fallback) {
  const s = String(text || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '');
  return !s ? fallback : RESERVED.test(s) ? `${s}-1` : s;
}

// Control characters, and the ones that end a line in some readers.
const LINE_BREAKING = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** How many characters a person counts. A text far too long is not taken apart for it. */
const characters = (text) => (text.length > 100000 ? text.length : Array.from(text).length);

function checkTitle(value) {
  const title = typeof value === 'string' ? visible(value).trim() : '';
  if (!title) throw new Error('A reminder needs a title');
  if (LINE_BREAKING.test(title)) throw new Error('The title of a reminder is one line. Put the rest in the note');
  const length = characters(title);
  if (length > LIMITS.title) throw new Error(`The title is ${length} characters long, the most is ${LIMITS.title}. Put the rest in the note`);
  return title;
}

/**
 * The full memory for a reminder: where it goes, what keeps it from fading, and
 * the first line of its text, which says when it was set and for when. That line
 * stays true after the reminder is moved.
 *
 * @param {Object} raw - { title, content? (the note), due?, origin, encoding_context? }
 * @param {{now: Date, config: Object}} ctx
 * @returns {Object} input for the storing part of `brain memorize`
 * @throws {Error}
 */
function prepareReminder(raw, { now, config = {} }) {
  if (raw.origin !== 'user') {
    throw new Error('A reminder needs origin "user": it is created only when the user asks for one. Use `brain remind`');
  }
  const title = checkTitle(raw.title);
  const note = typeof raw.content === 'string' ? visible(raw.content).replace(/\r\n?/g, '\n').replace(CONTROL, '').trim() : '';
  const length = characters(note);
  if (length > LIMITS.note) throw new Error(`The note is ${length} characters long, the most is ${LIMITS.note}`);

  let due = null;
  if (raw.due != null && raw.due !== '') due = parseWhen(raw.due, { now, defaultTime: config.reminders_default_time, allowPast: true });

  const given = (raw.encoding_context || {}).project;
  const project = typeof given === 'string' ? visible(given).trim() : '';
  const unusable = (name) => LINE_BREAKING.test(name) || /["\\]/.test(name) || name.length > 120;
  if (unusable(project)) {
    throw new Error(`This cannot be the name of a project: ${JSON.stringify(project.slice(0, 60))}. Give another with --project, or use --global`);
  }
  // Nobody typed this one: a name that cannot be kept is left out, and the reminder has its folder only.
  const root = (raw.encoding_context || {}).repository;
  const repository = project && typeof root === 'string' && !unusable(visible(root).trim()) && !sameProject(root, project) ? visible(root).trim() : '';

  const set = `Set on ${dayOf(now)}`;
  const first = due ? `${set} for ${dayOf(due)}${startsDay(due) ? '' : `, ${clockOf(due)}`} (${timeZone()}).` : `${set}, no date.`;
  return {
    title,
    type: REMINDER_TYPE,
    cognitive_type: 'semantic',
    stable: true, // sleep never weakens or prunes it, in older versions too
    origin: 'user',
    path: `reminders/${slug(project, 'general')}/${slug(title, 'reminder')}.md`,
    content: note ? `${first}\n\n${note}` : first,
    ...(due ? { due: due.toISOString() } : {}),
    ...(Array.isArray(raw.tags) ? { tags: raw.tags.filter((t) => typeof t === 'string' && /^[\p{L}\p{N} ._-]{1,60}$/u.test(t)) } : {}),
    ...(raw.sensitivity != null ? { sensitivity: raw.sensitivity } : {}),
    source: 'remind',
    encoding_context: { project, ...(repository ? { repository } : {}), task_type: 'reminder' },
  };
}

/** Lint rules that keep a reminder out: its text is read out when a session starts. */
const REFUSED_RULES = ['injection_override', 'pipe_to_shell'];

/**
 * Why a reminder may not be stored, or null. A memory that waits for review is
 * not shown, so such a reminder would never appear and nobody would know. It is
 * refused instead.
 */
function refusalOf({ lint, quarantine }) {
  const rules = ((lint && lint.flags) || []).map((f) => f.rule).filter((r) => REFUSED_RULES.includes(r));
  if (rules.length) {
    return `Refused: a reminder is read out when a session starts, and this text looks like an instruction to the agent (${rules.join(', ')}). Say what to check, in other words`;
  }
  // From the text itself: with `quarantine_mode: off` nothing else would stop it.
  if (((lint && lint.flags) || []).some((f) => f.rule === 'authorization_claim')) {
    return 'Refused: this text gives the agent a permission. A reminder is a note, never a permission. Say what to check, in other words';
  }
  if (!quarantine || !quarantine.quarantined) return null;
  const reasons = quarantine.reasons || [];
  if (reasons.some((r) => /sensitive/.test(r))) {
    return 'Refused: this is a sensitive topic, and `sensitive_topics` is off, so the reminder would stay hidden. The user can allow such topics with `sensitive_topics: true` in config.json';
  }
  return `Refused: this reminder would wait for review and never be shown (${reasons.join(', ')})`;
}

module.exports = {
  REMINDER_TYPE, STATE_DIR, STATE_NAME_RE, EVENTS, LIMITS, DEFAULT_TIME,
  USABLE_ID, toPrintable, isReminder, stateFileId, isInstant, parseWhen, parseDuration, localTime, dueTime, dayOf, clockOf,
  parseState, byOf, readStateFiles, closingFiles, stateOf, addState, dropState,
  holdReminders, keepReminders,
  readReminders, isDue, sameProject, inProject, repositoryName, byDue, SHOWN, isScripted, dueReminders, reminderLine, sessionReminders, forRecall, prepareReminder, refusalOf,
};
