const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { getBrainDir, writeIndex, readConfig, writeConfig, DEFAULT_CONFIG } = require('../src/index-manager');
const { createSearchIndex, addDocument, writeSearchIndex, readSearchIndex } = require('../src/tfidf');
const { computeSessionStart, estimateTokens, edgeOrder, modelBudget } = require('../bin/session-start');

let tmpDir;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-ss-'));
  fs.mkdirSync(path.join(tmpDir, '.brain'), { recursive: true });
}

function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function makeIndex(memories = {}) {
  return {
    version: '2.0',
    memory_count: Object.keys(memories).length,
    memories,
    last_updated: new Date().toISOString(),
  };
}

function entry(overrides = {}) {
  return {
    title: 'Memory',
    path: 'professional/m.md',
    type: 'learning',
    cognitive_type: 'semantic',
    created: new Date().toISOString(),
    last_accessed: new Date().toISOString(),
    access_count: 0,
    strength: 0.7,
    decay_rate: 0.99,
    salience: 0.5,
    confidence: 0.8,
    tags: [],
    related: [],
    encoding_context: {},
    token_estimate: 25,
    ...overrides,
  };
}

/** Seed a temp brain with an index + matching search index. */
function seed(memories) {
  writeIndex(makeIndex(memories), tmpDir);
  const brainDir = getBrainDir(tmpDir);
  const si = createSearchIndex();
  for (const [id, e] of Object.entries(memories)) {
    addDocument(si, id, { title: e.title, body: e.title, tags: e.tags || [] });
  }
  writeSearchIndex(brainDir, si);
}

describe('config helpers', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('readConfig returns defaults when no config.json exists', () => {
    assert.deepEqual(readConfig(tmpDir), DEFAULT_CONFIG);
  });

  it('readConfig merges on-disk values over defaults', () => {
    writeConfig({ recall_budget_tokens: 42 }, tmpDir);
    const cfg = readConfig(tmpDir);
    assert.equal(cfg.recall_budget_tokens, 42);
    assert.equal(cfg.working_memory_budget_tokens, DEFAULT_CONFIG.working_memory_budget_tokens);
  });

  it('readConfig falls back to defaults on corrupt config (never throws)', () => {
    fs.writeFileSync(path.join(tmpDir, '.brain', 'config.json'), '{ not valid json');
    assert.deepEqual(readConfig(tmpDir), DEFAULT_CONFIG);
  });
});

describe('edgeOrder (Tier B §10.4)', () => {
  it('places top ranks at the edges', () => {
    assert.deepEqual(edgeOrder([1, 2, 3, 4, 5]), [1, 3, 5, 4, 2]);
  });
  it('is a no-op for 0/1/2 items', () => {
    assert.deepEqual(edgeOrder([]), []);
    assert.deepEqual(edgeOrder(['a']), ['a']);
    assert.deepEqual(edgeOrder(['a', 'b']), ['a', 'b']);
  });
});

describe('estimateTokens', () => {
  it('uses token_estimate when present', () => {
    assert.equal(estimateTokens({ token_estimate: 17 }), 17);
  });
  it('falls back to a title-based estimate when absent', () => {
    assert.ok(estimateTokens({ title: 'abcd' }) > 0);
  });
});

