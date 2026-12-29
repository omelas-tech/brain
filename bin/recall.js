#!/usr/bin/env node

/**
 * Brain Memory — Deterministic Recall Engine
 *
 * CLI tool that replaces agent-driven scoring with deterministic computation.
 * The agent calls this instead of manually computing the v4 formula.
 *
 * Usage:
 *   brain recall "async race conditions"
 *   brain recall "database pooling" --project my-app --task implementing --top 5
 *   brain recall --context                     # Session-start mode: auto-detect context
 *   brain recall --reindex                     # Rebuild search index from all memories
 *   brain recall "deploy target" --as-of 2026-03-01
 *                                              # Valid time: what was TRUE then
 *   brain recall "deploy target" --as-known-of 2026-03-01
 *                                              # Record time: what the brain KNEW then
 *   brain recall "doctors visited" --also "dermatologist" --also "ENT appointment"
 *                                              # Several phrasings, one merged ranking
 *   brain recall "auth decisions" --all        # Every match above the floor, titles only
 *   brain recall --newest --project my-app      # The project's memories, latest first
 *   brain recall "auth" --oldest               # Clear matches, earliest first
 *   brain recall --from 2026-12-01 --to 2026-12-07
 *                                              # What was saved in those days (UTC days)
 *   brain recall "deploy target" --excerpts    # Add a short excerpt of each memory's text
 *   brain recall --top 5 -- "--all flag"       # After "--", everything is the query
 *
 * Output: JSON array of scored results, sorted by score descending.
 */

const fs = require('fs');
const path = require('path');
const { screenRanked, trustContext, verifyEntry } = require('../src/signing');
const { readMemoryFile } = require('../src/memory-file');
const os = require('os');

const {
  readSearchIndex,
  writeSearchIndex,
  search,
  bm25Search,
  rebuildIndex,
  createSearchIndex,
  isSearchIndexStale,
} = require('../src/tfidf');

const {
  readIndex,
  readAssociations,
  readConfig,
  getBrainDir,
} = require('../src/index-manager');

const {
  rankMemories,
  projectKey,
} = require('../src/scorer');

const { receiptFor } = require('../src/receipt');
const { DEFAULT_ORIGIN, isLowTrust, capLowTrust } = require('../src/provenance');
const { envSession, recordSurfaced } = require('../src/surfaced');
const { parseInstant, parseIsoInstant } = require('../src/temporal');
const { isSensitiveHidden } = require('../src/sensitivity');
const { hidesPending } = require('../src/quarantine');
const { isReminder, readStateFiles, stateOf, forRecall } = require('../src/reminders');
const { excerptOf: defaultExcerpt } = require('../src/excerpt');
const { DEFAULTS: TUNING, resolveTuning } = require('../src/tuning');

// Minimum relevance (or spreading bonus) for a memory to appear in explicit-
// query results (the value is `relevance_floor` in src/tuning.js). Filters the zero/near-zero-relevance memories that would
// otherwise pad the top-N purely on strength — an agent trusting those scores
// injects noise into its context. Context mode (--context) is exempt: there
// the query is just a topical hint and strength-ranked padding is intended.
const RELEVANCE_FLOOR = TUNING.relevance_floor;

// --all returns every memory above RELEVANCE_FLOOR instead of a fixed top-N,
// for questions that need the whole set ("what did I spend on X?", "every
// decision about auth"). On LongMemEval-S the floor alone returns as many
// items as top-10 on average while finding every evidence session more often
// (94.3% vs 90.9%; multi-session 88.4% vs 83.5%). This cap only bounds the
// output; results stay compact (no score breakdown) so the size stays small.
const ALL_MAX = 50;

// Alternative phrasings per recall (--also). Each costs one BM25 pass.
const MAX_ALSO = 8;

// What counts as a clear match where the date decides instead of the score:
// `pending_newer` and the date order. Well above the recall floor, because a weak
// match that is recent would come out on top. At the floor, three quarters of
// the pending counts on a real brain of 639 memories (40 pending) came from
// other projects that shared a word or two with the query; at 0.3 one search
// in 120 had such a count.
const CLEAR_MATCH = 0.3;

