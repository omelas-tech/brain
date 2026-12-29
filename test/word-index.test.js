const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const tfidf = require('../src/tfidf');
const { WordIndex, DamagedIndexError } = require('../src/word-index');

// The search index laid out by word (src/word-index.js): the same results as the
// layout by memory, a file that older versions cope with, and nothing left of a
// memory that was removed.

const LAYOUT = 'BRAIN_SEARCH_LAYOUT';
let dir, before;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-words-')); before = process.env[LAYOUT]; });
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (before === undefined) delete process.env[LAYOUT]; else process.env[LAYOUT] = before;
});
const file = () => path.join(dir, 'search-index.json');
const bytes = () => fs.readFileSync(file());
const layout = () => (bytes().toString('utf-8').startsWith('{"version"') ? 'words' : 'memories');
const listed = (ids) => ({ memories: Object.fromEntries(ids.map((id) => [id, {}])) });
const build = (texts) => {
  const index = tfidf.createSearchIndex();
  for (const [id, body] of Object.entries(texts)) tfidf.addDocument(index, id, { title: id, body });
  return index;
};
const reopened = (index) => WordIndex.parse(index.toBuffer());
/** Repeatable random numbers. */
const random = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

describe('search index by word: the same results', () => {
  const odd = 'constructor toString __proto__ hasOwnProperty valueOf 2026 42 007 rate-limit snake_case dağıtım straße 連携 日本語テスト прод ｱｲｳ 𝒜𝒷𝒸 𠮷野家 zürich API deploy a 🎉 𠮷野 﨎﨏'.split(' ');
  for (const seed of [11, 12, 13]) {
    it(`random saves, changes, removals and searches (${seed})`, () => {
      const r = random(seed);
      const pick = (a) => a[Math.floor(r() * a.length)];
      const vocabulary = odd.concat(Array.from({ length: 300 }, (_, i) => `w${i.toString(36)}`));
      const text = (n) => Array.from({ length: n }, () => vocabulary[Math.floor(vocabulary.length * r() * r())]).join(' ');
      const old = tfidf.createSearchIndex();
      let words = WordIndex.from(old);
      let found = 0;
      for (let i = 0; i < 500; i++) {
        const x = r();
        const ids = Object.keys(old.documents);
        if (x < 0.4 || ids.length < 3) {
          const id = r() < 0.15 && ids.length ? pick(ids) : `mem_${i}`;
          const memory = { title: text(3), body: text(Math.floor(r() * 60)), tags: [text(1)], cues: r() < 0.2 ? [text(3)] : [] };
          tfidf.addDocument(old, id, memory);
          tfidf.addDocument(words, id, memory);
        } else if (x < 0.5) {
          const id = r() < 0.1 ? 'mem_unknown' : pick(ids);
          tfidf.removeDocument(old, id);
          tfidf.removeDocument(words, id);
        } else {
          const query = text(1 + Math.floor(r() * (r() < 0.2 ? 120 : 5)));
          const opts = r() < 0.5 ? {} : { k1: 1.2, b: 0.6, coveragePower: pick([0.5, 1]), queryStopwords: ['deploy'], minMatchMass: pick([0, 0.8]) };
          const expected = Object.entries(tfidf.bm25Search(old, query, opts));
          assert.deepEqual(Object.entries(tfidf.bm25Search(words, query, opts)), expected, query);
          found += expected.length;
        }
        if (r() < 0.3) words = reopened(words); // several changes in one write, and one at a time
        if (i % 25 === 0) {
          // Byte for byte what building it from the other layout gives, and back again.
          assert.ok(words.toBuffer().equals(WordIndex.from(old).toBuffer()));
          const back = words.toObject();
          assert.equal(back.doc_count, old.doc_count);
          assert.deepEqual(Object.entries(back.df).sort(), Object.entries(old.df).sort());
          assert.deepEqual(Object.keys(back.documents), Object.keys(old.documents));
          for (const [id, doc] of Object.entries(old.documents)) {
            assert.equal(back.documents[id].length, doc.length);
            assert.deepEqual(Object.entries(back.documents[id].tf).sort(), Object.entries(doc.tf).sort());
          }
        }
      }
      assert.ok(found > 1000, `${found} results compared`);
      assert.deepEqual(tfidf.search(words, 'deploy w1'), tfidf.search(old, 'deploy w1'));
    });
  }

  it('an empty index, and one with a memory without words', () => {
    const empty = reopened(WordIndex.from(tfidf.createSearchIndex()));
    assert.deepEqual([empty.doc_count, tfidf.bm25Search(empty, 'deploy')], [0, {}]);
    tfidf.addDocument(empty, 'mem_a', { title: '', body: '' });
    tfidf.addDocument(empty, 'mem_b', { title: 'deploy' });
    const both = reopened(empty);
    assert.deepEqual([both.ids(), tfidf.bm25Search(both, 'deploy')], [['mem_a', 'mem_b'], { mem_b: 1 }]);
  });
});

