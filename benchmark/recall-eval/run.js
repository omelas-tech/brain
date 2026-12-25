#!/usr/bin/env node
'use strict';
/**
 * Recall evaluation: ask the fixed set of questions in ./cases of brains of
 * four sizes and report how often recall brings back what it should, and how
 * often it stays quiet when it should. No model, no network, no cost.
 *
 *   node benchmark/recall-eval/run.js                 every case, every size
 *   node benchmark/recall-eval/run.js --quick         tiny and small only (seconds)
 *   node benchmark/recall-eval/run.js --cat temporal  one category (comma-separated for more)
 *   node benchmark/recall-eval/run.js --case para-bread --size medium
 *                                                     one case in full: every result and its score parts
 *   node benchmark/recall-eval/run.js --update-baseline
 *                                                     accept this run as the new baseline
 *
 * Exit code 1 when a case that passed in the baseline fails now, so a deploy
 * script can stop on it. See README.md.
 */

const fs = require('fs');
const path = require('path');

const { buildBrain, fingerprint, SIZES } = require('./lib/build');
const { evaluate, neededKeys, loadHook } = require('./lib/evaluate');
const { summarize, toBaseline, compare, SIZE_ORDER } = require('./lib/summary');
const report = require('./lib/report');
const { CORE } = require('./corpus/core');

const ROOT = path.resolve(__dirname, '..', '..');
const BASELINE = path.join(__dirname, 'baseline.json');
const RESULTS = path.join(__dirname, 'results');