const inProject = (entry, key) => projectKey(entry.encoding_context && entry.encoding_context.project) === key;

/**
 * A bound on the save date. A plain day as the upper bound includes that day.
 * Days are UTC, as `created` is. Null for anything that is not an ISO date.
 */
function dayBound(value, upper) {
  const at = parseIsoInstant(value);
  return at != null && upper && !String(value).includes('T') ? at + 24 * 60 * 60 * 1000 - 1 : at;
}

/** Results by save date instead of score: --newest, --oldest, --from or --to. */
const isByDate = (args) => Boolean(args.order || args.from || args.to) && !args.context;

/**
 * By date: which memories qualify, before they are ordered.
 *   project alone      every memory filed under it
 *   project and query  those of them that match the query at all
 *   query alone        clear matches
 *   neither            the whole brain
 * --from and --to narrow each of these. A project nothing is filed under (chat
 * apps often save without one) is searched for by name instead, and
 * `projectNotFound` says so.
 */
function dateScope(args, entries, searchIndex, relevance, tuning = TUNING) {
  const from = args.from ? dayBound(args.from, false) : -Infinity;
  const to = args.to ? dayBound(args.to, true) : Infinity;
  const inRange = (entry) => {
    if (!args.from && !args.to) return true;
    const at = parseInstant(entry.created);
    return at != null && at >= from && at <= to;
  };
  const key = projectKey(args.project);
  if (key && entries.some(([, entry]) => inProject(entry, key))) {
    return {
      relevance,
      qualifies: (id, entry) => inRange(entry) && inProject(entry, key)
        && (!args.query || (relevance[id] || 0) >= tuning.relevance_floor),
    };
  }
  if (!key && !args.query) return { relevance, qualifies: (id, entry) => inRange(entry) };
  const scores = args.query ? relevance : relevanceFor(searchIndex, [args.project], tuning);
  return {
    relevance: scores,
    qualifies: (id, entry) => inRange(entry) && (scores[id] || 0) >= CLEAR_MATCH,
    projectNotFound: Boolean(key),
  };
}

/**
 * How many memories hidden for review qualify for this question, saved after
 * `after`. Without it, an answer to "the latest on X" is quietly out of date.
 * Only a count leaves here: a title or text nobody has reviewed must not reach
 * the agent.
 */
function countPending(entries, qualifies, config, after = -Infinity) {
  return Object.entries(entries).filter(([id, entry]) =>
    entry.quarantined
    && !entry.superseded_by
    // A hidden sensitive topic is not hinted at, not even by a number.
    && !isSensitiveHidden(entry, config)
    && qualifies(id, entry)
    && (after === -Infinity || (parseInstant(entry.created) ?? -Infinity) > after)).length;
}

/**
 * Relevance of each memory to a query and its alternative phrasings: the best
 * score any one phrasing gives it. Each phrasing is scored on its own, already
 * normalized to [0,1], so a memory found only through "dermatologist" ranks as
 * if that had been the query. Max (not sum) keeps the scale, the relevance
 * floor and the order of phrasings irrelevant: same inputs, same ranking.
 */
function relevanceFor(searchIndex, phrasings, tuning = TUNING, ambient = false) {
  const merged = {};
  const opts = { k1: tuning.bm25_k1, b: tuning.bm25_b, coveragePower: tuning.coverage_power, queryStopwords: tuning.query_stopwords,
    minMatchMass: ambient ? tuning.ambient_min_match_mass : 0 };
  for (const q of phrasings) {
    for (const [id, score] of Object.entries(bm25Search(searchIndex, q, opts))) {
      if (!(merged[id] >= score)) merged[id] = score;
    }
  }
  return merged;
}

const OPTIONS = ['--project', '--task', '--topics', '--top', '--context', '--also', '--all', '--newest', '--oldest',
  '--from', '--to', '--as-of', '--as-known-of', '--id', '--excerpts', '--reindex'];

