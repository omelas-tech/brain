/**
 * Brain Memory — Audit Trail
 *
 * Single owner of the append-only provenance log (~/.brain/audit.log), one
 * JSON object per line, mode 0600. Written for every event that changes what
 * the brain believes (memorize, forget, restore, verify, quarantine), so a
 * fact that later turns out to be planted can be traced to the write that
 * introduced it — even if the memory file itself was since edited,
 * consolidated by a sleep cycle, or deleted.
 *
 * The log is deliberately carried forward through restores (src/git-sync.js,
 * src/cloud-sync.js) and never rolled back: forensics must survive recovery.
 */

const fs = require('fs');
const path = require('path');
const { retryBusy } = require('./fs-retry');

const AUDIT_FILE = 'audit.log';

/**
 * Append one record to the audit log. Stamps `ts` (ISO) when absent.
 *
 * @param {string} brainDir - Path to ~/.brain/
 * @param {Object} record - Event record; `event` names the event type
 */
function appendAudit(brainDir, record) {
  const rec = record.ts ? record : { ts: new Date().toISOString(), ...record };
  const file = path.join(brainDir, AUDIT_FILE);
  fs.appendFileSync(file, (endsMidLine(file) ? '\n' : '') + JSON.stringify(rec) + '\n', { mode: 0o600 });
}

/**
 * Whether the log ends without a newline: a write that was cut short leaves
 * half a line, and the next record must start on a line of its own to be read.
 */
function endsMidLine(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } catch (_) {
    return false; // no log yet
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Read audit records, oldest first. Tolerant by design: a missing log returns
 * [], and unparseable lines (a torn trailing line from a crash mid-append, or
 * hand-edited damage) are skipped rather than failing the whole read — the
 * log has to stay useful precisely when something already went wrong.
 *
 * @param {string} brainDir - Path to ~/.brain/
 * @param {Object} [opts] - { since?: ISO string|Date, events?: string[], limit?: number }
 *   `since` keeps records with ts >= since; `events` filters by event type;
 *   `limit` keeps the most recent N after filtering.
 * @returns {Object[]} Parsed records
 */
function readAudit(brainDir, opts = {}) {
  const { since, events, limit } = opts;
  let raw;
  try {
    raw = fs.readFileSync(path.join(brainDir, AUDIT_FILE), 'utf-8');
  } catch (_) {
    return [];
  }

  const sinceIso = since instanceof Date ? since.toISOString() : since;
  const eventSet = events ? new Set(events) : null;
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { continue; }
    if (eventSet && !eventSet.has(rec.event)) continue;
    if (sinceIso && (!rec.ts || rec.ts < sinceIso)) continue;
    out.push(rec);
  }
  if (limit && out.length > limit) return out.slice(out.length - limit);
  return out;
}

// --- Erasure ---------------------------------------------------------------
//
// The trail must prove *that* something happened without keeping *what* an
// erased memory said. Records name a memory by `id`; the fields below carry
// its text (a path is a slug of the title). Erasing a memory therefore strips
// these fields from every record about it and appends one `erase` event,
// which is also how sync learns the id must never come back
// (src/cloud-merge.js). Redaction is deterministic, so two devices that
// redact the same original line produce the same bytes, and the line-union
// merge of audit logs dedupes them instead of re-importing the original.

const CONTENT_FIELDS = ['title', 'path'];

/**
 * The text-bearing fields an audit record may carry for a memory: title and
 * path for an ordinary memory, nothing for a sensitive one, whose title
 * usually states the sensitive fact. The trail is append-only and travels
 * with every sync, so a sensitive memory is named by id alone.
 *
 * @param {Object} entry - index entry or memory ({ title, path, sensitivity })
 * @returns {Object}
 */
function contentFields(entry) {
  if (!entry || (entry.sensitivity && entry.sensitivity !== 'standard')) return {};
  const out = {};
  if (entry.title !== undefined) out.title = entry.title;
  if (entry.path !== undefined) out.path = entry.path;
  return out;
}

/**
 * A copy of `rec` without the fields that carry an erased memory's text,
 * keeping key order. Returns `rec` itself when there is nothing to strip.
 */
function redactRecord(rec) {
  if (!rec || typeof rec !== 'object' || !CONTENT_FIELDS.some((k) => k in rec)) return rec;
  const out = {};
  for (const k of Object.keys(rec)) if (!CONTENT_FIELDS.includes(k)) out[k] = rec[k];
  out.redacted = true;
  return out;
}

/**
 * Ids named by `erase` events in raw audit text.
 *
 * @param {string} text - audit.log contents
 * @returns {Set<string>}
 */
function erasedIdsIn(text) {
  const ids = new Set();
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('"erase"')) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.event === 'erase' && typeof rec.id === 'string') ids.add(rec.id);
    } catch (_) { /* not a JSON line */ }
  }
  return ids;
}

/**
 * Redact every line of raw audit text that is about one of `ids`. Lines that
 * do not parse are kept as they are.
 *
 * @param {string} text - audit.log contents
 * @param {Set<string>} ids
 * @returns {string}
 */
function redactText(text, ids) {
  if (!ids || ids.size === 0) return text;
  return String(text).split('\n').map((line) => {
    if (!line) return line;
    let rec;
    try { rec = JSON.parse(line); } catch (_) { return line; }
    if (!rec || typeof rec.id !== 'string' || !ids.has(rec.id)) return line;
    const red = redactRecord(rec);
    return red === rec ? line : JSON.stringify(red);
  }).join('\n');
}

/**
 * Record the erasure of a memory: strip its title and path from every earlier
 * audit record, then append an `erase` event carrying only the id. The rewrite
 * goes through a temp file and a rename, so a crash leaves the old log intact.
 *
 * @param {string} brainDir - Path to ~/.brain/
 * @param {string} id - Erased memory id
 * @param {Object} [extra] - Fields for the erase event (no memory text)
 * @returns {{ redacted: number }} How many earlier records were rewritten
 */
function recordErasure(brainDir, id, extra = {}) {
  if (typeof id !== 'string' || !id) throw new Error('recordErasure: an id is required');
  const file = path.join(brainDir, AUDIT_FILE);
  let redacted = 0;
  let raw = null;
  try { raw = fs.readFileSync(file, 'utf-8'); } catch (_) { raw = null; }
  if (raw !== null) {
    const next = redactText(raw, new Set([id]));
    if (next !== raw) {
      const before = raw.split('\n');
      const after = next.split('\n');
      for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) redacted++;
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, next, { mode: 0o600 });
      retryBusy(() => fs.renameSync(tmp, file));
    }
  }
  const { title: _t, path: _p, ...safe } = extra;
  appendAudit(brainDir, { ...safe, event: 'erase', id });
  return { redacted };
}

module.exports = {
  appendAudit, readAudit, AUDIT_FILE,
  redactRecord, erasedIdsIn, redactText, recordErasure, contentFields,
};
