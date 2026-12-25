#!/usr/bin/env node

/**
 * brain verify — the quarantine workflow for unverified writes (OWASP ASI06).
 *
 * Low-trust writes (origin tool-output/external, or lint-flagged content) land
 * with a pending-verification flag. This CLI is how they get resolved:
 *
 *   brain verify list                     Pending memories (JSON)
 *   brain verify show <id>                Full frontmatter + body for inspection
 *   brain verify approve <id> [...] [--force]
 *                                         Clear the flag, mark vetted (audited)
 *   brain verify reject <id> [...] [--force]
 *                                         Archive via the forget primitive (audited)
 *   brain verify requeue <id> [...] [--sensitive]
 *                                         Undo an approve: back to pending (audited).
 *                                         --sensitive also marks the memory `sensitive`,
 *                                         for one stored before it was classified
 *                                         (`brain review` proposes these). It only ever
 *                                         raises protection: hidden until approved
 *                                         unless the user opted in to sensitive topics.
 *
 * Approval clears the flag only — origin, write-time clamps, and recall trust
 * weighting stay. --force on approve vets a non-pending id; on reject it
 * archives a non-pending id and overrides the high-salience archival guard. Requeue exists because approve is
 * the one verb here with no way back — reject is recoverable from _archived/,
 * but a memory approved by mistake could otherwise only be archived.
 *
 * Note: _archived/ is excluded from cloud sync, so a reject propagates the
 * index removal to other devices but may leave an orphaned .md file there —
 * harmless (recall reads only the index; reindex rebuilds from the index).
 *
 * Output: JSON. Honors BRAIN_DIR.
 */

const fs = require('fs');
const path = require('path');

const {
  getBrainDir, readIndex, writeIndex, readConfig, readAssociations, writeAssociations, reinforceEdge,
  validateBrainPath,
} = require('../src/index-manager');
const { lockBrain } = require('../src/brain-lock');
const { listPending, approveQuarantine, requeueQuarantine } = require('../src/quarantine');
const { applySupersession, supersessionInstant } = require('../src/temporal');
const { appendAudit, contentFields } = require('../src/audit');
const { setFrontmatterFields } = require('../src/pinning');
const { rebaseline } = require('../src/integrity');
const { staleDerivatives } = require('../src/derived');
const { archiveMemory } = require('./forget');
const { isSensitiveHidden, SENSITIVE_OPT_OUT_REASON } = require('../src/sensitivity');

/**
 * A sensitive memory stored while the user allowed sensitive topics, hidden
 * since they turned that off. It carries no pending flag, yet it waits for the
 * user's consent like one that does: listed, approved and rejected the same way.
 */
function awaitsConsent(entry, config) {
  return Boolean(entry) && !entry.quarantined && entry.sensitivity === 'sensitive' && isSensitiveHidden(entry, config);
}

function fail(message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(1);
}

function loadIndex() {
  let index;
  try {
    index = readIndex();
  } catch (err) {
    fail(`Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.`);
  }
  if (!index) fail('Brain not initialized.');
  if (!index.memories || typeof index.memories !== 'object') index.memories = {}; // an index with no memories yet
  return index;
}

function pendingItem(id, entry) {
  return {
    id,
    title: entry.title,
    path: entry.path,
    type: entry.type,
    origin: entry.origin,
    reasons: entry.quarantine_reasons || [],
    flagged: entry.quarantine_flagged,
    tags: entry.tags || [],
  };
}

