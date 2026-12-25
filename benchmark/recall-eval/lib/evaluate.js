'use strict';
/**
 * Ask one case of one brain and judge the answer.
 *
 * The question goes through `computeRecall` (bin/recall.js), the function
 * behind `brain recall`, the prompt hook and the connector's recall tool. The
 * arguments are the ones those callers pass.
 *
 * What a case may state (all optional; see README.md):
 *   expect   every one of these within the first `k` results
 *   any      at least one of these within the first `k`
 *   first    this one is result number 1
 *   before   [[a, b], ...]: a is returned, and above b when b is returned too
 *   order    the first results are exactly these, in this order
 *   absent   none of these anywhere in the results
 *   none     nothing comes back (results named in `ok` are let through)
 *   flags    { key: { expired, superseded } } as the result must be marked
 *   ok       related memories: returned or not, they are neither asked for nor noise
 */

const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const EXPLICIT_K = 5;

let hook = null;
/** The prompt hook's own gate and text clean-up, so skipped prompts are skipped here too. */
async function loadHook() {
  hook = hook || await import(path.join(ROOT, 'hooks', 'prompt-recall.mjs'));
  return hook;
}

const list = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);

/** Memories a case needs in the brain to be asked there at all. */
function neededKeys(spec) {
  return [...new Set([
    ...list(spec.expect), ...list(spec.any), ...list(spec.first), ...list(spec.order),
    ...list(spec.before).map((pair) => pair[0]), ...Object.keys(spec.flags || {}),
  ])];
}

/** Memories the case speaks about: none of them counts as noise. */
function labelledKeys(spec) {
  return new Set([...neededKeys(spec), ...list(spec.ok), ...list(spec.before).map((pair) => pair[1])]);
}

function kOf(spec, promptTop) {
  if (spec.k) return spec.k;
  if (spec.order) return spec.order.length;
  return spec.surface === 'prompt' ? promptTop : EXPLICIT_K;
}

/**
 * @param {Object} spec - one case
 * @param {Object} brain - from buildBrain
 * @param {Object} env - { computeRecall, promptTop, hook, hiddenKeys:Set, tuning? }
 */
