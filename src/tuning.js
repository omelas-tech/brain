'use strict';
/**
 * The numbers recall is tuned by, in one place.
 *
 * DEFAULTS are what every user gets. Nothing reads other values from a config
 * file, an environment variable or a command-line flag: the only way in is the
 * fourth argument of `computeRecall` (bin/recall.js), which the recall
 * evaluation (benchmark/recall-eval) uses to try a setting before it becomes a
 * default. To change recall for users, change a default here, with the
 * evaluation's numbers in the commit.
 */

const DEFAULTS = Object.freeze({
  // A memory below this relevance (and with no spreading bonus above it) is
  // not returned for a query.
  relevance_floor: 0.05,
  // The floor for recalls nobody asked for (the prompt hook, `ambient`), where
  // a weak match is more often noise than help. null: the same as
  // relevance_floor.
  ambient_relevance_floor: 0.15,

  // For recalls nobody asked for: the words a memory shares with the prompt
  // must carry at least this much information, where 1 is one word that a
  // single memory uses and a word half the brain uses counts for little.
  // 0: no such bar. Brains under 50 memories are exempt (src/tfidf.js).
  // From 0.4 to 0.85 it quiets prompts in the main suite and breaks nothing,
  // also in the brains about one subject. At 0.75 the held-out set lost a
  // real question whose memory shares one word with it ("which platform is
  // the shop on now?": the memory says Shopify, not platform); at 0.6 it lost
  // none. On a real brain 0.6 hid 105 of 1,615 memories shown for 600 prompts,
  // about nine in ten of them unrelated.
  ambient_min_match_mass: 0.6,

  // Weights of the base score, renormalized over the terms a memory has.
  w_relevance: 0.38,
  w_strength: 0.18,
  w_recency: 0.08,
  w_salience: 0.08,
  // Bonuses added on top of the base, as a share of what it leaves below 1.
  w_spreading: 0.14,
  w_context: 0.14,

  // What a context match is made of.
  context_project: 0.3,
  context_topics: 0.4,
  context_task: 0.3,

  // BM25: term-frequency saturation and length normalization.
  bm25_k1: 1.5,
  bm25_b: 0.75,
  // Relevance is scaled by query coverage raised to this power. Above 1, a
  // memory that matches a small part of the query loses more.
  coverage_power: 1,
  // Words dropped from a query before matching (the index keeps them).
  query_stopwords: Object.freeze([]),
});

/**
 * DEFAULTS with `overrides` on top. An unknown name or a value of the wrong
 * kind is an error: a misspelt setting must not pass for an experiment.
 */
function resolveTuning(overrides) {
  if (overrides == null) return DEFAULTS;
  if (typeof overrides !== 'object' || Array.isArray(overrides)) throw new TypeError('tuning must be an object');
  const out = { ...DEFAULTS };
  for (const [name, value] of Object.entries(overrides)) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, name)) {
      throw new Error(`Unknown tuning setting "${name}". Settings: ${Object.keys(DEFAULTS).join(', ')}`);
    }
    if (name === 'query_stopwords') {
      if (!Array.isArray(value) || value.some((w) => typeof w !== 'string')) throw new TypeError('query_stopwords must be a list of words');
    } else if (name === 'ambient_relevance_floor' && value === null) {
      // the same as relevance_floor
    } else if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`${name} must be a number of 0 or more`);
    }
    out[name] = value;
  }
  return Object.freeze(out);
}

module.exports = { DEFAULTS, resolveTuning };