describe('search index by word: the file', () => {
  const texts = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`mem_${i}`, `shared words and the single zebra${i}`]));

  it('is written only when it is turned on, and only for a brain that is large enough', () => {
    for (const [setting, count, expected] of [[undefined, 60, 'memories'], ['words', 49, 'memories'], ['words', 50, 'words'],
      ['words:3', 3, 'words'], ['on', 60, 'memories'], ['words:x', 60, 'memories']]) {
      if (setting === undefined) delete process.env[LAYOUT]; else process.env[LAYOUT] = setting;
      tfidf.writeSearchIndex(dir, build(texts(count)));
      assert.equal(layout(), expected, `${setting} with ${count}`);
      assert.equal(tfidf.readSearchIndex(dir).doc_count, count);
    }
  });

  it('goes back to the layout by memory at the next write once it is turned off', () => {
    const index = build(texts(60));
    process.env[LAYOUT] = 'words';
    tfidf.writeSearchIndex(dir, index);
    delete process.env[LAYOUT];
    const read = tfidf.readSearchIndex(dir);
    assert.ok(read instanceof WordIndex, 'read without the setting');
    tfidf.addDocument(read, 'mem_new', { title: 'giraffe' });
    tfidf.addDocument(index, 'mem_new', { title: 'giraffe' });
    tfidf.writeSearchIndex(dir, read);
    assert.equal(layout(), 'memories');
    const now = JSON.parse(bytes());
    assert.deepEqual(Object.keys(now).sort(), ['df', 'doc_count', 'documents', 'version']);
    assert.deepEqual(tfidf.bm25Search(tfidf.readSearchIndex(dir), 'giraffe zebra7 shared'), tfidf.bm25Search(index, 'giraffe zebra7 shared'));
  });

  it('is an index with nothing in it to a version that does not know the layout', () => {
    process.env[LAYOUT] = 'words';
    tfidf.writeSearchIndex(dir, build(texts(60)));
    const seen = JSON.parse(bytes());
    assert.deepEqual([seen.version, seen.doc_count, seen.documents, seen.df], [tfidf.TOKENIZER_VERSION, 0, {}, {}]);
  });

  it('what an older version left of it is not taken for current, and goes at the next write', () => {
    process.env[LAYOUT] = 'words';
    tfidf.writeSearchIndex(dir, build(texts(60)));
    // An older version saves: it adds to the empty half and keeps what it does not know.
    const theirs = JSON.parse(bytes());
    theirs.documents.mem_new = { tf: { giraffe: 1 }, length: 1 };
    theirs.df.giraffe = 1;
    theirs.doc_count = 1;
    fs.writeFileSync(file(), JSON.stringify(theirs, null, 2) + '\n');
    const read = tfidf.readSearchIndex(dir);
    assert.ok(!(read instanceof WordIndex));
    assert.ok(tfidf.isSearchIndexStale(read, listed([...Object.keys(texts(60)), 'mem_new'])));
    tfidf.writeSearchIndex(dir, read);
    assert.ok(!bytes().includes('zebra'), 'the old lines are gone');
  });

  it('nothing of a removed memory stays, neither its words nor its id', () => {
    process.env[LAYOUT] = 'words';
    tfidf.writeSearchIndex(dir, build(texts(60)));
    const read = tfidf.readSearchIndex(dir);
    tfidf.removeDocument(read, 'mem_17');
    assert.deepEqual(tfidf.bm25Search(read, 'zebra17'), {}, 'not found before the write either');
    tfidf.writeSearchIndex(dir, read);
    assert.equal(layout(), 'words');
    assert.ok(!bytes().includes('zebra17') && !bytes().includes('"mem_17"'));
    assert.deepEqual(Object.keys(tfidf.bm25Search(tfidf.readSearchIndex(dir), 'zebra18')), ['mem_18'], 'the ones after it moved up');
  });

  it('an index with a word that has no place on a line stays laid out by memory', () => {
    process.env[LAYOUT] = 'words:0';
    for (const word of ['say "hi"', 'back\\slash', 'line\nbreak', '\ud800', '']) {
      const index = build({ mem_a: 'fine' });
      index.documents.mem_a.tf[word] = 1;
      tfidf.writeSearchIndex(dir, index);
      assert.equal(layout(), 'memories', JSON.stringify(word));
    }
    for (const count of [0, -1, 1.5, '2', null]) {
      const index = build({ mem_a: 'fine' });
      index.documents.mem_a.tf.fine = count;
      assert.equal(WordIndex.from(index), null, `count ${count}`);
    }
  });
});