describe('computeSessionStart', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('returns an empty payload when no brain exists', () => {
    const p = computeSessionStart(tmpDir, {});
    assert.equal(p.memory_count, 0);
    assert.deepEqual(p.context_recall, []);
    assert.deepEqual(p.pinned, []);
    assert.deepEqual(p.skills_index, []);
    assert.equal(p.budget.cap, DEFAULT_CONFIG.working_memory_budget_tokens);
  });

  it('returns memory count and budget-bounded recall', () => {
    seed({
      mem_a: entry({ title: 'Database pooling', path: 'a.md' }),
      mem_b: entry({ title: 'JWT auth', path: 'b.md' }),
    });
    const p = computeSessionStart(tmpDir, { top: 5 });
    assert.equal(p.memory_count, 2);
    assert.ok(p.context_recall.length > 0);
    assert.ok(p.budget.used <= p.budget.cap, 'never exceeds working-memory cap');
    assert.ok(p.budget.used <= p.budget.recall_cap, 'recall stays within recall cap');
    // Every recall entry carries an engine-minted receipt (seeded now → "today").
    for (const mem of p.context_recall) {
      assert.equal(mem.receipt, `◉ memory: "${mem.title}" (${mem.type}, today)`);
    }
  });

  it('rebuilds a STALE search index (drift), not just an absent one', () => {
    // index.json has two memories…
    writeIndex(makeIndex({
      mem_a: entry({ title: 'Database pooling', path: 'a.md' }),
      mem_b: entry({ title: 'Terraform modules', path: 'b.md' }),
    }), tmpDir);
    // …but the persisted search index only knows about one (drifted, e.g. after
    // a sync pull / consolidate that added mem_b outside addDocument's path).
    const brainDir = getBrainDir(tmpDir);
    const si = createSearchIndex();
    addDocument(si, 'mem_a', { title: 'Database pooling', body: 'Database pooling', tags: [] });
    writeSearchIndex(brainDir, si);

    const p = computeSessionStart(tmpDir, { topics: 'terraform', top: 5 });

    // Before the fix, session-start saw a present index and skipped the rebuild,
    // so mem_b scored relevance 0. Now the drift is detected and rebuilt.
    const rebuilt = readSearchIndex(brainDir);
    assert.ok(rebuilt && rebuilt.documents.mem_b, 'mem_b must be in the rebuilt search index');
    assert.equal(p.memory_count, 2);
  });

  it('enforces the recall token budget and reports overflow', () => {
    // recall_cap = 42, each memory ~25 tokens + ~8 for its minted receipt
    // (receipts are counted against the budget) → first fits, rest excluded.
    writeConfig({ recall_budget_tokens: 42 }, tmpDir);
    seed({
      mem_a: entry({ title: 'A', path: 'a.md', token_estimate: 25 }),
      mem_b: entry({ title: 'B', path: 'b.md', token_estimate: 25 }),
      mem_c: entry({ title: 'C', path: 'c.md', token_estimate: 25 }),
    });
    const p = computeSessionStart(tmpDir, { top: 5 });
    assert.equal(p.budget.included, 1);
    assert.equal(p.budget.excluded, 2);
    assert.ok(p.budget.used <= 42, `used ${p.budget.used} must be <= recall cap 42`);
  });

  it('counts hidden pending records without surfacing their titles in diagnostics', () => {
    seed({ hidden: entry({ title: 'Private fixture title', sensitivity: 'sensitive',
      quarantined: true, confidence: 0.2, access_count: 7 }) });
    const payload = computeSessionStart(tmpDir, {});
    assert.equal(payload.pending_verification, 1);
    assert.deepEqual(payload.pending_verification_items, []);
    assert.deepEqual(payload.low_confidence_alerts, []);
    assert.ok(!JSON.stringify(payload).includes('Private fixture title'));
  });

  it('flags low-confidence, frequently-used memories', () => {
    seed({
      mem_lo: entry({ title: 'Shaky fact', path: 'lo.md', access_count: 5, confidence: 0.3 }),
      mem_ok: entry({ title: 'Solid fact', path: 'ok.md', access_count: 5, confidence: 0.9 }),
    });
    const p = computeSessionStart(tmpDir, {});
    assert.equal(p.low_confidence_alerts.length, 1);
    assert.equal(p.low_confidence_alerts[0].id, 'mem_lo');
  });
});

// ===========================================================================
// parseArgs (exported, previously only exercised indirectly)
// ===========================================================================
const { parseArgs } = require('../bin/session-start');

