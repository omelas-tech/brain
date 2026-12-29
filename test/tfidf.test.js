const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  tokenize,
  stem,
  termFrequencies,
  computeTfidfVector,
  cosineSimilarity,
  buildMemoryText,
  createSearchIndex,
  addDocument,
  removeDocument,
  search,
  bm25Search,
  rebuildIndex,
  readSearchIndex,
  writeSearchIndex,
} = require('../src/tfidf');

// ===========================================================================
// stem
// ===========================================================================
describe('stem', () => {
  it('strips common suffixes', () => {
    assert.equal(stem('connections'), 'connect');
    assert.equal(stem('pooling'), 'pool');
    assert.equal(stem('implementing'), 'implement');
    assert.equal(stem('validation'), 'valid');
    assert.equal(stem('handlers'), 'handler');
  });

  // What retrieval depends on is that inflections of one word meet in one
  // term, and unrelated words do not: not the exact stem strings.
  it('maps singular and plural to the same term', () => {
    for (const [a, b] of [
      ['bike', 'bikes'], ['kit', 'kits'], ['car', 'cars'], ['house', 'houses'],
      ['note', 'notes'], ['shoe', 'shoes'], ['rate', 'rates'], ['name', 'names'],
      ['query', 'queries'], ['dress', 'dresses'], ['box', 'boxes'], ['church', 'churches'],
      ['doctor', 'doctors'], ['connect', 'connections'],
    ]) assert.equal(stem(a), stem(b), `${a} / ${b}`);
  });

  it('keeps unrelated short roots apart', () => {
    for (const [a, b] of [
      ['metal', 'met'], ['notes', 'not'], ['rates', 'rat'], ['water', 'wat'],
      ['total', 'tot'], ['paper', 'pap'], ['speed', 'spe'],
    ]) assert.notEqual(stem(a), stem(b), `${a} / ${b}`);
  });

  it('matches the Snowball English reference vectors', () => {
    const lines = fs.readFileSync(path.join(__dirname, 'fixtures', 'porter2-vectors.txt'), 'utf-8')
      .split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
    assert.ok(lines.length > 2000);
    const wrong = lines.map((l) => l.split(' ')).filter(([w, s]) => stem(w) !== s);
    assert.deepEqual(wrong.map(([w, s]) => `${w} → ${stem(w)} (want ${s})`), []);
  });

  it('preserves short words', () => {
    assert.equal(stem('api'), 'api');
    assert.equal(stem('db'), 'db');
    assert.equal(stem('go'), 'go');
  });

  it('preserves words where suffix is part of stem', () => {
    assert.equal(stem('express'), 'express');
    assert.equal(stem('process'), 'process');
    assert.equal(stem('async'), 'async');
    assert.equal(stem('pool'), 'pool');
  });
});

// ===========================================================================
// tokenize
// ===========================================================================
describe('tokenize', () => {
  it('lowercases and splits on whitespace', () => {
    const tokens = tokenize('Hello World');
    assert.ok(tokens.includes('hello'));
    assert.ok(tokens.includes('world'));
  });

  it('removes stopwords', () => {
    const tokens = tokenize('the quick brown fox is a very fast animal');
    assert.ok(!tokens.includes('the'));
    assert.ok(!tokens.includes('is'));
    assert.ok(!tokens.includes('a'));
    assert.ok(!tokens.includes('very'));
    assert.ok(tokens.includes('quick'));
  });

  it('strips punctuation and stems', () => {
    const tokens = tokenize('async/await, express.Router()');
    assert.ok(tokens.includes('async'));
    assert.ok(tokens.includes('express'));
    assert.ok(tokens.includes(stem('router')));
  });

  it('applies stemming', () => {
    const tokens = tokenize('connections pooling');
    assert.ok(tokens.includes(stem('connections')));
    assert.ok(tokens.includes(stem('pooling')));
  });

  it('returns empty array for null/empty input', () => {
    assert.deepEqual(tokenize(null), []);
    assert.deepEqual(tokenize(''), []);
  });

  it('filters single-character tokens', () => {
    const tokens = tokenize('a b c long word');
    assert.ok(!tokens.includes('b'));
    assert.ok(!tokens.includes('c'));
  });
});

