#!/usr/bin/env node

/**
 * brain forget <id> — archive a memory (recoverable). Deterministic helper used
 * by the connector's `brain_forget` tool and by `brain verify reject`. Honors
 * BRAIN_DIR.
 *
 * Archive (default): move the memory file into `_archived/`, record it in
 * `_archived/index.json`, and remove it from the live index, associations,
 * review queue, and search index — so it stops surfacing in recall but stays
 * recoverable. Deep / forensic erasure remains the agent-driven `/brain:forget
 * --deep` path; this primitive only archives.
 *
 * Every archival is recorded in audit.log (event: 'forget') — removal changes
 * what the brain believes just as much as a write does.
 *
 * Usage:
 *   BRAIN_DIR=/path/to/.brain node bin/forget.js mem_20260101_abc123 [<id>...] [--force]
 *
 * Output: one JSON line per id. An unknown flag (`--deep` included) changes
 * nothing and exits 1.
 */

const fs = require('fs');
const path = require('path');
const { retryBusy } = require('../src/fs-retry');

const {
  getBrainDir,
  readIndex, writeIndex, removeMemory,
  readAssociations, writeAssociations, removeEdgesForMemory,
  readReviewQueue, writeReviewQueue, removeFromReviewQueue,
  readArchiveIndex, writeArchiveIndex,
  readPinned, writePinned,
  validateBrainPath,
} = require('../src/index-manager');
// Search-index helpers take (brainDir) — the same signature memorize/recall use.
// (index-manager exports same-named helpers with a (projectRoot) signature that
// re-appends `.brain`, which would silently no-op the search-index update here.)
const { removeDocument, readSearchIndex, writeSearchIndex } = require('../src/tfidf');
const { appendAudit, contentFields } = require('../src/audit');
const { clearSupersessionsBy } = require('../src/temporal');
const { withBrainLock } = require('../src/brain-lock');

// CoALA salience protection: high-salience memories are "never auto-pruned"
// (the documented guarantee). Enforced deterministically here — the only
// archival primitive — instead of relying on the agent to honor it.
const SALIENCE_FLOOR = 0.7;

/**
 * Archive one memory. The shared primitive behind `brain forget` and
 * `brain verify reject`.
 *
 * @param {string} brainDir - Path to ~/.brain/
 * @param {string} id - Memory ID
 * @param {Object} [opts] - { force = false, reason = 'forget' }
 * @returns {Object} { archived, id, title, memory_count } or { error, protected? }
 */
function archiveMemory(brainDir, id, opts = {}) {
  return withBrainLock(brainDir, () => archiveMemoryUnlocked(brainDir, id, opts));
}