describe('parseArgs', () => {
  it('returns sensible defaults for no args', () => {
    assert.deepEqual(parseArgs([]), { project: null, topics: null, task: null, top: 5, budget: null, model: null });
  });
  it('parses --budget and ignores a non-numeric value', () => {
    assert.equal(parseArgs(['--budget', '1800']).budget, 1800);
    assert.equal(parseArgs(['--budget', 'lots']).budget, null);
  });
  it('parses every recognized flag', () => {
    const a = parseArgs(['--project', 'app', '--topics', 'x,y', '--task', 'impl', '--top', '3']);
    assert.equal(a.project, 'app');
    assert.equal(a.topics, 'x,y');
    assert.equal(a.task, 'impl');
    assert.equal(a.top, 3);
  });
  it('falls back to top=5 when --top is not a number', () => {
    assert.equal(parseArgs(['--top', 'abc']).top, 5);
  });
  it('ignores unknown flags and tolerates a trailing valueless flag', () => {
    const a = parseArgs(['--bogus', 'val', '--project']);
    assert.equal(a.project, undefined); // argv[++i] runs off the end
    assert.equal(a.top, 5);
  });
});

// ===========================================================================
// Pinned tier: scope filtering, priority ordering, missing-body tolerance
// ===========================================================================
describe('computeSessionStart pinned tier', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('includes global pins always but project pins only for the matching project', () => {
    seed({
      g: entry({ title: 'Global', pinned: true, pin_scope: 'global', path: 'g.md' }),
      mine: entry({ title: 'Mine', pinned: true, pin_scope: 'project:myapp', path: 'mine.md' }),
      other: entry({ title: 'Other', pinned: true, pin_scope: 'project:other', path: 'other.md' }),
    });
    const pinned = computeSessionStart(tmpDir, { project: 'myapp' }).pinned;
    const ids = pinned.map((p) => p.id);
    assert.ok(ids.includes('g'));
    assert.ok(ids.includes('mine'));
    assert.ok(!ids.includes('other'), 'out-of-project pin excluded');
    // Pinned entries carry engine-minted receipts too (seeded now → "today").
    for (const pin of pinned) {
      assert.equal(pin.receipt, `◉ memory: "${pin.title}" (learning, today)`);
    }
  });

  it('drops all project-scoped pins when no project is supplied', () => {
    seed({ mine: entry({ pinned: true, pin_scope: 'project:myapp', path: 'mine.md' }) });
    assert.equal(computeSessionStart(tmpDir, {}).pinned.length, 0);
  });

  it('orders pins by descending priority', () => {
    seed({
      lo: entry({ title: 'Lo', pinned: true, pin_scope: 'global', pin_priority: 1, path: 'lo.md' }),
      hi: entry({ title: 'Hi', pinned: true, pin_scope: 'global', pin_priority: 9, path: 'hi.md' }),
    });
    const pinned = computeSessionStart(tmpDir, {}).pinned;
    assert.equal(pinned[0].id, 'hi');
    assert.equal(pinned[1].id, 'lo');
  });

  it('reads a pinned body from disk and tolerates a pin whose file is missing', () => {
    seed({
      present: entry({ title: 'Present', pinned: true, pin_scope: 'global', path: 'present.md' }),
      mismatch: entry({ pinned: true, path: 'present.md' }),
      gone: entry({ title: 'Gone', pinned: true, pin_scope: 'global', path: 'gone.md' }),
    });
    fs.writeFileSync(path.join(getBrainDir(tmpDir), 'present.md'), '---\nid: present\n---\nVISIBLE BODY\n');
    const pinned = computeSessionStart(tmpDir, {}).pinned;
    assert.equal(pinned.find((p) => p.id === 'present').content, 'VISIBLE BODY');
    assert.equal(pinned.find((p) => p.id === 'mismatch').content, '');
    assert.equal(pinned.find((p) => p.id === 'gone').content, '', 'missing file → empty body, no throw');
  });
});