// ===========================================================================
// termFrequencies
// ===========================================================================
describe('termFrequencies', () => {
  it('counts occurrences', () => {
    const tf = termFrequencies(['pool', 'connect', 'pool', 'query', 'pool']);
    assert.equal(tf.pool, 3);
    assert.equal(tf.connect, 1);
    assert.equal(tf.query, 1);
  });

  it('returns empty object for empty array', () => {
    assert.deepEqual(Object.keys(termFrequencies([])), []);
  });
});

// ===========================================================================
// cosineSimilarity
// ===========================================================================
describe('cosineSimilarity', () => {
  it('returns 1.0 for identical vectors', () => {
    const v = { pool: 0.5, connect: 0.3 };
    assert.ok(Math.abs(cosineSimilarity(v, v) - 1.0) < 0.001);
  });

  it('returns 0 for orthogonal vectors', () => {
    const a = { pool: 1.0 };
    const b = { express: 1.0 };
    assert.equal(cosineSimilarity(a, b), 0);
  });

  it('returns value between 0 and 1 for partial overlap', () => {
    const a = { pool: 0.5, connect: 0.3, query: 0.2 };
    const b = { pool: 0.4, express: 0.6 };
    const sim = cosineSimilarity(a, b);
    assert.ok(sim > 0);
    assert.ok(sim < 1);
  });

  it('handles empty vectors', () => {
    assert.equal(cosineSimilarity({}, { pool: 1.0 }), 0);
    assert.equal(cosineSimilarity({}, {}), 0);
  });
});

// ===========================================================================
// buildMemoryText
// ===========================================================================
describe('buildMemoryText', () => {
  it('combines title (3x), tags (2x), body (1x)', () => {
    const text = buildMemoryText({
      title: 'Database Pattern',
      body: 'Use connection pooling.',
      tags: ['database', 'postgres'],
    });
    // Title appears 3 times
    const titleCount = (text.match(/Database Pattern/g) || []).length;
    assert.equal(titleCount, 3);
    // Tags appear 2 times
    const tagCount = (text.match(/database/g) || []).length;
    assert.ok(tagCount >= 2);
  });

  it('handles missing fields gracefully', () => {
    const text = buildMemoryText({});
    assert.equal(text, '');
  });
});

// ===========================================================================
// Search Index CRUD
// ===========================================================================
describe('Search Index CRUD', () => {
  it('addDocument increases doc_count and updates df', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', {
      title: 'Database Connection Pooling',
      body: 'Use pg pool with release pattern.',
      tags: ['database', 'postgres'],
    });

    assert.equal(idx.doc_count, 1);
    assert.ok(idx.documents['mem_001']);
    assert.ok(idx.documents['mem_001'].length > 0);
    assert.ok(idx.df[stem('pool')] >= 1);
    assert.ok(idx.df[stem('database')] >= 1);
  });

  it('removeDocument decrements doc_count and df', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', {
      title: 'Database Pooling',
      body: 'Pool connections.',
      tags: ['database'],
    });
    addDocument(idx, 'mem_002', {
      title: 'Express Routes',
      body: 'Router pattern.',
      tags: ['express'],
    });

    assert.equal(idx.doc_count, 2);
    removeDocument(idx, 'mem_001');
    assert.equal(idx.doc_count, 1);
    assert.equal(idx.documents['mem_001'], undefined);
    // 'express' terms should still be in df
    assert.ok(idx.df['express'] >= 1);
  });

  it('addDocument replaces existing document on re-index', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', { title: 'Old Title', tags: ['old'] });
    addDocument(idx, 'mem_001', { title: 'New Title', tags: ['new'] });

    assert.equal(idx.doc_count, 1);
  });

  it('removeDocument is a no-op for unknown ID', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', { title: 'Test' });
    removeDocument(idx, 'nonexistent');
    assert.equal(idx.doc_count, 1);
  });
});