function main(argv) {
  const args = argv || process.argv.slice(2);
  const sub = args[0];
  const force = args.includes('--force');
  const ids = args.slice(1).filter((a) => a && !a.startsWith('--'));

  const brainDir = getBrainDir();

  if (sub === 'list' || sub === undefined) {
    const index = loadIndex();
    const config = readConfig();
    const pending = listPending(index).map(({ id, entry }) => pendingItem(id, entry));
    for (const [id, entry] of Object.entries(index.memories || {})) {
      if (awaitsConsent(entry, config)) pending.push({ ...pendingItem(id, entry), reasons: [SENSITIVE_OPT_OUT_REASON] });
    }
    console.log(JSON.stringify({ pending, total: pending.length }, null, 2));
    return;
  }

  if (sub === 'show') {
    if (ids.length !== 1) fail('Usage: brain verify show <id>');
    const index = loadIndex();
    const entry = index.memories[ids[0]];
    if (!entry) fail(`Memory not found: ${ids[0]}`);
    let content = null;
    try {
      // The path comes from index.json, which syncs: only a file inside the brain is shown.
      const file = path.join(brainDir, entry.path);
      validateBrainPath(file, brainDir);
      content = fs.readFileSync(file, 'utf-8');
    } catch (_) { /* index is source of truth */ }
    console.log(JSON.stringify({ ...pendingItem(ids[0], entry), quarantined: !!entry.quarantined, content }, null, 2));
    return;
  }

  if (['approve', 'reject', 'requeue'].includes(sub)) lockBrain(brainDir); // released on exit

  if (sub === 'approve') {
    if (ids.length === 0) fail('Usage: brain verify approve <id> [<id>...] [--force]');
    const index = loadIndex();
    const config = readConfig();
    const now = new Date().toISOString();
    const approved = [];
    const supersededOnApproval = [];
    const errors = [];
    for (const id of ids) {
      const entry = index.memories[id];
      if (!entry) { errors.push({ id, error: 'not found' }); continue; }
      const consent = awaitsConsent(entry, config);
      if (!entry.quarantined && !consent && !force) {
        errors.push({ id, error: 'not pending verification (--force to vet anyway)' });
        continue;
      }
      if (entry.quarantined) {
        const r = approveQuarantine(brainDir, index, id, now);
        if (r.error) { errors.push({ id, error: r.error }); continue; }
      } else if (consent) {
        // Consent for this one memory: kept in the file too, as an approval is.
        entry.vetted = true;
        entry.vetted_at = now;
        setFrontmatterFields(brainDir, entry.path, { vetted: true, vetted_at: now });
      } else {
        entry.vetted = true;
        entry.vetted_at = now;
      }

      // Deferred supersession: memorize withholds the `superseded_by` stamp
      // when a write lands quarantined, so an unverified memory can never
      // demote a trusted one behind the user's back. Approval is the moment
      // that intent takes effect. Re-applying an already-stamped supersession
      // is a no-op, so the --force path is safe too.
      let superseded = [];
      if (entry.supersedes && entry.supersedes.length) {
        superseded = applySupersession(brainDir, index, id, entry.supersedes, {
          validUntil: supersessionInstant(entry),
        });
        if (superseded.length) {
          const assoc = readAssociations() || { version: 1, edges: {} };
          for (const t of superseded) reinforceEdge(assoc, id, t.id, 'manual', 0.20);
          writeAssociations(assoc);
        }
      }

      try {
        appendAudit(brainDir, {
          ts: now, event: 'verify_approve', id, ...contentFields({ title: entry.title, sensitivity: entry.sensitivity }), origin: entry.origin, forced: force,
          ...(superseded.length ? { superseded: superseded.map((t) => t.id) } : {}),
        });
      } catch (_) { /* approval already applied */ }
      approved.push(id);
      if (superseded.length) {
        const stale = staleDerivatives(brainDir, index, { replacedBy: id });
        supersededOnApproval.push({ id, superseded, ...(stale.length ? { stale_derivatives: stale } : {}) });
      }
    }
    if (approved.length > 0) writeIndex(index);
    const output = {
      approved,
      // Replacements the approval released — surfaced so the user sees that
      // approving also demoted something they already trusted.
      ...(supersededOnApproval.length ? { superseded: supersededOnApproval } : {}),
      ...(errors.length ? { errors } : {}),
    };
    if (errors.length && approved.length === 0) {
      console.error(JSON.stringify(output));
      process.exit(1);
    }
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  if (sub === 'reject') {
    if (ids.length === 0) fail('Usage: brain verify reject <id> [<id>...] [--force]');
    const now = new Date().toISOString();
    const rejected = [];
    const errors = [];
    const index = loadIndex();
    const config = readConfig();
    for (const id of ids) {
      // Reject answers a review. A memory that is not waiting for one is left
      // alone: archiving it is `brain forget`. (An id no longer in the index
      // goes on, so a repeated reject still reports the archived memory.)
      const entry = index.memories[id];
      if (entry && !entry.quarantined && !awaitsConsent(entry, config) && !force) {
        errors.push({ id, error: 'not pending verification (brain forget archives it; --force to reject anyway)' });
        continue;
      }
      const result = archiveMemory(brainDir, id, { force, reason: 'verify_reject' });
      if (result.error) { errors.push({ id, error: result.error, ...(result.protected ? { protected: true } : {}) }); continue; }
      try {
        appendAudit(brainDir, { ts: now, event: 'verify_reject', id, ...contentFields({ title: result.title, sensitivity: result.sensitivity }), forced: force });
      } catch (_) { /* archival already applied */ }
      rejected.push(id);
    }
    const output = { rejected, ...(errors.length ? { errors } : {}) };
    if (errors.length && rejected.length === 0) {
      console.error(JSON.stringify(output));
      process.exit(1);
    }
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  if (sub === 'requeue') {
    if (ids.length === 0) fail('Usage: brain verify requeue <id> [<id>...] [--sensitive]');
    const markSensitive = args.includes('--sensitive');
    const index = loadIndex();
    const now = new Date().toISOString();
    const requeued = [];
    const supersessionKept = [];
    const errors = [];
    // readConfig tolerates a missing/corrupt config.json by falling back to defaults.
    const config = readConfig();
    for (const id of ids) {
      const entry = index.memories[id];
      // --sensitive: classify first, so the requeue below records the
      // opt-out reason and the audit record names the memory by id only.
      // `blocked` is never lowered; it belongs to /brain:forget --deep.
      let marked = false;
      if (markSensitive && entry && entry.pinned && !entry.quarantined) {
        // Checked before marking, so a refusal leaves the file and index alike.
        errors.push({ id, error: `Memory is pinned — unpin it first (a pending memory can never be pinned): ${id}` });
        continue;
      }
      if (markSensitive && entry && entry.sensitivity !== 'sensitive' && entry.sensitivity !== 'blocked') {
        entry.sensitivity = 'sensitive';
        setFrontmatterFields(brainDir, entry.path, { sensitivity: 'sensitive' });
        marked = true;
      }
      let r;
      if (marked && entry.quarantined) r = {}; // already pending: the mark alone hides it
      else r = requeueQuarantine(brainDir, index, id, now, config);
      if (r.error) { errors.push({ id, error: r.error }); continue; }
      if (marked) rebaseline(brainDir, index, [id]); // a deliberate edit, not drift
      try {
        appendAudit(brainDir, {
          ts: now, event: 'verify_requeue', id, ...contentFields({ title: entry.title, sensitivity: entry.sensitivity }), origin: entry.origin,
          ...(marked ? { marked_sensitive: true } : {}),
        });
      } catch (_) { /* requeue already applied */ }
      requeued.push(id);
      if (entry.supersedes && entry.supersedes.length) supersessionKept.push({ id, supersedes: entry.supersedes });
    }
    if (requeued.length > 0) writeIndex(index);
    const output = {
      requeued,
      // Approval released these replacements and requeue does not take them
      // back — surfaced so the user knows the older memories stay demoted.
      ...(supersessionKept.length ? { supersession_kept: supersessionKept } : {}),
      ...(errors.length ? { errors } : {}),
    };
    if (errors.length && requeued.length === 0) {
      console.error(JSON.stringify(output));
      process.exit(1);
    }
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  fail(`Unknown subcommand "${sub}". Usage: brain verify <list|show|approve|reject|requeue>`);
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = { main };
