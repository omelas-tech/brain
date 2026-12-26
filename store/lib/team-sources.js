'use strict';

/**
 * brain-store — trusted sources of a shared brain (SHARED-BRAINS.md §5.6)
 *
 * A source is a program the owner of a shared brain trusts to keep its own entries
 * there. Its entries lie among the others, with `source_id` and `ref` in place of
 * an author. In that file too, because it is sealed: the texts that wait for the
 * owner, and which refs the owner closed. `brain.json` holds the sources themselves.
 */

const crypto = require('crypto');
const { foundIn } = require('./instructions');
const { stripInvisible } = require('./invisible');
const { TeamError, cleanName, cleanText, notFound, readOnly, sha256, textHash } = require('./team-rules');

const DAY_MS = 24 * 60 * 60 * 1000;
const SEEN_EVERY_MS = 5 * 60 * 1000; // a source that only looks does not write the file each time
const KEY_PREFIX = 'bss_';
const KEY_RE = /^bss_[A-Za-z0-9_-]{43}$/;
const MAX_REF = 200;

const fail = (status, code, message) => new TeamError(status, code, message);

/** The source's own name for a thing. Compared byte for byte, so nothing in it is cleaned away. */
function checkRef(ref) {
  if (typeof ref !== 'string' || !ref || [...ref].length > MAX_REF || /[\p{Cc}\p{Cs}\u2028\u2029\uFFFD]/u.test(ref) || stripInvisible(ref) !== ref) {
    throw fail(400, 'invalid_ref', 'name the entry with a ref of 1 to 200 characters, without line breaks or invisible characters');
  }
  return ref;
}

class Sources {
  /** @param {import('./team').Team} team */
  constructor(team) {
    this.team = team;
  }

  // -- what lies where ---------------------------------------------------------

  of(brain) {
    return brain.sources || [];
  }

  nameOf(brain, id) {
    const source = this.of(brain).find((s) => s.id === id);
    return source ? source.name : 'Removed source';
  }

  /** One slot for each ref: a text that waits, or the hash of one the owner discarded. */
  waiting(data) {
    return (data.waiting || []).filter((w) => !this.team.past(w.expires_at));
  }

  drop(data, sourceId, ref) {
    data.waiting = this.waiting(data).filter((w) => w.source_id !== sourceId || w.ref !== ref);
  }

  /** The owner closed this ref for its source. A hash, because the entry may have been erased. */
  close(data, entry) {
    this.drop(data, entry.source_id, entry.ref);
    if (!this.closed(data, entry.source_id, entry.ref)) {
      data.closed_refs = [...(data.closed_refs || []), { source_id: entry.source_id, ref_sha256: sha256(entry.ref) }];
    }
  }

  closed(data, sourceId, ref) {
    const hash = sha256(ref);
    return (data.closed_refs || []).some((c) => c.source_id === sourceId && c.ref_sha256 === hash);
  }

  /** Entries first, then what brain.json says about them. */
  save(brain, data) {
    this.team.saveEntries(brain.id, data);
    this.note(brain, data);
    this.team.saveBrain(brain);
  }

  /** How many wait, and when the next one goes, so that neither needs the sealed file. */
  note(brain, data) {
    const all = this.waiting(data);
    if (all.length) {
      brain.waiting = { n: all.filter((w) => !w.discarded).length, until: all.map((w) => w.expires_at).sort()[0] };
    } else {
      delete brain.waiting;
    }
  }

  /** Delete the texts whose time has passed. Cheap when there are none. */
  sweep(brain) {
    if (!brain.waiting || !this.team.past(brain.waiting.until)) return;
    const data = this.team.loadEntries(brain.id);
    data.waiting = this.waiting(data);
    this.save(brain, data);
  }

  /** Their keys work no more, and nothing waits. For a brain that closes or gets another owner. */
  stopAll(brain) {
    for (const s of this.of(brain)) delete s.key_sha256;
    if (!brain.waiting) return;
    const data = this.team.loadEntries(brain.id);
    data.waiting = [];
    this.save(brain, data);
  }

