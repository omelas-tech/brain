'use strict';
/**
 * Numbers from a run: rates by group, the relevance-floor table, latency, and
 * the difference to a baseline.
 */

const SIZE_ORDER = ['tiny', 'small', 'medium', 'large', 'focus'];
const FLOORS = [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5];

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
const mean = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

function percentile(xs, p) {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

/** Rates of one group of evaluations. */
function rates(rows) {
  const find = rows.filter((r) => r.kind === 'find');
  const none = rows.filter((r) => r.kind === 'none');
  const within = (n) => {
    // Share of wanted memories found within the first n results.
    let wanted = 0;
    let got = 0;
    for (const r of find) {
      for (const key of r.required) {
        wanted++;
        if (r.ranks[key] != null && r.ranks[key] <= n) got++;
      }
    }
    return pct(got, wanted);
  };
  return {
    cases: rows.length,
    passed: rows.filter((r) => r.pass).length,
    pass_rate: pct(rows.filter((r) => r.pass).length, rows.length),
    find_cases: find.length,
    recall_at_1: within(1),
    recall_at_3: within(3),
    recall_at_5: within(5),
    recall_at_10: within(10),
    mrr: find.length ? Math.round((find.reduce((a, r) => a + (r.first_hit ? 1 / r.first_hit : 0), 0) / find.length) * 1000) / 1000 : null,
    // Unwanted results among the first k of a case that should find something.
    noise_per_find: mean(find.map((r) => r.noise)),
    clean_find_rate: pct(find.filter((r) => r.noise === 0).length, find.length),
    none_cases: none.length,
    // Share of "nothing should come back" cases where nothing came back.
    quiet_rate: pct(none.filter((r) => r.noise === 0).length, none.length),
    noise_per_none: mean(none.map((r) => r.noise)),
  };
}

function groupBy(rows, keyOf) {
  const out = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(row);
  }
  return out;
}

/** rows × sizes table of rates for one facet (category, language, surface). */
function matrix(rows, facet, sizes) {
  const out = {};
  for (const [name, group] of [...groupBy(rows, (r) => r[facet])].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
    out[name] = { all: rates(group) };
    for (const size of sizes) out[name][size] = rates(group.filter((r) => r.size === size));
  }
  return out;
}

/**
 * What a higher relevance floor would do, everything else unchanged. For each
 * floor: how many cases that pass now would lose a wanted memory (its
 * relevance is under the floor), and how many "nothing should come back"
 * cases that fail now would become quiet (all their noise is under it).
 * Results that come back by date carry no relevance and are left out.
 */
function floorSweep(rows) {
  const judged = rows.filter((r) => !r.by_date);
  const passingFinds = judged.filter((r) => r.kind === 'find' && r.pass && r.wanted_min_relevance != null);
  const noisyNones = judged.filter((r) => r.kind === 'none' && r.noise > 0 && r.noise_max_relevance != null);
  const noisyFinds = judged.filter((r) => r.kind === 'find' && r.noise > 0);
  return FLOORS.map((floor) => ({
    floor,
    finds_lost: passingFinds.filter((r) => r.wanted_min_relevance < floor).length,
    finds_passing: passingFinds.length,
    nones_fixed: noisyNones.filter((r) => r.noise_max_relevance < floor).length,
    nones_noisy: noisyNones.length,
    noise_removed: noisyFinds.reduce((a, r) => a + r.results.filter((x) => x.noise && x.rank <= r.k && (x.relevance ?? 1) < floor).length, 0),
    noise_total: noisyFinds.reduce((a, r) => a + r.noise, 0),
  }));
}

function latency(rows, sizes) {
  const out = {};
  for (const size of sizes) {
    const ms = rows.filter((r) => r.size === size && !r.gate).map((r) => r.ms);
    out[size] = { p50: percentile(ms, 50), p95: percentile(ms, 95), max: ms.length ? Math.max(...ms) : null };
  }
  return out;
}

function summarize(rows, brains) {
  const sizes = SIZE_ORDER.filter((s) => rows.some((r) => r.size === s));
  return {
    sizes,
    brains: Object.fromEntries(brains.map((b) => [b.size, { memories: b.count, visible: b.visible }])),
    overall: { all: rates(rows), ...Object.fromEntries(sizes.map((s) => [s, rates(rows.filter((r) => r.size === s))])) },
    by_category: matrix(rows, 'cat', sizes),
    by_language: matrix(rows, 'lang', sizes),
    by_surface: matrix(rows, 'surface', sizes),
    floor_sweep: { explicit: floorSweep(rows.filter((r) => r.surface === 'explicit')), prompt: floorSweep(rows.filter((r) => r.surface === 'prompt')) },
    latency_ms: latency(rows, sizes),
  };
}

const keyOf = (row) => `${row.id}@${row.size}`;

/** The part of a run that a later run is compared with. */
function toBaseline(run) {
  const cases = {};
  for (const row of run.rows) {
    cases[keyOf(row)] = { pass: row.pass, ranks: row.ranks, returned: row.returned, noise: row.noise };
  }
  return { version: 1, engine: run.engine, fingerprint: run.fingerprint, overall: run.summary.overall, cases };
}

/** What changed between a baseline and this run, case by case. */
function compare(baseline, rows) {
  const out = { regressions: [], fixes: [], rank_worse: [], rank_better: [], noisier: [], quieter: [], added: [], missing: [] };
  const seen = new Set();
  for (const row of rows) {
    const key = keyOf(row);
    seen.add(key);
    const before = baseline.cases[key];
    if (!before) { out.added.push({ key, pass: row.pass }); continue; }
    if (before.pass && !row.pass) out.regressions.push({ key, reasons: row.reasons });
    else if (!before.pass && row.pass) out.fixes.push({ key });
    const moved = [];
    for (const [mem, rank] of Object.entries(row.ranks)) {
      const was = before.ranks ? before.ranks[mem] : undefined;
      if (was === undefined || was === rank) continue;
      moved.push({ memory: mem, from: was, to: rank });
    }
    const worse = moved.filter((m) => m.to == null || (m.from != null && m.to > m.from));
    const better = moved.filter((m) => m.from == null || (m.to != null && m.to < m.from));
    if (worse.length) out.rank_worse.push({ key, moved: worse });
    if (better.length) out.rank_better.push({ key, moved: better });
    if (row.noise > before.noise) out.noisier.push({ key, from: before.noise, to: row.noise });
    if (row.noise < before.noise) out.quieter.push({ key, from: before.noise, to: row.noise });
  }
  return out;
}

module.exports = { SIZE_ORDER, FLOORS, rates, summarize, toBaseline, compare, keyOf, pct };
