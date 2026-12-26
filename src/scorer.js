/**
 * Brain Memory — Scoring Utilities
 *
 * Computes effective memory strength after decay, relevance scoring,
 * spreading activation, context matching, spaced reinforcement,
 * and composite recall scores. Used by hooks and can be imported
 * by external tools.
 */

const { trustFactor } = require('./provenance');
const { DEFAULTS: TUNING } = require('./tuning');
const {
  EXPIRED_PENALTY,
  parseInstant,
  temporalState,
  validityOf,
} = require('./temporal');

// Temporal invalidation: multiplier applied to a memory that a newer one has
// explicitly superseded. Low enough that the successor reliably outranks it,
// high enough that the superseded fact still surfaces when nothing else is
// relevant (so "this was true until X" remains answerable).
const SUPERSEDED_PENALTY = 0.25;

/**
 * Compute the effective (decayed) strength of a memory.
 *
 * @param {number} baseStrength - Original strength (0.0-1.0)
 * @param {number} decayRate - Daily decay factor (e.g., 0.995)
 * @param {string|Date} lastAccessed - ISO timestamp of last access
 * @param {boolean} [exempt=false] - CoALA Phase 1: pinned/stable memories are
 *   decay-exempt — their strength never fades (semantic "stable" property).
 * @returns {number} Effective strength after decay
 */
function computeDecayedStrength(baseStrength, decayRate, lastAccessed, exempt = false) {
  if (exempt) return baseStrength;
  const lastDate = new Date(lastAccessed);
  const now = new Date();
  // A date ahead of this device's clock (a memory synced from a device whose
  // clock runs fast) counts as now: decay never adds strength.
  const daysElapsed = Math.max(0, (now - lastDate) / (1000 * 60 * 60 * 24));
  return baseStrength * Math.pow(decayRate, daysElapsed);
}

/**
 * Compute recency bonus — linear decay over one year.
 *
 * @param {string|Date} lastAccessed - ISO timestamp of last access
 * @returns {number} Recency bonus (0.0-1.0)
 */
function computeRecencyBonus(lastAccessed) {
  const lastDate = new Date(lastAccessed);
  const now = new Date();
  const daysElapsed = (now - lastDate) / (1000 * 60 * 60 * 24);
  return Math.min(1.0, Math.max(0, 1 - daysElapsed / 365));
}

/**
 * Compute the composite recall score for a memory.
 *
 * Base: relevance 0.38, decayed_strength 0.18, recency 0.08 and, when the
 * memory has one, salience 0.08, renormalized to sum to 1.
 *
 * A context match and a spreading bonus are added on top of the base, each
 * with weight 0.14, as a share of what the base leaves below 1:
 *
 *   score = base + (1 - base) * (0.14 * spreading + 0.14 * context)
 *
 * So a memory that matches the current context, or is linked to what was
 * found, never scores below the same memory without it, and a memory with
 * neither scores as it always did. (Before, these two were averaged in with
 * the base terms: a partial match of 0.3 pulled a strong memory down.)
 *
 * @param {number} relevance - Query relevance (0.0-1.0)
 * @param {number} decayedStrength - Effective strength after decay
 * @param {number} recencyBonus - Recency bonus
 * @param {Object} [extras] - Optional scoring components
 * @param {number} [extras.spreadingBonus] - Spreading activation bonus (0.0-1.0)
 * @param {number} [extras.contextMatch] - Context match score (0.0-1.0)
 * @param {number} [extras.salience] - Emotional/motivational salience (0.0-1.0)
 * @returns {number} Composite score
 */
