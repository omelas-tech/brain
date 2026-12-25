/**
 * Automatic sync with Brain Cloud (or a self-hosted store). Off unless the user
 * turns it on with `brain cloud auto on`.
 *
 * There is no daemon. A `brain` command or a session hook leaves a note that
 * something changed and starts a short-lived background process; that process
 * waits for things to go quiet, syncs once, and exits. Commands never wait for it.
 *
 * Everything lives in ~/.brain/.cloud/, which is never synced:
 *   auto.json          the user's choice, tied to ONE cloud brain
 *   auto-pending.json  something changed and has not been uploaded
 *   auto-state.json    how the last syncs went, pauses, when to try again
 *   auto-worker.lock   the background process, at most one per brain
 *
 * The rule for speaking up: only when the user has to do something.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const cloud = require('./cloud-sync');
const { tryLock, isHeld } = require('./process-lock');
const { retryBusy } = require('./fs-retry');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const TIMING = {
  quiet: MINUTE, //             upload once nothing has changed for this long
  max_wait: 5 * MINUTE, //      but never hold a change back longer than this
  min_gap: 30 * SECOND, //      between two uploads (the store allows 5 a minute)
  check_every: 15 * MINUTE, //  look for news when a command reads the brain
  check_start: 2 * MINUTE, //   the same at session start
  full_every: 6 * HOUR, //      upload usage counters where no hook reports a session end
  retry_first: MINUTE, //       after a failure that should pass by itself, doubling…
  retry_max: HOUR, //           …up to this
  retry_blocked: 6 * HOUR, //   after a failure only the user can fix
  offline_notice: 3 * DAY, //   failing this long is worth a mention
  conflict_notice: DAY,
  lifetime: 30 * MINUTE, //     a background process never outlives this
  poll: SECOND,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const fileIn = (brainDir, name) => path.join(cloud.resolvePaths(brainDir).cloudDir, name);

function readJSON(file) {
  try {
    const v = JSON.parse(retryBusy(() => fs.readFileSync(file, 'utf8')));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

function writeJSON(file, value) {
  const tmp = `${file}.tmp.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    retryBusy(() => fs.renameSync(tmp, file));
  } finally { fs.rmSync(tmp, { force: true }); }
}

// These files can be damaged or edited by hand. A time that is not a number must
// never reach the arithmetic below: it would turn a wait into an endless loop.
const STATE_TIMES = ['last_success', 'last_check', 'last_full', 'last_upload', 'last_started', 'last_attempt', 'next_attempt', 'failing_since'];

function readState(brainDir) {
  const s = readJSON(fileIn(brainDir, 'auto-state.json')) || {};
  for (const k of STATE_TIMES) if (!Number.isFinite(s[k])) delete s[k];
  if (s.paused && (typeof s.paused !== 'object' || !(s.paused.until == null || Number.isFinite(s.paused.until)))) delete s.paused;
  if (s.conflicts && !(Number.isFinite(s.conflicts.at) && Number.isInteger(s.conflicts.count))) delete s.conflicts;
  if (s.error && typeof s.error !== 'object') delete s.error;
  return s;
}

/** Change the state. Does nothing after a logout: it must not bring `.cloud/` back. */
function patchState(brainDir, change) {
  if (!cloud.readConfig(brainDir)) return {};
  const state = readState(brainDir);
  change(state);
  writeJSON(fileIn(brainDir, 'auto-state.json'), state);
  return state;
}

/** The note that something changed, or null. A damaged one still means "something changed". */
function readPending(brainDir) {
  const file = fileIn(brainDir, 'auto-pending.json');
  const p = readJSON(file);
  if (!p) return fs.existsSync(file) ? { id: null, first_at: 0, at: 0, now_at: 0 } : null;
  return {
    id: typeof p.id === 'string' ? p.id : null,
    first_at: Number.isFinite(p.first_at) ? p.first_at : 0,
    at: Number.isFinite(p.at) ? p.at : 0,
    now_at: Number.isFinite(p.now_at) ? p.now_at : 0,
  };
}

