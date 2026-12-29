/**
 * Brain Memory — TF-IDF Search Engine
 *
 * Lightweight, zero-dependency TF-IDF implementation for semantic search
 * across brain memories. Builds a search index at memorize time and
 * computes cosine similarity at recall time.
 *
 * This replaces the "agent eyeballs relevance" approach with deterministic
 * math: tokenize → TF-IDF weights → cosine similarity → numeric score.
 */

const fs = require('fs');
const path = require('path');
const { retryBusy } = require('./fs-retry');
const { readMemoryFile } = require('./memory-file');
const { porter2 } = require('./stemmer');
const { WordIndex, DamagedIndexError } = require('./word-index');

const SEARCH_INDEX_FILE = 'search-index.json';

// Common English stopwords — filtered out during tokenization
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
  'of', 'with', 'by', 'from', 'is', 'was', 'are', 'were', 'be', 'been',
  'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would',
  'could', 'should', 'may', 'might', 'shall', 'can', 'need', 'must',
  'it', 'its', 'this', 'that', 'these', 'those', 'i', 'me', 'my', 'we',
  'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'they', 'them',
  'their', 'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how',
  'all', 'each', 'every', 'both', 'few', 'more', 'most', 'other', 'some',
  'such', 'no', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very',
  'just', 'about', 'above', 'after', 'again', 'also', 'any', 'because',
  'before', 'between', 'during', 'if', 'into', 'then', 'there', 'up',
  'out', 'over', 'under', 'here', 'as', 'like', 'use', 'used', 'using',
]);

/**
 * Stem an English word with Porter2 (Snowball English): see ./stemmer.js.
 * Singular and plural share a stem (bike/bikes, kit/kits), and short roots
 * are kept whole (metal, water, notes stay apart from met, wat, not).
 *
 * @param {string} word - Lowercase word
 * @returns {string} Stemmed word
 */
function stem(word) {
  return porter2(word);
}

// Bump when tokenize() changes how text maps to terms: an index built by an
// older tokenizer is treated as stale and rebuilt on the next recall.
//   1 — ASCII only (dropped every non-ASCII letter)
//   2 — Unicode letters, Latin diacritics folded, CJK split into bigrams
//   3 — Porter2 stemmer (fixes silent-e and 4-letter plurals, stops merging
//       unrelated words such as metal/met and notes/not)
//   4 — words joined by "-" or "_" are indexed by their parts and as one
//       joined word ("rate-limit" → rate, limit, ratelimit), so "rate limit"
//       and "ratelimit" both find it; marks such as "---" are dropped
const TOKENIZER_VERSION = 4;

// Scripts written without spaces between words. Runs of these are split into
// overlapping character bigrams, which index the same way for a short query
// and a long body, so an exact title always matches itself.
const UNSPACED_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC]+/gu;
const UNSPACED_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC]/u;
const ASCII_WORD = /^[a-z0-9]+$/;

// Latin letters with no Unicode decomposition, folded to their usual ASCII
// spelling so "dagitim" finds "dağıtım" and "strasse" finds "straße".
const LATIN_FOLD = { 'ı': 'i', 'ß': 'ss', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'đ': 'd', 'ð': 'd', 'ł': 'l', 'þ': 'th' };
const LATIN_FOLD_RE = new RegExp(`[${Object.keys(LATIN_FOLD).join('')}]`, 'g');

/** Normalize, lowercase and fold Latin diacritics (é→e, ü→u, ş→s, İ→i). */
function normalizeText(text) {
  return String(text)
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    // Strip combining marks only after Latin letters: in other scripts
    // (Japanese dakuten, Devanagari vowel signs) they carry meaning.
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(LATIN_FOLD_RE, (c) => LATIN_FOLD[c]);
}

/** Overlapping bigrams of a run of unspaced-script characters. */
function bigrams(run) {
  const chars = Array.from(run);
  if (chars.length === 1) return chars;
  const out = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}