function computeRecallScore(relevance, decayedStrength, recencyBonus, extras = {}, tuning = TUNING) {
  const weights = {
    relevance: tuning.w_relevance,
    decayedStrength: tuning.w_strength,
    recencyBonus: tuning.w_recency,
    salience: tuning.w_salience,
  };

  const values = {
    relevance,
    decayedStrength,
    recencyBonus,
  };
  if (extras.salience != null) values.salience = extras.salience;

  // Renormalize weights to available terms
  let totalWeight = 0;
  for (const key of Object.keys(values)) {
    totalWeight += weights[key];
  }

  let base = 0;
  for (const key of Object.keys(values)) {
    base += (weights[key] / totalWeight) * values[key];
  }

  const unit = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
  const bonus = tuning.w_spreading * unit(extras.spreadingBonus) + tuning.w_context * unit(extras.contextMatch);
  return base + Math.max(0, 1 - base) * bonus;
}

// --- Phase 1: Spreading Activation ---

/**
 * Compute spreading activation bonus for a memory reached via association links.
 *
 * Traverses associations up to maxDepth hops. For each path from a scored memory
 * to a candidate, the bonus is: parent_score * link_weight * (0.5 ^ hop).
 * Takes the maximum bonus across all paths.
 *
 * @param {string} memoryId - The candidate memory ID
 * @param {Object[]} scoredMemories - Array of {id, score} from initial scoring
 * @param {Object} associations - The associations graph
 * @param {number} [maxDepth=2] - Maximum hop depth
 * @returns {number} Spreading activation bonus (0.0-1.0)
 */
function computeSpreadingActivation(memoryId, scoredMemories, associations, maxDepth = 2) {
  if (!associations || !associations.edges) return 0;

  const edges = associations.edges;
  let maxBonus = 0;

  for (const source of scoredMemories) {
    if (source.id === memoryId) continue;
    if (source.score <= 0.3) continue;

    // BFS up to maxDepth hops
    const visited = new Set([source.id]);
    let frontier = [{ id: source.id, accumulator: source.score }];

    for (let hop = 1; hop <= maxDepth; hop++) {
      const nextFrontier = [];
      const dampening = Math.pow(0.5, hop);
      for (const node of frontier) {
        const neighbors = edges[node.id];
        if (!neighbors) continue;

        for (const neighborId in neighbors) {
          if (visited.has(neighborId)) continue;
          visited.add(neighborId);

          const bonus = node.accumulator * neighbors[neighborId].weight * dampening;

          if (neighborId === memoryId) {
            maxBonus = Math.max(maxBonus, bonus);
          }

          nextFrontier.push({ id: neighborId, accumulator: bonus });
        }
      }
      frontier = nextFrontier;
    }
  }

  return Math.min(1.0, maxBonus);
}

/**
 * Discover candidate memories reachable via spreading activation that weren't
 * in the initial result set.
 *
 * @param {Object[]} scoredMemories - Array of {id, score} from initial scoring
 * @param {Object} associations - The associations graph
 * @param {number} [maxDepth=2] - Maximum hop depth
 * @param {number} [minBonus=0.05] - Minimum bonus to include
 * @returns {Object[]} Array of {id, spreadingBonus} for new candidates
 */
function discoverViaActivation(scoredMemories, associations, maxDepth = 2, minBonus = 0.05) {
  if (!associations || !associations.edges) return [];

  const scoredIds = new Set(scoredMemories.map((m) => m.id));
  const candidates = {};

  for (const source of scoredMemories) {
    if (source.score <= 0.3) continue;

    const visited = new Set([source.id]);
    let frontier = [{ id: source.id, accumulator: source.score }];

    for (let hop = 1; hop <= maxDepth; hop++) {
      const nextFrontier = [];
      for (const node of frontier) {
        const neighbors = associations.edges[node.id];
        if (!neighbors) continue;

        for (const [neighborId, edge] of Object.entries(neighbors)) {
          if (visited.has(neighborId)) continue;
          visited.add(neighborId);

          const bonus = node.accumulator * edge.weight * Math.pow(0.5, hop);
          nextFrontier.push({ id: neighborId, accumulator: bonus });

          if (!scoredIds.has(neighborId) && bonus >= minBonus) {
            candidates[neighborId] = Math.max(candidates[neighborId] || 0, bonus);
          }
        }
      }
      frontier = nextFrontier;
    }
  }

  return Object.entries(candidates).map(([id, spreadingBonus]) => ({
    id,
    spreadingBonus,
  }));
}

