#!/usr/bin/env node

/**
 * brain session-start — budget-aware working-memory payload (CoALA Phase 0).
 *
 * One deterministic call returning everything the agent should internalize at
 * session start, bounded by the working-memory token budget in config.json so
 * Brain can never bloat the host's context window.
 *
 * Usage:
 *   brain session-start [--project P] [--topics a,b] [--task T] [--top N] [--budget TOKENS] [--model ID]
 *
 * --budget lowers the working-memory cap for this call only (never raises it):
 * hosts with a smaller injection window than config.json assumes — Codex caps
 * hook context at ~2,500 tokens — pass the room they actually have.
 *
 * --model names the model that will read the payload. When config.json has a
 * `model_budgets` entry matching it (longest prefix wins), that entry tightens
 * the cap the same way --budget does. The right amount of injected memory
 * depends on the reader: a weaker model did better with ~29 selected
 * guidelines than with all 199 (arXiv 2611.26361). Brain ships no defaults
 * for this table — measure, then set it.
 *
 * Output (JSON):
 *   {
 *     memory_count, pinned[], skills_index[], context_recall[],
 *     due_for_review, low_confidence_alerts[], budget{},
 *     reminders? {due: [{id, line, note?}], more},
 *     sleep_due? {due, days_since_last, memorized_since},
 *     unsaved_notables? {count, items[]},
 *     sync_attention? {kind, message}
 *   }
 *
 * pinned[] (Phase 1) and skills_index[] (Phase 2) are present but empty here;
 * the budget framework already accounts for them so later phases just fill in.
 */

const fs = require('fs');
const path = require('path');

const {
  readSearchIndex,
  writeSearchIndex,
  search,
  bm25Search,
  rebuildIndex,
  isSearchIndexStale,
} = require('../src/tfidf');

const {
  readIndex,
  readAssociations,
  readReviewQueue,
  reviewQueueField,
  readConfig,
  readContexts,
  getBrainDir,
} = require('../src/index-manager');

const { readMemoryFile } = require('../src/memory-file');
const { rankMemories } = require('../src/scorer');
const { advertisedSummaries } = require('../src/skills');
const { receiptFor } = require('../src/receipt');
const { temporalState } = require('../src/temporal');
const { DEFAULT_ORIGIN, isLowTrust, capLowTrust } = require('../src/provenance');
const { envSession, recordSurfaced, usageSummary } = require('../src/surfaced');
const { isSensitiveHidden } = require('../src/sensitivity');
const { quarantineMode: resolveQuarantineMode } = require('../src/quarantine');
const { authorizationPinnable } = require('../src/pinning');
const { isReminder, isScripted, sessionReminders, repositoryName } = require('../src/reminders');
const { screenRanked, signatureMode, verifyEntry, trustContext } = require('../src/signing');

function parseArgs(argv) {
  const args = { project: null, topics: null, task: null, top: 5, budget: null, model: null };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--project': args.project = argv[++i]; break;
      case '--topics': args.topics = argv[++i]; break;
      case '--task': args.task = argv[++i]; break;
      case '--top': args.top = parseInt(argv[++i], 10) || 5; break;
      case '--budget': args.budget = parseInt(argv[++i], 10) || null; break;
      case '--model': args.model = argv[++i] || null; break;
      default: break;
    }
  }
  return args;
}

/** chars/4 token estimate; falls back to the title line for pre-Phase-0 entries. */
function estimateTokens(entry) {
  if (typeof entry.token_estimate === 'number') return entry.token_estimate;
  return Math.ceil(((entry.title || '').length + 8) / 4);
}

/** chars/4 token estimate for a minted receipt line (counted against budgets). */
function receiptTokens(receipt) {
  return receipt ? Math.ceil(receipt.length / 4) : 0;
}

// A pinned body shorter than this is not worth showing cut.
const PIN_CUT_MIN_CHARS = 80;

/**
 * Fit a pinned body into `room` tokens (chars/4, title included). Returns the
 * body whole when it fits, cut with a note naming the file when it does not,
 * and null when not even a short piece fits.
 */