function parseArgs(argv) {
  const args = { sizes: null, cats: null, cases: null, surface: null, lang: null, quick: false, verbose: false,
    update: false, baseline: BASELINE, compare: true, rebuild: false, out: RESULTS, label: null, failUnder: null, help: false };
  const csv = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--size' || a === '--sizes') args.sizes = csv(argv[++i]);
    else if (a === '--cat') args.cats = csv(argv[++i]);
    else if (a === '--case') args.cases = csv(argv[++i]);
    else if (a === '--surface') args.surface = argv[++i];
    else if (a === '--lang') args.lang = argv[++i];
    else if (a === '--quick') args.quick = true;
    else if (a === '--verbose' || a === '-v') args.verbose = true;
    else if (a === '--update-baseline') args.update = true;
    else if (a === '--baseline') args.baseline = path.resolve(argv[++i]);
    else if (a === '--no-baseline') args.compare = false;
    else if (a === '--rebuild') args.rebuild = true;
    else if (a === '--out') args.out = path.resolve(argv[++i]);
    else if (a === '--label') args.label = argv[++i];
    else if (a === '--fail-under') args.failUnder = Number(argv[++i]);
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unknown option ${a}. See --help.`);
  }
  return args;
}

const HELP = `Recall evaluation

  --quick               tiny and small brains only
  --size a,b            sizes to run: ${Object.keys(SIZES).join(', ')} (default: all)
  --cat a,b             only these categories
  --case id,id          only these cases, printed in full
  --surface s           explicit | prompt
  --lang l              only cases asked in this language (en, tr, de, es, ja, ru)
  --verbose             print every failing case with its reasons
  --update-baseline     write this run to baseline.json
  --baseline <file>     compare with another saved run or baseline
  --no-baseline         do not compare
  --label <name>        also keep this run as results/<name>.json
  --fail-under <n>      exit 1 when the overall pass rate is below n percent
  --rebuild             build the brains again instead of using the cached ones
  --out <dir>           where the report goes (default: benchmark/recall-eval/results)`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return 0; }

  const all = require('./cases');
  const ids = new Set();
  for (const spec of all) {
    if (ids.has(spec.id)) throw new Error(`Two cases are called "${spec.id}"`);
    ids.add(spec.id);
  }
  const cases = all
    .map((spec) => ({ surface: 'explicit', lang: 'en', ...spec }))
    .filter((spec) => !args.cats || args.cats.includes(spec.cat))
    .filter((spec) => !args.cases || args.cases.includes(spec.id))
    .filter((spec) => !args.surface || spec.surface === args.surface)
    .filter((spec) => !args.lang || spec.lang === args.lang);
  if (!cases.length) throw new Error('No case matches these filters.');
  const partial = cases.length !== all.length;

  const sizes = (args.sizes || (args.quick ? ['tiny', 'small'] : SIZE_ORDER)).filter((s) => SIZE_ORDER.includes(s));
  if (!sizes.length) throw new Error(`No such size. Sizes: ${SIZE_ORDER.join(', ')}`);

  const hook = await loadHook();
  const hiddenKeys = new Set(CORE.filter((mem) => mem.hidden).map((mem) => mem.key));

  const rows = [];
  const brains = [];
  for (const size of sizes) {
    const brain = buildBrain(size, { rebuild: args.rebuild, log: (line) => process.stderr.write(`${line}\n`) });
    brains.push(brain);
    if (brain.built) process.stderr.write(`built ${size}: ${brain.count} memories in ${(brain.ms / 1000).toFixed(1)} s\n`);
    // Loaded after the clock is in place; the engine is the code of this checkout.
    const { computeRecall } = require(path.join(ROOT, 'bin', 'recall.js'));
    const { readConfig } = require(path.join(ROOT, 'src', 'index-manager.js'));
    const env = { computeRecall, hook, hiddenKeys, promptTop: Number(readConfig().prompt_recall_top) || 3 };
    computeRecall({ query: 'warm up', top: 1 }); // the first call may rebuild the search index
    for (const spec of cases) {
      if (neededKeys(spec).some((key) => !brain.ids[key])) continue; // its memories are not in this brain
      const row = evaluate(spec, brain, env);
      rows.push({ ...row, cat: spec.cat, lang: spec.lang, surface: spec.surface, query: spec.query, note: spec.note,
        opts: spec.opts, by_date: Boolean(spec.opts && (spec.opts.order || spec.opts.from || spec.opts.to)) });
    }
  }

  const run = {
    engine: require(path.join(ROOT, 'package.json')).version,
    fingerprint: fingerprint(),
    evaluated_at: '2027-01-15T12:00:00.000Z (the suite runs on a fixed clock)',
    filters: partial || args.sizes || args.quick ? { cats: args.cats, cases: args.cases, surface: args.surface, lang: args.lang, sizes } : null,
    summary: summarize(rows, brains),
    rows,
  };

  let diff = null;
  if (args.compare && !args.update && fs.existsSync(args.baseline)) {
    const saved = JSON.parse(fs.readFileSync(args.baseline, 'utf-8'));
    const baseline = saved.cases ? saved : toBaseline(saved);
    diff = compare(baseline, rows);
    diff.baseline_engine = baseline.engine;
    diff.baseline_overall = baseline.overall && baseline.overall.all;
  }

  report.terminal(run, diff, { verbose: args.verbose, full: Boolean(args.cases) });

  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(path.join(args.out, 'latest.json'), JSON.stringify(run, null, 1));
  fs.writeFileSync(path.join(args.out, 'latest.html'), report.html(run, diff));
  if (args.label) fs.writeFileSync(path.join(args.out, `${args.label}.json`), JSON.stringify(run, null, 1));
  console.log(`\nReport: ${path.join(args.out, 'latest.html')}`);
  console.log(`Data:   ${path.join(args.out, 'latest.json')}`);

  if (args.update) {
    if (run.filters) throw new Error('A baseline is the whole suite: run --update-baseline without filters.');
    fs.writeFileSync(args.baseline, `${JSON.stringify(toBaseline(run), null, 1)}\n`);
    console.log(`Baseline written: ${args.baseline}`);
  }

  if (rows.some((r) => r.reasons.some((x) => x.startsWith('crashed')))) return 1;
  if (diff && diff.regressions.length) return 1;
  if (args.failUnder != null && run.summary.overall.all.pass_rate < args.failUnder) return 1;
  return 0;
}

main().then((code) => process.exit(code), (err) => {
  console.error(err.message);
  process.exit(2);
});