function main() {
  const args = parseArgs(process.argv.slice(2));

  // An option recall does not have is refused: dropping it left its value in
  // the query, which weakened the match without a word.
  if (args.unknown.length) {
    console.error(JSON.stringify({
      error: `Unknown option ${args.unknown[0]}. Options: ${OPTIONS.join(', ')}. To search for text that starts with "--", put it after "--".`,
    }));
    process.exit(1);
  }
  if (args.top < 0) {
    console.error(JSON.stringify({ error: `Invalid --top value: ${args.top} — expected a number of results, 1 or more` }));
    process.exit(1);
  }

  const brainDir = getBrainDir();

  if (!fs.existsSync(path.join(brainDir, 'index.json'))) {
    console.error(JSON.stringify({ error: 'Brain not initialized. Run `brain init` first.' }));
    process.exit(1);
  }

  // Reindex mode
  if (args.reindex) {
    return handleReindex(brainDir);
  }

  // An unparseable time-travel bound must fail loudly: silently ignoring it
  // would answer a point-in-time question with present-day memories.
  for (const [flag, value] of [['--as-of', args.asOf], ['--as-known-of', args.asKnownOf]]) {
    if (value != null && parseIsoInstant(value) == null) {
      console.error(JSON.stringify({ error: `Invalid ${flag} value: ${JSON.stringify(value)} — expected an ISO date (e.g. 2026-03-01)` }));
      process.exit(1);
    }
  }

  for (const [flag, value] of [['--from', args.from], ['--to', args.to]]) {
    if (value != null && dayBound(value) == null) {
      console.error(JSON.stringify({ error: `Invalid ${flag} value: ${JSON.stringify(value)} — expected an ISO date (e.g. 2026-03-01)` }));
      process.exit(1);
    }
  }
  if (args.from && args.to && dayBound(args.from, false) > dayBound(args.to, true)) {
    console.error(JSON.stringify({ error: `Invalid --from value: ${JSON.stringify(args.from)} is after --to ${JSON.stringify(args.to)}` }));
    process.exit(1);
  }

  if (args.id != null && !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(args.id)) {
    console.error(JSON.stringify({ error: `Invalid --id value: ${JSON.stringify(args.id)} — expected a memory id (e.g. mem_20260101_abc123)` }));
    process.exit(1);
  }

  // Need a query for search
  if (!args.query && !args.context && !isByDate(args) && args.id == null) {
    console.error(JSON.stringify({ error: 'Usage: brain recall "query" or brain recall --context' }));
    process.exit(1);
  }

  let results;
  try {
    results = computeRecall(args, undefined, args.excerpts ? defaultExcerpt : undefined);
  } catch (err) {
    console.error(JSON.stringify({
      error: `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.`,
    }));
    process.exit(1);
  }

  // Citation lock: remember what this session was shown (src/surfaced.js).
  recordSurfaced(getBrainDir(), { session: envSession(), source: 'recall', results });

  // An empty list has no first result to carry the count, so it goes beside it.
  if (results.pendingMatching) {
    console.error(JSON.stringify({
      pending_matching: results.pendingMatching,
      note: 'Matching memories are waiting for your review: brain verify list',
    }));
  }
  // The same for a memory named by its id that is not shown: the reason goes beside the empty list.
  if (results.idNotShown) {
    console.error(JSON.stringify({
      id_not_shown: results.idNotShown,
      note: {
        'not-found': 'No memory has this id. An archived or erased memory is not recalled.',
        pending: 'This memory is waiting for your review: brain verify list',
        'not-shown': 'This memory is not shown here: it is sensitive without consent, its signature fails, or it was not true at the date asked.',
      }[results.idNotShown],
    }));
  }
  console.log(JSON.stringify(results, null, 2));
}

/**
 * Rank memories for a query — the engine behind `brain recall`, callable
 * in-process (plugin hooks, tests) with byte-identical scoring to the CLI.
 * Throws when index.json is corrupt; returns [] for an empty brain.
 *
 * @param {Object} args - { query, also, all, order, from, to, project, task, topics, top, context, asOf, asKnownOf,
 *   id: only the memory with this id, whatever the query, and only if recall may show it,
 *   ambient: nobody asked, so reminders are left out }
 * @param {string} [projectRoot] - Filesystem root whose .brain/ to read
 * @param {Function} [excerptOf] - format a validated memory file for a prompt hook
 * @param {Object} [options]
 * @param {Object} [options.tuning] - settings to try in place of the defaults
 *   (src/tuning.js). For the recall evaluation only: no caller that serves a
 *   user passes it.
 * @returns {Object[]} scored results, best first
 */