// ===========================================================================
// --budget: a caller can only tighten the configured working-memory cap
// ===========================================================================
describe('computeSessionStart --budget', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('lowers the cap for the call without touching config.json', () => {
    seed({});
    const p = computeSessionStart(tmpDir, { budget: 120 });
    assert.equal(p.budget.cap, 120);
    assert.equal(readConfig(tmpDir).working_memory_budget_tokens, DEFAULT_CONFIG.working_memory_budget_tokens);
  });

  it('never raises the cap above the configured budget', () => {
    seed({});
    const p = computeSessionStart(tmpDir, { budget: 999999 });
    assert.equal(p.budget.cap, DEFAULT_CONFIG.working_memory_budget_tokens);
    assert.equal(computeSessionStart(tmpDir, { budget: 0 }).budget.cap, DEFAULT_CONFIG.working_memory_budget_tokens);
  });
});

// ===========================================================================
// One very long memory: the payload stays within its budget
// ===========================================================================
describe('computeSessionStart with one very long memory', () => {
  beforeEach(setup);
  afterEach(teardown);

  const LONG = 'word '.repeat(12400); // 62,000 characters, about 15,500 tokens
  const longPin = (over = {}) => entry({ title: 'Long rule', pinned: true, pin_scope: 'global', path: 'long.md', token_estimate: 15500, ...over });
  const writeLong = () => fs.writeFileSync(path.join(getBrainDir(tmpDir), 'long.md'), `---\nid: long\n---\n${LONG}\n`);

  it('cuts a pinned body to what is left of the pin budget, and says where the rest is', () => {
    seed({ long: longPin() });
    writeLong();
    const p = computeSessionStart(tmpDir, {});
    assert.equal(p.pinned.length, 1);
    assert.equal(p.pinned[0].truncated, true);
    assert.match(p.pinned[0].content, /long\.md/);
    assert.ok(p.pinned[0].content.startsWith('word word'));
    assert.ok(p.budget.pinned_tokens <= p.budget.pin_cap, `${p.budget.pinned_tokens} > ${p.budget.pin_cap}`);
    assert.ok(p.budget.used <= p.budget.cap);
    assert.ok(JSON.stringify(p.pinned).length / 4 <= p.budget.pin_cap + 60, 'what is printed fits too');

    const tight = computeSessionStart(tmpDir, { budget: 500 });
    assert.ok(tight.budget.used <= 500, `used ${tight.budget.used}`);
    assert.ok(JSON.stringify(tight.pinned).length / 4 <= 560);
  });

  it('leaves a pin that fits untouched', () => {
    seed({ ok: entry({ title: 'Short rule', pinned: true, pin_scope: 'global', path: 'ok.md' }) });
    fs.writeFileSync(path.join(getBrainDir(tmpDir), 'ok.md'), '---\nid: ok\n---\nShort body\n');
    const pin = computeSessionStart(tmpDir, {}).pinned[0];
    assert.equal(pin.content, 'Short body');
    assert.equal(pin.truncated, undefined);
    assert.equal(pin.tokens, 25 + Math.ceil(pin.receipt.length / 4));
  });

  it('leaves a pin out when not even a cut version fits', () => {
    seed({ long: longPin() });
    writeLong();
    const p = computeSessionStart(tmpDir, { budget: 20 });
    assert.equal(p.pinned.length, 0);
    assert.equal(p.budget.pinned_excluded, 1);
    assert.ok(p.budget.used <= 20);
  });

  it('a long memory at the top of recall does not push every other one out', () => {
    seed({
      long: entry({ title: 'Heron long notes', path: 'long.md', token_estimate: 15500, strength: 0.95 }),
      b: entry({ title: 'Heron B', path: 'b.md' }),
      c: entry({ title: 'Heron C', path: 'c.md' }),
      d: entry({ title: 'Heron D', path: 'd.md' }),
    });
    const p = computeSessionStart(tmpDir, { top: 5 });
    assert.deepEqual(p.context_recall.map((m) => m.id).sort(), ['b', 'c', 'd', 'long']);
    assert.equal(p.budget.excluded, 0);
    assert.ok(p.budget.recall_used <= p.budget.recall_cap, `${p.budget.recall_used} > ${p.budget.recall_cap}`);
  });
});

