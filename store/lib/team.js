'use strict';

/**
 * brain-store — shared brains
 *
 * The rules of SHARED-BRAINS.md, without any HTTP. See SHARED-BRAINS-DESIGN.md
 * for the layout on disk and the reasons.
 *
 *   <dataDir>/team/brains/<brainId>/brain.json    name, members, invitations
 *   <dataDir>/team/brains/<brainId>/entries.bin   entries and their text
 *   <dataDir>/team/brains/<brainId>/activity.log  who did what, never text
 *   <dataDir>/team/people/<userId>.bin            one person's switch and suggestions
 *
 * Every method is synchronous from its first read to its last write. The store
 * is one process, so no two team operations ever interleave, and there is
 * nothing to lock.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { UUID_RE } = require('./storage');
const { hasCredential } = require('./credentials');
const { stripInvisible } = require('./invisible');
const { TeamError, fail, notFound, ownerOnly, readOnly, sha256, textHash, chars, cleanText, cleanName, nameKey, NAME_TAKEN, LONE_SURROGATE } = require('./team-rules');
const { Sources } = require('./team-sources');
const { foundIn } = require('./instructions');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_SIMILAR = 3;
const MAX_REASON = 300;
const WARNINGS = ['instructions', 'permission', 'sensitive'];
const ADVICE = ['share', 'dont_share', 'unsure'];
const ROLES = ['contributor', 'reader'];
const CARRIED = 'carried'; // the third element of a mark that came from an earlier version
const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const DEFAULT_LIMITS = {
  members: 20, // open invitations count
  entries: 1000, // current entries
  owned: 5, // shared brains one person owns
  suggestionsPerDay: 10,
  suggestionDays: 14,
  inviteDays: 7,
  closedDays: 30,
  sources: 10, // trusted sources of one shared brain
  sourceWritesPerDay: 200, // texts one source sends
  sourceWaiting: 20, // of one source, waiting for the owner
};

const noInvite = () => fail(404, 'invite_invalid', 'this invitation is not valid for this account');

/**
 * What the AI tool thinks of its own suggestion (§4.3). Only a help for the person,
 * so whatever is wrong with it is left out and never a reason to refuse.
 */
function cleanAdvice({ advice, advice_reason: reason }) {
  if (!ADVICE.includes(advice)) return {};
  if (typeof reason !== 'string' || LONE_SURROGATE.test(reason) || hasCredential(reason)) return { advice };
  const line = stripInvisible(reason.replace(/[\p{Cc}\u2028\u2029]/gu, ' ')).trim();
  const kept = chars(line) > MAX_REASON ? [...line].slice(0, MAX_REASON).join('') : line;
  return { advice, ...(kept ? { advice_reason: kept } : {}) };
}

function cleanEmail(email) {
  const clean = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (clean.length > 255 || !/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]+$/.test(clean)) {
    throw fail(400, 'invalid_email', 'enter a valid email address');
  }
  return clean;
}

function checkRole(role) {
  if (!ROLES.includes(role)) throw fail(400, 'invalid_role', 'the role must be contributor or reader');
}

/** How the activity log names the share that made an entry. */
const sharedAs = (entry) => (entry.auto_shared ? 'auto_shared' : 'shared');

/** The owner erases anything; an author, what was shared for them without review. */
const mayErase = (role, entry, userId) => role === 'owner' || Boolean(entry.auto_shared && entry.author_id === userId);

class Team {
  /**
   * @param {string} dataDir
   * @param {Object} opts
   * @param {import('./auth').UserStore} opts.users
   * @param {import('./storage').Storage} opts.storage   for sealing at rest
   * @param {boolean} [opts.trustEmail]  treat every address from the issuer as verified
   * @param {Object} [opts.limits]       other limits than DEFAULT_LIMITS (contract §3)
   * @param {() => number} [opts.now]
   */
  constructor(dataDir, opts) {
    this.root = path.join(dataDir, 'team');
    this.brainsDir = path.join(this.root, 'brains');
    this.peopleDir = path.join(this.root, 'people');
    this.users = opts.users;
    this.storage = opts.storage;
    this.trustEmail = Boolean(opts.trustEmail);
    // An undefined limit is one the operator did not set.
    this.limits = { ...DEFAULT_LIMITS, ...Object.fromEntries(Object.entries(opts.limits || {}).filter(([, v]) => v !== undefined)) };
    this.now = opts.now || Date.now;
    this.sources = new Sources(this);
    this.brains = new Map();
    this.cleared = new Set(); // removed accounts whose own file is already gone
    this.settled = new Set(); // people whose file is known to agree with the entries
    fs.mkdirSync(this.brainsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.peopleDir, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(this.brainsDir)) {
      if (!UUID_RE.test(name)) continue;
      try {
        const brain = JSON.parse(fs.readFileSync(path.join(this.brainsDir, name, 'brain.json'), 'utf8'));
        if (brain && brain.id === name) this.brains.set(name, brain);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err; // a directory left by an interrupted create or delete
      }
    }
  }

  // -- time ------------------------------------------------------------------

  iso(offsetMs = 0) {
    return new Date(this.now() + offsetMs).toISOString();
  }

  past(iso) {
    return Date.parse(iso) <= this.now();
  }

  // -- files -----------------------------------------------------------------

  write(file, label, value) {
    const plain = Buffer.from(JSON.stringify(value), 'utf8');
    this.storage.writeAtomic(file, label ? this.storage.seal(label, plain) : plain);
  }

