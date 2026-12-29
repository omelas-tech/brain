const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

// Smoke tests for the `bin/recall.js` CLI (the deterministic recall engine).
// The underlying scoring math is covered in tfidf/scorer/recall.test.js; this
// file exercises the executable end-to-end: seed a temp brain via the memorize
// CLI, then assert recall returns ranked, query-relevant results.

const RECALL = path.join(__dirname, '..', 'bin', 'recall.js');
const MEMORIZE = path.join(__dirname, '..', 'bin', 'memorize.js');

let tmpDir;
let brainDir;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-recall-cli-'));
  brainDir = path.join(tmpDir, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
}
function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

/** Write a minimal but valid empty index so the CLIs treat the brain as initialized. */
function initBrain() {
  fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({
    version: '2.0',
    memory_count: 0,
    memories: {},
    last_updated: new Date().toISOString(),
  }, null, 2));
}

/** Drive bin/memorize.js to seed memories. Returns the parsed JSON result. */
function seed(memories) {
  const stdout = execFileSync('node', [MEMORIZE], {
    input: JSON.stringify({ memories }),
    env: { ...process.env, BRAIN_DIR: brainDir },
    encoding: 'utf-8',
  });
  return JSON.parse(stdout);
}

/**
 * Drive bin/recall.js as a subprocess. Returns { status, stdout, stderr, json }.
 * Never throws — a non-zero exit is captured so error cases can be asserted.
 */
function recall(args) {
  try {
    const stdout = execFileSync('node', [RECALL, ...args], {
      env: { ...process.env, BRAIN_DIR: brainDir },
      encoding: 'utf-8',
    });
    return { status: 0, stdout, stderr: '', json: JSON.parse(stdout) };
  } catch (err) {
    let json = null;
    try { json = JSON.parse((err.stderr || '').trim()); } catch { /* not JSON */ }
    return { status: err.status ?? 1, stdout: err.stdout || '', stderr: err.stderr || '', json };
  }
}

const THREE_MEMORIES = [
  {
    title: 'Database connection pooling',
    type: 'learning',
    cognitive_type: 'semantic',
    path: 'professional/db.md',
    content: 'Use a pg connection pool with parameterized queries for database performance.',
    tags: ['database', 'pooling', 'postgres'],
  },
  {
    title: 'JWT authentication flow',
    type: 'learning',
    cognitive_type: 'semantic',
    path: 'professional/auth.md',
    content: 'Issue JWT tokens with refresh rotation and bcrypt password hashing.',
    tags: ['auth', 'jwt', 'security'],
  },
  {
    title: 'CSS flexbox layout',
    type: 'learning',
    cognitive_type: 'semantic',
    path: 'professional/css.md',
    content: 'Use flexbox for one-dimensional responsive layouts in the frontend.',
    tags: ['css', 'frontend', 'layout'],
  },
];

describe('recall CLI: ranked retrieval', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('returns query-relevant results ranked by score (descending)', () => {
    initBrain();
    const seeded = seed(THREE_MEMORIES);
    const dbId = seeded.stored.find((m) => m.title === 'Database connection pooling').id;

    const r = recall(['database connection pooling', '--top', '10']);
    assert.equal(r.status, 0);
    assert.ok(Array.isArray(r.json));
    assert.ok(r.json.length > 0, 'expected at least one result');

    // The database memory must rank first for a database query.
    assert.equal(r.json[0].id, dbId);

    // Each result carries the documented scoring fields...
    for (const res of r.json) {
      assert.ok(typeof res.score === 'number');
      assert.ok(res.id && res.title);
      // ...and an engine-minted recall receipt (freshly seeded → age "today").
      assert.equal(res.receipt, `◉ memory: "${res.title}" (${res.type}, today)`);
    }
    // ...and the list is sorted by score, non-increasing.
    for (let i = 1; i < r.json.length; i++) {
      assert.ok(r.json[i].score <= r.json[i - 1].score, `rank violation at ${i}`);
    }
  });

  it('honors --top to cap the number of results', () => {
    initBrain();
    seed(THREE_MEMORIES);
    const r = recall(['frontend database auth', '--top', '2']);
    assert.equal(r.status, 0);
    assert.ok(r.json.length <= 2, `expected <=2 results, got ${r.json.length}`);
  });

  it('returns an empty array when the brain has no memories', () => {
    initBrain();
    const r = recall(['anything at all']);
    assert.equal(r.status, 0);
    assert.deepEqual(r.json, []);
  });

  it('exits non-zero when the brain is not initialized', () => {
    // No initBrain() → no index.json.
    const r = recall(['query']);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /not initialized/i);
  });
});