// ===========================================================================
// Sensitive-topic consent: hidden from working memory until opted in / vetted
// ===========================================================================
describe('computeSessionStart sensitivity gate', () => {
  beforeEach(setup);
  afterEach(teardown);

  const sensitiveMem = (over = {}) => ({
    title: 'Health preference', path: 'personal/health/pref.md', type: 'preference',
    cognitive_type: 'semantic', created: new Date().toISOString(), strength: 0.9, decay_rate: 0.998,
    salience: 0.8, confidence: 0.9, tags: ['health'], sensitivity: 'sensitive', ...over,
  });

  it('hides sensitive memories from recall and pins by default', () => {
    seed({ m1: sensitiveMem({ pinned: true, pin_scope: 'global' }), m2: sensitiveMem({ title: 'Other', path: 'personal/health/other.md' }) });
    const p = computeSessionStart(tmpDir, { project: 'health' });
    assert.deepEqual(p.pinned, []);
    assert.deepEqual(p.context_recall, []);
    assert.equal(p.memory_count, 2, 'still counted — hidden, not gone');
  });

  it('shows them once the user opted in, or approved the memory', () => {
    seed({ m1: sensitiveMem({ pinned: true, pin_scope: 'global' }) });
    writeConfig({ ...readConfig(tmpDir), sensitive_topics: true }, tmpDir);
    const opted = computeSessionStart(tmpDir, { project: 'health' });
    assert.equal(opted.pinned.length, 1);
    assert.match(opted.pinned[0].receipt, /⚠ sensitive/);

    writeConfig({ ...readConfig(tmpDir), sensitive_topics: false }, tmpDir);
    seed({ m1: sensitiveMem({ pinned: true, pin_scope: 'global', vetted: true }) });
    const vetted = computeSessionStart(tmpDir, { project: 'health' });
    assert.equal(vetted.pinned.length, 1);
  });
});