function computeRecall(args, projectRoot, excerptOf, options = {}) {
  const tuning = resolveTuning(options.tuning);
  const floor = args.ambient && tuning.ambient_relevance_floor != null
    ? tuning.ambient_relevance_floor
    : tuning.relevance_floor;
  const brainDir = getBrainDir(projectRoot);
  const index = readIndex(projectRoot);
  if (!index || !index.memories || Object.keys(index.memories).length === 0) return [];

  // One memory, named by its id (--id). It is chosen already, so the query does
  // not decide whether it comes back. Everything else below still does: a memory
  // that waits for review, is sensitive without consent, fails its signature or
  // was not true at --as-of is not returned for being named.
  const byId = !args.context && args.id != null ? String(args.id) : null;
  const byDate = isByDate(args);
  // Its scores are not reported either, so what only they need is not read: the
  // search index and the associations, by far the largest files of a big brain.
  const unscored = byId != null && !byDate;

  // Ensure search index exists
  let searchIndex;
  try {
    searchIndex = unscored ? null : readSearchIndex(brainDir);
  } catch (_) {
    searchIndex = null;
  }
  // Rebuild when ABSENT *or* STALE. The search index drifts out of sync with
  // index.json whenever memories change outside memorize's addDocument path
  // (forget, sleep/consolidate, sync pull, manual edit) — and a present-but-
  // empty index silently makes every relevance score 0. Compare the doc set,
  // not just presence.
  if (!unscored && isSearchIndexStale(searchIndex, index)) {
    searchIndex = rebuildIndex(brainDir, index);
    writeSearchIndex(brainDir, searchIndex);
  }

  // Context mode: build query from project context
  const query = args.context
    ? buildContextQuery(args)
    : args.query;

  // Compute relevance scores (BM25 — length-normalized, TF-saturated; better
  // than raw TF-IDF cosine at surfacing long, detailed memories under noise).
  // The calling agent can bridge vocabulary the index cannot ("doctors" vs
  // "dermatologist") by passing more phrasings with --also.
  const also = args.context ? [] : (args.also || []).filter((q) => q && String(q).trim()).slice(0, MAX_ALSO);
  let tfidfScores = unscored ? {} : relevanceFor(searchIndex, [query, ...also].filter(Boolean), tuning, Boolean(args.ambient));
  const scope = byDate ? dateScope(args, Object.entries(index.memories), searchIndex, tfidfScores, tuning) : null;
  if (scope) tfidfScores = scope.relevance;

  // Build memory list from index. In enforce mode, quarantined (pending-
  // verification) memories are excluded here — before ranking — which also
  // removes them as spreading-activation sources. readConfig tolerates a
  // missing/corrupt config.json (falls back to the 'enforce' default).
  const config = readConfig(projectRoot);
  const hidePending = hidesPending(config);
  let reminderFiles = null; // read once, and only when there is a reminder
  const stateFiles = () => (reminderFiles = reminderFiles || readStateFiles(brainDir, config).byId);
  // Sensitive-topic memories are hidden until the user opts in (config) or
  // approves them individually — consent is evaluated at read time too.
  const memories = Object.entries(index.memories)
    .filter(([, entry]) => !hidePending || !entry.quarantined)
    .filter(([, entry]) => !isSensitiveHidden(entry, config))
    .filter(([id, entry]) => !scope || scope.qualifies(id, entry))
    // Reminders come back by themselves: only a question of the user finds them.
    .filter(([, entry]) => !(args.context || args.ambient) || !isReminder(entry))
    .map(([id, entry]) => ({ ...(isReminder(entry) ? forRecall(entry, stateOf(entry, stateFiles().get(id) || [])) : entry), id }));

  // By date or by id, the memories are chosen already.
  const relevanceFloor = args.context || byDate || byId != null ? undefined : floor;

  // Load associations for spreading activation. It starts from the memories that
  // match the query: when none does, there is nothing to spread.
  let associations;
  const spreads = !unscored && (relevanceFloor == null || memories.some((mem) => (tfidfScores[mem.id] || 0) >= relevanceFloor));
  try {
    associations = spreads ? readAssociations(projectRoot) : null;
  } catch (_) {
    associations = null;
  }

  // Build recall context
  const recallContext = {};
  if (args.project) recallContext.project = args.project;
  if (args.task) recallContext.task_type = args.task;
  if (args.topics) recallContext.topics = String(args.topics).split(',');

  // Rank using scorer.js with TF-IDF as the relevance function
  const ranked = rankMemories(
    memories,
    (mem) => tfidfScores[mem.id] || 0,
    {
      associations: associations || undefined,
      recallContext: Object.keys(recallContext).length > 0 ? recallContext : undefined,
      relevanceFloor,
      tuning,
      // Bitemporal travel: --as-of filters on valid time (the fact was true
      // then), --as-known-of on record time (the brain had it by then).
      asOf: args.asOf,
      asKnownOf: args.asKnownOf,
    }
  );
  if (byDate) {
    // Memories saved together share a timestamp: the ranking breaks the tie
    // (sort is stable). One without a date goes last, whatever the order.
    const sign = args.order === 'oldest' ? 1 : -1;
    const at = (mem) => parseInstant(mem.created);
    ranked.sort((a, b) => {
      const [x, y] = [at(a), at(b)];
      if (x == null || y == null) return (x == null) - (y == null);
      return sign * (x - y);
    });
  }

  // Return top N, holding low-trust occupancy to the configured ceiling.
  // --all lifts N to the output cap: the relevance floor decides what is in.
  const all = Boolean(args.all) && !args.context;
  const top = all ? ALL_MAX : (args.top || 10);
  // Signed provenance (src/signing.js): verify candidates in rank order, only
  // as many as the top-N cut needs. Under signature_mode `enforce` an unsigned
  // or forged memory loses its claimed origin (or is held out entirely when
  // quarantine is enforcing too).
  // By id: ranked among all, so the time gates see the memories that replaced it.
  const candidates = byId == null ? ranked : ranked.filter((mem) => mem.id === byId);
  const screened = screenRanked(brainDir, candidates, config, {
    hidePending,
    enough: (list) => list.length >= top && capLowTrust(list, top, config.recall_low_trust_max).kept.length >= top,
  });
  const { kept, suppressed } = capLowTrust(screened.list, top, config.recall_low_trust_max);
  let signatureContext;
  const results = kept.map((mem) => {
    const title = mem.title || path.basename(String(mem.path || mem.id), '.md');
    const origin = mem.origin || DEFAULT_ORIGIN;
    let excerpt;
    if (excerptOf) {
      const file = readMemoryFile(brainDir, mem.id, mem.path);
      // A file can change after ranking. Only label these bytes as verified
      // when the signature covers the same snapshot used for the excerpt.
      if (file && (mem.signature !== 'valid' || verifyEntry(brainDir, mem.id, mem, {
        ...(signatureContext ||= trustContext(brainDir)), raw: file.raw,
      }) === 'valid')) excerpt = excerptOf(file.raw);
    }
    return {
      ...(excerpt ? { excerpt } : {}),
      id: mem.id,
      title,
      path: mem.path,
      type: mem.type,
      ...(mem.reminder ? { reminder: mem.reminder } : {}),
      // When it was saved. Results are ordered by score, so a caller asked for
      // the last or latest of something needs the date to pick it out.
      ...(mem.created ? { created: mem.created } : {}),
      score: mem.score,
      relevance: mem.relevance,
      decayed_strength: mem.decayed_strength,
      context_match: mem.context_match,
      spreading_bonus: mem.spreading_bonus,
      confidence: mem.confidence,
      ...(mem.signature ? { signature: mem.signature } : {}),
      ...(mem.claimed_origin !== undefined ? { claimed_origin: mem.claimed_origin } : {}),
      // Provenance travels with every result so the agent can answer
      // "where did you get that?" without opening the memory file.
      origin,
      ...(isLowTrust(origin) ? { low_trust: true } : {}),
      // Pending verification (flag mode): recallable but visibly marked, so
      // the agent can caveat an answer built on an unverified memory.
      ...(mem.quarantined ? { quarantine_pending: true } : {}),
      ...(mem.authorization ? { authorization_claim: true } : {}),
      // Temporal invalidation: a newer memory replaced this one. Surfaced so
      // the agent can say "this was true until <the successor>" rather than
      // presenting a stale fact as current.
      ...(mem.superseded_by ? { superseded_by: mem.superseded_by } : {}),
      // Bitemporal valid time — when the fact was true, as distinct from
      // `created` (when it was recorded). `expired` means the window has
      // closed: answer with "that was true until <valid_until>", not as fact.
      ...(mem.valid_from ? { valid_from: mem.valid_from } : {}),
      ...(mem.valid_until ? { valid_until: mem.valid_until } : {}),
      ...(mem.temporal_state === 'expired' ? { expired: true } : {}),
      ...(mem.sensitivity && mem.sensitivity !== 'standard' ? { sensitivity: mem.sensitivity } : {}),
      tags: mem.tags,
      // Recall receipt — the engine mints it, agents copy it verbatim when
      // this memory materially shapes an answer (so it can't be hallucinated).
      receipt: receiptFor({ ...mem, title }),
    };
  });
  if (byDate) {
    // Ordered by date, so nothing that reads as a ranking goes along.
    for (const r of results) {
      delete r.score; delete r.decayed_strength; delete r.context_match; delete r.spreading_bonus;
      if (!args.query) delete r.relevance;
    }
    if (results.length > 0) {
      if (ranked.length > results.length) results[0].total_matches = ranked.length;
      if (scope.projectNotFound) results[0].project_not_found = true;
    }
  }
  if (byId != null) {
    // Named, not ranked: nothing that reads as a match with a query goes along.
    for (const r of results) {
      delete r.score; delete r.relevance; delete r.decayed_strength; delete r.context_match; delete r.spreading_bonus;
    }
    // Nothing to show: say why, as one fixed word, so the caller need not guess
    // between a wrong id and a memory that is there but held back.
    if (results.length === 0) results.idNotShown = whyNotShown(index.memories[byId], hidePending);
    return results;
  }
  if (all) {
    // Titles, not score breakdowns: the agent opens the few it needs by path.
    for (const r of results) {
      delete r.decayed_strength; delete r.context_match; delete r.spreading_bonus;
      delete r.confidence; delete r.tags;
    }
    // Say when the cap cut the set, so "everything" is never silently partial.
    if (ranked.length > ALL_MAX && results.length > 0) {
      results[0].total_matches = ranked.length;
      results[0].truncated = true;
    }
  }
  // Reported on the first result so the suppression is visible, not silent.
  if (suppressed > 0 && results.length > 0) results[0].low_trust_suppressed = suppressed;
  if (screened.held > 0 && results.length > 0) results[0].signature_held = screened.held;
  // Memories hidden for review, counted where they bear on the answer. Not for
  // --as-of and --as-known-of: those ask about the past.
  if (hidePending && !args.context && !args.asOf && !args.asKnownOf) {
    const qualifies = scope ? scope.qualifies : (id) => (tfidfScores[id] || 0) >= CLEAR_MATCH;
    if (results.length === 0) {
      const n = countPending(index.memories, qualifies, config);
      if (n > 0) results.pendingMatching = n;
    } else if (args.from || args.to) {
      // Asked for a period: whatever else was saved in it belongs to the answer.
      const n = countPending(index.memories, qualifies, config);
      if (n > 0) results[0].pending_in_range = n;
    } else if (args.order !== 'oldest') {
      // Newer than every clear match shown. A recent but barely related result
      // does not count as one, or it would hide the number.
      let newest = -Infinity;
      for (const r of results) {
        if (qualifies(r.id, index.memories[r.id])) newest = Math.max(newest, parseInstant(r.created) ?? -Infinity);
      }
      const n = countPending(index.memories, qualifies, config, newest);
      if (n > 0) results[0].pending_newer = n;
    }
  }
  return results;
}