function fitPin(body, entry, room) {
  const titleTokens = Math.ceil(((entry.title || '').length + 8) / 4);
  const whole = titleTokens + Math.ceil(body.length / 4);
  if (whole <= room) return { content: body, truncated: false, tokens: whole };
  const note = `\n… [cut to fit the session budget; the full text is in ${entry.path}]`;
  const chars = (room - titleTokens) * 4 - note.length;
  if (chars < PIN_CUT_MIN_CHARS) return null;
  const content = body.slice(0, chars) + note;
  return { content, truncated: true, tokens: titleTokens + Math.ceil(content.length / 4) };
}

/**
 * Tier B §10.4 — reorder an importance-sorted list so the top items land at the
 * edges (start + end), where models attend best, leaving the middle for lower
 * ranks. Deterministic. e.g. [1,2,3,4,5] → [1,3,5,4,2].
 */
function edgeOrder(arr) {
  const front = [];
  const back = [];
  arr.forEach((item, i) => { if (i % 2 === 0) front.push(item); else back.unshift(item); });
  return front.concat(back);
}

function buildContextQuery(args) {
  const parts = [];
  if (args.project) parts.push(args.project);
  if (args.topics) parts.push(args.topics);
  if (args.task) parts.push(args.task);
  return parts.length > 0 ? parts.join(' ') : '*';
}

/**
 * Compute the session-start payload for the brain at `projectRoot` (undefined =
 * the real ~/.brain). Pure: performs no console output and never calls exit, so
 * it is directly unit-testable.
 *
 * @param {string} [projectRoot] - Filesystem root whose .brain/ to read
 * @param {Object} [args] - { project, topics, task, top, budget, headless, source, folder, repository }; the last four only matter
 *   for reminders: `folder` stands in for a project that was not named, `repository` is the root of the repository the session runs in
 * @returns {Object} The session-start payload
 */
// --- Maintenance signals -------------------------------------------------
//
// Sleep (consolidation, supersession sweep, pruning) is agent-driven, so it
// only runs when someone asks. In practice that meant three runs in eight
// months while ~50 memories a month arrived. These two signals let the agent
// offer it at the right moment instead of never.
const SLEEP_DUE_DAYS = 7;
const SLEEP_DUE_MIN_WRITES = 10;
const SLEEP_DUE_ANY_AGE_WRITES = 40;
const NOTABLE_WINDOW_DAYS = 14;
const NOTABLE_MAX_ITEMS = 3;
const NOTABLE_MAX_CHARS = 160;