/**
 * Tokenize text into terms. English words are stemmed and stopword-filtered;
 * words in other scripts are kept whole, and Chinese/Japanese runs become
 * character bigrams.
 *
 * @param {string} text - Input text
 * @returns {string[]} Array of tokens
 */
function tokenize(text) {
  if (!text) return [];

  const tokens = [];
  // Separate unspaced-script runs from neighbouring words ("API連携" → "api", "連携").
  const spaced = normalizeText(text).replace(UNSPACED_RUN, ' $& ');
  for (const word of spaced.split(/[^\p{L}\p{M}\p{N}_-]+/u)) {
    if (!word) continue;
    if (UNSPACED_CHAR.test(word)) {
      tokens.push(...bigrams(word));
    } else if (word.includes('-') || word.includes('_')) {
      // "rate-limit", "snake_case_name", "--force": the parts, then the parts
      // written as one word.
      const parts = word.split(/[-_]+/).filter(Boolean);
      for (const part of parts) pushWord(tokens, part);
      if (parts.length > 1) pushWord(tokens, parts.join(''));
    } else {
      pushWord(tokens, word);
    }
  }
  return tokens;
}

function pushWord(tokens, word) {
  if (ASCII_WORD.test(word)) {
    if (word.length >= 2 && !STOPWORDS.has(word)) tokens.push(stem(word));
  } else if (Array.from(word).length >= 2) {
    tokens.push(word);
  }
}

/**
 * Compute term frequencies for a token list.
 *
 * @param {string[]} tokens - Array of tokens
 * @returns {Object} Map of term → count
 */
function termFrequencies(tokens) {
  const tf = termMap();
  for (const token of tokens) {
    tf[token] = (tf[token] || 0) + 1;
  }
  return tf;
}

// A map keyed by words must not inherit from Object.prototype: on a plain
// object the words "constructor", "toString" and "__proto__" read as built-in
// functions, which turns their counts into text and every score into NaN.
function termMap(from) {
  const map = Object.create(null);
  if (from && typeof from === 'object') {
    for (const key of Object.keys(from)) map[key] = from[key];
  }
  return map;
}

