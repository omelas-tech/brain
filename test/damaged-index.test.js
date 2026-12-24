/**
 * One damaged entry in index.json must not take the rest of the brain down: every
 * command goes on with the good entries, and nothing of the damaged one is thrown away.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'brain.js');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brain-damaged-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

const env = { ...process.env, HOME: home, USERPROFILE: home };
for (const k of ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDECODE', 'CODEX_HOME', 'BRAIN_SIGNING_KEY', 'BRAIN_DIR']) delete env[k];

function run(dir, args, input = '', script = CLI) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [script, ...args], { env: { ...env, BRAIN_DIR: dir }, encoding: 'utf-8' },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    child.stdin.end(input);
  });
}
const memory = (n, over = {}) => ({
  title: `Deploy note ${n}`, type: 'decision', path: `work/note-${n}.md`, content: `We deploy the shop to server ${n}`,
  tags: ['deploy', 'infra'], origin: 'user', encoding_context: { project: 'shop' }, ...over,
});
const store = (dir, ...memories) => run(dir, ['memorize'], JSON.stringify({ memories }));
const indexOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8'));

let made = 0;
/** A brain with two good memories; `damage(memories, a good entry)` adds what is wrong. */
async function brain(damage) {
  const dir = path.join(home, `b${++made}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
  const { stdout } = await store(dir, memory(1), memory(2));
  const ids = JSON.parse(stdout).stored.map((s) => s.id);
  const index = indexOf(dir);
  damage(index.memories, index.memories[ids[0]]);
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  return { dir, ids };
}
const own = (o, key, value) => Object.defineProperty(o, key, { value, enumerable: true, configurable: true, writable: true });

/** Every command that reads the index, on a brain that has the damage. */
async function everythingWorks({ dir, ids }) {
  const ok = async (name, result, check = () => {}) => {
    const r = await result;
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /TypeError|Cannot |is not |hook:/, name);
    check(r.stdout);
  };
  const finds = (out) => { for (const id of ids) assert.ok(out.includes(id), `${id} is missing`); };
  // A name of its own for every run: a hook does nothing when the same event ran a moment ago.
  const hook = (name) => JSON.stringify({ session_id: `${name}-${process.pid}-${path.basename(dir)}`, cwd: '/work/shop', source: 'startup', prompt: 'to which server do we deploy the shop now' });
  await Promise.all([
    ok('recall', run(dir, ['recall', 'deploy shop server', '--project', 'shop']), finds),
    ok('recall --all', run(dir, ['recall', 'deploy shop server', '--all']), finds),
    ok('recall --newest', run(dir, ['recall', '--newest', '--top', '1000']), finds),
    ok('session-start', run(dir, ['session-start', '--project', 'shop']), finds),
    ok('session hook', run(dir, [], hook('start'), path.join(ROOT, 'hooks', 'session-start.mjs')), (out) => assert.match(out, /Deploy note 1/)),
    ok('prompt hook', run(dir, [], hook('prompt'), path.join(ROOT, 'hooks', 'prompt-recall.mjs')), (out) => assert.match(out, /Deploy note/)),
    ok('review', run(dir, ['review'])),
    ok('verify list', run(dir, ['verify', 'list'])),
    ok('audit', run(dir, ['audit'])),
    ok('keys status', run(dir, ['keys', 'status'])),
    ...['claude-memory', 'agent-memory'].map((format) => ok(`export as ${format}`, run(dir, ['port', 'export', '--format', format, '--out', path.join(home, `${format}-${path.basename(dir)}`)]))),
  ]);
  const reminder = await run(dir, ['remind', 'Renew the certificate', '--project', 'shop']);
  await ok('remind', reminder);
  const { id } = JSON.parse(reminder.stdout);
  const names = (out) => assert.ok(out.includes(id), 'the reminder is missing');
  await Promise.all([ok('remind list', run(dir, ['remind', 'list']), names), ok('session-start with it', run(dir, ['session-start', '--project', 'shop']), names)]);
  await ok('remind done', run(dir, ['remind', 'done', id]));
  await ok('recall --reindex', run(dir, ['recall', '--reindex']));
  await ok('pin', run(dir, ['pin', ids[0]]));
  await ok('unpin', run(dir, ['unpin', ids[0]]));
  await ok('reinforce', run(dir, ['reinforce', ...ids]));
  await ok('supersede', run(dir, ['supersede', ids[0], '--by', ids[1]]));
  await ok('keys sign-existing', run(dir, ['keys', 'sign-existing']));
  await ok('memorize', store(dir, memory(3)), (out) => ids.push(JSON.parse(out).stored[0].id));
  await ok('recall', run(dir, ['recall', 'deploy shop server']), finds);
  await ok('forget', run(dir, ['forget', ids[1], '--force']));
}

describe('a damaged entry in the index', { concurrency: 3 }, () => {
  const DAMAGE = {
    'null': (m) => { m.mem_20260101_aaaaaa = null; },
    'a number, a text, a list and a yes': (m) => { Object.assign(m, { mem_a: 5, mem_b: 'x', mem_c: [], mem_d: true }); },
    'an empty entry': (m) => { m.mem_20260101_aaaaaa = {}; },
    'an id called constructor': (m, good) => { own(m, 'constructor', { ...good }); },
    'an id called __proto__': (m, good) => { own(m, '__proto__', { ...good }); },
    'ids called toString, valueOf and hasOwnProperty': (m, good) => { for (const k of ['toString', 'valueOf', 'hasOwnProperty']) own(m, k, { ...good }); },
  };
  for (const [name, damage] of Object.entries(DAMAGE)) {
    it(`${name}: all commands work, and the entry is still there`, async () => {
      const b = await brain(damage);
      const before = indexOf(b.dir).memories;
      const odd = Object.keys(before).filter((id) => !b.ids.includes(id));
      await everythingWorks(b);
      const now = indexOf(b.dir).memories;
      for (const id of odd) {
        assert.ok(Object.hasOwn(now, id), `${id} was thrown away`);
        assert.deepEqual(Object.getOwnPropertyDescriptor(now, id).value, Object.getOwnPropertyDescriptor(before, id).value);
      }
    });
  }

  it('any field of any entry with a value of the wrong kind: all commands work', async () => {
    const FIELDS = ['title', 'path', 'type', 'cognitive_type', 'created', 'last_accessed', 'access_count', 'strength', 'decay_rate', 'origin', 'salience', 'confidence',
      'tags', 'cues', 'related', 'encoding_context', 'token_estimate', 'content_hash', 'body_hash', 'sig', 'recall_history', 'supersedes', 'derived_from', 'valid_from', 'valid_until',
      'quarantined', 'quarantine_reasons', 'pinned', 'pin_scope', 'sensitivity', 'authorization', 'superseded_by', 'vetted'];
    const b = await brain((m, good) => {
      let n = 0;
      const odd = (over) => { m[`mem_20260102_${String(++n).padStart(6, '0')}`] = { ...good, title: `Odd ${n}`, path: `odd/${n}.md`, tags: ['odd', 'odder'], ...over }; };
      for (const v of [null, 7, 'x', '', [], [null], {}, true, undefined]) {
        for (const f of FIELDS) odd({ [f]: v });
        odd({ tags: v, origin: 'external', vetted: true });
      }
    });
    await everythingWorks(b);
  });

  for (const [name, value] of Object.entries({ 'a number': 7, 'a text': 'deploy', 'an object': { a: 1 }, 'nothing': null })) {
    it(`memories that do have a file, with ${name} for tags and checksum: all commands work and find them`, async () => {
      const b = await brain((m) => { for (const e of Object.values(m)) Object.assign(e, { tags: value, content_hash: value }); });
      await everythingWorks(b);
    });
  }

  it('brain audit goes on when linked memories from outside have such tags', async () => {
    const { dir } = await brain((m, good) => { for (const n of [1, 2, 3, 4]) m[`mem_20260103_00000${n}`] = { ...good, origin: 'external', tags: n === 1 ? 7 : ['one', 'two'] }; });
    const edges = {};
    const ids = [1, 2, 3, 4].map((n) => `mem_20260103_00000${n}`);
    for (const a of ids) edges[a] = Object.fromEntries(ids.filter((x) => x !== a).map((x) => [x, { weight: 0.5, origin: 'tag_overlap' }]));
    fs.writeFileSync(path.join(dir, 'associations.json'), JSON.stringify({ version: 1, edges }));
    const r = await run(dir, ['audit']);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).findings.some((f) => f.kind === 'low_trust_clique'), r.stdout);
  });

  it('brain audit names the entries that are left out', async () => {
    const { dir } = await brain((m, good) => { m.mem_bad = null; own(m, 'constructor', { ...good }); });
    const found = JSON.parse((await run(dir, ['audit'])).stdout).findings.filter((f) => f.kind === 'damaged_entry');
    assert.deepEqual(found.map((f) => f.id).sort(), ['constructor', 'mem_bad']);
    const good = await brain(() => {});
    assert.deepEqual(JSON.parse((await run(good.dir, ['audit'])).stdout).findings, []);
  });
});

describe('readIndex and writeIndex', () => {
  let dir;
  const { readIndex, writeIndex, damagedEntries } = require('../src/index-manager');
  before(() => { dir = path.join(home, 'direct'); fs.mkdirSync(dir); process.env.BRAIN_DIR = dir; });
  after(() => { delete process.env.BRAIN_DIR; });
  const put = (text) => fs.writeFileSync(path.join(dir, 'index.json'), text);

  it('leaves a sound index exactly as it is', () => {
    const text = '{"version":2,"memories":{"mem_b":{"title":"b","path":"b.md"},"mem_a":{"title":"a","path":"a.md"}},"memory_count":2,"other":[1]}';
    put(text);
    assert.equal(JSON.stringify(readIndex()), text);
    assert.deepEqual(damagedEntries(readIndex()), []);
  });

  it('leaves out what is no entry, and only that', () => {
    put('{"memories":{"a":null,"b":5,"c":"x","d":[],"e":[{}],"f":true,"g":{},"h":{"path":7},"toString":{},"constructor":{}}}');
    const index = readIndex();
    assert.deepEqual(Object.keys(index.memories), ['g', 'h']);
    assert.deepEqual(damagedEntries(index), ['a', 'b', 'c', 'd', 'e', 'f', 'toString', 'constructor']);
  });

  it('a new entry under the same id replaces the damaged one', () => {
    put('{"memories":{"mem_a":null,"mem_b":null}}');
    const index = readIndex();
    assert.deepEqual(Object.keys(index.memories), []);
    assert.deepEqual(damagedEntries(index), ['mem_a', 'mem_b']);
    index.memories.mem_a = { title: 'new' };
    writeIndex(index);
    assert.deepEqual(indexOf(dir).memories, { mem_a: { title: 'new' }, mem_b: null });
  });

  it('an index without a list of memories reads as before', () => {
    for (const t of ['{"memories":null}', '{"memories":[]}', '{}', 'null', '[]']) { put(t); assert.deepEqual(readIndex(), JSON.parse(t)); }
  });
});