describe('recall CLI: relevance floor', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('does not pad query results with unrelated memories', () => {
    initBrain();
    seed(THREE_MEMORIES);

    // Only the database memory relates to this query — the auth and css
    // memories must not ride along on strength/recency alone.
    const r = recall(['database pooling', '--top', '10']);
    assert.equal(r.status, 0);
    assert.ok(r.json.length >= 1, 'the relevant memory should be returned');
    const titles = r.json.map((m) => m.title);
    assert.ok(!titles.includes('CSS flexbox layout'),
      `unrelated memory padded the results: ${JSON.stringify(titles)}`);
  });

  it('returns an empty array for a query the brain knows nothing about', () => {
    initBrain();
    seed(THREE_MEMORIES);
    const r = recall(['quantum blockchain yoga retreat']);
    assert.equal(r.status, 0);
    assert.deepEqual(r.json, [], 'no-match query should return no results, not strength-ranked padding');
  });

  it('context mode still returns strength-ranked memories without a matching query', () => {
    initBrain();
    seed(THREE_MEMORIES);
    // --context builds a broad topical query; padding is intended there.
    const r = recall(['--context', '--project', 'nonexistent-project']);
    assert.equal(r.status, 0);
    assert.equal(r.json.length, 3, 'context mode must not apply the relevance floor');
  });
});

describe('recall CLI: exact titles in other writing systems', () => {
  beforeEach(() => { setup(); initBrain(); });
  afterEach(teardown);

  const TITLES = ['deployment target', 'リリース予定', '部署目标', 'срок выпуска', 'Dağıtım hedefi'];

  it('recalls each memory by its exact title', () => {
    seed(TITLES.map((title, i) => ({
      title, content: title, type: 'decision', cognitive_type: 'semantic',
      path: `professional/title-${i}.md`, tags: [],
    })));
    for (const title of TITLES) {
      const r = recall([title, '--top', '1']);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.json.length, 1, `no result for "${title}"`);
      assert.equal(r.json[0].title, title);
    }
  });

  it('rebuilds an index written by the ASCII-only tokenizer', () => {
    seed([{ title: '部署目标', content: '部署目标', type: 'decision', cognitive_type: 'semantic', path: 'professional/zh.md', tags: [] }]);
    const file = path.join(brainDir, 'search-index.json');
    const old = JSON.parse(fs.readFileSync(file, 'utf-8'));
    for (const doc of Object.values(old.documents)) { doc.tf = {}; doc.length = 0; }
    old.df = {};
    old.version = 1;
    fs.writeFileSync(file, JSON.stringify(old));
    const r = recall(['部署目标', '--top', '1']);
    assert.equal(r.json[0]?.title, '部署目标');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf-8')).version, require('../src/tfidf').TOKENIZER_VERSION);
  });
});

