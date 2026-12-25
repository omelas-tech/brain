/**
 * Recall matches the words in the search index. When a sync or an import
 * changes the text of a memory, or takes a memory away, recall must find the
 * new words and no longer the old ones, without waiting for a rebuild.
 */

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cloud = require('../src/cloud-sync');
const git = require('../src/git-sync');
const tfidf = require('../src/tfidf');
const { exportBrain, importBrain } = require('../src/export-import');
const { startReferenceStore } = require('../store/conformance/helpers');

const BIN = path.join(__dirname, '..', 'bin');
let tmp;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-search-refresh-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const env = (dir) => ({ ...process.env, BRAIN_DIR: dir, BRAIN_AUTO_SYNC: 'off' });

function brain(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ version: '2.0', memory_count: 0, memories: {} }, null, 2));
  return dir;
}

/** Store one memory with the real command. Returns its id. */
function memorize(dir, title, content, where = 'professional/notes') {
  const out = execFileSync(process.execPath, [path.join(BIN, 'memorize.js')], {
    input: JSON.stringify({ memories: [{ title, type: 'learning', path: where, content, tags: ['note'] }] }),
    env: env(dir), encoding: 'utf-8',
  });
  return JSON.parse(out).stored[0].id;
}

/** The ids the real recall command returns for a query. */
function recall(dir, query) {
  const out = execFileSync(process.execPath, [path.join(BIN, 'recall.js'), query, '--top', '10'], { env: env(dir), encoding: 'utf-8' });
  return JSON.parse(out).map((r) => r.id);
}

/** Change the text of a memory the way a person or an agent does: in the file. */
function rewrite(dir, id, from, to, at) {
  const file = path.join(dir, readJSON(path.join(dir, 'index.json')).memories[id].path);
  const text = fs.readFileSync(file, 'utf-8');
  assert.ok(text.includes(from));
  fs.writeFileSync(file, text.split(from).join(to));
  if (at) fs.utimesSync(file, at, at);
}

const fileOf = (dir, id) => path.join(dir, readJSON(path.join(dir, 'index.json')).memories[id].path);
const searchFile = (dir) => path.join(dir, 'search-index.json');

describe('Brain Cloud sync: recall follows the text a sync brought', () => {
  let ref;
  let n = 0;
  before(async () => { ref = await startReferenceStore({ maxBrains: 0 }); });
  after(async () => { await ref.close(); });

  async function two() {
    const a = brain('a');
    const b = brain('b');
    await cloud.loginWithToken(a, ref.url, ref.token, { brain: `search-${++n}` });
    await cloud.loginWithToken(b, ref.url, ref.token);
    await cloud.useBrain(b, cloud.readConfig(a).brain_id);
    return { a, b };
  }

  it('a changed text: the new word is found, the old one is not', async () => {
    const { a, b } = await two();
    const id = memorize(a, 'Deploy notes', 'We ship with the zeppelin pipeline every friday.');
    memorize(a, 'Coffee', 'Prefers an oat flat white in the morning.', 'personal/food');
    await cloud.sync(a);
    await cloud.sync(b);
    assert.deepEqual(recall(b, 'zeppelin'), [id]);

    rewrite(a, id, 'zeppelin', 'quokka');
    await cloud.sync(a);
    const got = await cloud.sync(b);
    assert.equal(got.reindexed, true);
    assert.deepEqual(recall(b, 'quokka'), [id]);
    assert.deepEqual(recall(b, 'zeppelin'), []);
  });

  it('a memory that was taken away is no longer found', async () => {
    const { a, b } = await two();
    const id = memorize(a, 'Deploy notes', 'We ship with the zeppelin pipeline every friday.');
    const other = memorize(a, 'Coffee', 'Prefers an oat flat white in the morning.', 'personal/food');
    await cloud.sync(a);
    await cloud.sync(b);
    execFileSync(process.execPath, [path.join(BIN, 'forget.js'), id], { env: env(a), encoding: 'utf-8' });
    await cloud.sync(a);
    await cloud.sync(b);
    assert.deepEqual(recall(b, 'zeppelin'), []);
    assert.ok(!Object.hasOwn(tfidf.readSearchIndex(b).documents, id), 'and it has no search entry left');
    assert.deepEqual(recall(b, 'flat white'), [other]);
  });

  it('a pull that replaces the brain: the new word is found, the old one is not', async () => {
    const { a, b } = await two();
    const id = memorize(a, 'Deploy notes', 'We ship with the zeppelin pipeline every friday.');
    await cloud.sync(a);
    await cloud.sync(b);
    rewrite(a, id, 'zeppelin', 'quokka');
    await cloud.sync(a);
    await cloud.pull(b, { overwrite: true });
    assert.deepEqual(recall(b, 'quokka'), [id]);
    assert.deepEqual(recall(b, 'zeppelin'), []);
  });
});

