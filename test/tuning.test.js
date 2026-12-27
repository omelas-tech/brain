'use strict';
/**
 * src/tuning.js: the defaults are what recall has always used, and no other
 * value reaches the engine unless a caller passes it on purpose.
 */

const { test } = require('node:test');
const assert = require('node:assert');

const { DEFAULTS, resolveTuning } = require('../src/tuning');
const { computeRecallScore, computeContextMatch } = require('../src/scorer');
const { createSearchIndex, addDocument, bm25Search } = require('../src/tfidf');
const { RELEVANCE_FLOOR } = require('../bin/recall');

test('the defaults are the values recall shipped with', () => {
  assert.deepStrictEqual({ ...DEFAULTS, query_stopwords: [...DEFAULTS.query_stopwords] }, {
    relevance_floor: 0.05, ambient_relevance_floor: 0.15, ambient_min_match_mass: 0.6,
    w_relevance: 0.38, w_strength: 0.18, w_recency: 0.08, w_salience: 0.08, w_spreading: 0.14, w_context: 0.14,
    context_project: 0.3, context_topics: 0.4, context_task: 0.3,
    bm25_k1: 1.5, bm25_b: 0.75, coverage_power: 1, query_stopwords: [],
  });
  assert.strictEqual(RELEVANCE_FLOOR, 0.05);
  assert.ok(Object.isFrozen(DEFAULTS));
});

test('no overrides gives the defaults themselves', () => {
  assert.strictEqual(resolveTuning(), DEFAULTS);
  assert.strictEqual(resolveTuning(null), DEFAULTS);
});

test('an override changes that setting only', () => {
  const t = resolveTuning({ relevance_floor: 0.2, ambient_relevance_floor: 0.3 });
  assert.strictEqual(t.relevance_floor, 0.2);
  assert.strictEqual(t.ambient_relevance_floor, 0.3);
  assert.strictEqual(t.w_relevance, DEFAULTS.w_relevance);
  assert.strictEqual(DEFAULTS.relevance_floor, 0.05);
});

test('a misspelt or badly typed setting is refused', () => {
  assert.throws(() => resolveTuning({ relevance_flor: 0.2 }), /Unknown tuning setting/);
  assert.throws(() => resolveTuning({ relevance_floor: '0.2' }), /must be a number/);
  assert.throws(() => resolveTuning({ w_context: -1 }), /must be a number/);
  assert.throws(() => resolveTuning({ w_context: NaN }), /must be a number/);
  assert.throws(() => resolveTuning({ query_stopwords: 'de,la' }), /list of words/);
  assert.throws(() => resolveTuning([]), /must be an object/);
});

test('the score is the documented formula with the defaults', () => {
  const base = (0.38 * 0.5 + 0.18 * 0.6 + 0.08 * 0.2 + 0.08 * 0.9) / 0.72;
  const want = base + (1 - base) * (0.14 * 0.4 + 0.14 * 0.3);
  const extras = { salience: 0.9, spreadingBonus: 0.4, contextMatch: 0.3 };
  assert.strictEqual(computeRecallScore(0.5, 0.6, 0.2, extras), want);
  assert.strictEqual(computeRecallScore(0.5, 0.6, 0.2, extras, DEFAULTS), want);
  const heavier = computeRecallScore(0.5, 0.6, 0.2, extras, resolveTuning({ w_context: 0.5 }));
  assert.ok(heavier > want);
});

test('the context match is the documented formula with the defaults', () => {
  const enc = { project: 'alpha', topics: ['a', 'b'], task_type: 'debugging' };
  const ctx = { project: 'Alpha', topics: ['a'], task_type: 'debugging' };
  assert.strictEqual(computeContextMatch(enc, ctx), 0.3 * 1 + 0.4 * 0.5 + 0.3 * 1);
  assert.strictEqual(computeContextMatch(enc, ctx, resolveTuning({ context_project: 1, context_topics: 0, context_task: 0 })), 1);
});

test('search options left out give the same scores as before', () => {
  const index = createSearchIndex();
  addDocument(index, 'a', { title: 'Sourdough hydration', content: 'Seventy five percent hydration for the country loaf.', tags: ['bread'] });
  addDocument(index, 'b', { title: 'La casa de la playa', content: 'Reserva de la casa para el verano.', tags: ['viaje'] });
  addDocument(index, 'c', { title: 'Loaf tin sizes', content: 'A one kilo loaf needs the long tin.', tags: ['bread'] });
  const plain = bm25Search(index, 'hydration of the loaf');
  assert.deepStrictEqual(bm25Search(index, 'hydration of the loaf', { k1: 1.5, b: 0.75, coveragePower: 1, queryStopwords: [] }), plain);
  assert.ok(plain.a > plain.c);
  // A harsher coverage power lowers a partial match and leaves a full one alone.
  const harsh = bm25Search(index, 'hydration of the loaf', { coveragePower: 2 });
  assert.strictEqual(harsh.a, plain.a);
  assert.ok(harsh.c < plain.c);
  // A query stop word no longer matches by itself.
  assert.ok(bm25Search(index, 'horario de la piscina').b > 0);
  assert.deepStrictEqual(bm25Search(index, 'horario de la piscina', { queryStopwords: ['de', 'la'] }), {});
});

test('the match-mass bar drops a match on common words and keeps one on a rare word', () => {
  const index = createSearchIndex();
  for (let i = 0; i < 60; i++) addDocument(index, `work${i}`, { title: `Session ${i}`, content: `Implemented step ${i} and pushed it. Next: continue with the plan.`, tags: [] });
  addDocument(index, 'rare', { title: 'Sourdough hydration', content: 'Seventy five percent for the country loaf.', tags: [] });
  // Off, a message with only everyday words still matches the work notes.
  assert.ok(Object.keys(bm25Search(index, 'ok continue with the plan')).length > 0);
  assert.deepStrictEqual(bm25Search(index, 'ok continue with the plan', { minMatchMass: 0 }), bm25Search(index, 'ok continue with the plan'));
  // On, it matches nothing, and a word one memory uses still finds it.
  assert.deepStrictEqual(bm25Search(index, 'ok continue with the plan', { minMatchMass: 0.85 }), {});
  assert.ok(bm25Search(index, 'continue with the sourdough', { minMatchMass: 0.85 }).rare > 0);
  // A small brain is exempt: there every word looks common.
  const small = createSearchIndex();
  for (let i = 0; i < 5; i++) addDocument(small, `note${i}`, { title: `Deploy note ${i}`, content: 'We deploy the shop to the new server.', tags: [] });
  assert.ok(Object.keys(bm25Search(small, 'to which server do we deploy the shop', { minMatchMass: 0.85 })).length === 5);
});
