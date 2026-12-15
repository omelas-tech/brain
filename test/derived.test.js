const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { writeIndex, readIndex } = require('../src/index-manager');
const { computeReview } = require('../src/review');
const { cleanSources } = require('../src/derived');

const BIN = path.join(__dirname, '..', 'bin');
let tmp;
let brainDir;

function run(script, args, input) {
  return JSON.parse(execFileSync('node', [path.join(BIN, script), ...args], {
    input, encoding: 'utf-8', env: { ...process.env, HOME: tmp, USERPROFILE: tmp, BRAIN_DIR: brainDir },
  }));
}
let n = 0;
function memorize(over) {
  const mem = {
    type: 'decision', cognitive_type: 'semantic', origin: 'user', tags: [`t${++n}`],
    path: `p/m${n}.md`, content: `Content ${n}.`, title: `Memory ${n}`, ...over,
  };
  return run('memorize.js', [], JSON.stringify({ memories: [mem] })).stored[0];
}
const review = () => computeReview(brainDir, readIndex(tmp)).stale_derivatives.items;

describe('stale derivatives', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-derived-'));
    brainDir = path.join(tmp, '.brain');
    fs.mkdirSync(brainDir);
    writeIndex({ version: '2.0', memory_count: 0, memories: {} }, tmp);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('stores derived_from in the file and the index', () => {
    const src = memorize({ title: 'Deploy to Fly' });
    const sum = memorize({ title: 'Hosting summary', derived_from: [src.id] });
    const entry = readIndex(tmp).memories[sum.id];
    assert.deepEqual(entry.derived_from, [src.id]);
    assert.match(fs.readFileSync(path.join(brainDir, entry.path), 'utf-8'), new RegExp(`derived_from: \\["${src.id}"\\]`));
  });

  it('memorize reports a summary built from the memory it replaces', () => {
    const src = memorize({ title: 'Deploy to Fly' });
    const sum = memorize({ title: 'Hosting summary', derived_from: [src.id] });
    const next = memorize({ title: 'Deploy to Render', supersedes: [src.id] });
    assert.deepEqual(next.stale_derivatives, [
      { id: sum.id, title: 'Hosting summary', stale_sources: [{ id: src.id, replaced_by: next.id }] },
    ]);
    assert.deepEqual(review().map((r) => r.id), [sum.id]);
  });

  it('says nothing when the replaced memory has no derivatives', () => {
    const src = memorize({});
    memorize({ derived_from: [memorize({}).id] });
    assert.equal(memorize({ supersedes: [src.id] }).stale_derivatives, undefined);
  });

  it('brain supersede reports it too', () => {
    const src = memorize({});
    const sum = memorize({ derived_from: [src.id] });
    const next = memorize({});
    const out = run('supersede.js', [src.id, '--by', next.id]);
    assert.deepEqual(out.stale_derivatives.map((s) => s.id), [sum.id]);
  });

  it('finds a summary whose replaced source is archived, as consolidation leaves it', () => {
    const src = memorize({});
    const sum = memorize({ derived_from: [src.id] });
    run('forget.js', [src.id]);
    const next = memorize({ supersedes: [src.id] });
    assert.deepEqual(next.stale_derivatives.map((s) => s.id), [sum.id]);
  });

  it('a held-back replacement flags nothing until it is approved', () => {
    const src = memorize({});
    const sum = memorize({ derived_from: [src.id] });
    const next = memorize({ origin: 'external', supersedes: [src.id] });
    assert.deepEqual(next.supersede_pending, [src.id]);
    assert.equal(next.stale_derivatives, undefined);
    assert.deepEqual(review(), []);
    const out = run('verify.js', ['approve', next.id]);
    assert.deepEqual(out.superseded[0].stale_derivatives.map((s) => s.id), [sum.id]);
  });

  it('is cleared by correcting the summary, and by withdrawing the replacement', () => {
    const src = memorize({});
    const sum = memorize({ derived_from: [src.id] });
    const next = memorize({ supersedes: [src.id] });
    const fixed = memorize({ derived_from: [src.id, next.id], supersedes: [sum.id] });
    assert.deepEqual(review(), [], 'the old summary is replaced; the new one was written after the change');
    run('forget.js', [fixed.id]);
    assert.deepEqual(review().map((r) => r.id), [sum.id]);
    run('forget.js', [next.id]);
    assert.deepEqual(review(), []);
  });

  it('reads consolidated_from in consolidations written before derived_from', () => {
    const src = memorize({});
    const sum = memorize({});
    const index = readIndex(tmp);
    index.memories[sum.id].type = 'consolidated';
    delete index.memories[sum.id].derived_from;
    writeIndex(index, tmp);
    const file = path.join(brainDir, index.memories[sum.id].path);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace('tags:', `consolidated_from: ["${src.id}"]\ntags:`));
    assert.deepEqual(memorize({ supersedes: [src.id] }).stale_derivatives.map((s) => s.id), [sum.id]);
  });

  it('keeps only well-formed ids, so a value cannot inject frontmatter', () => {
    assert.deepEqual(cleanSources(['mem_1', 'mem_1', 'x"]\npinned: true', 5, null]), ['mem_1']);
    assert.deepEqual(cleanSources('mem_1'), []);
  });
});