// ===========================================================================
// search
// ===========================================================================
describe('search', () => {
  it('returns relevance scores for matching documents', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_db', {
      title: 'Database Connection Pooling',
      body: 'Use pg pool. Connection pooling with release.',
      tags: ['database', 'postgres', 'pooling'],
    });
    addDocument(idx, 'mem_auth', {
      title: 'Authentication Strategy',
      body: 'JWT tokens with refresh rotation.',
      tags: ['auth', 'jwt', 'security'],
    });
    addDocument(idx, 'mem_route', {
      title: 'Express Router Pattern',
      body: 'Modular routes with async handlers.',
      tags: ['express', 'router'],
    });

    const scores = search(idx, 'database connection pooling');
    assert.ok(scores['mem_db'] > 0, 'Should match database memory');
    assert.ok((scores['mem_auth'] || 0) < scores['mem_db'], 'DB memory should score higher than auth');
  });

  it('returns empty for no matches', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', { title: 'Database Pooling', tags: ['database'] });
    const scores = search(idx, 'quantum physics');
    assert.equal(Object.keys(scores).length, 0);
  });

  it('returns empty for empty index', () => {
    const idx = createSearchIndex();
    const scores = search(idx, 'anything');
    assert.deepEqual(scores, {});
  });

  it('returns empty for empty query', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', { title: 'Test' });
    const scores = search(idx, '');
    assert.deepEqual(scores, {});
  });

  it('ranks more relevant documents higher', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_pool', {
      title: 'Connection Pool Pattern',
      body: 'Pool connections. Release after query. Pool size 10.',
      tags: ['pool', 'database'],
    });
    addDocument(idx, 'mem_mention', {
      title: 'API Design Notes',
      body: 'Consider connection limits for the pool.',
      tags: ['api'],
    });

    const scores = search(idx, 'connection pool');
    assert.ok(scores['mem_pool'] > scores['mem_mention'],
      `Pool memory (${scores['mem_pool']}) should score higher than mention (${scores['mem_mention']})`);
  });
});

// ===========================================================================
// bm25Search
// ===========================================================================
describe('bm25Search', () => {
  function corpus() {
    const idx = createSearchIndex();
    addDocument(idx, 'mem_db', {
      title: 'Database Connection Pooling',
      body: 'Use pg pool. Connection pooling with release.',
      tags: ['database', 'postgres', 'pooling'],
    });
    addDocument(idx, 'mem_auth', {
      title: 'Authentication Strategy',
      body: 'JWT tokens with refresh rotation.',
      tags: ['auth', 'jwt', 'security'],
    });
    addDocument(idx, 'mem_route', {
      title: 'Express Router Pattern',
      body: 'Modular routes with async handlers.',
      tags: ['express', 'router'],
    });
    return idx;
  }

  it('ranks matching docs above non-matching and normalizes top score to 1.0', () => {
    const scores = bm25Search(corpus(), 'database connection pooling');
    assert.ok(scores['mem_db'] > 0, 'should match database memory');
    assert.ok((scores['mem_auth'] || 0) < scores['mem_db'], 'db should outrank auth');
    const max = Math.max(...Object.values(scores));
    assert.ok(Math.abs(max - 1) < 1e-9, `top score should be 1.0, got ${max}`);
    for (const s of Object.values(scores)) assert.ok(s <= 1);
  });

  it('returns empty for empty index, empty query, and no match', () => {
    assert.deepEqual(bm25Search(createSearchIndex(), 'anything'), {});
    assert.deepEqual(bm25Search(corpus(), ''), {});
    assert.equal(Object.keys(bm25Search(corpus(), 'quantum physics')).length, 0);
  });

  it('does not penalize a long, detailed on-topic doc below a short one (the TF-IDF-cosine failure)', () => {
    const idx = createSearchIndex();
    addDocument(idx, 'short', { title: 'cursor', body: 'cursor pagination', tags: ['cursor'] });
    addDocument(idx, 'long', {
      title: 'Cursor pagination convention for the aurora project',
      body: 'We use opaque base64 cursor pagination across all list endpoints. ' +
        'Never offset based because it breaks under concurrent writes and is slow on large tables. ' +
        'The cursor encodes created_at and id; responses include data, next_cursor and has_more.',
      tags: ['cursor', 'pagination', 'aurora'],
    });
    for (let i = 0; i < 10; i++) {
      addDocument(idx, `noise_${i}`, { title: `note ${i}`, body: 'unrelated logging metrics', tags: ['ops'] });
    }
    const scores = bm25Search(idx, 'aurora cursor pagination convention');
    assert.ok(scores['long'] > 0, 'long on-topic doc should score');
    // It matches MORE query terms (aurora, convention) than the short doc, so it
    // must not be buried by its length — the exact case raw TF-IDF cosine got wrong.
    assert.ok(scores['long'] >= (scores['short'] || 0),
      `long doc (${scores['long']}) should rank >= short doc (${scores['short']})`);
  });

  it('is deterministic', () => {
    assert.deepEqual(bm25Search(corpus(), 'database pooling'), bm25Search(corpus(), 'database pooling'));
  });

  it('scales relevance by query coverage — one matched term of a mostly-unknown query cannot score 1.0', () => {
    // Only 'pooling' exists in the corpus; the other three terms are unknown.
    // Top-score normalization alone would report the best match at 1.0; the
    // coverage scale keeps it near the share of query mass actually matched.
    const scores = bm25Search(corpus(), 'quantum blockchain kubernetes pooling');
    assert.ok(scores['mem_db'] > 0, 'the one weak match should still surface');
    assert.ok(scores['mem_db'] < 0.5,
      `single-term match of a 4-term query should score low, got ${scores['mem_db']}`);
  });

  it('keeps full-coverage matches at 1.0 while partial matches scale down', () => {
    const scores = bm25Search(corpus(), 'database connection pooling');
    assert.ok(Math.abs(scores['mem_db'] - 1) < 1e-9,
      `doc matching every query term should keep 1.0, got ${scores['mem_db']}`);
  });
});