  read(file, label) {
    let stored;
    try {
      stored = fs.readFileSync(file);
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    return JSON.parse((label ? this.storage.open(label, stored) : stored).toString('utf8'));
  }

  saveBrain(brain) {
    const dir = path.join(this.brainsDir, brain.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.write(path.join(dir, 'brain.json'), null, brain);
    this.brains.set(brain.id, brain);
  }

  loadEntries(brainId) {
    return this.read(path.join(this.brainsDir, brainId, 'entries.bin'), 'team/' + brainId) ||
      { entries: [], conflicts: [] };
  }

  saveEntries(brainId, data) {
    this.write(path.join(this.brainsDir, brainId, 'entries.bin'), 'team/' + brainId, data);
  }

  personFile(userId) {
    if (!USER_ID_RE.test(userId)) throw notFound('person');
    return path.join(this.peopleDir, userId + '.bin');
  }

  /** One person's own file. Suggestions past their date lose their text here. */
  person(userId) {
    const p = this.read(this.personFile(userId), 'team-person/' + userId) ||
      { settings: { enabled: false }, suggestions: [], decided: [] };
    let changed = this.finishShares(userId, p);
    const live = [];
    for (const s of p.suggestions) {
      if (this.past(s.expires_at)) {
        p.decided.push({ id: s.id, brain_id: s.brain_id, state: 'expired', created_at: s.created_at, decided_at: this.iso() });
        changed = true;
      } else {
        live.push(s);
      }
    }
    p.suggestions = live;
    // Decided records hold no text. They serve the daily limit and "share twice".
    const keep = p.decided.filter((d) => Date.parse(d.decided_at) > this.now() - 30 * DAY_MS);
    if (keep.length !== p.decided.length) changed = true;
    p.decided = keep;
    if (changed) this.savePerson(userId, p);
    this.settled.add(userId);
    return p;
  }

  /**
   * Sharing writes the entry, then the record, then the person's file. If it
   * stopped in between, the entry exists and its suggestion still waits. Do what
   * was left. Checked once per person after a start, and after a share that failed.
   */
  finishShares(userId, p) {
    if (this.settled.has(userId)) return false;
    let changed = false;
    for (const s of [...p.suggestions]) {
      if (!this.brains.has(s.brain_id)) continue;
      const entry = this.loadEntries(s.brain_id).entries.find((e) => e.suggestion_id === s.id);
      if (!entry) continue;
      this.recordShared(s.brain_id, userId, entry);
      this.settle(p, s, entry);
      changed = true;
    }
    return changed;
  }

  /** The suggestion became `entry`: its text goes, a record without text stays. */
  settle(p, s, entry) {
    p.suggestions = p.suggestions.filter((x) => x.id !== s.id);
    p.decided.push({ id: s.id, brain_id: s.brain_id, state: 'shared', entry_id: entry.id, created_at: s.created_at, decided_at: entry.shared_at });
  }

  /** Record a share, unless the attempt that stopped already did. */
  recordShared(brainId, userId, entry) {
    const { id: entryId } = entry;
    const action = sharedAs(entry);
    let log = '';
    try {
      log = fs.readFileSync(path.join(this.brainsDir, brainId, 'activity.log'), 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (!log.includes(`"action":"${action}","entry_id":"${entryId}"`)) this.record(brainId, userId, action, entryId);
  }

  savePerson(userId, p) {
    this.write(this.personFile(userId), 'team-person/' + userId, p);
  }

  /** Run `fn` on every person's file; it returns true when it changed the file. */
  everyPerson(fn) {
    for (const name of fs.readdirSync(this.peopleDir)) {
      if (!name.endsWith('.bin')) continue;
      const userId = name.slice(0, -4);
      if (!USER_ID_RE.test(userId)) continue;
      const p = this.person(userId);
      if (fn(userId, p)) this.savePerson(userId, p);
    }
  }

  /** Who did what, and to which entry. Never text. */
  record(brainId, actorId, action, entryId, sourceId) {
    const line = JSON.stringify({
      at: this.iso(), actor: actorId, action, ...(entryId ? { entry_id: entryId } : {}), ...(sourceId ? { source_id: sourceId } : {}),
    });
    fs.appendFileSync(path.join(this.brainsDir, brainId, 'activity.log'), line + '\n', { mode: 0o600 });
  }

  // -- people ----------------------------------------------------------------

  nameOf(userId) {
    const profile = this.users.profile(userId);
    return profile ? profile.name : 'Former member';
  }

  /** The address invitations are matched on, or '' when it is not verified. */
  verifiedEmail(userId) {
    const profile = this.users.profile(userId);
    if (!profile || !profile.email) return '';
    return profile.email_verified || this.trustEmail ? profile.email : '';
  }

  // -- brains ----------------------------------------------------------------

  hasOwner(brain) {
    return brain.members.some((m) => m.role === 'owner');
  }

  writable(brain) {
    return !brain.closed_at && this.hasOwner(brain);
  }

  state(brain) {
    if (brain.closed_at) return 'closed';
    return this.hasOwner(brain) ? 'active' : 'no_owner';
  }

  /** The brain, if and only if `userId` is a member of it right now. */
  member(brainId, userId) {
    const brain = UUID_RE.test(brainId || '') ? this.brains.get(brainId.toLowerCase()) : null;
    const me = brain && brain.members.find((m) => m.user_id === userId);
    if (!me) throw notFound('shared brain');
    return { brain, role: me.role };
  }

  owner(brainId, userId) {
    const found = this.member(brainId, userId);
    if (found.role !== 'owner') throw ownerOnly();
    return found.brain;
  }

  canWrite(brain, role) {
    if (role === 'reader') throw fail(403, 'reader', 'readers cannot add entries');
    if (!this.writable(brain)) throw readOnly();
  }

  /**
   * Sharing without review, for one member (§5.5): `off` until the owner allows
   * it, `allowed` until this member switches it on for themselves, then `on`.
   */
  autoShare(brain, userId) {
    if (!brain.auto_share || !this.writable(brain)) return 'off';
    const me = brain.members.find((m) => m.user_id === userId);
    return me && me.auto_share && me.role !== 'reader' ? 'on' : 'allowed';
  }

  /** Nobody's yes outlives the reason it was given: each has to say it again. */
  endAutoShare(brain) {
    delete brain.auto_share;
    for (const m of brain.members) delete m.auto_share;
  }

  summary(brain, role, userId, agent) {
    return {
      id: brain.id,
      name: brain.name,
      role,
      state: this.state(brain),
      auto_share: this.autoShare(brain, userId),
      customer_details: brain.customer_details ? 'allowed' : 'left_out',
      ...(brain.delete_after ? { delete_after: brain.delete_after } : {}),
      members: brain.members.length,
      ...(role === 'owner' && !agent && brain.waiting && brain.waiting.n ? { sources_waiting: brain.waiting.n } : {}),
    };
  }

  liveInvites(brain) {
    return brain.invites.filter((i) => !this.past(i.expires_at));
  }

  /** End one person's access. Their entries stay; their suggestions for it do not. */
  dropMember(brain, userId, { keepFile } = {}) {
    brain.members = brain.members.filter((m) => m.user_id !== userId);
    if (brain.transfer_to === userId) brain.transfer_to = null;
    const profile = this.users.profile(userId);
    if (profile && profile.email) brain.invites = brain.invites.filter((i) => i.email !== profile.email);
    if (keepFile === false) return;
    const p = this.person(userId);
    const left = p.suggestions.filter((s) => s.brain_id !== brain.id);
    if (left.length !== p.suggestions.length) {
      p.suggestions = left;
      this.savePerson(userId, p);
    }
  }

  deleteBrain(brainId) {
    this.brains.delete(brainId);
    fs.rmSync(path.join(this.brainsDir, brainId), { recursive: true, force: true });
    this.everyPerson((userId, p) => {
      const left = p.suggestions.filter((s) => s.brain_id !== brainId);
      const changed = left.length !== p.suggestions.length;
      p.suggestions = left;
      return changed;
    });
  }

  /**
   * Act on removed accounts and on dates that have passed. Cheap, and run before
   * every team request, so a read never shows what should be gone.
   */
  sweep() {
    const removed = this.users.removedIds();
    for (const id of removed) {
      if (this.cleared.has(id) || !USER_ID_RE.test(id)) continue;
      fs.rmSync(this.personFile(id), { force: true });
      this.cleared.add(id);
    }
    for (const brain of [...this.brains.values()]) {
      let changed = false;
      for (const m of [...brain.members]) {
        if (!removed.has(m.user_id)) continue;
        this.dropMember(brain, m.user_id, { keepFile: false });
        changed = true;
      }
      const invites = this.liveInvites(brain);
      if (invites.length !== brain.invites.length) {
        brain.invites = invites;
        changed = true;
      }
      if (!brain.members.length || (brain.delete_after && this.past(brain.delete_after))) {
        this.deleteBrain(brain.id);
        continue;
      }
      // The owner's account was removed: read-only now, and the 30 days start.
      if (!this.hasOwner(brain) && !brain.delete_after) {
        brain.delete_after = this.iso(this.limits.closedDays * DAY_MS);
        brain.invites = [];
        changed = true;
      }
      if (changed) this.saveBrain(brain);
      this.sources.sweep(brain);
    }
  }

  // -- overview and settings (§4.1, §5.1) -------------------------------------

  overview(userId, { agent } = {}) {
    const p = this.person(userId);
    const settings = { enabled: Boolean(p.settings.enabled), ...(p.settings.suggest_mode ? { suggest_mode: p.settings.suggest_mode } : {}) };
    // Nothing about a person reaches their AI tools while their switch is off.
    if (agent && !settings.enabled) {
      return { settings: { enabled: false }, brains: [], pending_suggestions: 0, can_create: false };
    }
    const brains = [];
    let owned = 0;
    for (const brain of this.brains.values()) {
      const me = brain.members.find((m) => m.user_id === userId);
      if (!me) continue;
      if (me.role === 'owner') owned++;
      brains.push({ created_at: brain.created_at, ...this.summary(brain, me.role, userId, agent) });
    }
    brains.sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const b of brains) delete b.created_at;
    return {
      settings,
      brains,
      pending_suggestions: p.suggestions.filter((s) => brains.some((b) => b.id === s.brain_id)).length,
      can_create: !agent,
      ...(agent ? {} : { owned, may_own: this.limits.owned }),
    };
  }

  setSettings(userId, input) {
    const enabled = input.enabled === true;
    const mode = input.suggest_mode == null ? '' : input.suggest_mode;
    if (!['', 'auto', 'ask'].includes(mode)) throw fail(400, 'invalid_mode', 'choose auto or ask');
    if (enabled && !mode) throw fail(400, 'choose_mode', 'choose when your AI tools may suggest');
    const p = this.person(userId);
    // Switching off says nothing about the mode: the one chosen before is kept.
    const kept = mode || (!enabled && p.settings.suggest_mode) || '';
    p.settings = { enabled, chosen: true, ...(kept ? { suggest_mode: kept } : {}) };
    this.savePerson(userId, p);
  }

  /**
   * Lets the AI tools of someone who just created or joined a shared brain use it:
   * that is what the brain is for. They suggest only when asked. Whoever ever set
   * the switch, on or off, keeps it as it is. Files from before `chosen` existed
   * show that by the mode, which switching off keeps.
   */
  switchOnFirst(userId) {
    const p = this.person(userId);
    if (p.settings.enabled || p.settings.chosen || p.settings.suggest_mode) return;
    p.settings = { enabled: true, suggest_mode: 'ask' };
    this.savePerson(userId, p);
  }

  // -- entries (§4.2, §5.3) ----------------------------------------------------

  entries(userId, brainId, { agent, have } = {}) {
    // Membership first: a removed person gets "not found", never "unchanged",
    // so a copy a client still holds cannot be searched for them.
    const { brain, role } = this.member(brainId, userId);
    if (agent && !this.person(userId).settings.enabled) {
      throw fail(403, 'team_off', 'team memory is switched off for your AI tools');
    }
    const data = this.loadEntries(brain.id);
    const current = new Set(data.entries.filter((e) => e.state === 'current').map((e) => e.id));
    const conflicts = new Map();
    const carried = new Map(); // the same, for marks that came from an earlier version
    for (const [a, b, how] of data.conflicts) {
      if (!current.has(a) || !current.has(b)) continue;
      for (const [x, y] of [[a, b], [b, a]]) {
        conflicts.set(x, [...(conflicts.get(x) || []), y]);
        if (how === CARRIED) carried.set(x, [...(carried.get(x) || []), y]);
      }
    }
    const ordered = [...data.entries].sort((a, b) => a.shared_at.localeCompare(b.shared_at) || a.id.localeCompare(b.id));
    const shown = (e) => ({
      id: e.id,
      title: e.title,
      text: e.text,
      author: e.source_id ? this.sources.nameOf(brain, e.source_id) : this.nameOf(e.author_id),
      shared_at: e.shared_at,
      ...(e.source_id ? { source: this.sources.nameOf(brain, e.source_id) } : {}),
      ...(e.auto_shared ? { auto_shared: true } : {}),
      ...(conflicts.has(e.id) ? { conflicts_with: conflicts.get(e.id) } : {}),
    });
    const forAgents = ordered.filter((e) => e.state === 'current').map(shown);
    // Covers the names too: when an author's account goes, no entry changes,
    // yet a copy a client holds must stop showing their name.
    const version = sha256(JSON.stringify([brain.name, forAgents])).slice(0, 32);
    const list = { brain_id: brain.id, brain_name: brain.name, version };
    if (agent) {
      return have === version ? { ...list, unchanged: true, entries: [] } : { ...list, entries: forAgents };
    }
    const writable = this.writable(brain);
    return {
      ...list,
      entries: ordered.map((e) => ({
        ...shown(e),
        // For people only: the answer for AI tools keeps its shape.
        ...(carried.has(e.id) ? { conflicts_carried_over: carried.get(e.id) } : {}),
        state: e.state,
        ...(e.replaces ? { replaces: e.replaces } : {}),
        changed_at: e.changed_at,
        can_change: writable && e.state === 'current' && (role === 'owner' || e.author_id === userId),
        can_erase: mayErase(role, e, userId),
      })),
    };
  }

  retire(userId, brainId, entryId) {
    const { brain, role } = this.member(brainId, userId);
    const data = this.loadEntries(brain.id);
    const entry = data.entries.find((e) => e.id === entryId);
    if (!entry) throw notFound('entry');
    if (role !== 'owner' && entry.author_id !== userId) {
      throw fail(403, 'not_yours', 'only its author or the owner can change this entry');
    }
    if (!this.writable(brain)) throw readOnly();
    if (entry.state === 'retired') return;
    if (entry.state !== 'current') throw fail(409, 'entry_changed', 'this entry is no longer current');
    entry.state = 'retired';
    entry.changed_at = this.iso();
    if (entry.source_id) {
      this.sources.close(data, entry);
      this.sources.save(brain, data);
    } else {
      this.saveEntries(brain.id, data);
    }
    this.record(brain.id, userId, 'retired', entry.id);
  }

  /**
   * Take away a mark that was carried over from an earlier version: the owner,
   * or the author of either entry. A mark a person made between these two
   * entries stays. Clearing what is not there is fine.
   */
  clearMark(userId, brainId, entryId, otherId) {
    const { brain, role } = this.member(brainId, userId);
    const data = this.loadEntries(brain.id);
    const entry = data.entries.find((e) => e.id === entryId);
    if (!entry) throw notFound('entry');
    const other = data.entries.find((e) => e.id === otherId);
    if (role !== 'owner' && entry.author_id !== userId && !(other && other.author_id === userId)) {
      throw fail(403, 'not_yours', 'only the author of one of the two entries or the owner can clear this mark');
    }
    if (!this.writable(brain)) throw readOnly();
    const between = (pair) => (pair[0] === entryId && pair[1] === otherId) || (pair[0] === otherId && pair[1] === entryId);
    const marks = data.conflicts.filter(between);
    if (!marks.length) return;
    if (marks.some((pair) => pair[2] !== CARRIED)) {
      throw fail(409, 'not_carried_over', 'a person marked these two entries as disagreeing. Retire one of them instead');
    }
    data.conflicts = data.conflicts.filter((pair) => !between(pair));
    this.saveEntries(brain.id, data);
    this.record(brain.id, userId, 'mark_cleared', entry.id);
  }

  /** Delete an entry's text for good. Works in a closed brain: erasure cannot wait 30 days. */
  erase(userId, brainId, entryId) {
    const { brain, role } = this.member(brainId, userId);
    const data = this.loadEntries(brain.id);
    const entry = data.entries.find((e) => e.id === entryId);
    if (role !== 'owner' && !(entry && mayErase(role, entry, userId))) throw ownerOnly();
    if (!entry) throw notFound('entry');
    this.eraseAll(userId, brain, data, [entry]);
  }

  /**
   * Erase what was shared without review from `since` on: the caller's own, or
   * everybody's for the owner. Entries a person reviewed are never touched, nor are
   * those of a trusted source: removing the source erases them.
   */
  eraseAutoShared(userId, brainId, since) {
    const from = typeof since === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(since) ? Date.parse(since) : NaN;
    const { brain, role } = this.member(brainId, userId);
    if (Number.isNaN(from)) throw fail(400, 'invalid_request', 'say from which moment on');
    const data = this.loadEntries(brain.id);
    const gone = data.entries.filter((e) => e.auto_shared && !e.source_id && mayErase(role, e, userId) && Date.parse(e.shared_at) >= from);
    if (gone.length) this.eraseAll(userId, brain, data, gone);
    return gone.length;
  }

  eraseAll(userId, brain, data, gone) {
    // Reading an author's file finishes a share that stopped halfway. Without
    // the entry nothing would say it was shared, and its text would wait again.
    for (const author of new Set(gone.filter((e) => !e.source_id).map((e) => e.author_id))) this.person(author);
    this.forget(data, gone);
    const automatic = gone.filter((e) => e.source_id);
    for (const e of automatic) this.sources.close(data, e);
    if (automatic.length) this.sources.save(brain, data); else this.saveEntries(brain.id, data);
    for (const e of gone) this.record(brain.id, userId, 'erased', e.id);
  }

  /** Take entries out, and every link to them. The caller saves. */
  forget(data, gone) {
    const ids = new Set(gone.map((e) => e.id));
    data.entries = data.entries.filter((e) => !ids.has(e.id));
    for (const e of data.entries) if (ids.has(e.replaces)) delete e.replaces;
    data.conflicts = data.conflicts.filter((pair) => !pair.some((id) => ids.has(id)));
  }

  // -- sharing without review (§5.5) --------------------------------------------

  /** The owner allows it, or ends it for everyone at once. */
  allowAutoShare(userId, brainId, allowed) {
    const brain = this.owner(brainId, userId);
    if (typeof allowed !== 'boolean') throw fail(400, 'invalid_request', 'say true or false');
    if (allowed && !this.writable(brain)) throw readOnly();
    if (Boolean(brain.auto_share) === allowed) return;
    this.endAutoShare(brain);
    if (allowed) brain.auto_share = true;
    this.saveBrain(brain);
    this.record(brain.id, userId, allowed ? 'allowed_auto_share' : 'ended_auto_share');
  }

  // -- customer details (§5.7) --------------------------------------------------

  /**
   * The owner's word that entries here may name the team's customers. It changes
   * what AI tools and the page are told, and nothing this store checks.
   */
  allowCustomerDetails(userId, brainId, allowed) {
    const brain = this.owner(brainId, userId);
    if (typeof allowed !== 'boolean') throw fail(400, 'invalid_request', 'say true or false');
    if (allowed && !this.writable(brain)) throw readOnly();
    if (Boolean(brain.customer_details) === allowed) return;
    if (allowed) brain.customer_details = true; else delete brain.customer_details;
    this.saveBrain(brain);
    this.record(brain.id, userId, allowed ? 'allowed_customer_details' : 'ended_customer_details');
  }

  /** One member switches it on or off for their own suggestions. */
  setAutoShare(userId, brainId, on) {
    const { brain, role } = this.member(brainId, userId);
    if (typeof on !== 'boolean') throw fail(400, 'invalid_request', 'say true or false');
    if (on) {
      this.canWrite(brain, role);
      if (!brain.auto_share) throw fail(409, 'auto_share_off', 'the owner has not allowed sharing without review');
    }
    const me = brain.members.find((m) => m.user_id === userId);
    if (Boolean(me.auto_share) === on) return;
    if (on) me.auto_share = true; else delete me.auto_share;
    this.saveBrain(brain);
    this.record(brain.id, userId, on ? 'auto_share_on' : 'auto_share_off');
  }

  /** Why a suggestion may not be shared without review, or '' when it may. */
  heldBecause(userId, brain, current, input, found = []) {
    if (this.autoShare(brain, userId) !== 'on') return 'off';
    // The tool must say it looked. An empty list is an answer; no list is not.
    if (!Array.isArray(input.warnings) || !Array.isArray(input.similar_to)) return 'unchecked';
    if (input.warnings.length || found.length) return 'warnings'; // also one this version does not know, or one only the store found
    if (input.similar_to.length) return 'similar';
    if (input.advice != null && input.advice !== 'share') return 'advice'; // the tool itself would not
    return current.length >= this.limits.entries ? 'full' : '';
  }

  // -- suggestions (§4.3, §5.2) -------------------------------------------------

  suggest(userId, input) {
    const { title, text } = cleanText(input.title, input.text);
    // What the tool found, and what the store finds itself: a tool that did not look, or looked less, changes nothing.
    const found = foundIn(title, text);
    const warnings = WARNINGS.filter((w) => found.includes(w) || (Array.isArray(input.warnings) && input.warnings.includes(w)));
    const p = this.person(userId);
    if (!p.settings.enabled) throw fail(403, 'team_off', 'team memory is switched off for your AI tools');
    const { brain, role } = this.member(input.brain_id, userId);
    this.canWrite(brain, role);

    const hash = textHash(title, text);
    const data = this.loadEntries(brain.id);
    const current = data.entries.filter((e) => e.state === 'current');
    if (current.some((e) => textHash(e.title, e.text) === hash)) return { status: 'already_shared' };
    const same = p.suggestions.find((s) => s.brain_id === brain.id && textHash(s.title, s.text) === hash);
    if (same) return { id: same.id, status: 'already_suggested' };

    const since = this.now() - DAY_MS;
    const today = [...p.suggestions, ...p.decided].filter((s) => Date.parse(s.created_at) > since).length;
    if (today >= this.limits.suggestionsPerDay) {
      throw fail(429, 'daily_limit', `you reached today's limit of ${this.limits.suggestionsPerDay} suggestions`);
    }
    const similar = (Array.isArray(input.similar_to) ? input.similar_to : [])
      .slice(0, MAX_SIMILAR)
      .filter((id) => current.some((e) => e.id === id));
    const suggestion = {
      id: crypto.randomUUID(),
      brain_id: brain.id,
      title,
      text,
      warnings,
      similar_to: similar,
      ...cleanAdvice(input),
      created_at: this.iso(),
      expires_at: this.iso(this.limits.suggestionDays * DAY_MS),
    };
    const held = input.auto_share === true ? this.heldBecause(userId, brain, current, input, found) : null;
    p.suggestions.push(suggestion);
    this.savePerson(userId, p);
    if (held !== '') return { id: suggestion.id, status: 'pending', ...(held ? { held } : {}) };
    // From here on it is a share like any other, except that nobody read it.
    const entry = this.newEntry(userId, suggestion);
    entry.auto_shared = true;
    this.commit(userId, p, suggestion, brain, data, entry);
    return { id: suggestion.id, status: 'shared', entry_id: entry.id };
  }

  newEntry(userId, s) {
    const now = this.iso();
    return {
      id: crypto.randomUUID(), title: s.title, text: s.text, author_id: userId,
      shared_at: now, state: 'current', changed_at: now, suggestion_id: s.id,
    };
  }

  /**
   * The entry first: it names its suggestion, so a share that stops after it
   * cannot produce a second entry. finishShares does the rest.
   */
  commit(userId, p, s, brain, data, entry) {
    data.entries.push(entry);
    this.settled.delete(userId);
    this.saveEntries(brain.id, data);
    this.record(brain.id, userId, sharedAs(entry), entry.id);
    this.settle(p, s, entry);
    this.savePerson(userId, p);
    this.settled.add(userId);
  }

  /** Stands for exactly what the page shows: the text, the brain and its readers. */
  reviewOf(suggestion, brain) {
    const readers = brain.members.map((m) => m.user_id).sort();
    return sha256(JSON.stringify([suggestion.id, brain.id, brain.name, readers, suggestion.title, suggestion.text]));
  }

  inbox(userId) {
    const p = this.person(userId);
    const items = [];
    const read = new Map(); // each brain's entries are read once, not once per suggestion
    for (const s of p.suggestions) {
      const brain = this.brains.get(s.brain_id);
      const me = brain && brain.members.find((m) => m.user_id === userId);
      if (!me) continue;
      if (!read.has(brain.id)) read.set(brain.id, this.loadEntries(brain.id));
      const data = read.get(brain.id);
      const similar = [];
      for (const id of s.similar_to) {
        const e = data.entries.find((x) => x.id === id && x.state === 'current');
        if (!e) continue;
        similar.push({
          id: e.id, title: e.title, text: e.text,
          author: e.source_id ? this.sources.nameOf(brain, e.source_id) : this.nameOf(e.author_id),
          can_replace: !e.source_id && (me.role === 'owner' || e.author_id === userId),
        });
      }
      items.push({
        id: s.id,
        brain_id: brain.id,
        brain_name: brain.name,
        customer_details: brain.customer_details ? 'allowed' : 'left_out',
        title: s.title,
        text: s.text,
        warnings: s.warnings,
        readers: [...brain.members].sort((a, b) => a.user_id.localeCompare(b.user_id)).map((m) => this.nameOf(m.user_id)),
        similar,
        can_share: me.role !== 'reader' && this.writable(brain),
        ...(s.advice ? { advice: s.advice } : {}),
        ...(s.advice_reason ? { advice_reason: s.advice_reason } : {}),
        review: this.reviewOf(s, brain),
        created_at: s.created_at,
        expires_at: s.expires_at,
      });
    }
    return items;
  }

  editSuggestion(userId, id, input) {
    const { title, text } = cleanText(input.title, input.text);
    const p = this.person(userId);
    const s = p.suggestions.find((x) => x.id === id);
    if (!s) throw notFound('suggestion');
    if (s.title !== title || s.text !== text) {
      delete s.advice; // it was about another text
      delete s.advice_reason;
      s.warnings = foundIn(title, text); // and so were the warnings: these are about the text as it is now
    }
    s.title = title;
    s.text = text;
    this.savePerson(userId, p);
  }

  /** Delete the text at once. Dismissing twice is fine. */
  dismiss(userId, id) {
    const p = this.person(userId);
    const done = p.decided.find((d) => d.id === id);
    if (done && done.state === 'shared') throw fail(409, 'already_shared', 'this was already shared. Retire the entry instead');
    if (done) return;
    const s = p.suggestions.find((x) => x.id === id);
    if (!s) throw notFound('suggestion');
    p.suggestions = p.suggestions.filter((x) => x.id !== id);
    p.decided.push({ id, brain_id: s.brain_id, state: 'dismissed', created_at: s.created_at, decided_at: this.iso() });
    this.savePerson(userId, p);
  }

  /** Turn the caller's own suggestion into an entry. Sharing twice returns the same entry. */
  share(userId, id, input) {
    const kind = input.kind;
    const about = input.entry_id || '';
    if (!['new', 'replaces', 'disagrees'].includes(kind)) throw fail(400, 'invalid_kind', 'choose new, replaces or disagrees');
    if (kind === 'new' && about) throw fail(400, 'invalid_kind', 'a new entry does not name another entry');
    if (kind !== 'new' && !about) throw fail(400, 'invalid_kind', 'name the entry this is about');

    const p = this.person(userId);
    const done = p.decided.find((d) => d.id === id && d.state === 'shared');
    if (done) {
      const brain = this.brains.get(done.brain_id);
      if (!brain || !brain.members.some((m) => m.user_id === userId)) throw notFound('suggestion');
      // An entry that was erased since is not answered as if it were still there.
      if (!this.loadEntries(brain.id).entries.some((e) => e.id === done.entry_id)) throw notFound('suggestion');
      return done.entry_id;
    }
    const s = p.suggestions.find((x) => x.id === id);
    if (!s) throw notFound('suggestion');
    const { brain, role } = this.member(s.brain_id, userId);
    const data = this.loadEntries(brain.id);

    this.canWrite(brain, role);
    // The text rules again: an older version may have stored what they now refuse.
    const clean = cleanText(s.title, s.text);
    if (clean.title !== s.title || clean.text !== s.text) {
      Object.assign(s, clean);
      this.savePerson(userId, p);
    }
    if (input.review !== this.reviewOf(s, brain)) {
      throw fail(409, 'review_again', 'something changed since you opened this page. Please review it again');
    }
    let target = null;
    if (about) {
      target = data.entries.find((e) => e.id === about && e.state === 'current');
      if (!target) throw fail(409, 'entry_changed', 'the entry you chose is no longer current. Please choose again');
      if (kind === 'replaces' && target.source_id) {
        throw fail(403, 'not_yours', 'an automatic source keeps this entry up to date, so it cannot be replaced. Retire it instead');
      }
      if (kind === 'replaces' && role !== 'owner' && target.author_id !== userId) {
        throw fail(403, 'not_yours', 'only its author or the owner can change this entry');
      }
    }
    if (kind !== 'replaces' && data.entries.filter((e) => e.state === 'current').length >= this.limits.entries) {
      throw fail(409, 'entries_full',
        `this shared brain is full: it can hold ${this.limits.entries} entries. Retire or replace an entry first`);
    }
    const entry = this.newEntry(userId, s);
    if (kind === 'replaces') {
      target.state = 'replaced';
      target.changed_at = entry.shared_at;
      entry.replaces = target.id;
      this.carryMarks(data, target, entry);
    }
    if (kind === 'disagrees') data.conflicts.push([entry.id, target.id].sort());
    this.commit(userId, p, s, brain, data, entry);
    return entry.id;
  }

  /**
   * A person marked that `target` disagrees with other entries. New wording for
   * one side does not settle that, so `entry`, which replaces it, takes the marks
   * over. A carried mark is a pair with a third element: a store from before
   * this reads the first two and so still shows the mark.
   */
  carryMarks(data, target, entry) {
    const current = new Set(data.entries.filter((e) => e.state === 'current').map((e) => e.id));
    for (const [a, b] of [...data.conflicts]) {
      const other = a === target.id ? b : b === target.id ? a : null;
      if (other && current.has(other)) data.conflicts.push([...[entry.id, other].sort(), CARRIED]);
    }
  }

  // -- shared brains (§5.3) ---------------------------------------------------

  createBrain(userId, name) {
    const clean = cleanName(name);
    const owned = [...this.brains.values()].filter((b) => b.members.some((m) => m.user_id === userId && m.role === 'owner'));
    if (owned.length >= this.limits.owned) {
      throw fail(409, 'brains_full', `you can own ${this.limits.owned} shared brains. Close one or hand it over first`);
    }
    // Only a new brain is checked: two that already share a name both keep working.
    if (owned.some((b) => nameKey(b.name) === nameKey(clean))) throw fail(409, 'brain_name_taken', NAME_TAKEN);
    const now = this.iso();
    const brain = {
      id: crypto.randomUUID(),
      name: clean,
      created_at: now,
      closed_at: null,
      delete_after: null,
      transfer_to: null,
      members: [{ user_id: userId, role: 'owner', joined_at: now }],
      invites: [],
    };
    this.saveBrain(brain);
    this.switchOnFirst(userId);
    this.record(brain.id, userId, 'created');
    return brain.id;
  }

  brain(userId, brainId) {
    const { brain, role } = this.member(brainId, userId);
    const owner = role === 'owner';
    const people = [...brain.members]
      .sort((a, b) => a.joined_at.localeCompare(b.joined_at) || a.user_id.localeCompare(b.user_id))
      .map((m) => {
        const profile = this.users.profile(m.user_id);
        return {
          user_id: m.user_id,
          name: profile ? profile.name : 'Former member',
          role: m.role,
          joined_at: m.joined_at,
          ...(owner && profile && profile.email ? { email: profile.email } : {}),
        };
      });
    return {
      ...this.summary(brain, role, userId),
      people,
      ...(owner ? { invites: this.liveInvites(brain).map((i) => ({ id: i.id, email: i.email, role: i.role, expires_at: i.expires_at })) } : {}),
      ...(owner && brain.transfer_to ? { transfer_to: brain.transfer_to } : {}),
      ...(brain.transfer_to === userId ? { transfer_to_you: true } : {}),
      current_entries: this.loadEntries(brain.id).entries.filter((e) => e.state === 'current').length,
      limits: { members: this.limits.members, entries: this.limits.entries, owned: this.limits.owned },
    };
  }

  /** Read-only for 30 days, then deleted. */
  closeBrain(userId, brainId) {
    const brain = this.owner(brainId, userId);
    if (brain.closed_at) return;
    brain.closed_at = this.iso();
    brain.delete_after = this.iso(this.limits.closedDays * DAY_MS);
    brain.transfer_to = null;
    brain.invites = [];
    this.sources.stopAll(brain);
    this.saveBrain(brain);
    this.everyPerson((id, p) => {
      const left = p.suggestions.filter((s) => s.brain_id !== brain.id);
      const changed = left.length !== p.suggestions.length;
      p.suggestions = left;
      return changed;
    });
    this.record(brain.id, userId, 'closed');
  }

  // -- members (§5.4) ----------------------------------------------------------

  /** Returns the secret for the invitation link. Only its hash is kept. */
  invite(userId, brainId, input) {
    const email = cleanEmail(input.email);
    checkRole(input.role);
    const brain = this.owner(brainId, userId);
    if (!this.writable(brain)) throw readOnly();
    const taken = brain.members.some((m) => {
      const profile = this.users.profile(m.user_id);
      return profile && profile.email === email;
    });
    if (taken) throw fail(409, 'already_member', 'this person is already a member');
    // An earlier invitation to this address makes room for the new one.
    brain.invites = this.liveInvites(brain).filter((i) => i.email !== email);
    if (brain.members.length + brain.invites.length >= this.limits.members) {
      throw fail(409, 'members_full', `this shared brain can have ${this.limits.members} members, open invitations included`);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    brain.invites.push({
      id: crypto.randomUUID(),
      email,
      role: input.role,
      token_sha256: sha256(token),
      created_at: this.iso(),
      expires_at: this.iso(this.limits.inviteDays * DAY_MS),
    });
    this.saveBrain(brain);
    this.record(brain.id, userId, 'invited');
    return token;
  }

  revokeInvite(userId, brainId, inviteId) {
    const brain = this.owner(brainId, userId);
    const left = brain.invites.filter((i) => i.id !== inviteId);
    if (left.length === brain.invites.length) throw notFound('invitation');
    brain.invites = left;
    this.saveBrain(brain);
  }

  /** The invitation a token opens for this account, or the one refusal for every other case. */
  findInvite(userId, token) {
    const email = this.verifiedEmail(userId);
    if (!email || typeof token !== 'string' || !token || token.length > 200) throw noInvite();
    const hash = Buffer.from(sha256(token), 'hex');
    for (const brain of this.brains.values()) {
      if (!this.writable(brain)) continue;
      for (const invite of this.liveInvites(brain)) {
        const stored = Buffer.from(invite.token_sha256, 'hex');
        if (stored.length === hash.length && crypto.timingSafeEqual(stored, hash) && invite.email === email) {
          return { brain, invite };
        }
      }
    }
    throw noInvite();
  }

  /** What the invited person is about to join. Never an entry. */
  previewInvite(userId, token) {
    const { brain, invite } = this.findInvite(userId, token);
    const owner = brain.members.find((m) => m.role === 'owner');
    return { brain_name: brain.name, owner_name: this.nameOf(owner.user_id), role: invite.role, members: brain.members.length };
  }

  acceptInvite(userId, token) {
    const { brain, invite } = this.findInvite(userId, token);
    // Someone who is already a member keeps their role.
    if (!brain.members.some((m) => m.user_id === userId)) {
      if (brain.members.length >= this.limits.members) {
        throw fail(409, 'members_full', `this shared brain can have ${this.limits.members} members`);
      }
      brain.members.push({ user_id: userId, role: invite.role, joined_at: this.iso() });
    }
    brain.invites = brain.invites.filter((i) => i.id !== invite.id);
    this.saveBrain(brain);
    this.switchOnFirst(userId);
    this.record(brain.id, userId, 'joined');
    return brain.id;
  }

  roleOf(brain, memberId) {
    const m = brain.members.find((x) => x.user_id === memberId);
    if (!m) throw notFound('member');
    return m;
  }

  setRole(userId, brainId, memberId, role) {
    checkRole(role);
    const brain = this.owner(brainId, userId);
    const m = this.roleOf(brain, memberId);
    if (m.role === 'owner') throw fail(409, 'owner_role', "transfer ownership to change the owner's role");
    m.role = role;
    if (role === 'reader') delete m.auto_share;
    this.saveBrain(brain);
    this.record(brain.id, userId, 'changed_role');
  }

  removeMember(userId, brainId, memberId) {
    const brain = this.owner(brainId, userId);
    if (this.roleOf(brain, memberId).role === 'owner') {
      throw fail(409, 'owner_cannot_leave', 'transfer ownership or close the shared brain first');
    }
    this.dropMember(brain, memberId);
    this.saveBrain(brain);
    this.record(brain.id, userId, 'removed_member');
  }

  leave(userId, brainId) {
    const { brain, role } = this.member(brainId, userId);
    if (role === 'owner') throw fail(409, 'owner_cannot_leave', 'transfer ownership or close the shared brain first');
    this.dropMember(brain, userId);
    this.saveBrain(brain);
    this.record(brain.id, userId, 'left');
  }

  /** Offer ownership to a member. An empty `memberId` withdraws the offer. */
  offerOwnership(userId, brainId, memberId) {
    const brain = this.owner(brainId, userId);
    if (brain.closed_at) throw readOnly();
    if (memberId && this.roleOf(brain, memberId).role === 'owner') {
      throw fail(400, 'already_owner', 'you already own this shared brain');
    }
    brain.transfer_to = memberId || null;
    this.saveBrain(brain);
  }

  /** Accept an offer, or take over a brain whose owner's account is gone. */
  takeOwnership(userId, brainId) {
    const { brain, role } = this.member(brainId, userId);
    if (brain.closed_at) throw readOnly();
    const offered = brain.transfer_to === userId;
    const claimable = !this.hasOwner(brain) && role === 'contributor';
    if (!offered && !claimable) throw fail(403, 'not_offered', 'ownership of this shared brain was not offered to you');
    // An offer counts against how many one person may own. A brain whose owner is gone can still be taken.
    if (this.hasOwner(brain)) {
      const owned = [...this.brains.values()].filter((b) => b.members.some((m) => m.user_id === userId && m.role === 'owner')).length;
      if (owned >= this.limits.owned) {
        throw fail(409, 'brains_full', `you can own ${this.limits.owned} shared brains. Close one or hand it over first`);
      }
    }
    for (const m of brain.members) {
      if (m.role === 'owner') m.role = 'contributor';
      if (m.user_id === userId) m.role = 'owner';
    }
    brain.transfer_to = null;
    brain.delete_after = null;
    this.endAutoShare(brain); // the new owner answers for it now, and has not been asked
    delete brain.customer_details; // the same goes for naming customers
    this.sources.stopAll(brain);
    this.saveBrain(brain);
    this.record(brain.id, userId, 'took_ownership');
  }
}

module.exports = { Team, TeamError, cleanText, DEFAULT_LIMITS };