/**
 * Why recall shows nothing for a memory named by its id (--id), as one fixed
 * word. `not-found`: the index has no memory with this id (a wrong id, or one
 * that was archived or erased). `pending`: it is there and waits for the user's
 * review. `not-shown`: it is there, and another check held it back (sensitive
 * without consent, a signature that fails, not true at the date asked).
 */
function whyNotShown(entry, hidePending) {
  if (!entry) return 'not-found';
  if (hidePending && entry.quarantined) return 'pending';
  return 'not-shown';
}

/**
 * The TF-IDF search index is stale if it is missing, has a different document
 * count than the live index, or is missing any indexed memory id. Catches the
 * empty-index and add/remove/rename drift cases (in-place same-id body edits
 * are not detected by count alone — acceptable until a version/mtime check).
 */
/**
 * Rebuild the search index from all memories.
 */
function handleReindex(brainDir) {
  let index;
  try {
    index = readIndex();
  } catch (err) {
    console.error(JSON.stringify({
      error: `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.`,
    }));
    process.exit(1);
  }
  if (!index) {
    console.error(JSON.stringify({ error: 'No index.json found.' }));
    process.exit(1);
  }

  const searchIndex = rebuildIndex(brainDir, index);
  writeSearchIndex(brainDir, searchIndex);

  console.log(JSON.stringify({
    reindexed: true,
    documents: searchIndex.doc_count,
    terms: Object.keys(searchIndex.df).length,
  }));
}