/** Read one word's value from a map that may be a plain object. */
function own(map, key) {
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/**
 * Make a parsed search index safe for any word. `df` is written to by
 * addDocument, so it gets no prototype: on a plain object "__proto__" is a
 * setter and the count would be lost.
 *
 * The word map of each memory (`tf`) stays as JSON.parse made it. It is never
 * written to, only read, and every read has to go through own(), Object.keys or
 * Object.entries, which see no inherited word. Copying these maps too took about
 * half of the time it takes to load the index of a large brain, on every recall
 * and every write.
 */
function reviveSearchIndex(searchIndex) {
  if (!searchIndex || typeof searchIndex !== 'object') return searchIndex;
  // An older version that changed an index laid out by word filled the empty
  // half it knows and kept the rest, which is out of date from then on.
  if (searchIndex.layout) { delete searchIndex.layout; delete searchIndex.docs; delete searchIndex.words; }
  if (searchIndex.df && typeof searchIndex.df === 'object') searchIndex.df = termMap(searchIndex.df);
  return searchIndex;
}

// Words that a plain object inherits. An index written before word maps lost
// their prototype holds text instead of a count for any of these it met.
const INHERITED_WORDS = Object.getOwnPropertyNames(Object.prototype);

function hasDamagedCounts(searchIndex) {
  const df = searchIndex && searchIndex.df;
  if (!df || typeof df !== 'object') return false;
  return INHERITED_WORDS.some((w) => Object.prototype.hasOwnProperty.call(df, w) && !Number.isFinite(df[w]));
}

/**
 * Compute TF-IDF vector for a document given corpus-wide IDF values.
 *
 * TF = (term count in doc) / (total terms in doc)
 * IDF = log(N / df) where df = docs containing the term
 *
 * @param {Object} tf - Term frequency map for this document
 * @param {Object} idf - IDF values (term → idf weight)
 * @param {number} docLength - Total number of tokens in document
 * @returns {Object} Sparse TF-IDF vector (term → weight)
 */
function computeTfidfVector(tf, idf, docLength) {
  const vector = termMap();
  if (docLength === 0) return vector;

  for (const [term, count] of Object.entries(tf)) {
    const tfNorm = count / docLength;
    const idfVal = own(idf, term) || 0;
    const weight = tfNorm * idfVal;
    if (weight > 0) {
      vector[term] = Math.round(weight * 10000) / 10000;
    }
  }
  return vector;
}

/**
 * Cosine similarity between two sparse vectors.
 *
 * @param {Object} a - Sparse vector (term → weight)
 * @param {Object} b - Sparse vector (term → weight)
 * @returns {number} Similarity (0.0-1.0)
 */
function cosineSimilarity(a, b) {
  let dot = 0;
  let magA = 0;
  let magB = 0;

  for (const [term, weight] of Object.entries(a)) {
    magA += weight * weight;
    if (b[term]) {
      dot += weight * b[term];
    }
  }

  for (const weight of Object.values(b)) {
    magB += weight * weight;
  }

  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Build text content from a memory for indexing.
 * Concatenates title, body, tags and cues with appropriate weighting
 * (title terms appear 3x, tags and cues 2x, body 1x).
 *
 * @param {Object} memory - Memory object with title, body, tags
 * @returns {string} Combined text for tokenization
 */
function buildMemoryText(memory) {
  const parts = [];

  // Title gets 3x weight (repeat it)
  if (memory.title) {
    parts.push(memory.title, memory.title, memory.title);
  }

  // Tags get 2x weight
  if (memory.tags && Array.isArray(memory.tags)) {
    const tagText = memory.tags.join(' ');
    parts.push(tagText, tagText);
  }

  // Cues (anticipatory phrases: the later situations this memory should come
  // back in) are weighted like tags. They feed search only — never tag-overlap
  // links or contradiction candidates, which read `tags`.
  if (memory.cues && Array.isArray(memory.cues)) {
    const cueText = memory.cues.join(' ');
    parts.push(cueText, cueText);
  }

  // Body gets 1x weight
  if (memory.body) {
    parts.push(memory.body);
  }

  // Content field (used in some memories)
  if (memory.content && memory.content !== memory.body) {
    parts.push(memory.content);
  }

  return parts.join(' ');
}

// ─────────────────────────────────────────────────────────
// Search Index Management
// ─────────────────────────────────────────────────────────

// The search index has two layouts (src/word-index.js). Every function below that
// takes a search index takes either: a plain object, laid out by memory, or a
// WordIndex. Both give the same results.

/**
 * From how many memories on an index is written by word, or Infinity for never.
 * BRAIN_SEARCH_LAYOUT=words turns it on; "words:<n>" also sets the number. A
 * small index is read in no time either way and stays in the layout that every
 * version knows.
 */
const WORDS_FROM = 50;
function wordsFrom() {
  const m = /^words(?::(\d+))?$/.exec(process.env.BRAIN_SEARCH_LAYOUT || '');
  return m ? Number(m[1] ?? WORDS_FROM) : Infinity;
}

/**
 * Read the search index from disk, in whichever layout it has.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @returns {Object|null} Search index or null if not found
 */
function readSearchIndex(brainDir) {
  const indexPath = path.join(brainDir, SEARCH_INDEX_FILE);
  try {
    const bytes = fs.readFileSync(indexPath);
    return WordIndex.parse(bytes) || reviveSearchIndex(JSON.parse(bytes.toString('utf-8')));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** The text or bytes of search-index.json for an index of either layout. */
function serialize(searchIndex) {
  if (searchIndex.doc_count >= wordsFrom()) {
    const words = searchIndex instanceof WordIndex ? searchIndex : WordIndex.from(searchIndex);
    if (words) return words.toBuffer();
  }
  return JSON.stringify(searchIndex instanceof WordIndex ? searchIndex.toObject() : searchIndex, null, 2) + '\n';
}

/**
 * Write the search index to disk (atomically).
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {Object} searchIndex - The search index object
 */
function writeSearchIndex(brainDir, searchIndex) {
  const indexPath = path.join(brainDir, SEARCH_INDEX_FILE);
  const crypto = require('crypto');
  const tmpPath = indexPath + '.tmp.' + crypto.randomBytes(4).toString('hex');
  let content;
  try { content = serialize(searchIndex); } catch (err) {
    if (!(err instanceof DamagedIndexError)) throw err;
    // The memories themselves are written. Without the file, the next recall
    // builds the index from them.
    fs.rmSync(indexPath, { force: true });
    return;
  }
  fs.writeFileSync(tmpPath, content);
  retryBusy(() => fs.renameSync(tmpPath, indexPath));
}

/**
 * Create a new empty search index.
 *
 * @returns {Object} Empty search index
 */
function createSearchIndex() {
  return {
    version: TOKENIZER_VERSION,
    doc_count: 0,
    documents: {},    // memoryId → { tf: {term→count}, length: N }
    df: termMap(),    // term → number of documents containing it
  };
}

/**
 * Recompute IDF values from the current document frequencies.
 *
 * @param {Object} searchIndex - The search index
 * @returns {Object} IDF map (term → idf weight)
 */
function computeIdf(searchIndex) {
  const N = searchIndex.doc_count;
  if (N === 0) return termMap();

  const idf = termMap();
  for (const [term, df] of Object.entries(searchIndex.df)) {
    // Smoothed IDF: ensures terms present in all docs still get a small positive weight
    idf[term] = Math.log(1 + N / df);
  }
  return idf;
}

/**
 * Add a memory document to the search index.
 *
 * @param {Object} searchIndex - The search index (mutated)
 * @param {string} memoryId - Memory ID
 * @param {Object} memory - Memory object (title, body, tags, content)
 * @returns {Object} The mutated search index
 */
function addDocument(searchIndex, memoryId, memory) {
  const text = buildMemoryText(memory);
  const tokens = tokenize(text);
  const tf = termFrequencies(tokens);

  if (searchIndex instanceof WordIndex) {
    searchIndex.add(memoryId, tf, tokens.length);
    return searchIndex;
  }

  // Remove old version if re-indexing
  if (searchIndex.documents[memoryId]) {
    removeDocument(searchIndex, memoryId);
  }

  searchIndex.documents[memoryId] = {
    tf,
    length: tokens.length,
  };
  searchIndex.doc_count++;

  // Update document frequencies
  for (const term of Object.keys(tf)) {
    searchIndex.df[term] = (own(searchIndex.df, term) || 0) + 1;
  }

  return searchIndex;
}

/**
 * Remove a memory document from the search index.
 *
 * @param {Object} searchIndex - The search index (mutated)
 * @param {string} memoryId - Memory ID
 * @returns {Object} The mutated search index
 */
function removeDocument(searchIndex, memoryId) {
  if (searchIndex instanceof WordIndex) {
    searchIndex.remove(memoryId);
    return searchIndex;
  }

  const doc = searchIndex.documents[memoryId];
  if (!doc) return searchIndex;

  // Decrement document frequencies
  for (const term of Object.keys(doc.tf)) {
    if (own(searchIndex.df, term)) {
      searchIndex.df[term]--;
      if (searchIndex.df[term] <= 0) {
        delete searchIndex.df[term];
      }
    }
  }

  delete searchIndex.documents[memoryId];
  searchIndex.doc_count--;

  return searchIndex;
}

/**
 * Compute TF-IDF relevance scores for a query against all indexed memories.
 *
 * @param {Object} searchIndex - The search index
 * @param {string} query - The search query
 * @returns {Object} Map of memoryId → relevance score (0.0-1.0)
 */
function search(searchIndex, query) {
  if (!searchIndex || searchIndex.doc_count === 0) return {};
  if (searchIndex instanceof WordIndex) searchIndex = searchIndex.toObject();

  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return {};

  const queryTf = termFrequencies(queryTokens);
  const idf = computeIdf(searchIndex);
  const queryVector = computeTfidfVector(queryTf, idf, queryTokens.length);

  const scores = {};

  for (const [memoryId, doc] of Object.entries(searchIndex.documents)) {
    const docVector = computeTfidfVector(doc.tf, idf, doc.length);
    const sim = cosineSimilarity(queryVector, docVector);
    if (sim > 0) {
      scores[memoryId] = Math.round(sim * 1000) / 1000;
    }
  }

  return scores;
}

/** What the scoring asks of an index laid out by memory, in the shape of a WordIndex. */
function byMemory(searchIndex) {
  const entries = Object.entries(searchIndex.documents);
  return {
    docs: entries.map(([id, doc]) => [id, doc.length || 0]),
    postings(term) {
      const list = [];
      entries.forEach(([, doc], i) => {
        const count = own(doc.tf, term) || 0;
        if (count !== 0) list.push([i, count]);
      });
      return list;
    },
  };
}

/** opts.minMatchMass applies from this many memories on. */
const MASS_MIN_DOCS = 50;

/**
 * BM25 relevance scoring for a query against all indexed memories.
 *
 * Fixes two TF-IDF-cosine weaknesses that buried long, detailed memories under
 * short distractors: BM25 SATURATES term frequency (k1) and normalizes document
 * length GENTLY (b), instead of dividing TF by full length and cosine by full
 * magnitude (which penalized the richer oracle memories for being longer). The
 * field weighting baked into the index (title 3x, tags 2x via buildMemoryText)
 * is preserved. Scores are normalized to 0..1 by the top score so they blend
 * cleanly into the scorer's recall formula (which expects relevance in [0,1]).
 *
 * Top-score normalization alone is RELATIVE — the best match for a nonsense
 * query would still get relevance 1.0. To keep scores honest in absolute
 * terms, each normalized score is scaled by the doc's IDF-weighted QUERY
 * COVERAGE (share of the query's informative mass the doc actually matched).
 * A doc matching every informative term keeps its score; a doc matching one
 * term of a four-term query is capped near 0.25 no matter how strong that
 * single match is.
 *
 * @param {Object} searchIndex - The search index
 * @param {string} query - The search query
 * @param {Object} [opts] - { k1 = 1.5, b = 0.75, coveragePower = 1, queryStopwords = [], minMatchMass = 0 }
 * @returns {Object} Map of memoryId → normalized relevance score (0.0-1.0)
 */
function bm25Search(searchIndex, query, opts = {}) {
  try {
    return bm25Scores(searchIndex, query, opts);
  } catch (err) {
    // A damaged line of an index by word shows only when it is read.
    if (!(err instanceof DamagedIndexError) || !searchIndex.rebuild) throw err;
    return bm25Scores(searchIndex.rebuild(), query, opts);
  }
}

function bm25Scores(searchIndex, query, opts) {
  if (!searchIndex || searchIndex.doc_count === 0) return {};

  let queryTokens = tokenize(query);
  if (opts.queryStopwords && opts.queryStopwords.length) {
    const drop = new Set(opts.queryStopwords.flatMap((word) => tokenize(word)));
    queryTokens = queryTokens.filter((token) => !drop.has(token));
  }
  if (queryTokens.length === 0) return {};

  const k1 = opts.k1 != null ? opts.k1 : 1.5;
  const b = opts.b != null ? opts.b : 0.75;
  const N = searchIndex.doc_count;
  const byWord = searchIndex instanceof WordIndex;
  const { docs, postings } = byWord
    ? { docs: searchIndex.docs, postings: (t) => searchIndex.postings(t) }
    : byMemory(searchIndex);

  // Average document length (for length normalization).
  let totalLen = 0;
  for (const d of docs) if (d) totalLen += d[1]; // null: removed, not written yet
  const avgdl = N > 0 ? totalLen / N : 0;

  // BM25 IDF per (deduped) query term, floored at 0 so a term present in nearly
  // every document can't contribute a negative score.
  const qTerms = [...new Set(queryTokens)];
  const lists = qTerms.map(postings);
  const idf = qTerms.map((t, i) => {
    const df = byWord ? lists[i].length : own(searchIndex.df, t) || 0;
    return Math.max(0, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  });

  // Total informative mass of the query. Terms absent from the corpus (df=0)
  // carry high IDF and can never be matched — a query mostly about things the
  // brain doesn't know SHOULD yield low relevance everywhere.
  let idfTotal = 0;
  for (const weight of idf) idfTotal += weight;

  // Not in a small brain: with a few dozen memories, often about one thing,
  // every word looks common and the bar would hide all of them.
  const minMass = opts.minMatchMass > 0 && N >= MASS_MIN_DOCS ? opts.minMatchMass : 0;
  const idfMax = Math.log(1 + (N - 1 + 0.5) / (1 + 0.5)); // a word one memory uses
  const scoreOf = new Float64Array(docs.length);
  const matchedOf = new Float64Array(docs.length);
  lists.forEach((list, i) => {
    for (const [doc, f] of list) {
      const denom = f + k1 * (1 - b + b * (avgdl > 0 ? docs[doc][1] / avgdl : 0));
      scoreOf[doc] += idf[i] * (f * (k1 + 1)) / denom;
      matchedOf[doc] += idf[i];
    }
  });
  const raw = {};
  const coverage = {};
  let maxScore = 0;
  for (let doc = 0; doc < docs.length; doc++) {
    const score = scoreOf[doc];
    const matchedIdf = matchedOf[doc];
    // An absolute bar (opts.minMatchMass): the matched words must carry this
    // much information, counted in words that only one memory uses. Relevance
    // below is relative to the best match, so "ok, go ahead" can reach 1.0 on
    // one ordinary word; this cannot.
    if (score > 0 && minMass > 0 && matchedIdf / idfMax < minMass) continue;
    if (score > 0) {
      const memoryId = docs[doc][0];
      raw[memoryId] = score;
      coverage[memoryId] = idfTotal > 0 ? matchedIdf / idfTotal : 0;
      if (score > maxScore) maxScore = score;
    }
  }

  // Normalize to 0..1 by the top score (preserves ranking, keeps the [0,1]
  // contract the recall scorer's relevance blend expects), then scale by
  // query coverage so the absolute match quality survives normalization.
  const scores = {};
  const power = opts.coveragePower != null ? opts.coveragePower : 1;
  if (maxScore > 0) {
    for (const [id, s] of Object.entries(raw)) {
      const covered = power === 1 ? coverage[id] : Math.pow(coverage[id], power);
      scores[id] = Math.round((s / maxScore) * covered * 1000) / 1000;
    }
  }
  return scores;
}

/**
 * Rebuild the entire search index from memory files on disk.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {Object} index - The brain index (index.json)
 * @returns {Object} Fresh search index
 */
function rebuildIndex(brainDir, index) {
  const searchIndex = createSearchIndex();

  if (!index || !index.memories) return searchIndex;

  for (const [memoryId, entry] of Object.entries(index.memories)) {
    const file = readMemoryFile(brainDir, memoryId, entry.path);
    addDocument(searchIndex, memoryId, {
      title: entry.title || '',
      body: file?.body || '',
      tags: entry.tags || [],
      cues: entry.cues || [],
    });
  }

  return searchIndex;
}

/**
 * Bring the search entries of some memories up to date with their files, after
 * a sync or an import wrote or removed them: one entry at a time, in the index
 * as it is on disk. An entry whose memory is no longer listed is taken out.
 *
 * A search index that is missing, cannot be read or needs a rebuild anyway is
 * left exactly as it is: recall and session start rebuild it (isSearchIndexStale).
 *
 * @param {string} brainDir
 * @param {Object} index the brain index as it is now
 * @param {Iterable<string>|null} ids the memories whose file or title, tags or cues changed; null for every memory
 * @returns {boolean} whether the search index was updated
 */
function refreshDocuments(brainDir, index, ids) {
  if (!index || !index.memories || typeof index.memories !== 'object') return false;
  let searchIndex;
  try { searchIndex = readSearchIndex(brainDir); } catch { return false; }
  const listed = searchIndex && idsOf(searchIndex);
  if (!listed || (searchIndex.version || 1) !== TOKENIZER_VERSION || hasDamagedCounts(searchIndex)) return false;

  let changed = false;
  for (const id of listed) {
    if (!Object.prototype.hasOwnProperty.call(index.memories, id)) { removeDocument(searchIndex, id); changed = true; }
  }
  for (const id of ids || Object.keys(index.memories)) {
    if (!Object.prototype.hasOwnProperty.call(index.memories, id)) continue; // taken out above
    const entry = index.memories[id];
    if (!entry || typeof entry !== 'object') continue;
    const file = readMemoryFile(brainDir, id, entry.path);
    addDocument(searchIndex, id, {
      title: entry.title || '',
      body: file?.body || '',
      tags: entry.tags || [],
      cues: entry.cues || [],
    });
    changed = true;
  }
  if (changed) writeSearchIndex(brainDir, searchIndex);
  return changed;
}

/** The memories an index lists, or null when it is no search index. */
function idsOf(searchIndex) {
  if (searchIndex instanceof WordIndex) return searchIndex.ids();
  return searchIndex.documents && typeof searchIndex.documents === 'object' ? Object.keys(searchIndex.documents) : null;
}

/**
 * The search index of a brain, as it is on disk or, when that one is missing,
 * cannot be read or is stale, built again and written.
 *
 * @param {string} brainDir
 * @param {Object} index parsed index.json
 * @returns {Object} a search index that lists exactly the memories of `index`
 */
function currentSearchIndex(brainDir, index) {
  let fresh = null;
  const rebuild = () => {
    if (!fresh) {
      fresh = rebuildIndex(brainDir, index);
      writeSearchIndex(brainDir, fresh);
    }
    return fresh;
  };
  let searchIndex;
  try { searchIndex = readSearchIndex(brainDir); } catch { searchIndex = null; }
  if (isSearchIndexStale(searchIndex, index)) return rebuild();
  if (searchIndex instanceof WordIndex) searchIndex.rebuild = rebuild;
  return searchIndex;
}

/**
 * Is the persisted search index out of sync with index.json?
 *
 * The search index drifts whenever memories change outside memorize's
 * addDocument path (forget, sleep/consolidate, sync pull, manual edit) — and a
 * present-but-empty index silently makes every relevance score 0. Both `recall`
 * and `session-start` must rebuild when the doc SET (not mere presence) drifts.
 *
 * @param {Object|null} searchIndex - parsed search-index.json (or null if absent)
 * @param {Object} index - parsed index.json
 * @returns {boolean} true when a rebuild is required
 */
function isSearchIndexStale(searchIndex, index) {
  const byWord = searchIndex instanceof WordIndex;
  if (!searchIndex || !(byWord || searchIndex.documents)) return true;
  if ((searchIndex.version || 1) !== TOKENIZER_VERSION) return true;
  if (hasDamagedCounts(searchIndex)) return true;
  const memIds = Object.keys((index && index.memories) || {});
  if (byWord) return searchIndex.doc_count !== memIds.length || !memIds.every((id) => searchIndex.has(id));
  const docCount = searchIndex.doc_count != null
    ? searchIndex.doc_count
    : Object.keys(searchIndex.documents).length;
  if (docCount !== memIds.length) return true;
  for (const id of memIds) if (!(id in searchIndex.documents)) return true;
  return false;
}

module.exports = {
  // Core primitives
  tokenize,
  stem,
  TOKENIZER_VERSION,
  reviveSearchIndex,
  termFrequencies,
  computeTfidfVector,
  cosineSimilarity,
  buildMemoryText,
  // Index management
  createSearchIndex,
  readSearchIndex,
  writeSearchIndex,
  currentSearchIndex,
  addDocument,
  removeDocument,
  computeIdf,
  search,
  bm25Search,
  rebuildIndex,
  refreshDocuments,
  isSearchIndexStale,
  // Constants
  SEARCH_INDEX_FILE,
  STOPWORDS,
};