  // -- the owner ---------------------------------------------------------------

  /** The caller's own brain and one of its sources. */
  owned(userId, brainId, sourceId) {
    const brain = this.team.owner(brainId, userId);
    const source = this.of(brain).find((s) => s.id === sourceId);
    if (!source) throw notFound('source');
    return { brain, source };
  }

  limits() {
    const { sources, sourceWritesPerDay, sourceWaiting, entries } = this.team.limits;
    return { sources, writes_per_day: sourceWritesPerDay, entries: Math.floor(entries / 2), waiting: sourceWaiting };
  }

  list(userId, brainId) {
    const brain = this.team.owner(brainId, userId);
    const data = this.team.loadEntries(brain.id);
    const now = (id, ref) => data.entries.find((e) => e.source_id === id && e.ref === ref && e.state === 'current');
    return {
      sources: this.of(brain).map((s) => ({
        id: s.id,
        name: s.name,
        running: Boolean(s.key_sha256),
        created_at: s.created_at,
        ...(s.last_seen_at ? { last_seen_at: s.last_seen_at } : {}),
        entries: data.entries.filter((e) => e.source_id === s.id && e.state === 'current').length,
      })),
      waiting: this.waiting(data).filter((w) => !w.discarded).map((w) => {
        const entry = now(w.source_id, w.ref);
        return {
          id: w.id,
          source_id: w.source_id,
          source: this.nameOf(brain, w.source_id),
          title: w.title,
          text: w.text,
          warnings: w.warnings,
          ...(entry ? { entry_id: entry.id } : {}),
          created_at: w.created_at,
          expires_at: w.expires_at,
        };
      }),
      limits: this.limits(),
    };
  }

  /** Returns the key once. Only its hash is kept. */
  giveKey(source) {
    const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
    source.key_sha256 = sha256(key);
    return key;
  }

  create(userId, brainId, name) {
    const clean = cleanName(name);
    const brain = this.team.owner(brainId, userId);
    if (!this.team.writable(brain)) throw readOnly();
    const same = (s) => s.name.toLowerCase() === clean.toLowerCase();
    if (this.of(brain).some(same)) throw fail(409, 'name_taken', 'a source of this shared brain already has that name');
    if (this.of(brain).length >= this.team.limits.sources) {
      throw fail(409, 'sources_full', `a shared brain can have ${this.team.limits.sources} sources. Remove one first`);
    }
    const source = { id: crypto.randomUUID(), name: clean, created_at: this.team.iso() };
    const key = this.giveKey(source);
    brain.sources = [...this.of(brain), source];
    this.team.saveBrain(brain);
    this.team.record(brain.id, userId, 'added_source', null, source.id);
    return { id: source.id, key };
  }

  /** Ends the old key at once. Also starts a stopped source. */
  newKey(userId, brainId, sourceId) {
    const { brain, source } = this.owned(userId, brainId, sourceId);
    if (!this.team.writable(brain)) throw readOnly();
    const key = this.giveKey(source);
    this.team.saveBrain(brain);
    this.team.record(brain.id, userId, 'new_source_key', null, source.id);
    return key;
  }

  stop(userId, brainId, sourceId) {
    const { brain, source } = this.owned(userId, brainId, sourceId);
    if (!source.key_sha256) return;
    delete source.key_sha256;
    this.team.saveBrain(brain);
    this.team.record(brain.id, userId, 'stopped_source', null, source.id);
  }

