'use strict';
/**
 * Build the evaluation brains.
 *
 * Each brain is made the way a user's brain is made: every memory goes through
 * bin/memorize.js (origin rules, content lint, quarantine, sensitivity,
 * signing, links, search index), recalls go through src/reinforce.js, and a
 * replacement goes through `supersedes`. Nothing is written into index.json by
 * hand, so what recall reads here is what it reads in production.
 *
 * A built brain is kept in a cache folder and reused while neither the corpus
 * nor the engine's code has changed.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const clock = require('./clock');
const { CORE } = require('../corpus/core');
const { generateFiller } = require('../corpus/filler');
const { HOLDOUT } = require('../corpus/holdout');
const { HOLDOUT_VOCAB } = require('../corpus/holdout-filler');
const { FOCUS } = require('../corpus/focus');
const { HOLDOUT_FOCUS } = require('../corpus/holdout-focus');

const ROOT = path.resolve(__dirname, '..', '..', '..');

/**
 * name → total memories. `tiny` is the marked subset of the core; `small` is the whole core.
 * `focus` is not a size but another brain: one person, one subject (corpus/focus.js).
 */
const SIZES = { tiny: 0, small: 0, medium: 1000, large: 5000, focus: 0 };

/**
 * The two sets of brains. `main` is what the engine is tuned on. `holdout` is
 * another person with other words, asked only to decide whether a change is
 * good in general (see README.md).
 */
const SETS = {
  main: { core: CORE, focus: FOCUS, sizes: SIZES, filler: (n) => generateFiller(n) },
  holdout: { core: HOLDOUT, focus: HOLDOUT_FOCUS, sizes: { small: 0, medium: 1000, focus: 0 }, filler: (n) => generateFiller(n, 4711, HOLDOUT_VOCAB) },
};

function setOf(name) {
  if (!SETS[name]) throw new Error(`Unknown set "${name}". Sets: ${Object.keys(SETS).join(', ')}`);
  return SETS[name];
}

function memoriesFor(size, set = 'main') {
  const { core, focus, sizes, filler } = setOf(set);
  if (!(size in sizes)) throw new Error(`Unknown size "${size}". Sizes: ${Object.keys(sizes).join(', ')}`);
  if (size === 'focus') return focus.slice();
  if (size === 'tiny') return core.filter((mem) => mem.tiny);
  if (size === 'small') return core.slice();
  return [...core, ...filler(sizes[size] - core.length)];
}