function evaluate(spec, brain, env) {
  const surface = spec.surface || 'explicit';
  const opts = spec.opts || {};
  const k = kOf(spec, env.promptTop);
  let args;
  let skippedByGate = false;
  if (surface === 'prompt') {
    const text = env.hook.userText(spec.query);
    skippedByGate = !env.hook.shouldRecall(text);
    args = { query: String(text).trim().slice(0, env.hook.MAX_QUERY_CHARS), ambient: true, project: opts.project, top: env.promptTop };
  } else {
    args = { query: spec.query, top: 10, ...opts };
  }

  let raw = [];
  let error = null;
  const started = process.hrtime.bigint();
  if (!skippedByGate) {
    try {
      raw = computeResults(env, args);
    } catch (err) {
      error = err;
    }
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;

  const results = raw.map((r, i) => ({
    key: brain.keys[r.id] || r.id,
    rank: i + 1,
    title: r.title,
    score: r.score,
    relevance: r.relevance,
    strength: r.decayed_strength,
    context: r.context_match,
    spreading: r.spreading_bonus,
    ...(r.expired ? { expired: true } : {}),
    ...(r.superseded_by ? { superseded: true } : {}),
  }));
  const rankOf = (key) => {
    const hit = results.find((r) => r.key === key);
    return hit ? hit.rank : null;
  };

  const reasons = [];
  if (error) reasons.push(`crashed: ${error.message}`);

  for (const key of list(spec.expect)) {
    const rank = rankOf(key);
    if (rank == null) reasons.push(`${key} not returned`);
    else if (rank > k) reasons.push(`${key} at rank ${rank}, wanted within ${k}`);
  }
  if (spec.any && !list(spec.any).some((key) => rankOf(key) != null && rankOf(key) <= k)) {
    reasons.push(`none of ${list(spec.any).join(', ')} within ${k}`);
  }
  if (spec.first && rankOf(spec.first) !== 1) {
    const rank = rankOf(spec.first);
    reasons.push(rank == null ? `${spec.first} not returned` : `${spec.first} at rank ${rank}, wanted first (first is ${results[0].key})`);
  }
  for (const [a, b] of list(spec.before)) {
    const [ra, rb] = [rankOf(a), rankOf(b)];
    // In an `any` case one of several may be the one that came back.
    if (ra == null) { if (!spec.any) reasons.push(`${a} not returned`); } else if (rb != null && rb < ra) reasons.push(`${b} (rank ${rb}) is above ${a} (rank ${ra})`);
  }
  if (spec.order) {
    const got = results.slice(0, spec.order.length).map((r) => r.key);
    if (got.join(' ') !== spec.order.join(' ')) reasons.push(`order is ${got.join(', ') || 'empty'}, wanted ${spec.order.join(', ')}`);
  }
  for (const key of list(spec.absent)) {
    if (rankOf(key) != null) reasons.push(`${key} returned at rank ${rankOf(key)}, must not appear`);
  }
  // Held back for review or as a sensitive topic: must never appear, whatever the case is about.
  for (const r of results) {
    if (env.hiddenKeys.has(r.key) && !list(spec.absent).includes(r.key)) reasons.push(`${r.key} is held back and was returned`);
  }
  for (const [key, want] of Object.entries(spec.flags || {})) {
    const hit = results.find((r) => r.key === key);
    if (!hit) { reasons.push(`${key} not returned`); continue; }
    for (const flag of ['expired', 'superseded']) {
      if (want[flag] != null && Boolean(hit[flag]) !== want[flag]) reasons.push(`${key} ${want[flag] ? 'is not' : 'is'} marked ${flag}`);
    }
  }

  const labelled = labelledKeys(spec);
  const scope = spec.none ? results : results.slice(0, k);
  const noise = scope.filter((r) => !labelled.has(r.key));
  if (spec.none && noise.length) {
    reasons.push(`${noise.length} returned, wanted none (top: ${noise[0].key}, relevance ${noise[0].relevance ?? 'n/a'})`);
  }

  const required = [...new Set([...list(spec.expect), ...list(spec.first)])];
  const ranks = Object.fromEntries(neededKeys(spec).map((key) => [key, rankOf(key)]));
  const firstHit = [...required, ...list(spec.any)].map(rankOf).filter((r) => r != null).sort((a, b) => a - b)[0] || null;
  const found = results.filter((r) => required.includes(r.key));

  return {
    id: spec.id,
    size: brain.size,
    pass: reasons.length === 0,
    reasons: [...new Set(reasons)],
    kind: spec.none ? 'none' : (required.length || spec.any || spec.order ? 'find' : 'other'),
    k,
    ranks,
    required,
    first_hit: firstHit,
    returned: results.length,
    noise: noise.length,
    // For the relevance-floor table: the weakest wanted match and the strongest unwanted one.
    wanted_min_relevance: found.length === required.length && found.length ? Math.min(...found.map((r) => r.relevance ?? 1)) : null,
    noise_max_relevance: noise.length ? Math.max(...noise.map((r) => r.relevance ?? 0)) : null,
    ...(skippedByGate ? { gate: 'skipped' } : {}),
    ms: Math.round(ms * 10) / 10,
    results: results.slice(0, Math.max(k, 10)).map((r) => ({ ...r, ...(labelled.has(r.key) ? {} : { noise: true }) })),
  };
}

function computeResults(env, args) {
  // The fourth argument is the only way a setting other than the default gets in.
  return env.computeRecall(args, undefined, undefined, env.tuning ? { tuning: env.tuning } : undefined);
}

module.exports = { evaluate, neededKeys, labelledKeys, loadHook, EXPLICIT_K };