/** Note that something changed. `now` asks for the upload without the quiet period. */
function markPending(brainDir, opts = {}) {
  const at = opts.at || Date.now();
  const prev = readPending(brainDir);
  writeJSON(fileIn(brainDir, 'auto-pending.json'), {
    id: crypto.randomBytes(6).toString('hex'),
    first_at: (prev && prev.first_at) || at,
    at,
    now_at: opts.now ? at : (prev && prev.now_at) || 0,
  });
}

/** Clear the note, unless something changed again since it was read. */
function clearPending(brainDir, pending) {
  const current = readPending(brainDir);
  if (current && pending && current.id === pending.id) retryBusy(() => fs.rmSync(fileIn(brainDir, 'auto-pending.json'), { force: true }));
}

// ---------------------------------------------------------------------------
// The setting
// ---------------------------------------------------------------------------

/**
 * Where automatic sync stands: 'off', 'on', 'other_brain' (it was turned on for
 * a brain this device no longer syncs with), or 'disabled' (by the environment).
 *
 * Tying it to one brain matters: after `brain cloud use` or a login to another
 * account, a background sync would otherwise merge two people's or two projects'
 * memories without anybody asking.
 */
function mode(brainDir, env = process.env) {
  const setting = readJSON(fileIn(brainDir, 'auto.json'));
  if (!setting || setting.enabled !== true) return 'off';
  const config = cloud.readConfig(brainDir);
  if (!config || !config.brain_id) return 'off';
  if (setting.brain_id !== config.brain_id || setting.api_url !== config.api_url) return 'other_brain';
  if (/^(0|false|off|no)$/i.test(env.BRAIN_AUTO_SYNC || '')) return 'disabled';
  return 'on';
}

/**
 * Turn automatic sync on. Syncs once first, in front of the user: if that fails,
 * or would remove a large share of the brain, they see it now and nothing is
 * turned on.
 */
async function enable(brainDir, opts = {}) {
  const config = cloud.readConfig(brainDir);
  if (!config) throw new Error('Not logged in. Run `brain cloud login` first.');
  const result = await (opts.sync || cloud.sync)(brainDir, { strictLocal: true, allowDeletions: opts.allowDeletions });
  const linked = cloud.readConfig(brainDir);
  if (!linked || linked.brain_id !== config.brain_id || linked.api_url !== config.api_url) {
    throw new Error('The login changed while syncing, so automatic sync was not turned on.');
  }
  writeJSON(fileIn(brainDir, 'auto.json'), {
    enabled: true, brain_id: linked.brain_id, api_url: linked.api_url, since: new Date().toISOString(),
  });
  const at = Date.now();
  writeJSON(fileIn(brainDir, 'auto-state.json'), { last_success: at, last_check: at, last_full: at });
  retryBusy(() => fs.rmSync(fileIn(brainDir, 'auto-pending.json'), { force: true }));
  return result;
}

/** Turn it off. Returns whether it was on. */
function disable(brainDir) {
  const was = !!readJSON(fileIn(brainDir, 'auto.json'));
  for (const name of ['auto.json', 'auto-state.json', 'auto-pending.json']) retryBusy(() => fs.rmSync(fileIn(brainDir, name), { force: true }));
  return was;
}

/**
 * Hold automatic sync. `until` null means until the user resumes or syncs.
 * @param {{reason: 'user'|'restore', until?: number|null}} opts
 */
function pause(brainDir, opts) {
  if (mode(brainDir, {}) === 'off') return false;
  patchState(brainDir, (s) => {
    if (opts.reason !== 'restore' && s.paused && s.paused.reason === 'restore') return; // that one waits for a sync
    s.paused = { reason: opts.reason, until: opts.until == null ? null : opts.until };
  });
  return true;
}