describe('recall CLI: several phrasings (--also)', () => {
  beforeEach(() => {
    setup();
    initBrain();
    seed([
      { title: 'Dermatologist appointment about a rash', path: 'personal/health/derm.md', content: 'Saw Dr. Patel, the dermatologist, about a rash on my arm.', type: 'experience', cognitive_type: 'episodic', origin: 'user', tags: ['health'] },
      { title: 'ENT specialist for sinus trouble', path: 'personal/health/ent.md', content: 'Visited the ENT specialist for chronic sinus trouble.', type: 'experience', cognitive_type: 'episodic', origin: 'user', tags: ['health'] },
      { title: 'Bought a road bike', path: 'personal/bike.md', content: 'Bought a Trek road bike for commuting.', type: 'experience', cognitive_type: 'episodic', origin: 'user', tags: ['bike'] },
    ]);
  });
  afterEach(teardown);

  it('finds memories only an alternative phrasing matches', () => {
    const plain = recall(['doctors I visited']);
    assert.equal(plain.status, 0);
    assert.ok(!plain.json.some((r) => /Dermatologist/.test(r.title)), 'the plain query cannot bridge the vocabulary');

    const r = recall(['doctors I visited', '--also', 'dermatologist', '--also', 'ENT specialist']);
    const titles = r.json.map((x) => x.title);
    assert.ok(titles.some((t) => /Dermatologist/.test(t)), JSON.stringify(titles));
    assert.ok(titles.some((t) => /ENT/.test(t)), JSON.stringify(titles));
    assert.ok(!titles.some((t) => /bike/.test(t)), 'unrelated memories stay out');
  });

  it('gives the same ranking whatever the order of the phrasings', () => {
    const a = recall(['doctors', '--also', 'dermatologist', '--also', 'ENT specialist']).json;
    const b = recall(['ENT specialist', '--also', 'doctors', '--also', 'dermatologist']).json;
    assert.deepEqual(a.map((x) => [x.id, x.score]), b.map((x) => [x.id, x.score]));
  });
});

describe('recall CLI: every match (--all)', () => {
  beforeEach(() => {
    setup();
    initBrain();
    const mems = [];
    for (let i = 0; i < 14; i++) {
      mems.push({ title: `Auth decision ${i}: token rotation rule ${i}`, path: `professional/auth/rule-${i}.md`, content: `Auth tokens rule number ${i}.`, type: 'decision', cognitive_type: 'semantic', origin: 'user', tags: [`t${i}`] });
    }
    mems.push({ title: 'Favourite pasta recipe', path: 'personal/food/pasta.md', content: 'Carbonara with guanciale.', type: 'preference', cognitive_type: 'semantic', origin: 'user', tags: ['food'] });
    seed(mems);
  });
  afterEach(teardown);

  it('returns every match above the floor instead of the top 10, without score breakdowns', () => {
    assert.equal(recall(['auth tokens']).json.length, 10);
    const all = recall(['auth tokens', '--all']).json;
    assert.equal(all.length, 14);
    assert.ok(!all.some((r) => /pasta/.test(r.title)), 'still gated by relevance');
    for (const r of all) {
      assert.ok(r.id && r.title && r.receipt && r.path);
      assert.equal(r.decayed_strength, undefined);
      assert.equal(r.tags, undefined);
    }
    assert.equal(all[0].truncated, undefined);
  });
});