  /** Stop it, and erase everything it added. The key goes first, whatever happens after. */
  remove(userId, brainId, sourceId) {
    this.stop(userId, brainId, sourceId);
    const { brain, source } = this.owned(userId, brainId, sourceId);
    const data = this.team.loadEntries(brain.id);
    const theirs = data.entries.filter((e) => e.source_id === source.id);
    this.team.forget(data, theirs);
    for (const list of ['waiting', 'closed_refs']) data[list] = (data[list] || []).filter((x) => x.source_id !== source.id);
    this.team.saveEntries(brain.id, data);
    this.note(brain, data);
    brain.sources = this.of(brain).filter((s) => s.id !== source.id);
    this.team.saveBrain(brain);
    for (const e of theirs) this.team.record(brain.id, userId, 'erased', e.id);
    this.team.record(brain.id, userId, 'removed_source', null, source.id);
    return theirs.length;
  }

  held(userId, brainId, itemId) {
    const brain = this.team.owner(brainId, userId);
    const data = this.team.loadEntries(brain.id);
    const item = this.waiting(data).find((w) => w.id === itemId && !w.discarded);
    if (!item) throw notFound('text');
    return { brain, data, item };
  }

  /** The owner read it. A newer text has another id, so this is the text they read. */
  approve(userId, brainId, itemId) {
    const { brain, data, item } = this.held(userId, brainId, itemId);
    if (!this.team.writable(brain)) throw readOnly();
    const { entry } = this.set(data, item.source_id, item.ref, cleanText(item.title, item.text));
    delete entry.auto_shared;
    this.drop(data, item.source_id, item.ref);
    this.save(brain, data);
    this.team.record(brain.id, userId, 'approved', entry.id, item.source_id);
    return entry.id;
  }

  /** Its text goes. The hash stays for a while: the source will send the same thing again. */
  discard(userId, brainId, itemId) {
    const { brain, data, item } = this.held(userId, brainId, itemId);
    this.drop(data, item.source_id, item.ref);
    data.waiting.push({
      id: item.id, source_id: item.source_id, ref: item.ref,
      discarded: textHash(item.title, item.text), expires_at: this.team.iso(30 * DAY_MS),
    });
    this.save(brain, data);
  }

  // -- the source --------------------------------------------------------------