/**
 * Build a query from context when no explicit query is given.
 * Uses project name and topics as search terms.
 */
function buildContextQuery(args) {
  const parts = [];
  if (args.project) parts.push(args.project);
  if (args.topics) parts.push(args.topics);
  if (args.task) parts.push(args.task);

  // If still empty, use a broad query
  return parts.length > 0 ? parts.join(' ') : '*';
}

/**
 * Parse CLI arguments.
 */
function parseArgs(argv) {
  const args = {
    query: null,
    project: null,
    task: null,
    topics: null,
    top: 10,
    context: false,
    reindex: false,
    asOf: null,
    asKnownOf: null,
    id: null,
    also: [],
    all: false,
    order: null,
    from: null,
    to: null,
    excerpts: false,
    unknown: [],
  };

  const positional = [];

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--project':
        args.project = argv[++i];
        break;
      case '--task':
        args.task = argv[++i];
        break;
      case '--topics':
        args.topics = argv[++i];
        break;
      case '--top':
        args.top = parseInt(argv[++i], 10);
        break;
      case '--context':
        args.context = true;
        break;
      case '--reindex':
        args.reindex = true;
        break;
      case '--as-of':
        args.asOf = argv[++i] ?? ''; // no value: refused as a date, not ignored
        break;
      case '--as-known-of':
        args.asKnownOf = argv[++i] ?? '';
        break;
      case '--id':
        args.id = argv[++i] ?? ''; // no value: refused, not ignored
        break;
      case '--also':
        if (argv[i + 1] != null) args.also.push(argv[++i]);
        break;
      case '--all':
        args.all = true;
        break;
      case '--newest':
        args.order = 'newest';
        break;
      case '--oldest':
        args.order = 'oldest';
        break;
      case '--from':
        args.from = argv[++i] ?? '';
        break;
      case '--to':
        args.to = argv[++i] ?? '';
        break;
      case '--excerpts':
        args.excerpts = true;
        break;
      case '--':
        // End of options: what follows is the query, whatever it starts with.
        // A caller that passes someone else's text (the connector) puts it here,
        // so a query such as "--reindex" is searched for, not run.
        positional.push(...argv.slice(i + 1));
        i = argv.length;
        break;
      default:
        if (!argv[i].startsWith('--')) {
          positional.push(argv[i]);
        } else {
          args.unknown.push(argv[i]);
        }
        break;
    }
  }

  if (positional.length > 0) {
    args.query = positional.join(' ');
  }

  return args;
}

if (require.main === module) main();

module.exports = { main, computeRecall, parseArgs, RELEVANCE_FLOOR, ALL_MAX, MAX_ALSO };
