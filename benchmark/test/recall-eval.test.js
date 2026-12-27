'use strict';
/**
 * The recall evaluation's own consistency: every case names memories that
 * exist, and the filler keeps the two promises the cases rely on.
 */

const { test } = require('node:test');
const assert = require('node:assert');

const { CORE } = require('../recall-eval/corpus/core');
const { FOCUS, ANSWERS } = require('../recall-eval/corpus/focus');
const { generateFiller, RESERVED, CORE_NAMES } = require('../recall-eval/corpus/filler');
const { neededKeys, labelledKeys } = require('../recall-eval/lib/evaluate');
const cases = require('../recall-eval/cases');

const keys = new Set([...CORE, ...FOCUS].map((mem) => mem.key));
const hidden = new Set(CORE.filter((mem) => mem.hidden).map((mem) => mem.key));
const words = (text) => String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

test('core memories have unique keys and paths', () => {
  assert.strictEqual(keys.size, CORE.length + FOCUS.length);
  assert.strictEqual(new Set([...CORE, ...FOCUS].map((mem) => mem.path)).size, CORE.length + FOCUS.length);
});

test('a memory that names another is younger than it', () => {
  const age = Object.fromEntries(CORE.map((mem) => [mem.key, mem.age]));
  for (const mem of CORE) {
    for (const other of [...(mem.supersedes || []), ...(mem.related || [])]) {
      assert.ok(keys.has(other), `${mem.key} names ${other}, which does not exist`);
      assert.ok(age[other] > mem.age, `${mem.key} must be younger than ${other}`);
    }
  }
});

test('cases have unique ids and name memories that exist', () => {
  const ids = new Set();
  for (const spec of cases) {
    assert.ok(!ids.has(spec.id), `two cases are called ${spec.id}`);
    ids.add(spec.id);
    assert.ok(spec.cat, `${spec.id} has no category`);
    for (const key of [...labelledKeys(spec), ...(spec.absent || [])]) assert.ok(keys.has(key), `${spec.id} names ${key}, which does not exist`);
  }
});

test('no case asks for a memory that is held back', () => {
  for (const spec of cases) {
    for (const key of neededKeys(spec)) assert.ok(!hidden.has(key), `${spec.id} wants ${key}, which is held back from recall`);
  }
});

test('filler is the same on every run', () => {
  assert.deepStrictEqual(generateFiller(50), generateFiller(50));
});

test('filler never names the core and never touches a reserved subject', () => {
  const banned = new Set([...RESERVED, ...CORE_NAMES]);
  for (const mem of generateFiller(4900)) {
    for (const word of words(`${mem.title} ${mem.content} ${(mem.tags || []).join(' ')}`)) {
      assert.ok(!banned.has(word), `filler ${mem.key} contains "${word}"`);
    }
  }
});

test('filler stays out of the last four weeks', () => {
  for (const mem of generateFiller(500)) assert.ok(mem.age >= 30);
});

test('the one-subject brain: its cases are asked only there, of its hand-written memories', () => {
  const answers = new Set(ANSWERS.map((mem) => mem.key));
  const core = new Set(CORE.map((mem) => mem.key));
  for (const spec of cases) {
    const named = [...labelledKeys(spec), ...(spec.absent || [])];
    if (spec.only) {
      assert.deepStrictEqual(spec.only, ['focus'], `${spec.id}`);
      for (const key of named) assert.ok(answers.has(key), `${spec.id} names ${key}, which is not a hand-written memory of the one-subject brain`);
    } else {
      for (const key of named) assert.ok(core.has(key), `${spec.id} names ${key}, which is not in the core`);
    }
  }
});

test('the one-subject brain is the same on every run and touches no reserved subject', () => {
  delete require.cache[require.resolve('../recall-eval/corpus/focus')];
  assert.deepStrictEqual(require('../recall-eval/corpus/focus').FOCUS, FOCUS);
  const banned = new Set(RESERVED);
  for (const mem of FOCUS) {
    assert.ok(mem.age >= 30, `${mem.key} is younger than four weeks`);
    for (const word of words(`${mem.title} ${mem.content} ${(mem.tags || []).join(' ')}`)) {
      assert.ok(!banned.has(word), `${mem.key} contains "${word}"`);
    }
  }
});
