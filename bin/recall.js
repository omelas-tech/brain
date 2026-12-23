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
} = require('../src/scorer');

const { receiptFor } = require('../src/receipt');
const { DEFAULT_ORIGIN, isLowTrust, capLowTrust } = require('../src/provenance');
const { envSession, recordSurfaced } = require('../src/surfaced');
const { parseInstant } = require('../src/temporal');
const { isSensitiveHidden } = require('../src/sensitivity');
const { hidesPending } = require('../src/quarantine');
const { excerptOf: defaultExcerpt } = require('../src/excerpt');

// Minimum relevance (or spreading bonus) for a memory to appear in explicit-
// query results. Filters the zero/near-zero-relevance memories that would
// otherwise pad the top-N purely on strength — an agent trusting those scores
// injects noise into its context. Context mode (--context) is exempt: there
// the query is just a topical hint and strength-ranked padding is intended.
const RELEVANCE_FLOOR = 0.05;

// --all returns every memory above RELEVANCE_FLOOR instead of a fixed top-N,
// for questions that need the whole set ("what did I spend on X?", "every
// decision about auth"). On LongMemEval-S the floor alone returns as many
// items as top-10 on average while finding every evidence session more often
// (94.3% vs 90.9%; multi-session 88.4% vs 83.5%). This cap only bounds the
// output; results stay compact (no score breakdown) so the size stays small.
const ALL_MAX = 50;

// Alternative phrasings per recall (--also). Each costs one BM25 pass.
const MAX_ALSO = 8;

/**
 * Relevance of each memory to a query and its alternative phrasings: the best
 * score any one phrasing gives it. Each phrasing is scored on its own, already
 * normalized to [0,1], so a memory found only through "dermatologist" ranks as
 * if that had been the query. Max (not sum) keeps the scale, the relevance
 * floor and the order of phrasings irrelevant: same inputs, same ranking.
 */
function relevanceFor(searchIndex, phrasings) {
  const merged = {};
  for (const q of phrasings) {
    for (const [id, score] of Object.entries(bm25Search(searchIndex, q))) {
      if (!(merged[id] >= score)) merged[id] = score;
    }
  }
  return merged;
}

function main() {
  const args = parseArgs(process.argv.slice(2));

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
    if (value != null && parseInstant(value) == null) {
      console.error(JSON.stringify({ error: `Invalid ${flag} value: ${JSON.stringify(value)} — expected an ISO date (e.g. 2026-03-01)` }));
      process.exit(1);
    }
  }

  // Need a query for search
  if (!args.query && !args.context) {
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

  console.log(JSON.stringify(results, null, 2));
}

/**
 * Rank memories for a query — the engine behind `brain recall`, callable
 * in-process (plugin hooks, tests) with byte-identical scoring to the CLI.
 * Throws when index.json is corrupt; returns [] for an empty brain.
 *
 * @param {Object} args - { query, also, all, project, task, topics, top, context, asOf, asKnownOf }
 * @param {string} [projectRoot] - Filesystem root whose .brain/ to read
 * @param {Function} [excerptOf] - format a validated memory file for a prompt hook
 * @returns {Object[]} scored results, best first
 */
function computeRecall(args, projectRoot, excerptOf) {
  const brainDir = getBrainDir(projectRoot);
  const index = readIndex(projectRoot);
  if (!index || !index.memories || Object.keys(index.memories).length === 0) return [];

  // Ensure search index exists
  let searchIndex;
  try {
    searchIndex = readSearchIndex(brainDir);
  } catch (_) {
    searchIndex = null;
  }
  // Rebuild when ABSENT *or* STALE. The search index drifts out of sync with
  // index.json whenever memories change outside memorize's addDocument path
  // (forget, sleep/consolidate, sync pull, manual edit) — and a present-but-
  // empty index silently makes every relevance score 0. Compare the doc set,
  // not just presence.
  if (isSearchIndexStale(searchIndex, index)) {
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
  const tfidfScores = relevanceFor(searchIndex, [query, ...also]);

  // Build memory list from index. In enforce mode, quarantined (pending-
  // verification) memories are excluded here — before ranking — which also
  // removes them as spreading-activation sources. readConfig tolerates a
  // missing/corrupt config.json (falls back to the 'enforce' default).
  const config = readConfig(projectRoot);
  const hidePending = hidesPending(config);
  // Sensitive-topic memories are hidden until the user opts in (config) or
  // approves them individually — consent is evaluated at read time too.
  const memories = Object.entries(index.memories)
    .filter(([, entry]) => !hidePending || !entry.quarantined)
    .filter(([, entry]) => !isSensitiveHidden(entry, config))
    .map(([id, entry]) => ({ ...entry, id }));

  // Load associations for spreading activation
  let associations;
  try {
    associations = readAssociations(projectRoot);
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
      relevanceFloor: args.context ? undefined : RELEVANCE_FLOOR,
      // Bitemporal travel: --as-of filters on valid time (the fact was true
      // then), --as-known-of on record time (the brain had it by then).
      asOf: args.asOf,
      asKnownOf: args.asKnownOf,
    }
  );

  // Return top N, holding low-trust occupancy to the configured ceiling.
  // --all lifts N to the output cap: the relevance floor decides what is in.
  const all = Boolean(args.all) && !args.context;
  const top = all ? ALL_MAX : (args.top || 10);
  // Signed provenance (src/signing.js): verify candidates in rank order, only
  // as many as the top-N cut needs. Under signature_mode `enforce` an unsigned
  // or forged memory loses its claimed origin (or is held out entirely when
  // quarantine is enforcing too).
  const screened = screenRanked(brainDir, ranked, config, {
    hidePending,
    enough: (list) => list.length >= top && capLowTrust(list, top, config.recall_low_trust_max).kept.length >= top,
  });
  const { kept, suppressed } = capLowTrust(screened.list, top, config.recall_low_trust_max);
  let signatureContext;
  const results = kept.map((mem) => {
    const title = mem.title || path.basename(mem.path, '.md');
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
  return results;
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
    also: [],
    all: false,
    excerpts: false,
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
        args.asOf = argv[++i];
        break;
      case '--as-known-of':
        args.asKnownOf = argv[++i];
        break;
      case '--also':
        if (argv[i + 1] != null) args.also.push(argv[++i]);
        break;
      case '--all':
        args.all = true;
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
