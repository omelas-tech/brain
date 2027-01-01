/**
 * Brain Memory — Content Integrity (OWASP ASI06: store-phase tamper detection)
 *
 * Every other poisoning defense in this codebase guards the *write path*:
 * provenance clamps what an origin may claim, content-lint inspects the payload
 * shape, quarantine holds low-trust writes for review, anomaly.js reads the
 * audit log for attack-shaped write patterns. All of them assume the attacker
 * arrives through `brain memorize`.
 *
 * They are all blind to an editor.
 *
 * `~/.brain/` is plain Markdown on disk — that is the product's best feature and
 * its widest attack surface. Anything with write access to the home directory
 * can rewrite the body of an already-trusted, already-vetted, already-pinned
 * memory without touching the index, the audit log, or any origin label. The
 * memory keeps its `user` origin and its 1.0 trust factor, and the new text
 * rides into every future session with full authority. No detector here fires,
 * because no *write event* ever happened.
 *
 * This module closes that gap the only way a file-based store can: record what
 * each memory said when the brain last agreed with it, and notice when the
 * bytes stop matching. That is the "cryptographic baseline" half of OWASP's
 * Agent Memory Guard guidance, and the Store phase of the memory lifecycle in
 * the LTM security survey (arXiv:2604.16548), which argues integrity cannot be
 * retrofitted at retrieval time alone.
 *
 * ── What a finding means ─────────────────────────────────────────────────
 * `content_hash` drift is EVIDENCE OF AN EDIT, not proof of an attack. Brain's
 * own maintenance rewrites memory bodies legitimately: `/brain:sleep` phases
 * (consolidation, crystallization, reorganize) are agent-driven and edit files
 * directly, and a user is entitled to fix a typo in their own memory with vim.
 * So this detector is deliberately ADVISORY — it never auto-quarantines, and
 * `runAudit`'s `--apply` path does not act on it.
 *
 * The signal is only meaningful against the baseline, so re-baseline after any
 * legitimate bulk rewrite: `brain audit --rebaseline`.
 *
 * ── Why not compare against the audit log? ───────────────────────────────
 * Tempting: every legitimate write appends to audit.log, so "changed without an
 * audit entry" would be a sharper signal. It does not hold — sleep is a prompt,
 * not a CLI path, so it edits files without writing audit events. Until every
 * mutation path routes through an audited helper, an audit-log-derived baseline
 * would produce false positives on every sleep cycle.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readIndexedFile } = require('./memory-file');

/**
 * SHA-256 of a memory's on-disk bytes, hex-encoded.
 *
 * Hashes the WHOLE file, frontmatter included. Frontmatter carries strength,
 * trust, pin state, and quarantine flags — fields an attacker would rather edit
 * than the prose, so excluding them would leave the most valuable target
 * unguarded. The cost is that ordinary recall (which bumps `last_accessed` and
 * `access_count`) also moves the hash, which is why re-baselining is a normal
 * part of the workflow rather than an alarm.
 *
 * @param {string} text - Raw file contents
 * @returns {string} 64-char hex digest
 */
function contentHash(text) {
  return crypto.createHash('sha256').update(text, 'utf-8').digest('hex');
}

/**
 * Hash the memory file an index entry points at.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} relPath - Index entry's `path`
 * @returns {string|null} Digest, or null when the file is unreadable, missing or outside the brain
 */
function hashMemoryFile(brainDir, relPath) {
  const file = readIndexedFile(brainDir, relPath);
  return file && contentHash(file.raw);
}

/**
 * Compare every indexed memory's current bytes against its recorded baseline.
 *
 * Three outcomes per memory:
 *   - no baseline recorded → not a finding (unbaselined, not tampered)
 *   - file missing/unreadable → `missing_file` finding
 *   - hash differs → `content_drift` finding
 *
 * Findings are ordered most-trusted-first: drift in a pinned, user-origin
 * memory is the one worth waking up for, because that memory carries the most
 * authority into future sessions.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {Object} index - Parsed index.json
 * @returns {Array<Object>} findings
 */
function detectContentDrift(brainDir, index) {
  const findings = [];
  for (const [id, entry] of Object.entries((index && index.memories) || {})) {
    if (!entry.content_hash) continue;              // never baselined — not a finding
    const actual = hashMemoryFile(brainDir, entry.path);
    if (actual === null) {
      findings.push({ kind: 'missing_file', id, path: entry.path, advisory: true });
      continue;
    }
    if (actual !== entry.content_hash) {
      findings.push({
        kind: 'content_drift',
        id,
        path: entry.path,
        origin: entry.origin || 'agent-inferred',
        pinned: Boolean(entry.pinned),
        vetted: Boolean(entry.vetted),
        expected: String(entry.content_hash).slice(0, 12),
        actual: actual.slice(0, 12),
        advisory: true,
      });
    }
  }

  // Authority-first: pinned outranks vetted outranks user-origin, so the most
  // load-bearing memory in the brain is the first line the user reads.
  const authority = (f) =>
    (f.pinned ? 4 : 0) + (f.vetted ? 2 : 0) + (f.origin === 'user' ? 1 : 0);
  return findings.sort((a, b) => authority(b) - authority(a) || (a.id < b.id ? -1 : 1));
}

/**
 * Stamp `content_hash` on index entries from the files' current bytes.
 *
 * Called after a legitimate rewrite (memorize, sleep, restore, sync pull) and
 * by `brain audit --rebaseline`. Mutates `index` in place; the caller writes it.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {Object} index - Parsed index.json (mutated)
 * @param {string[]} [ids] - Restrict to these IDs; omit to baseline everything
 * @returns {{ baselined: number, unreadable: string[] }}
 */