describe('search index by word: which memories it lists', () => {
  it('is stale when another memory is listed, when one is missing and when the tokenizer changed', () => {
    const words = reopened(WordIndex.from(build({ mem_a: 'x1', mem_b: 'x2' })));
    const stale = (ids) => tfidf.isSearchIndexStale(words, listed(ids));
    assert.deepEqual([['mem_a', 'mem_b'], ['mem_b', 'mem_a'], ['mem_a', 'mem_c'], ['mem_a'], ['mem_a', 'mem_b', 'mem_c'], []].map(stale),
      [false, false, true, true, true, true]);
    words.version = tfidf.TOKENIZER_VERSION - 1;
    assert.equal(stale(['mem_a', 'mem_b']), true);
  });

  it('sorts words by their bytes, also where text order differs', () => {
    const index = WordIndex.from(build({ mem_a: '𠮷野 﨎﨏 zebra' }));
    const at = (word) => index.toBuffer().toString().indexOf(`"${word}"`);
    assert.ok(at('zebra') > 0 && at('zebra') < at('﨎﨏') && at('﨎﨏') < at('𠮷野'), 'as bytes');
    assert.ok('𠮷野' < '﨎﨏', 'the other way round as text');
    for (const word of ['𠮷野', '﨎﨏', 'zebra']) assert.deepEqual(reopened(index).postings(word).map(([doc]) => doc), [0], word);
  });
});

