#!/usr/bin/env node
'use strict';
/**
 * Try a range of values for one setting of the recall engine (src/tuning.js)
 * and show what each value buys and costs, case by case, against the engine's
 * defaults. Nothing in the engine changes; no model, no network, no cost.
 *
 *   node benchmark/recall-eval/sweep.js --param ambient_relevance_floor --values 0.1,0.15,0.2,0.25,0.3
 *   node benchmark/recall-eval/sweep.js --param w_context --values 0.2,0.3,0.4 --size medium,large --cat context
 *   node benchmark/recall-eval/sweep.js --param coverage_power --values 1.5,2 --set relevance_floor=0.1
 *
 * A sweep runs on the main suite only. The held-out set is for the one value
 * you decide on: `run.js --holdout --set name=value`.
 */

const fs = require('fs');
const path = require('path');

const { casesOf, sizesOf, parseTuning, runSuite } = require('./lib/suite');
const { rates, keyOf } = require('./lib/summary');

const RESULTS = path.join(__dirname, 'results');

function parseArgs(argv) {
  const args = { param: null, values: [], set: [], sizes: null, cats: null, surface: null, quick: false, verbose: false, out: RESULTS };
  const csv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--param') args.param = argv[++i];
    else if (a === '--values') args.values = csv(argv[++i]);
    else if (a === '--set') args.set.push(argv[++i]);
    else if (a === '--size' || a === '--sizes') args.sizes = csv(argv[++i]);
    else if (a === '--cat') args.cats = csv(argv[++i]);
    else if (a === '--surface') args.surface = argv[++i];
    else if (a === '--quick') args.quick = true;
    else if (a === '--verbose' || a === '-v') args.verbose = true;
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--holdout') throw new Error('A sweep does not run on the held-out set: that would be tuning on it. Pick a value here, then run.js --holdout --set name=value.');
    else throw new Error(`Unknown option ${a}. See the top of sweep.js.`);
  }
  if (!args.param || !args.values.length) throw new Error('Usage: sweep.js --param <name> --values a,b,c [--set name=value] [--size s] [--cat c] [--surface s] [--quick] [--verbose]');
  return args;
}

const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : '   –  ');

/** The few numbers a setting is judged by. */
function digest(rows) {
  const find = rows.filter((r) => r.kind === 'find');
  const none = rows.filter((r) => r.kind === 'none');
  const ok = (list) => list.filter((r) => r.pass).length;
  return { n: rows.length, passed: ok(rows), find: find.length, find_passed: ok(find), none: none.length, none_passed: ok(none),
    mrr: rates(rows).mrr };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const fixed = parseTuning(args.set) || {};
  const cases = casesOf('main')
    .filter((spec) => !args.cats || args.cats.includes(spec.cat))
    .filter((spec) => !args.surface || spec.surface === args.surface);
  if (!cases.length) throw new Error('No case matches these filters.');
  const sizes = sizesOf('main', args.sizes, args.quick);
  const log = (line) => process.stderr.write(`${line}\n`);

  // The reference is the engine as it ships, asked the same cases.
  const base = await runSuite({ sizes, cases, log });
  const baseByKey = new Map(base.rows.map((r) => [keyOf(r), r]));

  const points = [];
  for (const raw of args.values) {
    const tuning = { ...fixed, ...parseTuning([`${args.param}=${raw}`]) };
    const { rows } = await runSuite({ sizes, cases, tuning, log });
    const fixedNow = rows.filter((r) => r.pass && !baseByKey.get(keyOf(r)).pass);
    const broken = rows.filter((r) => !r.pass && baseByKey.get(keyOf(r)).pass);
    points.push({ value: raw, tuning, ...digest(rows), fixed: fixedNow.map(keyOf), broken: broken.map(keyOf),
      broken_detail: broken.map((r) => ({ case: keyOf(r), cat: r.cat, reasons: r.reasons })) });
  }

  const b = digest(base.rows);
  const also = Object.keys(fixed).length ? `, with ${Object.entries(fixed).map(([k, v]) => `${k}=${v}`).join(' ')}` : '';
  console.log(`\nSweep of ${args.param}${also}: ${cases.length} cases on ${sizes.join(', ')} (${b.n} evaluations)\n`);
  console.log('  value       passed    finds     quiet     MRR     fixed  broken');
  const line = (label, d, f, br) => console.log(`  ${String(label).padEnd(10)}  ${pct(d.passed, d.n).padStart(6)}    ${pct(d.find_passed, d.find).padStart(6)}    ${pct(d.none_passed, d.none).padStart(6)}    ${d.mrr.toFixed(3)}   ${String(f).padStart(4)}   ${String(br).padStart(4)}`);
  line('default', b, '', '');
  for (const pt of points) line(pt.value, pt, pt.fixed.length, pt.broken.length);
  console.log('\n  finds: cases that want a memory and got it.  quiet: cases that want nothing and got nothing.');
  console.log('  fixed / broken: evaluations that pass now and failed with the defaults, and the reverse.');

  if (args.verbose) {
    for (const pt of points) {
      if (!pt.broken.length) continue;
      console.log(`\n  ${args.param}=${pt.value} breaks:`);
      for (const d of pt.broken_detail) console.log(`    ${d.case.padEnd(34)} ${d.reasons[0]}`);
    }
  }

  fs.mkdirSync(args.out, { recursive: true });
  const file = path.join(args.out, `sweep-${args.param}.json`);
  fs.writeFileSync(file, JSON.stringify({ param: args.param, fixed, sizes, filters: { cats: args.cats, surface: args.surface }, default: b, points }, null, 1));
  console.log(`\nData: ${file}`);
  return 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(err.message);
  process.exit(2);
});