describe('computeSessionStart ambient recall hygiene', () => {
  beforeEach(setup);
  afterEach(teardown);

  const longAgo = new Date(Date.now() - 400 * 86400000).toISOString();

  it('a pinned memory does not cost a recall slot', () => {
    const mems = {};
    for (let i = 0; i < 20; i++) mems[`mem_${String(i).padStart(2, '0')}`] = entry({ title: `cache note ${i}`, path: `m${i}.md` });
    mems.mem_00.pinned = true;
    seed(mems);
    writeConfig({ small_store_inject_all: 0 }, tmpDir);
    const p = computeSessionStart(tmpDir, { top: 5, project: 'cache' });
    assert.equal(p.pinned.length, 1);
    assert.equal(p.context_recall.length, 5, 'five recall slots after removing the pin');
    assert.ok(!p.context_recall.some((m) => m.id === 'mem_00'));
  });

  it('keeps faded memories out of ambient recall, and counts them', () => {
    const mems = {};
    for (let i = 0; i < 20; i++) mems[`mem_live_${i}`] = entry({ title: `deploy note ${i}`, path: `l${i}.md` });
    mems.mem_faded = entry({ title: 'deploy note faded', path: 'f.md', strength: 0.5, decay_rate: 0.99, last_accessed: longAgo });
    seed(mems);
    writeConfig({ small_store_inject_all: 0 }, tmpDir);
    const p = computeSessionStart(tmpDir, { top: 25, project: 'deploy' });
    assert.ok(!p.context_recall.some((m) => m.id === 'mem_faded'));
    assert.equal(p.faded_excluded, 1);
  });

  it('a stable memory never fades out of ambient recall', () => {
    seed({ mem_old: entry({ title: 'deploy target', path: 'o.md', strength: 0.5, decay_rate: 0.99, last_accessed: longAgo, stable: true }) });
    const p = computeSessionStart(tmpDir, { project: 'deploy' });
    assert.ok(p.context_recall.some((m) => m.id === 'mem_old'));
  });

  it('ambient_min_strength: 0 restores the old behaviour', () => {
    seed({ mem_faded: entry({ title: 'deploy note', path: 'f.md', strength: 0.5, decay_rate: 0.99, last_accessed: longAgo }) });
    writeConfig({ ambient_min_strength: 0 }, tmpDir);
    const p = computeSessionStart(tmpDir, { project: 'deploy' });
    assert.ok(p.context_recall.some((m) => m.id === 'mem_faded'));
  });

  it('a small store lists every current memory, not just the top N', () => {
    const mems = {};
    for (let i = 0; i < 8; i++) mems[`mem_${i}`] = entry({ title: `unrelated thing ${i}`, path: `s${i}.md`, token_estimate: 10 });
    mems.mem_old = entry({ title: 'old thing', path: 'old.md', token_estimate: 10, superseded_by: 'mem_0' });
    seed(mems);
    const p = computeSessionStart(tmpDir, { top: 3, project: 'anything' });
    assert.equal(p.recall_mode, 'all');
    assert.equal(p.context_recall.length, 8, 'all eight current memories');
    assert.ok(!p.context_recall.some((m) => m.id === 'mem_old'), 'superseded memory left out');
  });

  it('falls back to ranked when the store is larger than the threshold', () => {
    const mems = {};
    for (let i = 0; i < 30; i++) mems[`mem_${i}`] = entry({ title: `thing ${i}`, path: `r${i}.md`, token_estimate: 10 });
    seed(mems);
    const p = computeSessionStart(tmpDir, { top: 3, project: 'thing' });
    assert.equal(p.recall_mode, 'ranked');
    assert.equal(p.context_recall.length, 3);
  });
});

describe('model_budgets', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('longest matching prefix wins; no match means no change', () => {
    const cfg = { model_budgets: { claude: 3000, 'claude-haiku': 1200, bogus: -5 } };
    assert.equal(modelBudget(cfg, 'claude-haiku-5-5'), 1200);
    assert.equal(modelBudget(cfg, 'Claude-Opus-5-5'), 3000);
    assert.equal(modelBudget(cfg, 'gpt-6'), null);
    assert.equal(modelBudget(cfg, 'bogus-model'), null, 'non-positive budgets are ignored');
    assert.equal(modelBudget({}, 'claude'), null);
  });

  it('--model tightens the cap and never raises it', () => {
    writeConfig({ model_budgets: { 'small-model': 900, 'big-model': 999999 } }, tmpDir);
    seed({ mem_a: entry({ title: 'a', path: 'a.md' }) });
    assert.equal(computeSessionStart(tmpDir, { model: 'small-model-1' }).budget.cap, 900);
    assert.equal(computeSessionStart(tmpDir, { model: 'big-model' }).budget.cap, DEFAULT_CONFIG.working_memory_budget_tokens);
    assert.equal(computeSessionStart(tmpDir, { model: 'small-model', budget: 500 }).budget.cap, 500, 'the tighter of the two');
  });
});

describe('due for review', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('counts entries whose date has come, under either name for the list', () => {
    writeIndex(makeIndex({ mem_a: entry() }), tmpDir);
    const past = new Date(Date.now() - 86400000).toISOString();
    const future = new Date(Date.now() + 86400000).toISOString();
    for (const field of ['items', 'queue']) {
      fs.writeFileSync(path.join(tmpDir, '.brain', 'review-queue.json'), JSON.stringify({
        version: 1,
        [field]: [{ memory_id: 'a', next_review: past }, { memory_id: 'b', next_review: future }, { memory_id: 'c' }],
      }));
      assert.equal(computeSessionStart(tmpDir, {}).due_for_review, 2, field);
    }
  });
});