/**
 * End a pause the user (or a maintenance command) set. Never the one after a
 * restore: only a sync the user runs ends that.
 * @returns {'off'|'restore'|'resumed'}
 */
function resume(brainDir) {
  if (mode(brainDir, {}) === 'off') return 'off';
  const state = patchState(brainDir, (s) => {
    if (!s.paused || s.paused.reason !== 'restore') delete s.paused;
    delete s.next_attempt;
  });
  markPending(brainDir); // whatever changed meanwhile
  return state.paused ? 'restore' : 'resumed';
}

function pausedNow(state, now) {
  const p = state.paused;
  if (!p) return null;
  return p.until == null || p.until > now ? p : null;
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

const NETWORK_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EPIPE', 'EPERM',
]);

/**
 * What kind of failure this is. `blocked` kinds need the user; the rest should
 * pass by themselves and are only mentioned when they do not.
 */
function classify(err) {
  const { code, status } = err || {};
  if (code === 'NEEDS_LOGIN' || status === 401 || status === 403) return { kind: 'login', blocked: true };
  if (code === 'MASS_DELETION' || status === 409) return { kind: 'deletions', blocked: true };
  if (code === 'LOCAL_UNREADABLE') return { kind: 'unreadable', blocked: true };
  if (status === 413 || status === 507) return { kind: 'storage', blocked: true };
  if (status === 404) return { kind: 'brain_missing', blocked: true };
  if (code === 'SYNC_BUSY' || code === 'LINK_CHANGED') return { kind: 'busy', blocked: false };
  if (NETWORK_CODES.has(code) || /timed out|socket hang up/i.test((err && err.message) || '')) return { kind: 'offline', blocked: false };
  return { kind: 'error', blocked: false };
}

/** Record a sync that went through. Manual syncs report here too. */
function noteSuccess(brainDir, result, opts = {}) {
  const now = opts.now || Date.now();
  patchState(brainDir, (s) => {
    s.last_success = now;
    s.last_started = opts.started || now;
    s.last_check = now;
    if (result.status !== 'unchanged') s.last_full = now;
    if (result.status === 'uploaded' || result.status === 'merged') s.last_upload = now;
    for (const k of ['failures', 'failing_since', 'next_attempt', 'error']) delete s[k];
    const n = (result.report && result.report.conflicts) || 0;
    if (opts.manual) delete s.conflicts; // the command printed them
    else if (n > 0) s.conflicts = { at: now, count: n, dir: result.conflicts_dir || null };
    // After a restore, a sync the user runs is the answer to "shall this go to the cloud?".
    if (opts.manual && s.paused && s.paused.reason === 'restore') delete s.paused;
  });
}

/**
 * Run a sync the user asked for, and let automatic sync know how it went. With
 * automatic sync off this only runs `fn`.
 */
async function manual(brainDir, fn) {
  if (mode(brainDir, {}) !== 'on') return fn();
  const pending = readPending(brainDir);
  const started = Date.now();
  const result = await fn();
  noteSuccess(brainDir, result, { manual: true, started });
  if (pending) clearPending(brainDir, pending);
  return result;
}

function noteFailure(brainDir, err, opts = {}) {
  const now = opts.now || Date.now();
  const t = opts.timing || TIMING;
  const { kind, blocked } = classify(err);
  patchState(brainDir, (s) => {
    s.failures = (Number.isInteger(s.failures) && s.failures > 0 ? s.failures : 0) + 1;
    s.failing_since = Number.isFinite(s.failing_since) ? s.failing_since : now;
    s.last_attempt = now;
    const backoff = Math.min(t.retry_max, t.retry_first * 2 ** Math.min(s.failures - 1, 20));
    const asked = err && err.retry_after ? Math.min(err.retry_after * SECOND, t.retry_max) : 0;
    s.next_attempt = now + (blocked ? t.retry_blocked : Math.max(backoff, asked));
    s.error = { kind, blocked, message: String((err && err.message) || err).slice(0, 300) };
  });
  return kind;
}