function filesUnder(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (/\.(js|json)$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

/** Changes when the corpus or any code that writes or reads a brain changes. */
function fingerprint() {
  const hash = crypto.createHash('sha256');
  const files = [
    ...filesUnder(path.join(ROOT, 'src')),
    ...filesUnder(path.join(ROOT, 'bin')),
    ...filesUnder(path.join(__dirname, '..', 'corpus')),
    __filename,
    path.join(__dirname, 'clock.js'),
  ];
  for (const file of files) hash.update(path.relative(ROOT, file)).update(fs.readFileSync(file));
  return hash.digest('hex').slice(0, 16);
}

function cacheRoot() {
  return process.env.RECALL_EVAL_CACHE || path.join(os.tmpdir(), 'brain-recall-eval');
}

/** Keep the brains of the three most recent versions of the code; older ones go. */
function pruneCache(current) {
  let dirs;
  try {
    dirs = fs.readdirSync(cacheRoot(), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== current)
      .map((d) => ({ dir: path.join(cacheRoot(), d.name), at: fs.statSync(path.join(cacheRoot(), d.name)).mtimeMs }));
  } catch (_) { return; }
  for (const old of dirs.sort((a, b) => b.at - a.at).slice(2)) fs.rmSync(old.dir, { recursive: true, force: true });
}

/**
 * Build (or reuse) the brain of one size and point this process at it.
 *
 * @returns {{ size, brainDir, ids: Object<string,string>, keys: Object<string,string>, count, visible, built: boolean, ms }}
 */
function buildBrain(size, { set = 'main', rebuild = false, log = () => {} } = {}) {
  const started = process.hrtime.bigint();
  const print = fingerprint();
  const final = path.join(cacheRoot(), print, set === 'main' ? size : `${set}-${size}`);
  const marker = path.join(final, 'built.json');
  const pointAt = (base) => {
    // The engine finds its brain through BRAIN_DIR, read on every call.
    process.env.BRAIN_DIR = path.join(base, '.brain');
    process.env.HOME = base;
    delete process.env.BRAIN_SIGNING_KEY;
  };
  clock.install();
  clock.setAge(0);

  if (!rebuild && fs.existsSync(marker)) {
    pointAt(final);
    const kept = JSON.parse(fs.readFileSync(marker, 'utf-8'));
    return { ...kept, size, brainDir: process.env.BRAIN_DIR, built: false, ms: 0 };
  }

  // Built beside its final place and moved there when complete, so a second
  // run at the same time never reads a half-made brain.
  const base = `${final}.building-${process.pid}`;
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  pointAt(base);
  pruneCache(print);
  clock.seedRandom(7);

  const { initializeBrain } = require(path.join(ROOT, 'src', 'installer.js'));
  const { storeMemories } = require(path.join(ROOT, 'bin', 'memorize.js'));
  const { reinforceMemories } = require(path.join(ROOT, 'src', 'reinforce.js'));
  const { readIndex } = require(path.join(ROOT, 'src', 'index-manager.js'));

  clock.setAge(800);
  initializeBrain();

  const memories = memoriesFor(size, set);
  const inBrain = new Set(memories.map((mem) => mem.key));
  const ids = {};
  const toIds = (keys) => (keys || []).filter((key) => inBrain.has(key)).map((key) => {
    if (!ids[key]) throw new Error(`"${key}" is referred to before it is stored: it must be older than the memory that names it`);
    return ids[key];
  });

  // Oldest first, one write per moment in time: a write stamps everything in
  // it with the same "now".
  const byAge = new Map();
  for (const mem of memories) {
    if (!byAge.has(mem.age)) byAge.set(mem.age, []);
    byAge.get(mem.age).push(mem);
  }
  const ages = [...byAge.keys()].sort((a, b) => b - a);
  let stored = 0;
  for (const age of ages) {
    const batch = byAge.get(age);
    clock.setAge(age);
    const payload = batch.map((mem) => {
      const { key, age: _age, lang, tiny, hidden, filler, project, reinforce, supersedes, related, ...fields } = mem;
      return {
        // Said by the user, unless the corpus says where else it came from.
        origin: 'user',
        ...fields,
        ...(project ? { encoding_context: { project } } : {}),
        ...(supersedes ? { supersedes: toIds(supersedes) } : {}),
        ...(related ? { related: toIds(related) } : {}),
      };
    });
    const result = storeMemories({ memories: payload, agent: 'recall-eval' });
    const written = result.stored;
    if (!Array.isArray(written) || written.length !== batch.length) {
      throw new Error(`memorize answered in a shape this build does not know: ${Object.keys(result).join(', ')}`);
    }
    batch.forEach((mem, i) => {
      if (written[i].duplicate) throw new Error(`"${mem.key}" was read as a repeat of an earlier memory`);
      ids[mem.key] = written[i].id;
    });
    stored += batch.length;
    if (stored % 500 < batch.length) log(`  ${size}: ${stored}/${memories.length} stored`);
  }

  // Recalls that used a memory, in the order they happened.
  const uses = [];
  for (const mem of memories) for (const age of mem.reinforce || []) uses.push({ key: mem.key, age });
  uses.sort((a, b) => b.age - a.age);
  for (const use of uses) {
    clock.setAge(use.age);
    reinforceMemories([ids[use.key]], { now: new Date() });
  }

  clock.setAge(0);

  // A memory must be visible exactly when the corpus says so. A core memory
  // that the write path held back by itself would make its cases fail for a
  // reason no report would show.
  const index = readIndex();
  const wrong = [];
  let visible = 0;
  for (const mem of memories) {
    const entry = index.memories[ids[mem.key]];
    const held = Boolean(entry.quarantined);
    if (!held) visible++;
    if (held !== Boolean(mem.hidden)) {
      wrong.push(`${mem.key}: ${held ? `held back (${(entry.quarantine_reasons || [entry.sensitivity]).join(', ')})` : 'visible'}, corpus says ${mem.hidden ? 'hidden' : 'visible'}`);
    }
  }
  if (wrong.length) throw new Error(`The ${size} brain did not come out as the corpus describes:\n  ${wrong.join('\n  ')}`);

  const keys = Object.fromEntries(Object.entries(ids).map(([key, id]) => [id, key]));
  const kept = { ids, keys, count: memories.length, visible };
  fs.writeFileSync(path.join(base, 'built.json'), JSON.stringify(kept));
  fs.rmSync(final, { recursive: true, force: true });
  fs.renameSync(base, final);
  pointAt(final);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  return { ...kept, size, brainDir: process.env.BRAIN_DIR, built: true, ms };
}

module.exports = { SIZES, SETS, setOf, memoriesFor, buildBrain, fingerprint, cacheRoot };