describe('search index by word: a damaged file', () => {
  const good = () => WordIndex.from(build({ mem_a: 'apple banana', mem_b: 'banana cherry', mem_c: 'cherry date' })).toBuffer().toString();
  const damaged = {
    'cut off in the list of memories': (s) => s.slice(0, 95),
    'cut off after the first line': (s) => s.slice(0, s.indexOf('\n') + 1),
    'cut off in the words': (s) => s.slice(0, s.indexOf('cherri')),
    'without its end': (s) => s.slice(0, -4),
    'with zeros at the end': (s) => s.slice(0, -40) + '\0'.repeat(40),
    'with bytes missing before its last line': (s) => s.replace(/",\n"":""/, '"":""'),
    'with an end of zeros': (s) => s.slice(0, -8) + '\0'.repeat(8),
    'with a memory listed twice': (s) => s.replace('mem_b', 'mem_a'),
    'with a length that is no number': (s) => s.replace(/\["mem_a",\d+\]/, '["mem_a","x"]'),
  };
  for (const [what, change] of Object.entries(damaged)) {
    it(`${what}: refused when it is opened`, () => {
      const bad = Buffer.from(change(good()));
      assert.throws(() => WordIndex.parse(bad), DamagedIndexError);
      fs.writeFileSync(file(), bad);
      assert.throws(() => tfidf.readSearchIndex(dir));
      assert.equal(tfidf.refreshDocuments(dir, listed(['mem_a']), null), false, 'left for the next recall');
    });
  }

  const lines = {
    'a memory number that is too high': '"cherri":"2:9 7"',
    'text instead of numbers': '"cherri":"x"',
    'a step of nothing': '"cherri":"0"',
    'an empty line': '"cherri":""',
    'a gap': '"cherri":"2  1"',
    'something else between two numbers': '"cherri":"2,1"',
  };
  for (const [what, line] of Object.entries(lines)) {
    it(`${what}: found when the word is looked up, and the index is built again`, () => {
      process.env[LAYOUT] = 'words:0';
      const brain = { memories: {} };
      for (const [id, body] of [['mem_a', 'apple banana'], ['mem_b', 'banana cherry'], ['mem_c', 'cherry date']]) {
        fs.writeFileSync(path.join(dir, `${id}.md`), `---\nid: ${id}\n---\n\n${body}\n`);
        brain.memories[id] = { title: id, path: `${id}.md`, tags: [] };
      }
      const right = tfidf.currentSearchIndex(dir, brain);
      const expected = tfidf.bm25Search(right, 'cherry');
      assert.equal(Object.keys(expected).length, 2);
      const bad = Buffer.from(bytes().toString().replace(/"cherri":"[^"]*"/, line));
      fs.writeFileSync(file(), bad);
      assert.throws(() => tfidf.bm25Search(tfidf.readSearchIndex(dir), 'cherry'), DamagedIndexError);
      const read = tfidf.currentSearchIndex(dir, brain);
      assert.deepEqual(tfidf.bm25Search(read, 'cherry'), expected);
      assert.ok(!bytes().equals(bad), 'the file is whole again');
      assert.deepEqual(tfidf.bm25Search(read, 'cherry apple'), tfidf.bm25Search(right, 'cherry apple'));

      // A write never fails for it: the file goes, and the next recall builds it.
      fs.writeFileSync(file(), bad);
      const forWriting = tfidf.readSearchIndex(dir);
      tfidf.removeDocument(forWriting, 'mem_a');
      tfidf.writeSearchIndex(dir, forWriting);
      assert.ok(!fs.existsSync(file()));
      assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp.')), []);
    });
  }
});

describe('search index by word: the commands', () => {
  const bin = (name) => path.join(__dirname, '..', 'bin', `${name}.js`);
  const env = (setting) => ({ ...process.env, BRAIN_DIR: dir, HOME: dir, [LAYOUT]: setting });
  const run = (setting, name, args, input) => execFileSync(process.execPath, [bin(name), ...args], { env: env(setting), input, encoding: 'utf-8' });
  const save = (setting, memories) => JSON.parse(run(setting, 'memorize', [], JSON.stringify({
    memories: memories.map(([title, content]) => ({ title, content, type: 'learning', path: `professional/${title}.md`, tags: [], origin: 'user' })),
  }))).stored.map((m) => m.id);
  const titles = (setting, ...query) => JSON.parse(run(setting, 'recall', query)).map((m) => m.title);

  beforeEach(() => fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ version: '2.0', memory_count: 0, memories: {} })));

  it('save, recall, session start, forget and reindex work on it, turned on and off in turn', () => {
    save('words:3', [['alpha', 'the walrus sings'], ['beta', 'the walrus sleeps']]);
    assert.equal(layout(), 'memories', 'two memories: still small');
    const [gamma] = save('words:3', [['gamma', 'the ostrich runs']]);
    assert.equal(layout(), 'words');
    assert.deepEqual(titles('words:3', 'ostrich'), ['gamma']);
    assert.deepEqual(titles('', 'ostrich'), ['gamma'], 'read without the setting');
    assert.equal(layout(), 'words', 'a recall changes nothing');
    assert.equal(JSON.parse(run('words:3', 'session-start', ['--project', 'x'])).memory_count, 3);
    save('words:3', [['delta', 'an ostrich walks']]);
    assert.deepEqual(titles('words:3', 'ostrich').sort(), ['delta', 'gamma']);
    run('words:3', 'forget', [gamma]);
    assert.equal(layout(), 'words');
    assert.deepEqual(titles('words:3', 'ostrich'), ['delta']);
    assert.ok(!bytes().includes('gamma'));
    save('', [['epsilon', 'a third ostrich']]);
    assert.equal(layout(), 'memories', 'written as before once it is off');
    assert.deepEqual(titles('', 'ostrich').sort(), ['delta', 'epsilon']);
    run('words:3', 'recall', ['--reindex']);
    assert.equal(layout(), 'words');
    assert.deepEqual(titles('', 'ostrich').sort(), ['delta', 'epsilon']);
  });

  it('a damaged file: recall and save work, forget says so and changes nothing, as before', () => {
    const [alpha] = save('words:1', [['alpha', 'the walrus sings'], ['beta', 'a walrus sleeps']]);
    const cut = bytes().subarray(0, 150);
    fs.writeFileSync(file(), cut);
    const refused = spawnSync(process.execPath, [bin('forget'), alpha], { env: env('words:1'), encoding: 'utf-8' });
    assert.match(refused.stdout + refused.stderr, /Corrupt search-index\.json/);
    assert.deepEqual(titles('words:1', 'walrus').sort(), ['alpha', 'beta']);
    fs.writeFileSync(file(), cut);
    save('words:1', [['gamma', 'one more walrus']]);
    assert.deepEqual(titles('words:1', 'walrus').sort(), ['alpha', 'beta', 'gamma']);
  });
});