// ---------------------------------------------------------------------------
// What the user should know
// ---------------------------------------------------------------------------

const MESSAGES = {
  login: 'Automatic sync stopped because this device is signed out. Run `brain cloud login`.',
  storage: 'Automatic sync stopped because Brain Cloud is full. Free up space or upgrade, then run `brain cloud sync`.',
  brain_missing: 'Automatic sync stopped because this brain no longer exists in the cloud. Run `brain cloud brains` to choose one.',
  deletions: 'Automatic sync stopped because it would remove many memories. Run `brain cloud sync` to see what would change.',
  unreadable: 'Automatic sync stopped because ~/.brain/index.json cannot be read. Nothing was uploaded.',
};

/**
 * The one thing about automatic sync the user has to act on, or null.
 * @returns {{kind: string, message: string}|null}
 */
function attention(brainDir, opts = {}) {
  const now = opts.now || Date.now();
  const t = opts.timing || TIMING;
  const where = mode(brainDir, {});
  if (where === 'off') return null;
  if (where === 'other_brain') {
    return { kind: 'other_brain', message: 'Automatic sync is off for the brain this device now uses. Run `brain cloud auto on` to turn it on, or `brain cloud auto off` to keep it off.' };
  }
  const s = readState(brainDir);
  const paused = pausedNow(s, now);
  if (paused && paused.reason === 'restore') {
    return { kind: 'restored', message: 'Automatic sync is paused after a restore. Run `brain cloud sync` to send the restored brain to the cloud.' };
  }
  if (paused) return null; // the user's own choice
  if (s.error && s.error.blocked && MESSAGES[s.error.kind]) return { kind: s.error.kind, message: MESSAGES[s.error.kind] };
  if (s.error && Number.isFinite(s.failing_since) && now - s.failing_since >= t.offline_notice) {
    const days = Math.floor((now - s.failing_since) / DAY);
    return { kind: 'failing', message: `Automatic sync has not worked for ${days} days. Run \`brain cloud sync\` to see why.` };
  }
  if (s.conflicts && now - s.conflicts.at < t.conflict_notice && now >= s.conflicts.at) {
    const n = s.conflicts.count;
    return {
      kind: 'conflicts',
      message: `${n} ${n === 1 ? 'memory was' : 'memories were'} edited on two devices. ${n === 1 ? 'One version' : 'One version of each'} was kept; the other is in ${s.conflicts.dir || '~/.brain/.cloud/conflicts/'}.`,
    };
  }
  return null;
}