function archiveMemoryUnlocked(brainDir, id, opts) {
  const { force = false, reason = 'forget' } = opts;

  // Every file the archival needs is read before the first write, so a
  // damaged one stops the command with nothing changed.
  const files = {};
  for (const [name, read] of [
    ['index.json', () => readIndex()],
    ['_archived/index.json', () => readArchiveIndex()],
    ['associations.json', () => readAssociations()],
    ['review-queue.json', () => readReviewQueue()],
    ['search-index.json', () => readSearchIndex(brainDir)],
  ]) {
    try {
      files[name] = read();
    } catch (err) {
      return { error: `Corrupt ${name} in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup. Nothing was changed.` };
    }
  }
  const index = files['index.json'];
  if (!index) return { error: 'Brain not initialized.' };
  if (!index.memories || typeof index.memories !== 'object') index.memories = {};
  const entry = Object.hasOwn(index.memories, id) ? index.memories[id] : undefined;
  if (!entry) {
    // Archiving is repeatable: a second call for a memory already in the
    // archive (a retried or replayed tool call) reports the state it asked for.
    const archivedEntry = ((files['_archived/index.json'] || {}).memories || {})[id];
    if (archivedEntry) {
      return {
        archived: true,
        already_archived: true,
        id,
        title: archivedEntry.title,
        memory_count: index.memory_count,
      };
    }
    return { error: `Memory not found: ${id}` };
  }

  if (!force && typeof entry.salience === 'number' && entry.salience >= SALIENCE_FLOOR) {
    return {
      error: `Refusing to archive high-salience memory ${id} (salience ${entry.salience} >= ${SALIENCE_FLOOR}). Pass --force to override.`,
      protected: true,
    };
  }

  const now = new Date().toISOString();

  // 1. Move the memory file into _archived/ (recoverable). The path comes
  // from index.json (which syncs), so validate both ends — a tampered entry
  // must not turn archival into an arbitrary file move. On violation the file
  // move is skipped; index removal below still proceeds.
  let archivedPath = null;
  if (entry.path) {
    const src = path.join(brainDir, entry.path);
    let rel = path.join('_archived', entry.path);
    let dest = path.join(brainDir, rel);
    try {
      validateBrainPath(src, brainDir);
      validateBrainPath(dest, brainDir);
      if (fs.existsSync(src)) {
        // A memory archived earlier from the same path is still there: keep
        // it, and give this one a name of its own.
        if (fs.existsSync(dest)) {
          const ext = path.extname(rel);
          rel = `${rel.slice(0, rel.length - ext.length)}-${String(id).split('_').pop()}${ext}`;
          dest = path.join(brainDir, rel);
          validateBrainPath(dest, brainDir);
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        retryBusy(() => fs.renameSync(src, dest));
        archivedPath = rel;
      }
    } catch (_) { /* path violation — leave the file untouched */ }
  }

  // 2. Record in the archive index.
  const arch = files['_archived/index.json'] || { version: 1, archived_count: 0, memories: {} };
  if (!arch.memories || typeof arch.memories !== 'object') arch.memories = {};
  arch.memories[id] = {
    path: entry.path, archived_path: archivedPath, title: entry.title, type: entry.type,
    cognitive_type: entry.cognitive_type, strength: entry.strength, salience: entry.salience,
    confidence: entry.confidence, tags: entry.tags || [], archived_date: now, archived_reason: reason,
  };
  arch.archived_count = Object.keys(arch.memories).length;
  writeArchiveIndex(arch);

  // 3. Withdraw any supersession this memory imposed, then remove it from the
  // live index. Order matters: the sweep reads `superseded_by` back-pointers
  // out of the index, and without it every memory this one replaced would stay
  // demoted 4x at recall forever, behind a pointer to an id that no longer
  // exists — so rejecting a poisoned write would leave its damage in place.
  const released = clearSupersessionsBy(brainDir, index, id);
  removeMemory(index, id);
  writeIndex(index);

  // A pin on it goes too: pinned.json lists the current pins.
  const pinned = readPinned();
  if (pinned.pins.some((p) => p && p.id === id)) {
    pinned.pins = pinned.pins.filter((p) => !p || p.id !== id);
    writePinned(pinned);
  }

  // 4. Remove association edges.
  const assoc = files['associations.json'] || { version: 1, edges: {} };
  removeEdgesForMemory(assoc, id);
  writeAssociations(assoc);

  // 5. Remove from the review queue.
  const queue = files['review-queue.json'];
  if (queue) {
    removeFromReviewQueue(queue, id);
    writeReviewQueue(queue);
  }

  // 6. Remove from the search index (so it stops being recalled).
  const searchIndex = files['search-index.json'];
  if (searchIndex) {
    removeDocument(searchIndex, id);
    writeSearchIndex(brainDir, searchIndex);
  }

  // 7. Audit trail. Best-effort: the archival already happened; losing the
  // trail is worse surfaced than thrown.
  let auditError = null;
  try {
    appendAudit(brainDir, {
      ts: now, event: 'forget', id, ...contentFields(entry),
      origin: entry.origin, salience: entry.salience, reason, forced: force,
      ...(released.length ? { released } : {}),
    });
  } catch (err) {
    auditError = err.message;
  }

  return {
    archived: true, id, title: entry.title, memory_count: index.memory_count,
    sensitivity: entry.sensitivity || 'standard',
    // Memories this one had superseded, now restored to full recall weight.
    ...(released.length ? { released } : {}),
    ...(auditError ? { audit_error: auditError } : {}),
  };
}

function main(argv) {
  const args = argv || process.argv.slice(2);
  const ids = [...new Set(args.filter((a) => a && !a.startsWith('--')))];
  const force = args.includes('--force');
  const fail = (error) => {
    console.error(JSON.stringify({ error }));
    process.exit(1);
  };
  // A flag this command does not know changes nothing: `--deep` most of all,
  // which would otherwise be answered with "archived" while the content stays.
  const unknown = args.find((a) => a && a.startsWith('--') && a !== '--force');
  if (unknown === '--deep') {
    fail('brain forget only archives (recoverable). Erasing a memory for good is done through /brain:forget --deep. Nothing was changed.');
  }
  if (unknown) fail(`Unknown option ${unknown}. Usage: brain forget <id> [<id>...] [--force]`);
  if (!ids.length) fail('Usage: brain forget <id> [<id>...] [--force]');

  const brainDir = getBrainDir();
  let failed = false;
  for (const id of ids) {
    const result = archiveMemory(brainDir, id, { force });
    if (result.error) {
      failed = true;
      console.error(JSON.stringify(ids.length > 1 ? { id, ...result } : result));
    } else {
      console.log(JSON.stringify(result));
    }
  }
  if (failed) process.exit(1);
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { main, archiveMemory, SALIENCE_FLOOR };
