'use strict';
/**
 * The held-out set's own consistency, as recall-eval.test.js checks the main
 * set: its cases name memories that exist, and its filler keeps its promises.
 */

const { test } = require('node:test');
const assert = require('node:assert');

const { HOLDOUT } = require('../recall-eval/corpus/holdout');
const { HOLDOUT_FOCUS, ANSWERS } = require('../recall-eval/corpus/holdout-focus');
const { FOCUS } = require('../recall-eval/corpus/focus');
const { CORE } = require('../recall-eval/corpus/core');
const { generateFiller, MAIN_VOCAB } = require('../recall-eval/corpus/filler');
const { HOLDOUT_VOCAB, RESERVED, CORE_NAMES } = require('../recall-eval/corpus/holdout-filler');
const { labelledKeys } = require('../recall-eval/lib/evaluate');
const { memoriesFor } = require('../recall-eval/lib/build');
const cases = require('../recall-eval/cases/holdout');
const mainCases = require('../recall-eval/cases');

const keys = new Set([...HOLDOUT, ...HOLDOUT_FOCUS].map((mem) => mem.key));
const hidden = new Set(HOLDOUT.filter((mem) => mem.hidden).map((mem) => mem.key));
const words = (text) => String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const filler = generateFiller(940, 4711, HOLDOUT_VOCAB);

test('held-out memories have unique keys and paths', () => {
  assert.strictEqual(keys.size, HOLDOUT.length + HOLDOUT_FOCUS.length);
  assert.strictEqual(new Set(HOLDOUT.map((mem) => mem.path)).size, HOLDOUT.length);
});

test('a held-out memory that names another is younger than it', () => {
  const age = Object.fromEntries(HOLDOUT.map((mem) => [mem.key, mem.age]));
  for (const mem of HOLDOUT) {
    for (const other of [...(mem.supersedes || []), ...(mem.related || [])]) {
      assert.ok(keys.has(other), `${mem.key} names ${other}, which does not exist`);
      assert.ok(age[other] > mem.age, `${mem.key} must be younger than ${other}`);
    }
  }
});

test('held-out cases have their own ids and name memories that exist', () => {
  const ids = new Set(mainCases.map((spec) => spec.id));
  for (const spec of cases) {
    assert.ok(spec.id.startsWith('h-'), `${spec.id} must start with h-`);
    assert.ok(!ids.has(spec.id), `two cases are called ${spec.id}`);
    ids.add(spec.id);
    assert.ok(spec.cat, `${spec.id} has no category`);
    for (const key of [...labelledKeys(spec), ...(spec.absent || [])]) assert.ok(keys.has(key), `${spec.id} names ${key}, which does not exist`);
  }
});

test('no held-out case asks for a memory that is held back', () => {
  for (const spec of cases) {
    for (const key of labelledKeys(spec)) assert.ok(!hidden.has(key), `${spec.id} wants ${key}, which is held back`);
  }
});

test('the held-out person shares no memory with the main one', () => {
  const main = new Set(CORE.map((mem) => mem.title));
  for (const mem of HOLDOUT) assert.ok(!main.has(mem.title), `${mem.key} repeats a title of the main corpus`);
  assert.strictEqual(memoriesFor('medium', 'holdout').length, 1000);
  assert.throws(() => memoriesFor('large', 'holdout'), /Unknown size/);
});

test('held-out filler is the same on every run and is not the main filler', () => {
  assert.deepStrictEqual(generateFiller(60, 4711, HOLDOUT_VOCAB), filler.slice(0, 60));
  const mainTitles = new Set(generateFiller(940, 20270115, MAIN_VOCAB).map((mem) => mem.title));
  assert.ok(!filler.some((mem) => mainTitles.has(mem.title)), 'a held-out filler title also exists in the main filler');
});

test('held-out filler never names the core and never touches a reserved subject', () => {
  const banned = new Set([...RESERVED, ...CORE_NAMES]);
  for (const mem of filler) {
    const hit = words(`${mem.title} ${mem.content} ${(mem.tags || []).join(' ')}`).find((w) => banned.has(w));
    assert.ok(!hit, `${mem.key} contains "${hit}": ${mem.title}`);
  }
});

test('held-out filler stays out of the last four weeks', () => {
  assert.ok(filler.every((mem) => mem.age >= 30));
});

test('the held-out one-subject brain: own memories, own cases, no reserved subject', () => {
  const answers = new Set(ANSWERS.map((mem) => mem.key));
  const mainFocus = new Set(FOCUS.map((mem) => mem.path));
  assert.strictEqual(new Set(HOLDOUT_FOCUS.map((mem) => mem.key)).size, HOLDOUT_FOCUS.length);
  const banned = new Set(RESERVED);
  for (const mem of HOLDOUT_FOCUS) {
    assert.ok(!mainFocus.has(mem.path), `${mem.key} shares a path with the main set`);
    assert.ok(mem.age >= 30, `${mem.key} is younger than four weeks`);
    for (const word of words(`${mem.title} ${mem.content} ${(mem.tags || []).join(' ')}`)) {
      assert.ok(!banned.has(word), `${mem.key} contains "${word}"`);
    }
  }
  for (const spec of cases) {
    if (!spec.only) continue;
    assert.deepStrictEqual(spec.only, ['focus'], `${spec.id}`);
    for (const key of labelledKeys(spec)) assert.ok(answers.has(key), `${spec.id} names ${key}, which is not a hand-written memory of the one-subject brain`);
  }
});
