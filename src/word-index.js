/**
 * Brain Memory — the search index laid out by word
 *
 * search-index.json exists in two layouts. By memory: for each memory its words,
 * so looking up one word means reading all of it. By word: each word has a line
 * of its own that names the memories containing it, so the file is read as bytes
 * and only the lines of the words asked for are decoded.
 *
 *   {"version":4,"doc_count":0,"documents":{},"df":{},"layout":"words","docs":[["mem_a",8],["mem_b",5]],"words":{
 *   "deploy":"1:4",
 *   "tuesday":"1 1",
 *   "":""}}
 *
 * `docs` lists the memories with their number of words. A line gives the numbers
 * of the memories, each as the step from the one before (the first counts from
 * 1), and after a colon how often the word occurs, left out when it is once.
 * The lines are sorted by the bytes of the word.
 *
 * The whole file is valid JSON, and to a version that does not know this layout
 * it is an index by memory with nothing in it. Such a version builds or refreshes
 * an index that does not list the brain's memories, so it never searches in vain.
 * `version` is the version of the tokenizer, as in the other layout.
 *
 * Changes are kept beside the bytes until the index is written: adding a memory
 * then touches the lines of its own words, removing one goes through every line,
 * so that nothing of it stays.
 */

const NL = 10;
const QUOTE = 34;
const HEAD = /^\{"version":\d+,"doc_count":0,"documents":\{\},"df":\{\},"layout":"words","docs":\[/;
const HEAD_BYTES = 120; // more than HEAD can match
const TAIL = '"":""}}\n';

/** The file has this layout, but not all of it is there or makes sense. */
class DamagedIndexError extends Error {
  constructor(what) {
    super(`search-index.json is damaged (${what})`);
    this.name = 'DamagedIndexError';
  }
}

const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const byBytes = (a, b) => Buffer.compare(a.bytes, b.bytes);

/** [[memory number, count], ...] as the text of a line. Numbers ascend. */
function encode(list, before = -1) {
  let text = '';
  for (const [doc, count] of list) {
    text += `${text ? ' ' : ''}${doc - before}${count === 1 ? '' : `:${count}`}`;
    before = doc;
  }
  return text;
}

/** The text of a line as [[memory number, count], ...]. */
function decode(text, docs) {
  const list = [];
  let doc = -1;
  let i = 0;
  const number = () => {
    const from = i;
    let n = 0;
    for (let c = text.charCodeAt(i); c >= 48 && c <= 57; c = text.charCodeAt(++i)) n = n * 10 + (c - 48);
    if (i === from || n < 1) throw new DamagedIndexError('a line cannot be read');
    return n;
  };
  for (;;) {
    doc += number();
    let count = 1;
    if (text[i] === ':') { i++; count = number(); }
    if (doc >= docs) throw new DamagedIndexError('a line names a memory that is not listed');
    list.push([doc, count]);
    if (i === text.length) return list;
    if (text[i++] !== ' ') throw new DamagedIndexError('a line cannot be read');
  }
}

const lineOf = (word, text) => `"${word}":"${text}",\n`;

class WordIndex {
  /**
   * @param {number} version version of the tokenizer the words come from
   * @param {Array<[string, number]>} docs
   * @param {Buffer} buf the file, or anything with the lines from `start` to `end`
   */
  constructor(version, docs, buf, start, end) {
    this.version = version;
    this.docs = docs; // a removed memory leaves null here until the next write
    this.buf = buf;
    this.start = start;
    this.end = end;
    this.known = new Map(docs.map(([id], doc) => [id, doc]));
    this.added = new Map(); // word → [[memory number, count], ...], not in the bytes yet
    if (this.known.size !== docs.length) throw new DamagedIndexError('a memory is listed twice');
  }

  /**
   * @param {Buffer} buf the bytes of search-index.json
   * @returns {WordIndex|null} null when the file has the other layout
   */
  static parse(buf) {
    if (!HEAD.test(buf.toString('latin1', 0, HEAD_BYTES))) return null;
    const start = buf.indexOf(NL) + 1;
    const end = buf.length - TAIL.length;
    if (start === 0 || end < start || buf.toString('latin1', end) !== TAIL || buf[end - 1] !== NL) {
      throw new DamagedIndexError('it is cut off');
    }
    let head;
    try { head = JSON.parse(buf.toString('utf-8', 0, start) + TAIL); } catch { throw new DamagedIndexError('its first line cannot be read'); }
    if (!Array.isArray(head.docs) || !head.docs.every((d) => Array.isArray(d) && typeof d[0] === 'string' && isCount(d[1]))) {
      throw new DamagedIndexError('its list of memories cannot be read');
    }
    return new WordIndex(head.version, head.docs, buf, start, end);
  }

  /**
   * The same index, from the layout by memory. Null when it holds something this
   * layout has no place for; no tokenizer of ours writes such an index.
   */
  static from({ version, documents }) {
    const docs = [];
    const lists = new Map();
    for (const [id, entry] of Object.entries(documents)) {
      if (!entry || !entry.tf || !isCount(entry.length)) return null;
      const doc = docs.push([id, entry.length]) - 1;
      for (const [word, count] of Object.entries(entry.tf)) {
        if (!isCount(count) || count < 1) return null;
        const list = lists.get(word);
        if (list) list.push([doc, count]); else lists.set(word, [[doc, count]]);
      }
    }
    for (const word of lists.keys()) if (JSON.stringify(word) !== `"${word}"` || word === '') return null;
    const index = new WordIndex(version, [], Buffer.alloc(0), 0, 0);
    index.docs = docs;
    index.known = new Map(docs.map(([id], doc) => [id, doc]));
    index.added = lists;
    return index;
  }

  get doc_count() { return this.known.size; }

  has(id) { return this.known.has(id); }

  ids() { return [...this.known.keys()]; }

  /**
   * Where the line of a word is in the bytes: from its first byte to the first
   * byte of the next line. When there is none, both say where it would be.
   */
  find(bytes) {
    const { buf } = this;
    let lo = this.start;
    let hi = this.end;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const from = Math.max(lo, buf.lastIndexOf(NL, mid - 1) + 1);
      const to = buf.indexOf(NL, from) + 1;
      const close = buf.indexOf(QUOTE, from + 1);
      if (buf[from] !== QUOTE || to <= from || close < 0 || close + 5 > to) throw new DamagedIndexError('a line cannot be read');
      const order = buf.compare(bytes, 0, bytes.length, from + 1, close);
      if (order === 0) return { from, to, text: close + 3, found: true };
      if (order < 0) lo = to; else hi = from;
    }
    return { from: lo, to: lo, found: false };
  }

  /** The text of a line that find() returned: everything between its last quotes. */
  textOf({ text, to }) { return this.buf.toString('latin1', text, to - 3); }

  /** [[memory number, count], ...] of one word, without removed memories. */
  postings(word) {
    const at = this.find(Buffer.from(word));
    const list = at.found ? decode(this.textOf(at), this.docs.length) : [];
    const added = this.added.get(word);
    const all = added ? list.concat(added) : list;
    return this.known.size === this.docs.length ? all : all.filter(([doc]) => this.docs[doc]);
  }

  /** @param {Object} tf word → count, as termFrequencies gives it */
  add(id, tf, length) {
    this.remove(id);
    const doc = this.docs.push([id, length]) - 1;
    this.known.set(id, doc);
    for (const [word, count] of Object.entries(tf)) {
      const list = this.added.get(word);
      if (list) list.push([doc, count]); else this.added.set(word, [[doc, count]]);
    }
  }

  remove(id) {
    const doc = this.known.get(id);
    if (doc === undefined) return;
    this.docs[doc] = null;
    this.known.delete(id);
  }

  /** The added words with their place in the bytes, in the order of the file. */
  placed() {
    return [...this.added]
      .map(([word, list]) => ({ word, list, bytes: Buffer.from(word) }))
      .sort(byBytes)
      .map((a) => Object.assign(a, this.find(a.bytes)));
  }

  /** Every word with its list, in the order of the file. Lists are as stored: removed memories included. */
  * lines() {
    const added = this.placed();
    let i = 0;
    for (let from = this.start; from < this.end;) {
      for (; i < added.length && added[i].from === from && !added[i].found; i++) yield [added[i].word, added[i].list];
      const to = this.buf.indexOf(NL, from) + 1;
      const close = this.buf.indexOf(QUOTE, from + 1);
      if (this.buf[from] !== QUOTE || to <= from || close < 0 || close + 5 > to) throw new DamagedIndexError('a line cannot be read');
      const list = decode(this.textOf({ text: close + 3, to }), this.docs.length);
      const more = i < added.length && added[i].from === from ? added[i++].list : null;
      yield [this.buf.toString('utf-8', from + 1, close), more ? list.concat(more) : list];
      from = to;
    }
    for (; i < added.length; i++) yield [added[i].word, added[i].list];
  }

  /** The bytes of the file, with every change so far. */
  toBuffer() {
    const docs = this.docs.filter(Boolean);
    const head = Buffer.from(`{"version":${this.version},"doc_count":0,"documents":{},"df":{},"layout":"words","docs":${JSON.stringify(docs)},"words":{\n`);
    const tail = Buffer.from(TAIL);
    if (docs.length < this.docs.length) {
      // A memory was removed: the ones after it move up, in every line.
      let next = 0;
      const moved = this.docs.map((d) => (d ? next++ : -1));
      const out = [];
      for (const [word, list] of this.lines()) {
        const left = list.filter(([doc]) => moved[doc] >= 0).map(([doc, count]) => [moved[doc], count]);
        if (left.length > 0) out.push(lineOf(word, encode(left)));
      }
      return Buffer.concat([head, Buffer.from(out.join('')), tail]);
    }
    // Only added to: everything between the lines of the new words stays as it is.
    const parts = [head];
    let at = this.start;
    for (const a of this.placed()) {
      parts.push(this.buf.subarray(at, a.from));
      if (a.found) {
        const text = this.textOf(a);
        const list = decode(text, this.docs.length);
        parts.push(this.buf.subarray(a.from, a.to - 3), Buffer.from(` ${encode(a.list, list[list.length - 1][0])}",\n`));
      } else {
        parts.push(Buffer.from(lineOf(a.word, encode(a.list))));
      }
      at = a.to;
    }
    parts.push(this.buf.subarray(at, this.end), tail);
    return Buffer.concat(parts);
  }

  /** The same index in the layout by memory. */
  toObject() {
    const all = this.docs.map((d) => d && { tf: Object.create(null), length: d[1] });
    const df = Object.create(null);
    for (const [word, list] of this.lines()) {
      let memories = 0;
      for (const [doc, count] of list) if (all[doc]) { all[doc].tf[word] = count; memories++; }
      if (memories > 0) df[word] = memories;
    }
    const documents = {};
    this.docs.forEach((d, doc) => { if (d) documents[d[0]] = all[doc]; });
    return { version: this.version, doc_count: this.known.size, documents, df };
  }
}

module.exports = { WordIndex, DamagedIndexError };