// --- Phase 2: Context-Dependent Memory ---

/** Project names as people write them: "Rune Arena", "rune-arena", "runearena". */
const projectKey = (name) => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Compute context match score between encoding context and recall context.
 *
 * Formula: 0.3 * (project matches) + 0.4 * jaccard(topics) + 0.3 * (task_type matches)
 *
 * @param {Object} encodingCtx - Encoding context {project, topics, task_type}
 * @param {Object} recallCtx - Current recall context {project, topics, task_type}
 * @returns {number} Context match score (0.0-1.0)
 */
function computeContextMatch(encodingCtx, recallCtx, tuning = TUNING) {
  if (!encodingCtx || !recallCtx) return 0;

  const encProject = projectKey(encodingCtx.project);
  const projectMatch = encProject && encProject === projectKey(recallCtx.project) ? 1.0 : 0.0;

  let topicJaccard = 0;
  if (encodingCtx.topics && recallCtx.topics) {
    const encTopics = new Set(encodingCtx.topics);
    const recTopics = new Set(recallCtx.topics);
    const intersection = [...encTopics].filter((t) => recTopics.has(t)).length;
    const union = new Set([...encTopics, ...recTopics]).size;
    topicJaccard = union > 0 ? intersection / union : 0;
  }

  const taskMatch =
    encodingCtx.task_type && recallCtx.task_type && encodingCtx.task_type === recallCtx.task_type
      ? 1.0
      : 0.0;

  return tuning.context_project * projectMatch + tuning.context_topics * topicJaccard + tuning.context_task * taskMatch;
}

// --- Phase 2: Spaced Reinforcement ---

/**
 * Compute spaced reinforcement boost for a recall event.
 *
 * Uses spacing effect: memories recalled after longer intervals get larger boosts.
 * Uses diminishing returns: cramming produces smaller and smaller boosts.
 *
 * Formula:
 *   spacingMultiplier = min(3.0, 1.0 + log2(1 + daysSinceLastAccess))
 *   diminishingFactor = 1.0 / (1.0 + 0.1 * recallCount)
 *   boost = 0.05 * spacingMultiplier * diminishingFactor
 *
 * @param {number} daysSinceLastAccess - Days since last recall
 * @param {number} recallCount - Total prior recall count
 * @returns {number} Strength boost amount
 */
function computeSpacedBoost(daysSinceLastAccess, recallCount) {
  const spacingMultiplier = Math.min(3.0, 1.0 + Math.log2(1 + daysSinceLastAccess));
  const diminishingFactor = 1.0 / (1.0 + 0.1 * recallCount);
  return 0.05 * spacingMultiplier * diminishingFactor;
}

/**
 * Compute the reinforced strength after a recall event (v2 — spaced reinforcement).
 *
 * @param {number} currentStrength - Current base strength
 * @param {number} [daysSinceLastAccess] - Days since last recall (null for flat boost)
 * @param {number} [recallCount] - Total prior recall count
 * @returns {number} New base strength (capped at 1.0)
 */
function reinforceStrength(currentStrength, daysSinceLastAccess, recallCount) {
  // Backward-compatible: if no spacing info, use flat +0.05
  if (daysSinceLastAccess == null || recallCount == null) {
    return Math.min(1.0, currentStrength + 0.05);
  }
  const boost = computeSpacedBoost(daysSinceLastAccess, recallCount);
  return Math.min(1.0, currentStrength + boost);
}

/**
 * Improve a memory's decay rate after recall (it becomes more forgetting-resistant).
 *
 * Formula: new_decay_rate = decay_rate + 0.10 * (0.999 - decay_rate)
 *
 * @param {number} decayRate - Current daily decay rate
 * @returns {number} Improved decay rate (approaches 0.999 asymptotically)
 */