/** Best-known instant of the last sleep cycle, or null. */
function lastSleepAt(brainDir, index) {
  const candidates = [];
  if (index && index.last_sleep) candidates.push(Date.parse(index.last_sleep));
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(brainDir, 'sleep-log.json'), 'utf-8'));
    if (raw && raw.last_sleep) candidates.push(Date.parse(raw.last_sleep));
  } catch (_) { /* absent */ }
  // Agents that ran sleep before it was tracked left timestamped backups.
  try {
    for (const name of fs.readdirSync(path.join(brainDir, '_sleep_backups'))) {
      const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/.exec(name);
      if (m) candidates.push(Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`));
    }
  } catch (_) { /* absent */ }
  const valid = candidates.filter((t) => Number.isFinite(t));
  return valid.length ? Math.max(...valid) : null;
}

/** Whether a sleep cycle is overdue, with the numbers behind it. */
function sleepDue(brainDir, index, nowMs) {
  const last = lastSleepAt(brainDir, index);
  const since = last ?? 0;
  let writes = 0;
  for (const e of Object.values(index.memories || {})) {
    if (!isReminder(e) && Date.parse(e.created) > since) writes++;
  }
  const days = last == null ? null : Math.floor((nowMs - last) / 86400000);
  const due = (days == null ? writes >= SLEEP_DUE_MIN_WRITES : days >= SLEEP_DUE_DAYS && writes >= SLEEP_DUE_MIN_WRITES)
    || writes >= SLEEP_DUE_ANY_AGE_WRITES;
  return { due, days_since_last: days, memorized_since: writes };
}

/**
 * Notable items recent sessions flagged but never memorized.
 *
 * contexts.json keeps a bounded window of sessions, and `notable_unsaved` was
 * write-only: nothing ever read it back, so whatever a session judged worth
 * keeping silently rotated out. Surfacing the newest few lets the next
 * session offer to store them. A session counts as handled once a memory for
 * the same project was written after it ended.
 */
function unsavedNotables(projectRoot, index, project, nowMs) {
  let sessions = [];
  try {
    const ctx = readContexts(projectRoot);
    sessions = Array.isArray(ctx) ? ctx : (ctx && Array.isArray(ctx.sessions) ? ctx.sessions : []);
  } catch (_) { return null; }
  let lastWrite = 0;
  for (const e of Object.values(index.memories || {})) {
    const p = (e.encoding_context || {}).project;
    if ((project && p !== project) || isReminder(e)) continue; // asking for a reminder saves nothing of a session
    const t = Date.parse(e.created);
    if (t > lastWrite) lastWrite = t;
  }
  const items = [];
  let total = 0;
  for (let i = sessions.length - 1; i >= 0; i--) {
    const s = sessions[i] || {};
    if (project && s.project !== project) continue;
    const ended = Date.parse(s.ended);
    if (!Number.isFinite(ended) || nowMs - ended > NOTABLE_WINDOW_DAYS * 86400000) continue;
    if (ended <= lastWrite) continue;
    for (const n of Array.isArray(s.notable_unsaved) ? s.notable_unsaved : []) {
      if (typeof n !== 'string' || !n.trim()) continue;
      total++;
      if (items.length < NOTABLE_MAX_ITEMS) {
        items.push(n.length > NOTABLE_MAX_CHARS ? `${n.slice(0, NOTABLE_MAX_CHARS - 1)}…` : n);
      }
    }
  }
  return total ? { count: total, items } : null;
}

/**
 * Budget configured for the model that will read the payload, or null.
 * `model_budgets` maps an id prefix to a token cap; the longest matching
 * prefix wins, so `{"claude": 3000, "claude-haiku": 1200}` gives Haiku 1,200.
 */
function modelBudget(config, model) {
  const table = config && config.model_budgets;
  if (!model || !table || typeof table !== 'object') return null;
  let best = null;
  for (const [prefix, tokens] of Object.entries(table)) {
    if (!String(model).toLowerCase().startsWith(prefix.toLowerCase())) continue;
    if (!(Number.isFinite(tokens) && tokens > 0)) continue;
    if (!best || prefix.length > best.prefix.length) best = { prefix, tokens };
  }
  return best ? best.tokens : null;
}

// Ambient recall floor. Session start surfaces memories nobody asked for, so
// it only offers ones that are still alive: effective (decayed) strength at or
// above this value. An explicit `brain recall` query is unaffected — a cue can
// still reach a faded memory. Pinned and stable memories are decay-exempt, so
// they always pass. Override with `ambient_min_strength` in config.json.
const AMBIENT_MIN_STRENGTH = 0.05;

// Below this many eligible memories, session start offers all of them (if
// they fit the recall budget) instead of a ranked top-N: on small stores a
// ranker only adds ways to miss (ConvoMem, arXiv 2511.10523; Brain's own
// scenarios B and C, where any memory arm tied). Override with
// `small_store_inject_all` in config.json; 0 turns it off.
const SMALL_STORE_INJECT_ALL = 12;

function computeSessionStart(projectRoot, args = {}) {
  const top = args.top || 5;
  const brainDir = getBrainDir(projectRoot);
  const config = readConfig(projectRoot);
  // A caller-supplied budget (explicit, or looked up for the reading model)
  // can only tighten the configured cap.
  const callerBudgets = [args.budget, modelBudget(config, args.model)].filter((b) => b > 0);
  const cap = callerBudgets.length
    ? Math.min(config.working_memory_budget_tokens, ...callerBudgets)
    : config.working_memory_budget_tokens;

  const empty = {
    memory_count: 0,
    pinned: [],          // Phase 1: always-present semantic tier
    skills_index: [],    // Phase 2: procedural skill summaries
    context_recall: [],
    due_for_review: 0,
    pending_verification: 0,
    pending_verification_items: [],
    low_confidence_alerts: [],
    budget: { cap, recall_cap: config.recall_budget_tokens, used: 0, included: 0, excluded: 0 },
  };

  if (!fs.existsSync(path.join(brainDir, 'index.json'))) return empty;

  const index = readIndex(projectRoot);
  if (!index || !index.memories) return empty;

  // Note: we proceed even with zero memories — pins and skills are independent
  // of episodic memory and should still be surfaced.
  const memoryCount = Object.keys(index.memories).length;

  // --- Context recall (deterministic, reuses the recall engine) ---
  // Rebuild when ABSENT *or* STALE — session-start is the first thing a session
  // runs (e.g. right after a `sync pull`), so it is the most likely path to hit
  // a search index that has drifted out of sync with index.json. A present-but-
  // stale index silently zeroes every relevance score (matches recall.js).
  let searchIndex = null;
  try { searchIndex = readSearchIndex(brainDir); } catch (_) { searchIndex = null; }
  if (isSearchIndexStale(searchIndex, index)) {
    searchIndex = rebuildIndex(brainDir, index);
    writeSearchIndex(brainDir, searchIndex);
  }

  const tfidfScores = bm25Search(searchIndex, buildContextQuery(args));
  // Enforce-mode quarantine: pending-verification memories are excluded from
  // the ranked pool entirely (flag mode includes them, marked). The pending
  // COUNT below always scans the full index, so the agent still learns that
  // items are waiting even when they are hidden.
  const quarantineMode = resolveQuarantineMode(config);
  const memories = Object.entries(index.memories)
    .filter(([, entry]) => quarantineMode !== 'enforce' || !entry.quarantined)
    // Consent: sensitive-topic memories stay out of working memory until the
    // user opts in or approves them one by one.
    .filter(([, entry]) => !isSensitiveHidden(entry, config))
    .filter(([, entry]) => !isReminder(entry)) // shown on their own, when due
    .map(([id, entry]) => ({ ...entry, id }));

  let associations = null;
  try { associations = readAssociations(projectRoot); } catch (_) { associations = null; }

  const recallContext = {};
  if (args.project) recallContext.project = args.project;
  if (args.task) recallContext.task_type = args.task;
  if (args.topics) recallContext.topics = String(args.topics).split(',');

  const ranked = rankMemories(
    memories,
    (mem) => tfidfScores[mem.id] || 0,
    {
      associations: associations || undefined,
      recallContext: Object.keys(recallContext).length > 0 ? recallContext : undefined,
    }
  );

  // --- Reminders that are due: first, since somebody asked for them on time ---
  let dueNow = null;
  try {
    dueNow = sessionReminders(brainDir, { index, config, project: args.project || args.folder || null, repository: args.repository || null, headless: args.headless, source: args.source, cap });
  } catch (_) { /* a damaged one must not cost the session its memory */ }
  const reminderTokens = dueNow ? dueNow.tokens : 0;

  // --- Pinned tier (CoALA Phase 1): always present, scope-filtered, budget-capped ---
  // The index entry is the source of truth (pinned.json is a maintained cache);
  // scanning the index here avoids manifest/index drift.
  let sigCtxCache = null;
  const sigCtx = () => (sigCtxCache = sigCtxCache || trustContext(brainDir));
  const pinnedCandidates = [];
  const nowMs = Date.now();
  let expiredPins = 0;
  for (const [id, entry] of Object.entries(index.memories)) {
    if (!entry.pinned || isReminder(entry)) continue; // a finished one is no constraint
    // Defensive: pinning a quarantined memory is refused, but state synced
    // from another device could carry both flags — never load it every session.
    if (entry.quarantined && quarantineMode !== 'off') continue;
    if (isSensitiveHidden(entry, config)) continue;
    // Same for an unbacked authorization claim: pinMemory refuses it, but a
    // synced index could still carry the pin.
    if (!authorizationPinnable(entry)) continue;
    if (signatureMode(config) === 'enforce' && verifyEntry(brainDir, id, entry, sigCtx()) !== 'valid') continue;
    // Bitemporal: the pinned tier is presented to the agent as always-apply
    // active constraints, and a fact whose validity window has closed is not a
    // constraint any more. Drop it here rather than asserting it every session
    // — it stays reachable through ordinary recall, demoted and ⌛-marked, and
    // the count below tells the user to update or unpin it.
    if (temporalState(entry, nowMs) === 'expired') { expiredPins++; continue; }
    const scope = entry.pin_scope || 'global';
    if (scope !== 'global') {
      const scopedProject = scope.startsWith('project:') ? scope.slice('project:'.length) : null;
      if (!args.project || scopedProject !== args.project) continue; // out-of-project pin
    }
    pinnedCandidates.push({ id, entry, scope, priority: entry.pin_priority || 0 });
  }
  pinnedCandidates.sort((a, b) =>
    (b.priority - a.priority) ||
    ((b.entry.strength || 0) - (a.entry.strength || 0)) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  const pinned = [];
  let pinnedTokens = 0;
  let pinnedExcluded = 0;
  const pinCap = Math.min(config.pin_budget_tokens, cap - reminderTokens);
  for (const c of pinnedCandidates) {
    const receipt = receiptFor(c.entry);
    let est = estimateTokens(c.entry) + receiptTokens(receipt);
    const over = pinnedTokens + est > pinCap;
    if (over && pinned.length > 0) { pinnedExcluded++; continue; }
    const file = readMemoryFile(brainDir, c.id, c.entry.path);
    if (signatureMode(config) === 'enforce' &&
        (!file || verifyEntry(brainDir, c.id, c.entry, { ...sigCtx(), raw: file.raw }) !== 'valid')) continue;
    let content = file?.body || '';
    let truncated = false;
    if (over) {
      // The first pin is larger than the whole pin budget: it is cut to what
      // fits, and left out when not even a short piece does.
      const fitted = fitPin(content, c.entry, pinCap - pinnedTokens - receiptTokens(receipt));
      if (!fitted) { pinnedExcluded++; continue; }
      ({ content, truncated } = fitted);
      est = fitted.tokens + receiptTokens(receipt);
    }
    pinned.push({
      id: c.id,
      title: c.entry.title,
      content,
      ...(truncated ? { truncated: true } : {}),
      scope: c.scope,
      priority: c.priority,
      tokens: est,
      receipt,
    });
    pinnedTokens += est;
  }

  // --- Skills index (CoALA Phase 2): advertise name + description only (L0) ---
  const skills_index = [];
  let skillsTokens = 0;
  let skillsExcluded = 0;
  const skillsCap = Math.min(config.skills_index_budget_tokens, Math.max(0, cap - reminderTokens - pinnedTokens));
  for (const s of advertisedSummaries(projectRoot)) {
    const est = Math.ceil(((s.name || '').length + (s.description || '').length + 8) / 4);
    if (skillsTokens + est > skillsCap && skills_index.length > 0) { skillsExcluded++; continue; }
    skills_index.push({ name: s.name, description: s.description });
    skillsTokens += est;
  }

  // --- Budget-bound the recall set with whatever the pin/skills tiers leave ---
  const recallCap = Math.max(0, Math.min(config.recall_budget_tokens, cap - reminderTokens - pinnedTokens - skillsTokens));
  const pinnedIds = new Set(pinned.map((p) => p.id));

  const context_recall = [];
  let used = 0;
  let excluded = 0;
  // Pinned memories are already in front of the agent; take them out BEFORE
  // the top-N cut, or each one silently costs a recall slot.
  const ambientFloor = Number.isFinite(config.ambient_min_strength)
    ? config.ambient_min_strength
    : AMBIENT_MIN_STRENGTH;
  const unpinned = ranked.filter((m) => !pinnedIds.has(m.id));
  const alive = unpinned.filter((m) => (m.decayed_strength ?? 1) >= ambientFloor);
  const faded = unpinned.length - alive.length;
  // Small store: every current (not superseded, not expired) memory, when they
  // all fit. Ranked order is kept so the budget loop still drops the weakest.
  const smallMax = Number.isInteger(config.small_store_inject_all)
    ? config.small_store_inject_all
    : SMALL_STORE_INJECT_ALL;
  const current = alive.filter((m) => !m.superseded_by && m.temporal_state !== 'expired');
  const currentTokens = current.reduce((n, m) => n + estimateTokens(m) + receiptTokens(receiptFor(m)), 0);
  const injectAll = smallMax > 0 && current.length <= smallMax && currentTokens <= recallCap;
  // Signed provenance: verify only as many candidates as the cut needs.
  const want = injectAll ? current.length : top;
  const screened = screenRanked(brainDir, injectAll ? current : alive, config, {
    hidePending: quarantineMode === 'enforce',
    enough: (list) => list.length >= want && capLowTrust(list, want, config.recall_low_trust_max).kept.length >= want,
  });
  const { kept: recallPool, suppressed: lowTrustSuppressed } =
    capLowTrust(screened.list, want, config.recall_low_trust_max);
  for (const mem of recallPool) {
    const title = mem.title || path.basename(mem.path || '', '.md');
    const receipt = receiptFor({ ...mem, title });
    const est = estimateTokens(mem) + receiptTokens(receipt);
    let charge = est;
    if (used + est > recallCap) {
      if (context_recall.length > 0) { excluded++; continue; }
      // The first one is larger than the whole recall budget. Only its title
      // and receipt are printed, so it is charged for those and the rest of
      // the budget stays for the memories after it.
      charge = Math.ceil((title.length + 8) / 4) + receiptTokens(receipt);
      if (charge > recallCap) { excluded++; continue; }
    }
    const origin = mem.origin || DEFAULT_ORIGIN;
    context_recall.push({
      id: mem.id,
      title,
      path: mem.path,
      type: mem.type,
      score: mem.score,
      origin,
      ...(isLowTrust(origin) ? { low_trust: true } : {}),
      ...(mem.signature ? { signature: mem.signature } : {}),
      ...(mem.claimed_origin !== undefined ? { claimed_origin: mem.claimed_origin } : {}),
      ...(mem.quarantined ? { quarantine_pending: true } : {}),
      ...(mem.authorization ? { authorization_claim: true } : {}),
      // Bitemporal: surfaced but no longer true — the agent must frame it as
      // "that was the case until <valid_until>", never as current.
      ...(mem.temporal_state === 'expired' ? { expired: true, valid_until: mem.valid_until } : {}),
      token_estimate: est,
      receipt,
    });
    used += charge;
  }

  // --- Due for review: entries whose review date has come. An entry without a
  // readable date counts, as every entry did before dates were looked at. ---
  let dueForReview = 0;
  try {
    const queue = readReviewQueue(projectRoot);
    const field = reviewQueueField(queue);
    if (field) {
      const nowMs = Date.now();
      dueForReview = queue[field].filter((q) => {
        const at = Date.parse(q && q.next_review);
        return Number.isNaN(at) || at <= nowMs;
      }).length;
    }
  } catch (_) { dueForReview = 0; }

  // Counts may include hidden records. Diagnostic details may only name
  // memories already admitted to this session's context by all read gates.
  // A sensitive memory hidden since the user turned sensitive topics off waits
  // for consent too (`brain verify list` shows it).
  const pendingCount = Object.values(index.memories)
    .filter(entry => entry.quarantined || (entry.sensitivity === 'sensitive' && isSensitiveHidden(entry, config))).length;
  const pendingItems = [];
  const low_confidence_alerts = [];
  for (const { id } of [...pinned, ...context_recall]) {
    const entry = index.memories[id];
    if (!entry) continue;
    if (entry.quarantined && pendingItems.length < 5) {
      pendingItems.push({ id, title: entry.title, origin: entry.origin });
    }
    if ((entry.access_count || 0) >= 3 && (entry.confidence ?? 1) < 0.5) {
      low_confidence_alerts.push({ id, title: entry.title, confidence: entry.confidence, access_count: entry.access_count });
    }
  }

  return {
    memory_count: memoryCount,
    ...(dueNow ? { reminders: dueNow.reminders } : {}),
    pinned,
    skills_index,
    context_recall: edgeOrder(context_recall), // Tier B §10.4: top ranks at the edges
    due_for_review: dueForReview,
    // Pins whose validity window has closed — held out of the always-apply
    // tier above, and worth telling the user so they can update or unpin.
    expired_pins: expiredPins,
    pending_verification: pendingCount,
    pending_verification_items: pendingItems,
    low_confidence_alerts,
    // 'all': the store was small enough that every current memory is listed;
    // 'ranked': the top-N by score.
    recall_mode: injectAll ? 'all' : 'ranked',
    ...(faded > 0 ? { faded_excluded: faded } : {}),
    ...(screened.held > 0 ? { signature_held: screened.held } : {}),
    // Low-trust memories held out of context_recall by recall_low_trust_max.
    ...(lowTrustSuppressed > 0 ? { low_trust_suppressed: lowTrustSuppressed } : {}),
    // Maintenance prompts — see sleepDue / unsavedNotables above.
    ...(() => {
      const nowMs = Date.now();
      const extra = {};
      const sd = sleepDue(getBrainDir(projectRoot), index, nowMs);
      if (sd.due) extra.sleep_due = sd;
      const un = unsavedNotables(projectRoot, index, args.project || null, nowMs);
      if (un) extra.unsaved_notables = un;
      // Automatic sync needs the user (signed out, cloud full…). Absent otherwise.
      const sync = require('../src/auto-sync').attention(getBrainDir(projectRoot));
      if (sync) extra.sync_attention = sync;
      return extra;
    })(),
    // How much of what brain surfaced over the last week the agent used
    // (src/surfaced.js) — injected-vs-used telemetry.
    recall_usage_7d: usageSummary(getBrainDir(projectRoot), { sinceMs: Date.now() - 7 * 86400000 }),
    budget: {
      cap,
      pin_cap: pinCap,
      skills_cap: skillsCap,
      recall_cap: recallCap,
      used: reminderTokens + pinnedTokens + skillsTokens + used,
      ...(dueNow ? { reminder_tokens: reminderTokens } : {}),
      pinned_tokens: pinnedTokens,
      skills_tokens: skillsTokens,
      recall_used: used,
      included: context_recall.length,
      excluded,
      pinned_excluded: pinnedExcluded,
      skills_excluded: skillsExcluded,
    },
  };
}

/**
 * Citation lock: record what a session-start payload put in front of the
 * agent (pinned + context_recall). Shared by the CLI and the plugin hook.
 */
function recordSessionStart(payload, session, projectRoot) {
  recordSurfaced(getBrainDir(projectRoot), {
    session,
    source: 'session-start',
    results: [...(payload.pinned || []), ...(payload.context_recall || [])],
  });
}

/** Where this session runs, for its reminders only: the folder, and the repository the folder lies in. */
function sessionFolder() {
  try {
    const cwd = process.cwd();
    return { folder: path.basename(cwd.replace(/[\\/]+$/, '')) || null, repository: repositoryName(cwd) };
  } catch { return {}; } // the folder is gone: the project that was named is all there is
}

function main(argv) {
  const args = parseArgs(argv || process.argv.slice(2));
  try {
    const payload = computeSessionStart(undefined, { ...args, headless: isScripted(), ...sessionFolder() });
    recordSessionStart(payload, envSession());
    console.log(JSON.stringify(payload, null, 2));
  } catch (err) {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = {
  main,
  computeSessionStart,
  recordSessionStart,
  estimateTokens,
  parseArgs,
  edgeOrder,
  modelBudget,
  AMBIENT_MIN_STRENGTH,
  SMALL_STORE_INJECT_ALL,
};