  /** Whose key this is, or null. */
  find(key) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return null;
    const hash = Buffer.from(sha256(key), 'hex');
    for (const brain of this.team.brains.values()) {
      for (const source of this.of(brain)) {
        const stored = Buffer.from(source.key_sha256 || '', 'hex');
        if (stored.length === hash.length && crypto.timingSafeEqual(stored, hash)) return { brain, source };
      }
    }
    return null;
  }

  seen(brain, source) {
    if (source.last_seen_at && Date.parse(source.last_seen_at) > this.team.now() - SEEN_EVERY_MS) return;
    source.last_seen_at = this.team.iso();
    this.team.saveBrain(brain);
  }

  writtenToday(source) {
    const w = source.writes;
    return w && Date.parse(w.since) > this.team.now() - DAY_MS ? w.n : 0;
  }

  /** Count one text, or refuse it. The caller saves. */
  countWrite(source) {
    const n = this.writtenToday(source);
    const most = this.team.limits.sourceWritesPerDay;
    if (n >= most) throw fail(429, 'daily_limit', `this source reached its limit of ${most} texts in 24 hours`);
    source.writes = { since: n ? source.writes.since : this.team.iso(), n: n + 1 };
    source.last_seen_at = this.team.iso();
  }

  /** Put a text under a ref: into the entry that is there, or into a new one if there is room. */
  set(data, sourceId, ref, { title, text }) {
    const now = this.team.iso();
    let entry = data.entries.find((e) => e.source_id === sourceId && e.ref === ref);
    const added = !entry;
    if (added) {
      const current = data.entries.filter((e) => e.state === 'current');
      const most = this.limits().entries;
      if (current.length >= this.team.limits.entries) {
        throw fail(409, 'entries_full', `this shared brain is full: it can hold ${this.team.limits.entries} entries`);
      }
      if (current.filter((e) => e.source_id).length >= most) {
        throw fail(409, 'entries_full', `sources can keep ${most} entries in this shared brain. Remove some first`);
      }
      entry = { id: crypto.randomUUID(), source_id: sourceId, ref, state: 'current' };
      data.entries.push(entry);
    }
    Object.assign(entry, { title, text, shared_at: now, changed_at: now });
    return { entry, added };
  }

  put({ brain, source }, input) {
    const ref = checkRef(input.ref);
    const { title, text } = cleanText(input.title, input.text);
    if (!this.team.writable(brain)) throw readOnly();
    const data = this.team.loadEntries(brain.id);
    const entry = data.entries.find((e) => e.source_id === source.id && e.ref === ref);
    if (this.closed(data, source.id, ref) || (entry && entry.state !== 'current')) {
      throw fail(409, 'source_blocked', 'the owner took this entry back, so this source cannot add it again');
    }
    const held = this.waiting(data).find((w) => w.source_id === source.id && w.ref === ref);
    const hash = textHash(title, text);
    if (entry && textHash(entry.title, entry.text) === hash) {
      if (held && !held.discarded) { // what waited is out of date
        this.drop(data, source.id, ref);
        this.save(brain, data);
      }
      this.seen(brain, source);
      return { status: 'unchanged', entry_id: entry.id };
    }
    if (held && held.discarded === hash) {
      this.seen(brain, source);
      return { status: 'discarded' };
    }
    const warnings = foundIn(title, text); // instructions, a permission, or about a person's health, identity or record
    if (warnings.length) {
      if (held && !held.discarded && textHash(held.title, held.text) === hash) {
        this.seen(brain, source);
        return { status: 'waiting', warnings: held.warnings };
      }
      const others = this.waiting(data).filter((w) => w.source_id === source.id && w.ref !== ref && !w.discarded).length;
      const most = this.team.limits.sourceWaiting;
      if (others >= most) throw fail(409, 'waiting_full', `${most} texts of this source already wait for the owner`);
      this.countWrite(source);
      this.drop(data, source.id, ref);
      data.waiting.push({
        id: crypto.randomUUID(), source_id: source.id, ref, title, text, warnings,
        created_at: this.team.iso(), expires_at: this.team.iso(this.team.limits.suggestionDays * DAY_MS),
      });
      this.save(brain, data);
      return { status: 'waiting', warnings };
    }
    const done = this.set(data, source.id, ref, { title, text });
    this.countWrite(source);
    done.entry.auto_shared = true; // nobody read it: also what an older client understands
    if (held && !held.discarded) this.drop(data, source.id, ref);
    this.save(brain, data);
    if (done.added) this.team.record(brain.id, 'source:' + source.id, 'added', done.entry.id);
    return { status: done.added ? 'added' : 'updated', entry_id: done.entry.id };
  }

  /** Erase its own entry for good. What a person decided about the ref stays decided. */
  take({ brain, source }, input) {
    const ref = checkRef(input.ref);
    const data = this.team.loadEntries(brain.id);
    const entry = data.entries.find((e) => e.source_id === source.id && e.ref === ref);
    const held = this.waiting(data).some((w) => w.source_id === source.id && w.ref === ref && !w.discarded);
    if (!entry && !held) {
      this.seen(brain, source);
      return false;
    }
    if (entry) {
      if (entry.state !== 'current') this.close(data, entry);
      this.team.forget(data, [entry]);
    }
    if (held) this.drop(data, source.id, ref);
    source.last_seen_at = this.team.iso();
    this.save(brain, data);
    if (entry) this.team.record(brain.id, 'source:' + source.id, 'removed', entry.id);
    return true;
  }

  /** What this source has, so that a program can compare it with its own list. No text. */
  status({ brain, source }) {
    this.seen(brain, source);
    const data = this.team.loadEntries(brain.id);
    return {
      name: source.name,
      brain_name: brain.name,
      limits: this.limits(),
      written_today: this.writtenToday(source),
      entries: data.entries.filter((e) => e.source_id === source.id)
        .map((e) => ({ ref: e.ref, entry_id: e.id, state: e.state, updated_at: e.changed_at })),
    };
  }
}

module.exports = { Sources };
