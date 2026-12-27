'use strict';
/**
 * Run a list of cases against the brains of one set. Shared by run.js (one
 * run, compared with the baseline) and sweep.js (one run per value of a
 * setting).
 */

const path = require('path');

const { buildBrain, setOf } = require('./build');
const { evaluate, neededKeys, loadHook } = require('./evaluate');
const { resolveTuning } = require('../../../src/tuning');

const ROOT = path.resolve(__dirname, '..', '..', '..');

/** Every case of a set, with the defaults filled in. Two cases may not share a name. */
function casesOf(set) {
  const all = set === 'holdout' ? require('../cases/holdout') : require('../cases');
  const ids = new Set();
  for (const spec of all) {
    if (ids.has(spec.id)) throw new Error(`Two cases are called "${spec.id}"`);
    ids.add(spec.id);
  }
  return all.map((spec) => ({ surface: 'explicit', lang: 'en', ...spec }));
}

function sizesOf(set, wanted, quick) {
  const all = Object.keys(setOf(set).sizes);
  const sizes = (wanted || (quick ? all.filter((s) => s === 'tiny' || s === 'small') : all)).filter((s) => all.includes(s));
  if (!sizes.length) throw new Error(`No such size. Sizes: ${all.join(', ')}`);
  return sizes;
}

/**
 * "name=value" pairs into a tuning object. A number, or for query_stopwords a
 * comma-separated list of words.
 */
function parseTuning(pairs) {
  if (!pairs || !pairs.length) return null;
  const out = {};
  for (const pair of pairs) {
    const at = pair.indexOf('=');
    if (at < 1) throw new Error(`--set wants name=value, got "${pair}"`);
    const [name, raw] = [pair.slice(0, at), pair.slice(at + 1)];
    out[name] = name === 'query_stopwords' ? raw.split(',').map((w) => w.trim()).filter(Boolean) : Number(raw);
  }
  resolveTuning(out); // an unknown name or a bad value stops here
  return out;
}

/**
 * @param {Object} o
 * @param {string} [o.set] - main | holdout
 * @param {string[]} o.sizes
 * @param {Object[]} o.cases
 * @param {Object|null} [o.tuning] - settings to try in place of the defaults
 * @returns {Promise<{ rows: Object[], brains: Object[] }>}
 */
async function runSuite({ set = 'main', sizes, cases, tuning = null, rebuild = false, log = () => {} }) {
  const hook = await loadHook();
  const hiddenKeys = new Set([...setOf(set).core, ...setOf(set).focus].filter((mem) => mem.hidden).map((mem) => mem.key));
  const rows = [];
  const brains = [];
  for (const size of sizes) {
    const brain = buildBrain(size, { set, rebuild, log });
    brains.push(brain);
    if (brain.built) log(`built ${set === 'main' ? '' : `${set} `}${size}: ${brain.count} memories in ${(brain.ms / 1000).toFixed(1)} s`);
    // Loaded after the clock is in place; the engine is the code of this checkout.
    const { computeRecall } = require(path.join(ROOT, 'bin', 'recall.js'));
    const { readConfig } = require(path.join(ROOT, 'src', 'index-manager.js'));
    const env = { computeRecall, hook, hiddenKeys, tuning, promptTop: Number(readConfig().prompt_recall_top) || 3 };
    computeRecall({ query: 'warm up', top: 1 }); // the first call may rebuild the search index
    for (const spec of cases) {
      if (spec.only && !spec.only.includes(size)) continue; // written for another brain
      if (neededKeys(spec).some((key) => !brain.ids[key])) continue; // its memories are not in this brain
      const row = evaluate(spec, brain, env);
      rows.push({ ...row, cat: spec.cat, lang: spec.lang, surface: spec.surface, query: spec.query, note: spec.note,
        opts: spec.opts, by_date: Boolean(spec.opts && (spec.opts.order || spec.opts.from || spec.opts.to)) });
    }
  }
  return { rows, brains };
}

module.exports = { casesOf, sizesOf, parseTuning, runSuite };