describe('Brain Cloud restore: recall follows the restored text', () => {
  let ref;
  before(async () => { ref = await startReferenceStore({ maxBrains: 0 }); });
  after(async () => { await ref.close(); });

  it('a restored version is found by the words its files have', async () => {
    const a = brain('a');
    await cloud.loginWithToken(a, ref.url, ref.token, { brain: 'restore-search' });
    const id = memorize(a, 'Deploy notes', 'We ship with the zeppelin pipeline every friday.');
    rewrite(a, id, 'zeppelin', 'quokka'); // by hand: this device's search entry still has the old word
    await cloud.push(a);
    memorize(a, 'Coffee', 'Prefers an oat flat white in the morning.', 'personal/food');
    await cloud.push(a);
    const [version] = await cloud.listVersions(a);
    await cloud.restoreVersion(a, version.version);
    assert.deepEqual(recall(a, 'quokka'), [id]);
    assert.deepEqual(recall(a, 'zeppelin'), []);
  });
});

describe('Git sync: recall follows the text a pull brought', () => {
  it('a changed text and a memory taken away', () => {
    const remote = path.join(tmp, 'remote.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'pipe' });
    const a = brain('a');
    const b = brain('b');
    for (const dir of [a, b]) git.writeSyncConfig(dir, { type: 'git', remote, branch: 'main', encrypt: false });
    const id = memorize(a, 'Deploy notes', 'We ship with the zeppelin pipeline every friday.');
    const gone = memorize(a, 'Coffee', 'Prefers an oat flat white in the morning.', 'personal/food');
    assert.ok(git.push(a, 'first').pushed);
    assert.ok(git.pull(b).pulled);
    assert.deepEqual(recall(b, 'zeppelin'), [id]);

    rewrite(a, id, 'zeppelin', 'quokka');
    execFileSync(process.execPath, [path.join(BIN, 'forget.js'), gone], { env: env(a), encoding: 'utf-8' });
    assert.ok(git.push(a, 'second').pushed);
    assert.ok(git.pull(b).pulled);
    assert.deepEqual(recall(b, 'quokka'), [id]);
    assert.deepEqual(recall(b, 'zeppelin'), []);
    assert.deepEqual(recall(b, 'flat white'), []);
  });
});

describe('import: recall follows the text an import brought', () => {
  /** A brain whose memory was rewritten by hand, so its own search entry still has the old word. */
  function source() {
    const s = brain('source');
    const id = memorize(s, 'Deploy notes', 'We ship with the zeppelin pipeline every friday.');
    const other = memorize(s, 'Coffee', 'Prefers an oat flat white in the morning.', 'personal/food');
    return { s, id, other };
  }
  const exported = (dir, name = 'export.brain') => { const file = path.join(tmp, name); exportBrain(dir, file); return file; };
  const past = new Date(Date.now() - 86400000);
  const future = new Date(Date.now() + 86400000);

  it('overwrite: the new word is found, the old one is not', () => {
    const { s, id, other } = source();
    rewrite(s, id, 'zeppelin', 'quokka');
    const file = exported(s);
    const t = brain('target');
    importBrain(file, t, null, { mode: 'overwrite' });
    assert.deepEqual(recall(t, 'quokka'), [id]);
    assert.deepEqual(recall(t, 'zeppelin'), []);
    assert.deepEqual(recall(t, 'flat white'), [other]);
  });

  it('overwrite over a brain that had the old text', () => {
    const { s, id } = source();
    const t = brain('target');
    importBrain(exported(s, 'first.brain'), t, null, { mode: 'overwrite' });
    assert.deepEqual(recall(t, 'zeppelin'), [id]);
    rewrite(s, id, 'zeppelin', 'quokka');
    importBrain(exported(s, 'second.brain'), t, null, { mode: 'overwrite' });
    assert.deepEqual(recall(t, 'quokka'), [id]);
    assert.deepEqual(recall(t, 'zeppelin'), []);
  });

  it('merge: a memory file the import replaced is found by its new word, although the search index here was the newer file', () => {
    const { s, id } = source();
    const t = brain('target');
    importBrain(exported(s, 'first.brain'), t, null, { mode: 'overwrite' });
    fs.utimesSync(fileOf(t, id), past, past); // the copy here is the older one
    fs.utimesSync(searchFile(t), future, future); // and the search index is newer than the export
    rewrite(s, id, 'zeppelin', 'quokka');
    const result = importBrain(exported(s, 'second.brain'), t, null, { mode: 'merge' });
    assert.ok(result.fileCount >= 1);
    assert.match(fs.readFileSync(fileOf(t, id), 'utf-8'), /quokka/);
    assert.deepEqual(recall(t, 'quokka'), [id]);
    assert.deepEqual(recall(t, 'zeppelin'), []);
  });

  it('merge: a memory kept as it is here stays found by its own words when the export\'s search index is taken', () => {
    const { s, id } = source();
    const t = brain('target');
    importBrain(exported(s, 'first.brain'), t, null, { mode: 'overwrite' });
    const file = exported(s, 'second.brain'); // still says zeppelin
    // Rewritten here after that export, and found by its new word here.
    rewrite(t, id, 'zeppelin', 'narwhal', future);
    const index = tfidf.rebuildIndex(t, readJSON(path.join(t, 'index.json')));
    tfidf.writeSearchIndex(t, index);
    fs.utimesSync(searchFile(t), past, past); // the export's search index is the newer file
    assert.deepEqual(recall(t, 'narwhal'), [id]);
    importBrain(file, t, null, { mode: 'merge' });
    assert.match(fs.readFileSync(fileOf(t, id), 'utf-8'), /narwhal/, 'the newer text here was kept');
    assert.deepEqual(recall(t, 'narwhal'), [id]);
    assert.deepEqual(recall(t, 'zeppelin'), []);
  });

  it('overwrite: a memory that is no longer listed is no longer found', () => {
    const { s, id } = source();
    const file = exported(s);
    const t = brain('target');
    importBrain(file, t, null, { mode: 'overwrite' });
    const extra = memorize(t, 'Walrus', 'The walrus migration is planned for spring.', 'professional/animals');
    assert.deepEqual(recall(t, 'walrus'), [extra]);
    importBrain(file, t, null, { mode: 'overwrite' });
    assert.ok(!Object.hasOwn(readJSON(path.join(t, 'index.json')).memories, extra));
    assert.ok(!Object.hasOwn(readJSON(searchFile(t)).documents, extra), 'its search entry went with it, before any recall');
    assert.deepEqual(recall(t, 'walrus'), []);
    assert.deepEqual(recall(t, 'zeppelin'), [id]);
  });

  it('merge: a memory only this brain has stays found', () => {
    const { s, id } = source();
    const file = exported(s);
    const t = brain('target');
    const mine = memorize(t, 'Walrus', 'The walrus migration is planned for spring.', 'professional/animals');
    fs.utimesSync(searchFile(t), past, past);
    fs.utimesSync(path.join(t, 'index.json'), past, past);
    importBrain(file, t, null, { mode: 'merge' });
    const search = readJSON(searchFile(t));
    assert.ok(Object.hasOwn(search.documents, mine) && Object.hasOwn(search.documents, id), 'both have a search entry, before any recall');
    assert.deepEqual(recall(t, 'walrus'), [mine]);
    assert.deepEqual(recall(t, 'zeppelin'), [id]);
  });

  /** The export without its search index, as a file. */
  function withoutSearchIndex(file) {
    const payload = readJSON(file);
    delete payload.files['search-index.json'];
    if (payload.binary) delete payload.binary['search-index.json'];
    fs.writeFileSync(file, JSON.stringify(payload));
    return file;
  }

  it('no search index here and none in the export: none is made, and the first recall builds it', () => {
    const { s, id } = source();
    rewrite(s, id, 'zeppelin', 'quokka');
    const file = withoutSearchIndex(exported(s));
    const t = brain('target');
    importBrain(file, t, null, { mode: 'overwrite' });
    assert.equal(fs.existsSync(searchFile(t)), false);
    assert.deepEqual(recall(t, 'quokka'), [id]);
  });

  it('a search index here that cannot be read is left exactly as it is, and the import succeeds', () => {
    const { s, id } = source();
    const file = withoutSearchIndex(exported(s));
    const t = brain('target');
    fs.writeFileSync(searchFile(t), '{ not json');
    const result = importBrain(file, t, null, { mode: 'overwrite' });
    assert.ok(result.fileCount > 0);
    assert.equal(fs.readFileSync(searchFile(t), 'utf-8'), '{ not json');
    assert.ok(Object.hasOwn(readJSON(path.join(t, 'index.json')).memories, id));
  });

  it('a search index made by another version of the tokenizer is left for the rebuild', () => {
    const { s, id } = source();
    rewrite(s, id, 'zeppelin', 'quokka');
    const file = withoutSearchIndex(exported(s));
    const t = brain('target');
    const old = JSON.stringify({ version: tfidf.TOKENIZER_VERSION + 1, doc_count: 0, documents: {}, df: {} });
    fs.writeFileSync(searchFile(t), old);
    importBrain(file, t, null, { mode: 'overwrite' });
    assert.equal(fs.readFileSync(searchFile(t), 'utf-8'), old);
    assert.deepEqual(recall(t, 'quokka'), [id]);
  });

  it('the search index keeps its format: what the import leaves is what a full rebuild gives', () => {
    const { s, id } = source();
    rewrite(s, id, 'zeppelin', 'quokka');
    const t = brain('target');
    importBrain(exported(s), t, null, { mode: 'overwrite' });
    const left = readJSON(searchFile(t));
    const rebuilt = JSON.parse(JSON.stringify(tfidf.rebuildIndex(t, readJSON(path.join(t, 'index.json')))));
    assert.deepEqual(left, rebuilt);
  });
});