function ago(ms) {
  if (ms < MINUTE) return 'just now';
  const [n, unit] = ms < HOUR ? [Math.floor(ms / MINUTE), 'minute'] : ms < DAY ? [Math.floor(ms / HOUR), 'hour'] : [Math.floor(ms / DAY), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

/** One line for `brain cloud status` and `brain cloud auto`. */
function describe(brainDir, opts = {}) {
  const now = opts.now || Date.now();
  const where = mode(brainDir, opts.env || process.env);
  if (where === 'off') return 'off';
  if (where === 'disabled') return 'off here (BRAIN_AUTO_SYNC is set)';
  const problem = attention(brainDir, { ...opts, now });
  if (where === 'other_brain') return 'off for this brain';
  const s = readState(brainDir);
  const paused = pausedNow(s, now);
  const last = Number.isFinite(s.last_success) ? `synced ${ago(Math.max(0, now - s.last_success))}` : 'not synced yet';
  if (paused) {
    return paused.until == null ? `paused, ${last}` : `paused for ${Math.ceil((paused.until - now) / MINUTE)} more minutes, ${last}`;
  }
  if (problem && problem.kind !== 'conflicts') return `stopped, ${last}`;
  if (s.error) return `on, ${last}, will try again (${s.error.kind === 'offline' ? 'offline' : 'last try failed'})`;
  return `on, ${last}${readPending(brainDir) ? ', changes waiting' : ''}`;
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

/** What a `brain` command means for syncing: 'write', 'read', or null. */
function kindOf(command, args = []) {
  const sub = args.find((a) => !a.startsWith('-'));
  switch (command) {
    case 'memorize': case 'supersede': case 'pin': case 'unpin': case 'forget':
      return 'write';
    case 'recall': case 'read-memory': case 'reinforce': case 'session-start': case 'review': case 'episodes':
      return 'read'; // reinforce only moves usage counters: they go up with the next real change
    case 'skill': return ['add', 'remove'].includes(sub) ? 'write' : 'read';
    case 'verify': return ['approve', 'reject', 'requeue'].includes(sub) ? 'write' : 'read';
    case 'audit': return args.includes('--erase') || args.includes('--apply') ? 'write' : 'read';
    case 'port': return sub === 'import' ? 'write' : 'read';
    case 'remind': return ['list', 'show'].includes(args[0]) ? 'read' : 'write';
    default: return null; // cloud, restore, install…: handled where they happen, or irrelevant
  }
}

/** Whether a background sync is worth starting for this trigger. */
function shouldStart(brainDir, kind, opts = {}) {
  const now = opts.now || Date.now();
  const t = opts.timing || TIMING;
  const s = readState(brainDir);
  if (pausedNow(s, now)) return false;
  // A date further away than any backoff comes from a clock that was wrong.
  if (Number.isFinite(s.next_attempt) && s.next_attempt > now && s.next_attempt - now <= t.retry_blocked) {
    const boundary = kind === 'start' || kind === 'end';
    const passing = !(s.error && s.error.blocked);
    // A laptop that was offline a moment ago is often online at the next session.
    if (!(boundary && passing && now - (s.last_attempt || 0) >= t.check_start)) return false;
  }
  if (kind === 'write' || kind === 'end' || readPending(brainDir)) return true;
  const every = kind === 'start' ? t.check_start : t.check_every;
  const since = now - (Number.isFinite(s.last_check) ? s.last_check : 0);
  return since < 0 || since >= every;
}

/**
 * Called after something happened. Returns quickly and never throws: syncing must
 * not slow down or break the command it follows.
 *
 * @param {string} brainDir
 * @param {'write'|'read'|'start'|'end'} kind
 * @returns {boolean} whether a background process was started
 */
function trigger(brainDir, kind, opts = {}) {
  try {
    if (mode(brainDir, opts.env || process.env) !== 'on') return false;
    if (kind === 'write' || kind === 'end') markPending(brainDir, { now: kind === 'end' });
    if (!shouldStart(brainDir, kind, opts)) return false;
    if (isHeld(fileIn(brainDir, 'auto-worker.lock'), { staleMs: 2 * TIMING.lifetime })) return false; // it will see the note
    (opts.start || startWorker)(brainDir);
    return true;
  } catch {
    return false;
  }
}

function startWorker(brainDir) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'auto-sync.js')], {
    cwd: os.homedir(), // not the project: a background process must not keep a folder busy
    env: { ...process.env, BRAIN_DIR: brainDir },
    detached: true, // outlives the command, and the session that is closing
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', () => { /* the next command tries again */ });
  child.unref();
}

// ---------------------------------------------------------------------------
// The background process
// ---------------------------------------------------------------------------

/**
 * When the brain last changed. Agents also edit the files directly (sleep, deep
 * forget), without a command that would leave a note.
 */
function lastEdit(brainDir) {
  let latest = 0;
  for (const name of ['index.json', 'associations.json', 'audit.log']) {
    try { latest = Math.max(latest, fs.statSync(path.join(brainDir, name)).mtimeMs); } catch { /* absent */ }
  }
  return latest;
}

const CALLED_OFF = 'CALLED_OFF';

/**
 * Sync until nothing is waiting, then return.
 *
 * @param {string} brainDir
 * @param {{timing?: Object, sync?: Function, sleep?: Function, now?: Function}} [opts] replaceable for tests
 * @returns {Promise<{ran: boolean, syncs: number, reason: string}>}
 */
async function runWorker(brainDir, opts = {}) {
  const t = { ...TIMING, ...(opts.timing || {}) };
  const now = opts.now || Date.now;
  const wait = opts.sleep || sleep;
  const sync = opts.sync || cloud.sync;
  const started = now();
  let syncs = 0;
  let reason = 'done';
  let looked = false;

  const stopped = () => mode(brainDir) !== 'on' || !!pausedNow(readState(brainDir), now());
  if (stopped()) return { ran: false, syncs, reason: 'off' };

  for (;;) {
    const lock = tryLock(fileIn(brainDir, 'auto-worker.lock'), { staleMs: 2 * t.lifetime });
    if (!lock) return { ran: syncs > 0, syncs, reason: 'already_running' };
    try {
      for (;;) {
        if (stopped()) { reason = 'off'; break; }
        if (now() - started > t.lifetime) { reason = 'lifetime'; break; }
        lock.touch();
        let pending = readPending(brainDir);
        if (!pending && looked) break;

        if (pending) {
          pending = await untilQuiet(brainDir, { t, now, wait, stopped });
          if (!pending) continue; // turned off, or uploaded by a manual sync
        }

        const state = readState(brainDir);
        const full = !!pending || now() - (state.last_full || 0) >= t.full_every;
        const syncStarted = now();
        let result;
        try {
          result = await sync(brainDir, {
            strictLocal: true,
            onlyIfRemoteChanged: !full,
            // Turned off or paused while this waited for another sync: stop here.
            before() { if (stopped()) throw Object.assign(new Error('called off'), { code: CALLED_OFF }); },
          });
        } catch (err) {
          if (err && err.code === CALLED_OFF) { reason = 'off'; break; }
          noteFailure(brainDir, err, { now: now(), timing: t });
          reason = 'failed';
          break;
        }
        syncs++;
        looked = true;
        noteSuccess(brainDir, result, { now: now(), started: syncStarted });
        if (pending) clearPending(brainDir, pending);
      }
    } finally {
      lock.release();
    }
    // A change noted between the last look and the release saw a held lock and
    // started nothing. Look once more, now that the lock is free.
    if (reason !== 'done' || !readPending(brainDir)) return { ran: true, syncs, reason };
  }
}

/** Wait for the changes to stop coming. Returns the note to act on, or null. */
async function untilQuiet(brainDir, { t, now, wait, stopped }) {
  const began = now();
  for (;;) {
    const pending = readPending(brainDir);
    if (!pending || stopped()) return null;
    const at = now();
    const clamp = (ms, max) => Math.min(max, Math.max(0, ms)); // a wrong clock must not mean waiting forever
    const state = readState(brainDir);
    const since = at - (state.last_upload || 0);
    const gap = since >= 0 && since < t.min_gap ? t.min_gap - since : 0; // an upload "in the future": the clock was wrong
    // A note renewed during the last upload still carries the older times. Those
    // changes are up; counting from them would upload again straight away.
    const from = Math.min(state.last_started || 0, at);
    const first = Math.max(pending.first_at || began, from);
    const quiet = pending.now_at > from ? 0 : clamp(Math.max(pending.at || 0, lastEdit(brainDir)) + t.quiet - at, t.quiet);
    const left = clamp(Math.min(first, began) + t.max_wait - at, t.max_wait);
    const ms = Math.max(gap, Math.min(quiet, left));
    if (ms <= 0) return pending;
    await wait(Math.min(ms, t.poll)); // short steps: a session may end meanwhile
  }
}

module.exports = {
  TIMING,
  mode,
  enable,
  disable,
  pause,
  resume,
  classify,
  noteSuccess,
  noteFailure,
  manual,
  attention,
  describe,
  kindOf,
  shouldStart,
  trigger,
  markPending,
  readPending,
  readState,
  patchState,
  runWorker,
};