function improveDecayRate(decayRate) {
  // A rate already above the 0.999 ceiling (a memory created near-permanent)
  // is left alone: moving it toward the ceiling would make it fade faster.
  return Math.max(decayRate, decayRate + 0.10 * (0.999 - decayRate));
}

/**
 * Compute consolidated strength from multiple source memories.
 *
 * @param {number[]} sourceStrengths - Strengths of source memories
 * @returns {number} Consolidated strength (capped at 1.0)
 */
function computeConsolidatedStrength(sourceStrengths) {
  // No sources to consolidate — Math.max(...[]) is -Infinity, so guard explicitly.
  if (!Array.isArray(sourceStrengths) || sourceStrengths.length === 0) return 0;
  const maxStrength = Math.max(...sourceStrengths);
  return Math.min(1.0, maxStrength + 0.15);
}

/**
 * The links as numbered memories, each with the list of its neighbours in link
 * order. A memory with more links than a bit set of the whole graph has words
 * also gets that bit set, so the memory used stays in proportion to the links.
 *
 * @param {Object} edges - associations.edges
 */
function linkGraph(edges) {
  const ids = [];
  const numbers = new Map();
  const numberOf = (id) => {
    let n = numbers.get(id);
    if (n === undefined) { n = ids.length; numbers.set(id, n); ids.push(id); }
    return n;
  };
  const neighbours = [];
  for (const id of Object.keys(edges)) {
    const list = [];
    for (const neighbourId in edges[id]) list.push(numberOf(neighbourId));
    neighbours[numberOf(id)] = list;
  }

  const words = (ids.length + 31) >>> 5;
  const bitSets = neighbours.map((list) => {
    if (list.length <= words) return null;
    const bits = new Int32Array(words);
    for (const n of list) bits[n >>> 5] |= 1 << (n & 31);
    return bits;
  });
  return { ids, numbers, neighbours, bitSets, words };
}

/**
 * Batch-compute spreading activation bonuses for all memories in a single pass.
 *
 * One walk per high-scoring source, collecting the bonus of everything it
 * reaches within maxDepth hops. The first path to reach a memory decides its
 * bonus from that source; the best source wins.
 *
 * Memories stored together often share tags, and then nearly all of them are
 * linked to each other: on the second hop almost every link leads to a memory
 * the walk has already reached. Stepping through those links one by one made
 * the cost grow with the cube of such a group. The last hop therefore compares
 * whole sets of memories, 32 at a time, and only steps to the ones still
 * unreached. Their order within one memory's links cannot matter there, since
 * nothing is reached from them.
 *
 * @param {Object[]} scoredMemories - Array of {id, score}
 * @param {Object} associations - The associations graph
 * @param {number} [maxDepth=2] - Maximum hop depth
 * @returns {Object} Map of memoryId -> spreading activation bonus
 */
function computeSpreadingActivationBatch(scoredMemories, associations, maxDepth = 2) {
  if (!associations || !associations.edges) return {};

  const edges = associations.edges;
  const { ids, numbers, neighbours, bitSets, words } = linkGraph(edges);
  const unreached = new Int32Array(words); // one bit per memory, reset for each source
  const bonuses = {};

  for (const source of scoredMemories) {
    if (source.score <= 0.3) continue;
    const start = numbers.get(source.id);
    if (start === undefined) continue; // no links at all

    unreached.fill(-1);
    unreached[start >>> 5] &= ~(1 << (start & 31));
    let frontier = [{ node: start, accumulator: source.score }];

    for (let hop = 1; hop <= maxDepth; hop++) {
      const lastHop = hop === maxDepth;
      const nextFrontier = [];
      const dampening = Math.pow(0.5, hop);
      for (const { node, accumulator } of frontier) {
        const links = edges[ids[node]];
        const reach = (neighbour) => {
          const id = ids[neighbour];
          const bonus = accumulator * links[id].weight * dampening;
          if (bonus > (bonuses[id] || 0)) bonuses[id] = bonus;
          if (!lastHop) nextFrontier.push({ node: neighbour, accumulator: bonus });
        };

        const bits = lastHop ? bitSets[node] : null;
        if (bits) {
          for (let w = 0; w < words; w++) {
            let found = bits[w] & unreached[w];
            unreached[w] &= ~found;
            for (; found !== 0; found &= found - 1) {
              reach((w << 5) + 31 - Math.clz32(found & -found)); // lowest set bit
            }
          }
          continue;
        }
        for (const neighbour of neighbours[node] || []) {
          const mask = 1 << (neighbour & 31);
          if ((unreached[neighbour >>> 5] & mask) === 0) continue;
          unreached[neighbour >>> 5] &= ~mask;
          reach(neighbour);
        }
      }
      frontier = nextFrontier;
    }
  }

  // Cap at 1.0
  for (const id in bonuses) {
    if (bonuses[id] > 1.0) bonuses[id] = 1.0;
  }

  return bonuses;
}