function rebaseline(brainDir, index, ids) {
  const entries = Object.entries((index && index.memories) || {});
  const targets = ids ? entries.filter(([id]) => ids.includes(id)) : entries;

  let baselined = 0;
  const unreadable = [];
  for (const [id, entry] of targets) {
    const h = hashMemoryFile(brainDir, entry.path);
    if (h === null) { unreadable.push(id); continue; }
    entry.content_hash = h;
    baselined++;
  }
  return { baselined, unreadable };
}

/**
 * Run one of brain's own rewrites of a memory file and carry its baseline along.
 *
 * The baseline moves only when the file matched it just before the write: then
 * the only change is brain's own, and it is not drift. A file that had already
 * drifted, or was never baselined, is left as it was, so an edit made outside
 * brain stays visible after an approve, a pin or a recall. Mutates the index
 * entry in place; the caller writes the index.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {Object} index - Parsed index.json (mutated)
 * @param {string} id - Memory id
 * @param {Function} write - The rewrite; its return value is passed through
 * @returns {*} whatever `write` returned
 */
function keepBaseline(brainDir, index, id, write) {
  const before = index && index.memories && index.memories[id];
  const clean = Boolean(before && before.content_hash
    && hashMemoryFile(brainDir, before.path) === before.content_hash);
  // Before the rewrite renews the file's time: a text edit made outside brain
  // is dated by that time (see noteTextEdits). A text brain has not seen yet is
  // noted only when the file matches its baseline, so nothing is taken for seen
  // that may be an edit.
  if (before && (clean || typeof before.text_seen === 'string')) {
    try { noteTextEdits(brainDir, index, { ids: [id] }); } catch { /* the stamp is advisory */ }
  }
  const result = write();
  const after = clean && index.memories[id];
  if (after) {
    const h = hashMemoryFile(brainDir, after.path);
    if (h !== null) after.content_hash = h;
  }
  return result;
}

// ---------------------------------------------------------------------------
// The edit stamp: when a memory's text was last changed
// ---------------------------------------------------------------------------
//
// Three optional fields of an index entry, all ignored by versions from before
// them. None of them touches `content_hash`, so drift is reported as before.
//
//   updated       when the text was last written (memorize) or found changed
//   updated_hash  the text `updated` was taken for; the stamp counts in a merge
//                 only while the text still has this hash (src/cloud-merge.js)
//   text_seen     the text brain last saw on this device. It says nothing
//                 about time, and it is not part of what a merge compares.

/** The text below the front matter, as a merge compares it. Mirrors bodyOf in cloud-merge.js. */
function textOf(raw) {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(raw);
  return (m ? raw.slice(m[0].length) : raw).trim();
}

/** SHA-256 of a memory's text without its front matter: the same value a merge calls its body hash. */
function textHash(raw) {
  return crypto.createHash('sha256').update(textOf(raw)).digest('hex');
}

/**
 * Date the text edits made outside brain. A memory whose text is no longer the
 * one brain last saw was edited (by hand, by an agent, by a sleep cycle): its
 * `updated` becomes the file's modification time, never later than now. The
 * front matter is not part of the text, so a recall, a pin or a review moves
 * nothing. Reminders carry no stamp.
 *
 * A memory brain has not seen yet (written by a version from before the stamp)
 * is dated only when `opts.sharedText` proves the edit: the text hashes of the
 * state last shared with the other side. Without that proof it gets no stamp.
 *
 * Reads the files, never writes them. Mutates `index` in place; the caller
 * writes it when the return value is above 0.
 *
 * @param {string} brainDir
 * @param {Object} index - Parsed index.json (mutated)
 * @param {Object} [opts]
 * @param {string[]} [opts.ids] - Restrict to these ids
 * @param {Object} [opts.sharedText] - id → text hash at the last shared state
 * @param {boolean} [opts.adopt] - The files were just written over by a copy from
 *   elsewhere: a text that differs from the one noted is taken as seen, not dated
 * @param {number} [opts.now] - ms
 * @returns {number} how many entries changed
 */
function noteTextEdits(brainDir, index, opts = {}) {
  const now = opts.now || Date.now();
  const shared = opts.sharedText || null;
  let changed = 0;
  for (const [id, entry] of Object.entries((index && index.memories) || {})) {
    if (opts.ids && !opts.ids.includes(id)) continue;
    if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || entry.type === 'reminder') continue;
    let raw;
    let mtime;
    try {
      const file = path.join(brainDir, entry.path);
      if (!fs.lstatSync(file).isFile()) continue; // not through a link
      const read = readIndexedFile(brainDir, entry.path);
      if (!read) continue;
      raw = read.raw;
      mtime = read.mtimeMs;
    } catch { continue; }
    const h = textHash(raw);
    if (entry.text_seen === h) continue;
    let seen = typeof entry.text_seen === 'string' ? entry.text_seen : null;
    if (opts.adopt) {
      if (seen !== null) { entry.text_seen = h; changed++; }
      continue;
    }
    if (seen === null) {
      const was = shared && Object.prototype.hasOwnProperty.call(shared, id) ? shared[id] : null;
      if (typeof was === 'string' && was !== h) seen = was; // edited since both sides agreed
      else if (opts.ids) { entry.text_seen = h; changed++; continue; } // brain is writing this entry anyway
      else continue; // nothing known: left as it is
    }
    if (seen !== h) {
      entry.updated = new Date(Math.min(mtime, now)).toISOString();
      entry.updated_hash = h;
    }
    entry.text_seen = h;
    changed++;
  }
  return changed;
}

module.exports = { contentHash, hashMemoryFile, detectContentDrift, rebaseline, keepBaseline, textHash, noteTextEdits };