// ===========================================================================
// File I/O
// ===========================================================================
describe('Search Index file I/O', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-tfidf-'));
    fs.mkdirSync(path.join(tmpDir, '.brain'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('round-trips through write and read', () => {
    const brainDir = path.join(tmpDir, '.brain');
    const idx = createSearchIndex();
    addDocument(idx, 'mem_001', { title: 'Test Memory', tags: ['test'] });

    writeSearchIndex(brainDir, idx);
    const loaded = readSearchIndex(brainDir);

    assert.equal(loaded.doc_count, 1);
    assert.ok(loaded.documents['mem_001']);
  });

  it('readSearchIndex returns null when file missing', () => {
    const brainDir = path.join(tmpDir, '.brain');
    assert.equal(readSearchIndex(brainDir), null);
  });
});

// ===========================================================================
// rebuildIndex
// ===========================================================================
describe('rebuildIndex', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-rebuild-'));
    const brainDir = path.join(tmpDir, '.brain');
    fs.mkdirSync(path.join(brainDir, 'professional', 'learning'), { recursive: true });

    // Create a memory file
    fs.writeFileSync(path.join(brainDir, 'professional', 'learning', 'test.md'), [
      '---',
      'id: "mem_test_001"',
      'type: "learning"',
      '---',
      '',
      '# Database Connection Pooling',
      '',
      'Use pg pool with parameterized queries.',
    ].join('\n'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('builds index from memory files on disk', () => {
    const brainDir = path.join(tmpDir, '.brain');
    const index = {
      memories: {
        'mem_test_001': {
          path: 'professional/learning/test.md',
          title: 'Database Connection Pooling',
          tags: ['database', 'pooling'],
        },
      },
    };

    const searchIndex = rebuildIndex(brainDir, index);
    assert.equal(searchIndex.doc_count, 1);
    assert.ok(searchIndex.documents['mem_test_001']);

    // Should be searchable
    const scores = search(searchIndex, 'database pooling');
    assert.ok(scores['mem_test_001'] > 0);
  });

  it('indexes only metadata when the file belongs to another id', () => {
    const index = { memories: { other: { path: 'professional/learning/test.md', title: 'titleonly' } } };
    const rebuilt = rebuildIndex(path.join(tmpDir, '.brain'), index);
    assert.ok(search(rebuilt, 'titleonly').other > 0);
    assert.equal(search(rebuilt, 'parameterized').other, undefined);
  });

  it('handles missing memory files gracefully', () => {
    const brainDir = path.join(tmpDir, '.brain');
    const index = {
      memories: {
        'mem_missing': {
          path: 'nonexistent/path.md',
          title: 'Missing Memory',
          tags: ['test'],
        },
      },
    };

    const searchIndex = rebuildIndex(brainDir, index);
    assert.equal(searchIndex.doc_count, 1);
    // Still indexed from title/tags even though file is missing
    const scores = search(searchIndex, 'missing memory');
    assert.ok(scores['mem_missing'] > 0);
  });
});

// ===========================================================================
// buildMemoryText — field weighting & the content branch
// ===========================================================================
describe('buildMemoryText', () => {
  it('repeats the title 3x and tags 2x for weighting', () => {
    const text = buildMemoryText({ title: 'alpha', tags: ['beta'], body: 'gamma' });
    assert.equal((text.match(/alpha/g) || []).length, 3);
    assert.equal((text.match(/beta/g) || []).length, 2);
    assert.equal((text.match(/gamma/g) || []).length, 1);
  });

  it('appends content only when it differs from body', () => {
    const differs = buildMemoryText({ title: 't', body: 'body-text', content: 'extra-content' });
    assert.ok(differs.includes('extra-content'));

    const same = buildMemoryText({ title: 't', body: 'identical', content: 'identical' });
    // 'identical' appears once (as body), not duplicated as content.
    assert.equal((same.match(/identical/g) || []).length, 1);
  });

  it('handles a content-only memory with no title/body/tags', () => {
    assert.equal(buildMemoryText({ content: 'lonely' }), 'lonely');
    assert.equal(buildMemoryText({}), '');
  });
});

// ===========================================================================
// cosineSimilarity — correctness & degenerate vectors
// ===========================================================================
describe('cosineSimilarity', () => {
  it('is 1 for identical vectors and 0 for orthogonal ones', () => {
    assert.ok(Math.abs(cosineSimilarity({ a: 1, b: 2 }, { a: 1, b: 2 }) - 1) < 1e-9);
    assert.equal(cosineSimilarity({ a: 1 }, { b: 1 }), 0);
  });
  it('is 0 when either vector is empty (no division by zero)', () => {
    assert.equal(cosineSimilarity({}, { a: 1 }), 0);
    assert.equal(cosineSimilarity({ a: 1 }, {}), 0);
  });
});

// ===========================================================================
// readSearchIndex — corruption surfaces, absence is null
// ===========================================================================
describe('tfidf.readSearchIndex error handling', () => {
  let dir;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-tfidf-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('returns null when the index file is absent', () => {
    assert.equal(readSearchIndex(dir), null);
  });
  it('round-trips a written index and throws on corrupt JSON', () => {
    const si = createSearchIndex();
    addDocument(si, 'm1', { title: 'hello world', body: '', tags: [] });
    writeSearchIndex(dir, si);
    assert.equal(readSearchIndex(dir).doc_count, 1);

    fs.writeFileSync(path.join(dir, 'search-index.json'), '{ corrupt');
    assert.throws(() => readSearchIndex(dir));
  });

  it('an index read from disk scores and saves like the one in memory, also for words every object inherits', () => {
    const { bm25Search, search, removeDocument } = require('../src/tfidf');
    const file = path.join(dir, 'search-index.json');
    const bytes = (si) => { writeSearchIndex(dir, si); return fs.readFileSync(file, 'utf8'); };
    const inMemory = createSearchIndex();
    addDocument(inMemory, 'm1', { title: 'Constructor injection', body: 'the constructor takes a clock', tags: ['di'] });
    addDocument(inMemory, 'm2', { title: 'Clock drift', body: 'a clock on the server 2026 42', tags: ['time'] });
    bytes(inMemory);
    const loaded = readSearchIndex(dir);

    for (const q of ['constructor', 'constructor clock', 'valueOf toString hasOwnProperty __proto__', 'clock 42', 'nothing here']) {
      assert.deepEqual(bm25Search(loaded, q), bm25Search(inMemory, q), q);
      assert.deepEqual(search(loaded, q), search(inMemory, q), q);
    }
    assert.equal(bm25Search(loaded, 'constructor').m2, undefined, 'm2 does not hold the word');

    // Replace one, add one, remove one: the same file either way.
    for (const si of [inMemory, loaded]) {
      addDocument(si, 'm1', { title: 'Constructor injection', body: 'no clock any more', tags: ['di'] });
      addDocument(si, 'm3', { title: 'A constructor again', body: 'constructor constructor', tags: [] });
      removeDocument(si, 'm2');
    }
    assert.equal(loaded.df.constructor, 2);
    assert.equal(bytes(loaded), bytes(inMemory));
  });
});

// ===========================================================================
// tokenize — guards
// ===========================================================================
describe('tokenize guards', () => {
  it('returns an empty array for empty/undefined/null input', () => {
    assert.deepEqual(tokenize(''), []);
    assert.deepEqual(tokenize(undefined), []);
    assert.deepEqual(tokenize(null), []);
  });
  it('drops a string that is entirely stopwords', () => {
    assert.deepEqual(tokenize('the and of a to'), []);
  });
});

// ===========================================================================
// tokenize — non-English text
// ===========================================================================
describe('tokenize: Unicode', () => {
  const { search: tfSearch, bm25Search: bm25, createSearchIndex: create, addDocument: add, isSearchIndexStale: stale, TOKENIZER_VERSION } = require('../src/tfidf');

  it('keeps Cyrillic, Greek, Devanagari and Hangul words', () => {
    assert.deepEqual(tokenize('срок выпуска'), ['срок', 'выпуска']);
    assert.deepEqual(tokenize('Ημερομηνία κυκλοφορίας').length, 2);
    assert.deepEqual(tokenize('नमस्ते दुनिया'), ['नमस्ते', 'दुनिया']);
    assert.deepEqual(tokenize('배포 대상'), ['배포', '대상']);
  });

  it('folds Latin diacritics so accented and plain spellings match', () => {
    assert.deepEqual(tokenize('Dağıtım hedefi'), tokenize('dagitim hedefi'));
    assert.deepEqual(tokenize('Änderungen geprüft'), tokenize('anderungen gepruft'));
    assert.deepEqual(tokenize('Straße'), tokenize('strasse'));
    assert.deepEqual(tokenize('İSTANBUL'), tokenize('istanbul'));
  });

  it('splits Chinese and Japanese runs into bigrams, apart from adjacent Latin', () => {
    assert.deepEqual(tokenize('部署目标'), ['部署', '署目', '目标']);
    assert.deepEqual(tokenize('API連携'), ['api', '連携']);
    assert.deepEqual(tokenize('予'), ['予']);
  });

  it('leaves English tokenization unchanged', () => {
    assert.deepEqual(tokenize('deployment target'), ['deploy', 'target']);
    assert.deepEqual(tokenize('the connections, pooling!'), [stem('connections'), stem('pooling')]);
  });

  for (const title of ['リリース予定', '部署目标', 'срок выпуска', 'Dağıtım hedefi', 'deployment target']) {
    it(`finds the exact title "${title}" first among other-language memories`, () => {
      const idx = create();
      const titles = ['リリース予定', '部署目标', 'срок выпуска', 'Dağıtım hedefi', 'deployment target'];
      titles.forEach((t, i) => add(idx, `m${i}`, { title: t, body: t, tags: [] }));
      const want = `m${titles.indexOf(title)}`;
      const best = (scores) => Object.entries(scores).sort((a, b) => b[1] - a[1])[0]?.[0];
      assert.equal(best(tfSearch(idx, title)), want);
      assert.equal(best(bm25(idx, title)), want);
    });
  }

  it('treats an index built by an older tokenizer as stale', () => {
    const index = { memories: { m0: {} } };
    const idx = create();
    add(idx, 'm0', { title: 'x y', body: '', tags: [] });
    assert.equal(idx.version, TOKENIZER_VERSION);
    assert.equal(stale(idx, index), false);
    assert.equal(stale({ ...idx, version: 1 }, index), true);
    assert.equal(stale({ ...idx, version: undefined }, index), true);
  });
});

describe('words that a plain object inherits', () => {
  const tfidf = require('../src/tfidf');
  const WORDS = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'];

  function build() {
    const idx = tfidf.createSearchIndex();
    tfidf.addDocument(idx, 'mem_di', { title: 'Dependency injection style', content: 'Pass dependencies in explicitly.' });
    tfidf.addDocument(idx, 'mem_ci', { title: 'Constructor injection rule', content: 'Use the constructor, never toString or __proto__ or hasOwnProperty or valueOf.' });
    return idx;
  }

  it('are counted as numbers and found again', () => {
    const idx = build();
    for (const w of WORDS) {
      const term = tfidf.tokenize(w)[0];
      if (!term) continue;
      assert.equal(idx.df[term], 1, `${w} is counted once`);
      assert.ok(tfidf.bm25Search(idx, w).mem_ci > 0, `bm25 finds ${w}`);
      assert.ok(tfidf.search(idx, w).mem_ci > 0, `tf-idf finds ${w}`);
    }
  });

  it('do not empty the results of a query that also has other words', () => {
    const idx = build();
    const empty = tfidf.createSearchIndex();
    tfidf.addDocument(empty, 'mem_di', { title: 'Dependency injection style', content: 'Pass dependencies in explicitly.' });
    for (const w of WORDS) {
      assert.ok(tfidf.bm25Search(empty, `${w} dependency injection`).mem_di > 0, `bm25 with ${w}`);
      assert.ok(tfidf.search(empty, `${w} dependency injection`).mem_di > 0, `tf-idf with ${w}`);
    }
    assert.ok(tfidf.bm25Search(idx, 'dependency injection in class constructors').mem_di > 0);
  });

  it('survive a round trip through JSON, as a plain object too', () => {
    const plain = JSON.parse(JSON.stringify(build()));
    assert.ok(tfidf.bm25Search(plain, 'constructor').mem_ci > 0);
    assert.ok(tfidf.bm25Search(plain, 'constructor dependency').mem_di > 0);
    tfidf.removeDocument(plain, 'mem_ci');
    assert.equal(Object.prototype.hasOwnProperty.call(plain.df, 'constructor'), false);
  });

  it('an index that holds text for such a word is rebuilt', () => {
    const idx = JSON.parse(JSON.stringify(build()));
    const index = { memories: { mem_di: {}, mem_ci: {} } };
    assert.equal(tfidf.isSearchIndexStale(idx, index), false);
    idx.df.constructor = 'function Object() { [native code] }1';
    assert.equal(tfidf.isSearchIndexStale(idx, index), true);
  });
});

describe('words joined by a hyphen or an underscore', () => {
  const tfidf = require('../src/tfidf');

  it('are split into their parts, plus the parts as one word', () => {
    assert.deepEqual(tfidf.tokenize('rate-limit'), ['rate', 'limit', 'ratelimit']);
    assert.deepEqual(tfidf.tokenize('snake_case_name'), ['snake', 'case', 'name', 'snakecasenam']);
    assert.deepEqual(tfidf.tokenize('--force'), ['forc']);
    assert.deepEqual(tfidf.tokenize('--- ___ -_-'), []);
    assert.deepEqual(tfidf.tokenize('e-mail'), ['mail', 'email']);
    assert.deepEqual(tfidf.tokenize('plain words stay'), ['plain', 'word', 'stay']);
  });

  it('are found with spaces, with the hyphen, and as one word', () => {
    const idx = tfidf.createSearchIndex();
    tfidf.addDocument(idx, 'mem_rl', { title: 'API rate-limit for the orders endpoint', content: 'A follow-up e-mail goes to the self-hosted team. See auto_sync.' });
    tfidf.addDocument(idx, 'mem_other', { title: 'Unrelated note about gardening', content: 'Tomatoes need water.' });
    for (const q of ['rate limit', 'rate-limit', 'ratelimit', 'self hosted', 'self-hosted', 'email', 'follow up email', 'auto sync', 'autosync', 'sync']) {
      assert.ok(tfidf.bm25Search(idx, q).mem_rl > 0, `"${q}" finds it`);
      assert.equal(tfidf.bm25Search(idx, q).mem_other, undefined, `"${q}" does not find the other`);
    }
  });

  it('a memory written with a space is found by the hyphenated query', () => {
    const idx = tfidf.createSearchIndex();
    tfidf.addDocument(idx, 'mem_sp', { title: 'The rate limit of the orders endpoint', content: 'One hundred per minute.' });
    assert.ok(tfidf.bm25Search(idx, 'rate-limit').mem_sp > 0);
  });
});