/**
 * Score and rank a list of memory entries for a given query.
 *
 * @param {Object[]} memories - Array of memory index entries
 * @param {Function} relevanceFn - Function(memory) => relevance score (0.0-1.0)
 * @param {Object} [options] - Optional scoring parameters
 * @param {Object} [options.associations] - Associations graph for spreading activation
 * @param {Object} [options.recallContext] - Current session context for context matching
 * @param {number} [options.relevanceFloor] - Drop memories whose relevance AND
 *   spreading_bonus are both below this floor. Without it, zero-relevance
 *   memories pad the results purely on strength/recency/salience — a query
 *   about things the brain doesn't know still returns confident-looking hits.
 *   Memories rescued by spreading activation survive the floor (associative
 *   recall of low-relevance neighbors is a feature, not noise).
 * @returns {Object[]} Scored and sorted memories (highest first)
 */
/**
 * Recall multiplier for a memory's temporal standing (1 = current).
 *
 * Default mode demotes anything a successor replaced or whose validity window
 * has elapsed. In valid-time travel (`asOf`) the question changes: a memory
 * still inside its window *was* current at that instant, so the supersession
 * demotion is lifted — the fact that it was later replaced is exactly what the
 * query is looking past.
 *
 * The one case that keeps its demotion under asOf is a memory superseded
 * before validity windows existed (`superseded_by` with no `valid_until`):
 * nothing records when it stopped being true, so assuming it was still current
 * would be a guess. Legacy data stays conservative.
 *
 * @param {Object} mem - Memory or index entry
 * @param {Object} ctx - { asOf: number|null, evaluatedAt: number, replacedAfter: number|null }
 *   replacedAfter: the `asKnownOf` instant, when the memory's successor was
 *   recorded after it; otherwise null.
 * @returns {number} Multiplier in (0, 1]
 */
function temporalPenaltyFor(mem, { asOf = null, evaluatedAt = Date.now(), replacedAfter = null } = {}) {
  if (asOf != null) {
    const supersededWithoutWindow = mem.superseded_by && validityOf(mem).until == null && replacedAfter == null;
    return supersededWithoutWindow ? SUPERSEDED_PENALTY : 1;
  }
  // Record-time travel (`asKnownOf`), and the memory was replaced only after
  // that instant: the brain did not know of the replacement then, nor of the
  // end the replacement gave its window. It stands as it stood at the cutoff.
  if (replacedAfter != null) return temporalState(mem, replacedAfter) === 'current' ? 1 : EXPIRED_PENALTY;

  const state = temporalState(mem, evaluatedAt);
  let penalty = 1;
  // A replaced memory whose window is still open is the fact in force until
  // its successor starts ("we move in March"): not demoted before that day.
  const stillInForce = state === 'current' && validityOf(mem).until != null;
  if (mem.superseded_by && !stillInForce) penalty = SUPERSEDED_PENALTY;
  // Not true yet is no more current than no longer true.
  if (state !== 'current') penalty = Math.min(penalty, EXPIRED_PENALTY);
  return penalty;
}

