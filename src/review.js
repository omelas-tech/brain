/**
 * Brain Memory — maintenance review (deterministic, read-only)
 *
 * Every platform now ships a "dreaming" pass: an LLM rereads the memory store
 * and rewrites it (Anthropic Managed Agents Dreams, ChatGPT memory, GitHub
 * Copilot, Grok Build). Brain's sleep cycle does the same through the user's
 * own agent. What a server can do *without* an LLM — and what every one of
 * those passes needs first — is find the work: which memories duplicate each
 * other, which ones a newer memory probably ended, which have faded below use,
 * which no longer match their signature, and which were stored as ordinary
 * memories but read as sensitive or blocked under today's categories (consent
 * is never retroactive, so categories added later never touched them).
 *
 * `review` finds that work and proposes it. It changes nothing. Each proposal
 * names the command or tool that would apply it, and applying is the user's
 * call — a supersession heuristic that auto-applied would silently expire
 * correct memories (see src/contradiction.js).
 *
 * It is fast enough to run inline (milliseconds for thousands of memories), so
 * the connector exposes it as an ordinary read-only tool, not as an MCP task.
 */

const { computeDecayedStrength } = require('./scorer');
const { proposeSupersessions } = require('./contradiction');
const { PRUNE_EXEMPT_SALIENCE } = require('./provenance');
const { trustContext, verifyEntry, signatureMode } = require('./signing');
const { classifySensitivity } = require('./sensitivity');
const { readMemoryFile } = require('./memory-file');
const { staleDerivatives } = require('./derived');

const FADED_BELOW = 0.05;
const MIN_SHARED_TAGS = 2;
const MAX_ITEMS = 25;

function projectOf(e) {
  return (e.encoding_context && e.encoding_context.project) || '';
}

/**
 * @param {string} brainDir
 * @param {Object} index - live index
 * @param {Object} [config]
 * @returns {Object} proposals by kind, each capped at MAX_ITEMS with a total
 */
function computeReview(brainDir, index, config = {}) {
  const mems = Object.entries((index && index.memories) || {});
  const live = mems.filter(([, e]) => !e.quarantined);

  // Duplicates: identical body text. Keep the oldest, propose forgetting the rest.
  const byBody = new Map();
  for (const [id, e] of live) {
    if (!e.body_hash) continue;
    const list = byBody.get(e.body_hash) || [];
    list.push({ id, e });
    byBody.set(e.body_hash, list);
  }
  const duplicates = [];
  for (const list of byBody.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => String(a.e.created).localeCompare(String(b.e.created)) || (a.id < b.id ? -1 : 1));
    const [keep, ...rest] = list;
    duplicates.push({
      keep: { id: keep.id, title: keep.e.title },
      duplicates: rest.map((r) => ({ id: r.id, title: r.e.title })),
      apply: rest.map((r) => `brain forget ${r.id}`),
    });
  }

  // Supersession candidates: same project, sharing tags, the newer one
  // plausibly ending the older (filters in src/contradiction.js).
  const byTag = new Map();
  for (const [id, e] of live) {
    for (const t of e.tags || []) {
      const list = byTag.get(t) || [];
      list.push(id);
      byTag.set(t, list);
    }
  }
  const supersessions = [];
  const seen = new Set();
  for (const [id, e] of live) {
    if (e.superseded_by) continue;
    const shared = new Map();
    for (const t of e.tags || []) {
      for (const other of byTag.get(t) || []) {
        if (other !== id) shared.set(other, (shared.get(other) || 0) + 1);
      }
    }
    const created = String(e.created || '');
    const older = [...shared.entries()]
      .filter(([o, n]) => n >= MIN_SHARED_TAGS)
      .map(([o]) => o)
      .filter((o) => {
        const oe = index.memories[o];
        return oe && projectOf(oe) === projectOf(e) && String(oe.created || '') < created;
      });
    if (!older.length) continue;
    for (const p of proposeSupersessions(index, { ...e, created: e.created }, older)) {
      const key = `${p.id}>${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      supersessions.push({
        older: { id: p.id, title: p.title },
        newer: { id, title: e.title },
        shared_tags: p.shared_tags,
        authority: p.authority,
        apply: `brain supersede ${p.id} --by ${id}`,
      });
    }
  }
  supersessions.sort((a, b) => b.shared_tags.length - a.shared_tags.length || (a.older.id < b.older.id ? -1 : 1));

  // Derived memories whose source was replaced: the summary or lesson may still
  // state the old fact (src/derived.js).
  const stale = staleDerivatives(brainDir, index).map((d) => ({
    ...d,
    apply: `If it still states the old fact, store a corrected version with "supersedes": ["${d.id}"]`,
  }));

  // Faded: below ambient use, not protected by salience, pin or stability.
  const faded = [];
  for (const [id, e] of live) {
    if (e.pinned || e.stable) continue;
    if ((e.salience ?? 0) >= PRUNE_EXEMPT_SALIENCE) continue;
    const s = computeDecayedStrength(e.strength, e.decay_rate, e.last_accessed, false);
    if (Number.isFinite(s) && s < FADED_BELOW) {
      faded.push({ id, title: e.title, effective_strength: Math.round(s * 1000) / 1000, apply: `brain forget ${id}` });
    }
  }
  faded.sort((a, b) => a.effective_strength - b.effective_strength);

  // Signatures: only problems worth a human look. Unsigned is adoption work
  // (`brain keys sign-existing`), not an alarm; invalid means an edit.
  let signatures = null;
  if (signatureMode(config) !== 'off') {
    const ctx = trustContext(brainDir);
    const counts = { valid: 0, unsigned: 0, invalid: 0, 'untrusted-signer': 0 };
    const invalid = [];
    for (const [id, e] of mems) {
      const s = verifyEntry(brainDir, id, e, ctx);
      counts[s]++;
      if (s === 'invalid') invalid.push({ id, title: e.title });
    }
    signatures = { counts, invalid: invalid.slice(0, MAX_ITEMS) };
  }

  // Sensitivity: memories stored as standard (often before a category
  // existed) that the write-time backstop would now classify higher. Names
  // the categories, never quotes the text. Blocked first: those should not be
  // kept at all.
  const sensitivity = [];
  for (const [id, e] of mems) {
    if (e.sensitivity && e.sensitivity !== 'standard') continue;
    const file = readMemoryFile(brainDir, id, e.path);
    const r = classifySensitivity({ title: e.title, content: file ? file.body : '' });
    if (r.level === 'standard') continue;
    sensitivity.push({
      id, title: e.title, level: r.level, categories: r.categories,
      apply: r.level === 'blocked' ? `/brain:forget --deep ${id}` : `brain verify requeue ${id} --sensitive`,
    });
  }
  sensitivity.sort((a, b) => (a.level === b.level ? (a.id < b.id ? -1 : 1) : a.level === 'blocked' ? -1 : 1));

  const cap = (list) => ({ total: list.length, items: list.slice(0, MAX_ITEMS) });
  return {
    memory_count: mems.length,
    pending_verification: mems.length - live.length,
    duplicates: cap(duplicates),
    supersession_candidates: cap(supersessions),
    stale_derivatives: cap(stale),
    faded: cap(faded),
    sensitivity_candidates: cap(sensitivity),
    ...(signatures ? { signatures } : {}),
    note: 'Proposals only; nothing was changed. Confirm each with the user before applying.',
  };
}

module.exports = { computeReview, FADED_BELOW, MIN_SHARED_TAGS };