describe('recall CLI: every result says when it was saved', () => {
  beforeEach(() => { setup(); initBrain(); });
  afterEach(teardown);

  it('carries `created` as the index has it, with and without --all, and keeps the ranking', () => {
    seed(THREE_MEMORIES);
    const indexPath = path.join(brainDir, 'index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    const ids = Object.keys(index.memories);
    ids.forEach((id, i) => { index.memories[id].created = `2026-0${i + 1}-15T10:00:00.000Z`; });
    fs.writeFileSync(indexPath, JSON.stringify(index));

    const query = 'database jwt flexbox';
    for (const args of [[query], [query, '--all']]) {
      const { json } = recall(args);
      assert.equal(json.length, 3);
      for (const r of json) assert.equal(r.created, index.memories[r.id].created);
      // The date is information for the caller; the order stays by score.
      for (let i = 1; i < json.length; i++) assert.ok(json[i].score <= json[i - 1].score);
    }
  });

  it('leaves `created` out when the memory has none', () => {
    seed(THREE_MEMORIES);
    const indexPath = path.join(brainDir, 'index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    for (const m of Object.values(index.memories)) delete m.created;
    fs.writeFileSync(indexPath, JSON.stringify(index));
    const { json } = recall(['database']);
    assert.ok(json.length > 0);
    assert.ok(json.every((r) => !('created' in r)));
  });
});

describe('recall CLI: options it does not know', () => {
  beforeEach(() => { setup(); initBrain(); seed(THREE_MEMORIES); });
  afterEach(teardown);

  it('refuses an unknown option and names the ones it has', () => {
    for (const args of [['database', '--since', '7d'], ['database', '--type', 'learning'], ['database', '--limit', '3']]) {
      const r = recall(args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.json.error, new RegExp(`^Unknown option ${args[1]}\\. `), args.join(' '));
      assert.match(r.json.error, /--top/);
    }
  });

  it('refuses a --top below zero', () => {
    const r = recall(['database', '--top', '-1']);
    assert.equal(r.status, 1);
    assert.match(r.json.error, /^Invalid --top value/);
    assert.equal(recall(['database', '--top', '1']).json.length, 1);
  });
});

describe('recall CLI: "--" ends the options', () => {
  beforeEach(() => { setup(); initBrain(); seed(THREE_MEMORIES); });
  afterEach(teardown);

  it('reads everything after "--" as the query, whatever it starts with', () => {
    // Without "--", a query that is an option is run as one (or dropped).
    assert.ok(!Array.isArray(recall(['--reindex']).json), '--reindex alone rebuilds the index');
    assert.equal(recall(['--zebra']).status, 1, 'an unknown --word alone leaves no query');

    for (const q of ['--reindex', '--context', '--zebra', '--all --top']) {
      const r = recall(['--top', '5', '--', q]);
      assert.equal(r.status, 0, `${q} is searched for`);
      assert.ok(Array.isArray(r.json), `${q} returns results, not another mode's output`);
    }
    const r = recall(['--top', '5', '--', '--reindex database connection pooling']);
    assert.equal(r.json[0].title, 'Database connection pooling');
    // Options before "--" still apply.
    assert.equal(recall(['--top', '1', '--', 'database jwt flexbox']).json.length, 1);
  });
});

describe('recall CLI: newer matches waiting for review are counted, not shown', () => {
  // Edit the index the way time and review would: save dates, and what waits.
  function edit(changes, config) {
    const indexPath = path.join(brainDir, 'index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    for (const m of Object.values(index.memories)) Object.assign(m, changes[m.title] || {});
    fs.writeFileSync(indexPath, JSON.stringify(index));
    if (config) fs.writeFileSync(path.join(brainDir, 'config.json'), JSON.stringify(config));
  }
  const mem = (title, content) => ({
    title, content, type: 'learning', cognitive_type: 'semantic', origin: 'user',
    path: `professional/${title.toLowerCase().replace(/[^a-z]+/g, '-')}.md`, tags: [title.split(' ')[0].toLowerCase()],
  });
  const waiting = (created) => ({ created, quarantined: true, quarantine_reasons: ['test'] });

  beforeEach(() => {
    setup(); initBrain();
    seed([
      mem('Falcon arena lighting', 'The falcon arena uses warm lighting.'),
      mem('Falcon arena swords', 'Falcon arena swords are held by the hilt.'),
      mem('Falcon arena shadows', 'Falcon arena shadows are cheap on phones.'),
      mem('Pasta recipe', 'Carbonara with guanciale.'),
    ]);
  });
  afterEach(teardown);

  it('counts them on the first result, with no title, id or text', () => {
    edit({
      'Falcon arena lighting': { created: '2026-12-13T10:00:00.000Z' },
      'Falcon arena swords': waiting('2026-12-15T10:00:00.000Z'),
      'Falcon arena shadows': waiting('2026-12-15T11:00:00.000Z'),
      'Pasta recipe': waiting('2026-12-16T10:00:00.000Z'),
    });
    for (const args of [['falcon arena'], ['falcon arena', '--all']]) {
      const r = recall(args);
      assert.deepEqual(r.json.map((x) => x.title), ['Falcon arena lighting']);
      assert.equal(r.json[0].pending_newer, 2, 'the unrelated pending memory is not counted');
      assert.ok(!/swords|shadows|hilt/i.test(r.stdout), 'nothing unreviewed reaches the caller');
    }
  });

  it('says nothing about pending memories older than the matches shown', () => {
    edit({
      'Falcon arena lighting': { created: '2026-12-13T10:00:00.000Z' },
      'Falcon arena swords': waiting('2026-12-12T10:00:00.000Z'),
      'Falcon arena shadows': waiting('2026-12-11T10:00:00.000Z'),
    });
    assert.ok(!('pending_newer' in recall(['falcon arena']).json[0]));
  });

  it('leaves out sensitive and replaced memories, and dated questions', () => {
    const shown = { 'Falcon arena lighting': { created: '2026-12-13T10:00:00.000Z' } };
    edit({
      ...shown,
      'Falcon arena swords': { ...waiting('2026-12-15T10:00:00.000Z'), sensitivity: 'sensitive' },
      'Falcon arena shadows': { ...waiting('2026-12-15T10:00:00.000Z'), superseded_by: 'mem_x' },
    });
    assert.ok(!('pending_newer' in recall(['falcon arena']).json[0]), 'a hidden sensitive topic is not hinted at');
    edit({ 'Falcon arena shadows': { superseded_by: undefined } });
    assert.equal(recall(['falcon arena']).json[0].pending_newer, 1);
    for (const flag of ['--as-of', '--as-known-of']) {
      const { json } = recall(['falcon arena', flag, '2026-12-20']);
      assert.ok(json.length > 0 && !('pending_newer' in json[0]), flag);
    }
  });

  it('has nothing to count when pending memories are shown (flag mode)', () => {
    edit({
      'Falcon arena lighting': { created: '2026-12-13T10:00:00.000Z' },
      'Falcon arena swords': waiting('2026-12-15T10:00:00.000Z'),
    }, { quarantine_mode: 'flag' });
    const { json } = recall(['falcon arena']);
    assert.ok(json.some((r) => r.quarantine_pending));
    assert.ok(json.every((r) => !('pending_newer' in r)));
  });
});

describe('recall CLI: one memory by its id (--id)', () => {
  beforeEach(() => { setup(); initBrain(); });
  afterEach(teardown);

  function seedTwo() {
    const out = seed([
      { title: 'Postgres connection pooling', type: 'decision', path: 'professional/pg.md', content: 'We use pgbouncer in transaction mode for the API.', tags: ['postgres'] },
      { title: 'Garden watering schedule', type: 'preference', path: 'personal/garden.md', content: 'Tomatoes are watered every second evening.', tags: ['garden'] },
    ]);
    return out.stored.map((m) => m.id);
  }

  it('returns that memory without a query, and with a query that does not match it', () => {
    const [pg, garden] = seedTwo();
    for (const extra of [[], ['tomatoes'], ['--top', '1', '--', 'tomatoes watering']]) {
      const results = recall(['--id', pg, ...extra]).json;
      assert.equal(results.length, 1, JSON.stringify(extra));
      assert.equal(results[0].id, pg);
      assert.equal(results[0].title, 'Postgres connection pooling');
      assert.ok(results[0].receipt);
      assert.equal(results[0].score, undefined, 'named, not ranked');
      assert.equal(results[0].relevance, undefined);
    }
    assert.equal(recall(['--id', garden]).json[0].id, garden);
  });

  // The search index and the associations are by far the largest files of a big
  // brain, and reading them is most of the time a recall takes.
  it('does not read the files that only a ranking needs, and an empty search leaves out the associations', () => {
    const { computeRecall } = require('../bin/recall');
    const [pg] = seedTwo();
    const read = (args) => {
      const names = [];
      const real = fs.readFileSync;
      const before = process.env.BRAIN_DIR;
      process.env.BRAIN_DIR = brainDir;
      fs.readFileSync = (file, ...rest) => { names.push(path.basename(String(file))); return real(file, ...rest); };
      try { return { hits: computeRecall({ also: [], ...args }).length, names }; } finally {
        fs.readFileSync = real;
        if (before === undefined) delete process.env.BRAIN_DIR; else process.env.BRAIN_DIR = before;
      }
    };
    const ranked = ['search-index.json', 'associations.json'];
    const reads = (r) => ranked.filter((f) => r.names.includes(f));
    const match = read({ query: 'pgbouncer' });
    assert.deepEqual([match.hits, reads(match)], [1, ranked], 'a search that matches reads both');
    for (const args of [{ id: pg }, { id: pg, query: 'pgbouncer' }, { id: 'mem_20200101_zzzzzz' }]) {
      const byId = read(args);
      assert.deepEqual([byId.hits, reads(byId)], [args.id === pg ? 1 : 0, []], JSON.stringify(args));
    }
    const empty = read({ query: 'zeppelin' });
    assert.deepEqual([empty.hits, reads(empty)], [0, ['search-index.json']], 'nothing matched, so nothing to spread');
    for (const args of [{ context: true, project: 'x' }, { order: 'newest' }]) {
      assert.ok(reads(read(args)).includes('associations.json'), `${JSON.stringify(args)}: every memory takes part, so the associations count`);
    }
  });

  it('finds the memory when the search index is broken or missing', () => {
    const [pg] = seedTwo();
    const file = path.join(brainDir, 'search-index.json');
    fs.writeFileSync(file, '{broken');
    assert.equal(recall(['--id', pg]).json[0].id, pg);
    fs.rmSync(file);
    assert.equal(recall(['--id', pg]).json[0].id, pg);
    assert.equal(recall(['pgbouncer']).json[0].id, pg, 'and the next search builds the index again');
    assert.ok(fs.existsSync(file));
  });

  it('returns nothing for an id no memory has', () => {
    seedTwo();
    assert.deepEqual(recall(['--id', 'mem_20200101_zzzzzz']).json, []);
  });

  it('does not return a memory that waits for review', () => {
    const out = seed([{ title: 'Vendor rate limit', type: 'learning', path: 'professional/vendor.md', content: 'The vendor page says 40 requests a minute.', origin: 'external' }]);
    const id = out.stored[0].id;
    assert.deepEqual(recall(['--id', id]).json, []);
    assert.deepEqual(recall(['--id', id, 'vendor rate limit']).json, []);
  });

  it('keeps the time gates: not recorded yet at --as-known-of', () => {
    const [pg] = seedTwo();
    assert.deepEqual(recall(['--id', pg, '--as-known-of', '2020-01-01']).json, []);
    assert.equal(recall(['--id', pg, '--as-known-of', '2099-01-01']).json.length, 1);
  });

  it('says beside the empty list why a named memory is not shown, as one fixed word', () => {
    const [pg] = seedTwo();
    const held = seed([{ title: 'Vendor rate limit', type: 'learning', path: 'professional/vendor.md', content: 'The vendor page says 40 requests a minute.', origin: 'external' }]).stored[0].id;
    const why = (args) => {
      const r = spawnSync('node', [RECALL, ...args], { env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf-8' });
      assert.equal(r.status, 0, r.stderr);
      const lines = r.stderr.split('\n').filter((l) => l.includes('id_not_shown')).map((l) => JSON.parse(l));
      return { results: JSON.parse(r.stdout), stderr: r.stderr, word: lines[0]?.id_not_shown };
    };
    assert.equal(why(['--id', 'mem_20200101_zzzzzz']).word, 'not-found');
    assert.equal(why(['--id', held]).word, 'pending');
    assert.equal(why(['--id', held, 'vendor rate limit']).word, 'pending');
    assert.equal(why(['--id', pg, '--as-known-of', '2020-01-01']).word, 'not-shown');
    // Nothing of the memory goes along with the word.
    assert.doesNotMatch(why(['--id', held]).stderr, /Vendor|40 requests/);
    // A memory that is shown, and a search without --id, say nothing of the kind.
    const shown = why(['--id', pg]);
    assert.equal(shown.results.length, 1);
    assert.equal(shown.word, undefined);
    assert.equal(why(['no such words anywhere']).word, undefined);
  });

  it('refuses a value that is no id', () => {
    seedTwo();
    for (const bad of [['--id'], ['--id', ''], ['--id', '--reindex'], ['--id', 'mem 1'], ['--id', '../index']]) {
      const r = recall(bad);
      assert.notEqual(r.status, 0, JSON.stringify(bad));
      assert.match(r.stderr, /Invalid --id value/, JSON.stringify(bad));
    }
  });
});

describe('recall CLI: by save date (--newest, --oldest, --from, --to)', () => {
  const seeded = {};
  const day = (n) => `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`;
  function patchIndex(fn) {
    const indexPath = path.join(brainDir, 'index.json');
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    fn(index.memories);
    fs.writeFileSync(indexPath, JSON.stringify(index));
  }
  const titles = (args) => recall(args).json.map((r) => r.title);

  beforeEach(() => {
    setup(); initBrain();
    const rows = [
      ['Falcon arena lighting', 'The falcon arena uses warm lighting.', 'falcon-game', 3],
      ['Falcon arena swords', 'Falcon arena swords are held by the hilt.', 'falcon-game', 5],
      ['Store build uploaded', 'Build 57 went to both stores.', 'falcon-game', 9],
      ['Garden arena fence', 'The arena fence needs paint.', 'garden', 20],
    ];
    seed(rows.map(([title, content, project], i) => ({
      title, content, type: 'learning', cognitive_type: 'semantic', origin: 'user',
      path: `professional/m${i}.md`, tags: [`t${i}`], encoding_context: { project, topics: [], task_type: 'x' },
    })));
    patchIndex((memories) => {
      for (const [id, m] of Object.entries(memories)) {
        m.created = day(rows.find((r) => r[0] === m.title)[3]);
        seeded[m.title] = id;
      }
    });
  });
  afterEach(teardown);

  it('lists a project newest first without a query, however its name is written', () => {
    const want = ['Store build uploaded', 'Falcon arena swords', 'Falcon arena lighting'];
    for (const p of ['falcon-game', 'Falcon Game', 'falcongame']) assert.deepEqual(titles(['--newest', '--project', p]), want, p);
    const { json } = recall(['--newest', '--project', 'falcon-game', '--top', '2']);
    assert.deepEqual(json.map((r) => r.created), [day(9), day(5)]);
    assert.equal(json[0].total_matches, 3);
    assert.ok(json.every((r) => r.receipt && r.path && r.score === undefined), 'no score: the order is the date');
  });

  it('with a query and a project, keeps the matches inside the project', () => {
    assert.deepEqual(titles(['falcon arena', '--newest', '--project', 'falcon-game']), ['Falcon arena swords', 'Falcon arena lighting']);
  });

  it('with a query alone, keeps clear matches only', () => {
    assert.deepEqual(titles(['falcon arena swords hilt', '--newest']).slice(0, 1), ['Falcon arena swords']);
    assert.ok(!titles(['falcon lighting', '--newest']).includes('Garden arena fence'));
  });

  it('falls back to the project name as a query when nothing is filed under it, and says so', () => {
    const { json } = recall(['--newest', '--project', 'Falcon arena']);
    assert.deepEqual(json.map((r) => r.title).slice(0, 2), ['Falcon arena swords', 'Falcon arena lighting']);
    assert.equal(json[0].project_not_found, true);
    assert.deepEqual(recall(['--newest', '--project', 'nosuchthing']).json, []);
  });

  it('counts newer pending memories of the project, and never shows them', () => {
    patchIndex((m) => Object.assign(m[seeded['Store build uploaded']], { quarantined: true, quarantine_reasons: ['test'] }));
    const r = recall(['--newest', '--project', 'falcon-game']);
    assert.deepEqual(r.json.map((x) => x.title), ['Falcon arena swords', 'Falcon arena lighting']);
    assert.equal(r.json[0].pending_newer, 1);
    assert.ok(!/Store build/.test(r.stdout));
  });

  it('lists the whole brain without a query or a project, in either direction', () => {
    const latest = titles(['--newest']);
    assert.deepEqual(latest, ['Garden arena fence', 'Store build uploaded', 'Falcon arena swords', 'Falcon arena lighting']);
    assert.deepEqual(titles(['--oldest']), [...latest].reverse());
    assert.deepEqual(titles(['--oldest', '--project', 'falcon-game', '--top', '1']), ['Falcon arena lighting']);
  });

  it('narrows to a day or a period, both ends included', () => {
    assert.deepEqual(titles(['--from', '2026-12-05', '--to', '2026-12-05']), ['Falcon arena swords']);
    assert.deepEqual(titles(['--from', '2026-12-05', '--to', '2026-12-09']), ['Store build uploaded', 'Falcon arena swords']);
    assert.deepEqual(titles(['--from', '2026-12-05', '--project', 'falcon-game', '--oldest']), ['Falcon arena swords', 'Store build uploaded']);
    assert.deepEqual(titles(['--to', '2026-12-05T09:00:00Z']), ['Falcon arena lighting'], 'an exact time is taken as it is');
  });

  it('refuses a date it cannot read, and a period that ends before it starts', () => {
    for (const args of [['--from', 'last week'], ['--to', '12/05/2026'], ['--from', '2026-02-30'], ['--to', '2026-04-31'], ['--newest', '--from'], ['--from', '2026-12-09', '--to', '2026-12-05']]) {
      const r = recall(args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.json.error, /^Invalid --(from|to) value/);
    }
  });

  it('counts everything of a period that waits for review, even when nothing else is there', () => {
    patchIndex((m) => {
      for (const t of ['Store build uploaded', 'Falcon arena lighting']) Object.assign(m[seeded[t]], { quarantined: true, quarantine_reasons: ['test'] });
    });
    const { json } = recall(['--from', '2026-12-01', '--to', '2026-12-10']);
    assert.deepEqual(json.map((r) => r.title), ['Falcon arena swords']);
    assert.equal(json[0].pending_in_range, 2, 'older than the one shown counts too');

    const { spawnSync } = require('child_process');
    const r = spawnSync('node', [RECALL, '--from', '2026-12-09', '--to', '2026-12-09'], { env: { ...process.env, BRAIN_DIR: brainDir }, encoding: 'utf-8' });
    assert.equal(r.status, 0);
    assert.deepEqual(JSON.parse(r.stdout), []);
    assert.equal(JSON.parse(r.stderr).pending_matching, 1);
    assert.ok(!/Store build/.test(r.stdout + r.stderr));
  });

  it('leaves plain recall as it was', () => {
    assert.equal(recall([]).status, 1, 'still needs a query');
    const { json } = recall(['falcon arena', '--project', 'falcon-game']);
    for (let i = 1; i < json.length; i++) assert.ok(json[i].score <= json[i - 1].score);
    assert.ok(json.some((x) => x.title === 'Garden arena fence'), 'a project does not filter plain recall');
  });
});
