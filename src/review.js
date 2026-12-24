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
 * It is fast enough to run inline (it reads each memory file once), so
 * the connector exposes it as an ordinary read-only tool, not as an MCP task.
 */

const { computeDecayedStrength } = require('./scorer');
const { PRUNE_EXEMPT_SALIENCE } = require('./provenance');
const { trustContext, verifyEntry, signatureMode } = require('./signing');
const { classifySensitivity } = require('./sensitivity');
const { readMemoryFile } = require('./memory-file');
const { staleDerivatives } = require('./derived');

const FADED_BELOW = 0.05;
// Share of words two memory bodies have in common (intersection over union)
// above which the newer is proposed as replacing the older. Measured on a
// brain of 584 memories with 40 known replacements still open: 31 pairs listed,
// 24 of them known replacements; the rule it replaced (same project, same
// type, two shared tags) listed 441 to find 23.
const OVERLAP_FLOOR = 0.25;
const COMMON_SHARE = 0.3;
const COMMON_MIN_MEMORIES = 20;
const MAX_ITEMS = 25;

function wordOverlap(a, b) {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let both = 0;
  for (const w of small) if (large.has(w)) both++;
  return both / (a.size + b.size - both);
}

/**
 * @param {string} brainDir
 * @param {Object} index - live index
 * @param {Object} [config]
 * @returns {Object} proposals by kind, each capped at MAX_ITEMS with a total
 */
function computeReview(brainDir, index, config = {}) {
  const mems = Object.entries((index && index.memories) || {});
  const pending = mems.filter(([, e]) => e.quarantined).length;
  // Reminders are left out of the proposals: they do not fade, and two that read
  // alike are two dates. Their signatures and topics are still checked below.
  const live = mems.filter(([, e]) => !e.quarantined && e.type !== 'reminder');

  // Each body is read once and shared by the checks below.
  const bodies = new Map();
  const bodyOf = (id, e) => {
    if (!bodies.has(id)) {
      const file = readMemoryFile(brainDir, id, e.path);
      bodies.set(id, file ? file.body : '');
    }
    return bodies.get(id);
  };
  // Words most of the brain uses say nothing about one memory: two long chat
  // summaries by the same two people share a quarter of their words without
  // either replacing the other. In a brain large enough to tell, a word found
  // in more than COMMON_SHARE of the memories is left out of the comparison.
  const rawWords = new Map(live.map(([id, e]) => [id, new Set(bodyOf(id, e).toLowerCase().match(/[a-z0-9]{3,}/g) || [])]));
  const common = new Set();
  if (live.length >= COMMON_MIN_MEMORIES) {
    const seenIn = new Map();
    for (const set of rawWords.values()) for (const w of set) seenIn.set(w, (seenIn.get(w) || 0) + 1);
    for (const [w, n] of seenIn) if (n > COMMON_SHARE * live.length) common.add(w);
  }
  const wordSets = new Map();
  const wordsOf = (id) => {
    if (!wordSets.has(id)) wordSets.set(id, new Set([...(rawWords.get(id) || [])].filter((w) => !common.has(w))));
    return wordSets.get(id);
  };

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

  // Supersession candidates: an older memory whose text a newer one largely
  // restates. Sharing tags only says two memories are about the same thing;
  // on a real brain the tag rule listed 441 pairs to find 23 true ones. What
  // separates a replacement from a neighbour is that the newer memory rewrites
  // the older one, so the two bodies share words. Pairs are found through a
  // shared tag (which keeps this far below all pairs) and kept only above
  // OVERLAP_FLOOR. Type and project are not compared: a goal is often replaced
  // by a decision, and a project is often renamed.
  const byTag = new Map();
  for (const [id, e] of live) {
    for (const t of Array.isArray(e.tags) ? e.tags : []) {
      const list = byTag.get(t) || [];
      list.push(id);
      byTag.set(t, list);
    }
  }
  const supersessions = [];
  for (const [id, e] of live) {
    if (e.superseded_by) continue;
    const created = String(e.created || '');
    const shared = new Map();
    for (const t of Array.isArray(e.tags) ? e.tags : []) {
      for (const other of byTag.get(t) || []) {
        if (other === id) continue;
        const list = shared.get(other) || [];
        list.push(t);
        shared.set(other, list);
      }
    }
    for (const [o, tags] of shared) {
      const oe = index.memories[o];
      // Already resolved, or the author drew their own window (src/contradiction.js).
      if (!oe || oe.superseded_by || oe.valid_until) continue;
      if (!(String(oe.created || '') < created)) continue;
      // An identical body is a duplicate, listed above.
      if (oe.body_hash && oe.body_hash === e.body_hash) continue;
      const overlap = wordOverlap(wordsOf(o), wordsOf(id));
      if (overlap < OVERLAP_FLOOR) continue;
      supersessions.push({
        older: { id: o, title: oe.title },
        newer: { id, title: e.title },
        overlap: Math.round(overlap * 100) / 100,
        shared_tags: tags,
        authority: oe.pinned ? 'pinned' : oe.stable ? 'stable' : oe.type === e.type ? 'same-type' : 'other-type',
        apply: `brain supersede ${o} --by ${id}`,
      });
    }
  }
  supersessions.sort((a, b) => b.overlap - a.overlap || (a.older.id < b.older.id ? -1 : 1));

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
    const r = classifySensitivity({ title: e.title, content: bodyOf(id, e) });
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
    pending_verification: pending,
    duplicates: cap(duplicates),
    supersession_candidates: cap(supersessions),
    stale_derivatives: cap(stale),
    faded: cap(faded),
    sensitivity_candidates: cap(sensitivity),
    ...(signatures ? { signatures } : {}),
    note: 'Proposals only; nothing was changed. Confirm each with the user before applying.',
  };
}

module.exports = { computeReview, FADED_BELOW, OVERLAP_FLOOR };