/**
 * Ids of memories that had not taken over yet at `asOf`: a memory recorded
 * after that instant, with no start of its own, that replaced one still in
 * force then. A plain supersede closes the older memory's window at the
 * moment of the replacement; the newer one starts at that same moment.
 *
 * @param {Object[]} memories - Memory entries with ids
 * @param {number} asOf - Epoch ms
 * @returns {Set<string>}
 */
function notYetInForce(memories, asOf) {
  const later = new Set();
  for (const mem of memories) {
    if (!mem.superseded_by || validityOf(mem).until == null || temporalState(mem, asOf) !== 'current') continue;
    later.add(mem.superseded_by);
  }
  const out = new Set();
  for (const mem of memories) {
    if (!later.has(mem.id) || validityOf(mem).from != null) continue;
    const recorded = parseInstant(mem.created);
    if (recorded != null && recorded > asOf) out.add(mem.id);
  }
  return out;
}

function rankMemories(memories, relevanceFn, options = {}) {
  // Defaults for every caller; only the recall evaluation passes others.
  const tuning = options.tuning || TUNING;
  // Guard every term against NaN (e.g. a missing/invalid last_accessed or
  // strength) — a single NaN score sorts non-deterministically and can outrank
  // valid results.
  const fin = (x) => (Number.isFinite(x) ? x : 0);

  // First pass: compute base scores
  const scored = memories.map((mem) => {
    const decayedStrength = fin(computeDecayedStrength(
      mem.strength,
      mem.decay_rate,
      mem.last_accessed,
      !!(mem.stable || mem.pinned) // pinned ⇒ implicitly stable (decay-exempt)
    ));
    const recencyBonus = fin(computeRecencyBonus(mem.last_accessed));
    const relevance = fin(relevanceFn(mem));

    return {
      ...mem,
      decayed_strength: decayedStrength,
      recency_bonus: recencyBonus,
      relevance: relevance,
      spreading_bonus: 0,
      context_match: 0,
    };
  });

  // Second pass: spreading activation (batch — single traversal for all memories)
  if (options.associations) {
    // With a relevanceFloor set (query mode), only query-relevant memories may
    // act as activation SOURCES — matching the cognitive model (the cue
    // activates matching memories, activation spreads along associations).
    // Without it, a strong-but-irrelevant memory spreads on strength/recency
    // alone and its whole clique rescues itself past the floor below.
    const sources = options.relevanceFloor != null
      ? scored.filter((m) => m.relevance >= options.relevanceFloor)
      : scored;
    // Source strength is damped by origin trust: a clique of co-tagged
    // low-trust memories (planted writes auto-link via tag_overlap edges)
    // must not self-amplify past trusted memories through activation alone.
    const scoredSummary = sources.map((m) => ({
      id: m.id,
      score:
        (0.55 * m.relevance + 0.30 * m.decayed_strength + 0.15 * m.recency_bonus) *
        trustFactor(m.origin),
    }));

    const bonuses = computeSpreadingActivationBatch(
      scoredSummary,
      options.associations
    );

    for (const mem of scored) {
      mem.spreading_bonus = bonuses[mem.id] || 0;
    }
  }

  // Third pass: context matching
  if (options.recallContext) {
    for (const mem of scored) {
      if (mem.encoding_context) {
        mem.context_match = computeContextMatch(mem.encoding_context, options.recallContext, tuning);
      }
    }
  }

  // Relevance floor: gate BEFORE final scoring so strength/salience can't
  // carry an unrelated memory into the results (uses raw, unrounded terms).
  const floor = options.relevanceFloor;
  const relevanceGated = floor != null
    ? scored.filter((mem) => mem.relevance >= floor || mem.spreading_bonus >= floor)
    : scored;

  // Bitemporal gates. Both are point-in-time *filters*, not demotions: an
  // as-of query asks what the world looked like at an instant, and a memory
  // outside that instant is not a weaker answer — it is not an answer.
  //   asOf       (valid time)  — the fact was true then
  //   asKnownOf  (record time) — the brain had recorded it by then
  // Passing both reconstructs what the brain believed, and when.
  const asOf = parseInstant(options.asOf);
  const asKnownOf = parseInstant(options.asKnownOf);
  let gated = relevanceGated;
  if (asOf != null) {
    const later = notYetInForce(scored, asOf);
    gated = gated.filter((mem) => temporalState(mem, asOf) === 'current' && !later.has(mem.id));
  }
  if (asKnownOf != null) {
    gated = gated.filter((mem) => {
      const recorded = parseInstant(mem.created);
      // A memory with no parseable record time can't be proven to post-date
      // the cutoff, so it stays — dropping it would silently lose legacy data.
      return recorded == null || recorded <= asKnownOf;
    });
  }

  // In record-time travel, a replacement recorded after the cutoff had not
  // happened yet. Only a successor that is in this ranking counts: one that
  // cannot be seen leaves the older memory as it is.
  const recordedAt = asKnownOf != null ? new Map(scored.map((mem) => [mem.id, parseInstant(mem.created)])) : null;
  const replacedAfterCutoff = (mem) => recordedAt != null && mem.superseded_by != null
    && recordedAt.get(mem.superseded_by) != null && recordedAt.get(mem.superseded_by) > asKnownOf;

  // The instant "current" is judged against: the as-of instant in valid-time
  // travel, otherwise now.
  const evaluatedAt = asOf != null ? asOf : Date.now();

  // Final score
  return gated
    .map((mem) => {
      const extras = {};
      if (mem.spreading_bonus > 0) extras.spreadingBonus = mem.spreading_bonus;
      if (mem.context_match > 0) extras.contextMatch = mem.context_match;
      if (mem.salience != null) extras.salience = mem.salience;

      // Origin trust multiplies the composite: trust bounds entrenchment and
      // volume, not relevance — a clearly more relevant low-trust memory can
      // still win, but it can't win on bulk. Missing origin weighs as the
      // memorize default, so legacy memories keep their relative order.
      // Temporal invalidation. Two signals say "no longer current": an explicit
      // successor (`superseded_by`) and an elapsed validity window
      // (`valid_until`). Take the strongest single penalty, never the product —
      // a memory carrying both is one stale fact, not two. Demote, don't drop:
      // the successor wins, but "this was true until X" stays answerable.
      const temporalPenalty = temporalPenaltyFor(mem, { asOf, evaluatedAt, replacedAfter: replacedAfterCutoff(mem) ? asKnownOf : null });

      const score = fin(computeRecallScore(
        mem.relevance,
        mem.decayed_strength,
        mem.recency_bonus,
        extras,
        tuning
      )) * trustFactor(mem.origin) * temporalPenalty;

      return {
        ...mem,
        // Standing at the instant this ranking was judged against, so callers
        // can flag a stale fact without re-deriving the window.
        temporal_state: temporalState(mem, evaluatedAt),
        decayed_strength: Math.round(mem.decayed_strength * 1000) / 1000,
        recency_bonus: Math.round(mem.recency_bonus * 1000) / 1000,
        relevance: Math.round(mem.relevance * 1000) / 1000,
        spreading_bonus: Math.round(mem.spreading_bonus * 1000) / 1000,
        context_match: Math.round(mem.context_match * 1000) / 1000,
        score: Math.round(score * 1000) / 1000,
      };
    })
    // Deterministic order: score desc, then id asc to break ties (scores are
    // rounded to 3dp, which manufactures ties at scale).
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

module.exports = {
  computeDecayedStrength,
  computeRecencyBonus,
  computeRecallScore,
  reinforceStrength,
  computeConsolidatedStrength,
  rankMemories,
  // Phase 1: Spreading Activation
  computeSpreadingActivation,
  computeSpreadingActivationBatch,
  discoverViaActivation,
  // Phase 2: Context & Spaced Reinforcement
  computeContextMatch,
  projectKey,
  computeSpacedBoost,
  improveDecayRate,
  // Bitemporal validity (see src/temporal.js)
  temporalPenaltyFor,
  SUPERSEDED_PENALTY,
};
