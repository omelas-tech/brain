/**
 * What memorize and the commands after it write into the header of a memory file.
 * Whatever a value holds, it stays one line that reads back as the same value.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { headerText, headerSpan } = require('../src/file-header');
const { setFrontmatterFields } = require('../src/pinning');

const CLI = path.join(__dirname, '..', 'bin', 'brain.js');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'brain-header-')));
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));
const env = { ...process.env, HOME: home, USERPROFILE: home };
for (const k of ['BRAIN_AGENT', 'BRAIN_SIGNING_KEY', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_HOME']) delete env[k];

let made = 0;
function newBrain() {
  const dir = path.join(home, `b${++made}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
  const run = (args, input, more = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { input: input && JSON.stringify(input), env: { ...env, BRAIN_DIR: dir, ...more }, encoding: 'utf-8' });
    return { ...r, json: JSON.parse(r.status === 0 ? r.stdout : r.stderr) };
  };
  const add = (over, more) => run(['memorize'], { memories: [{ title: 'Note', type: 'learning', path: 'work/note.md', content: 'The body.\n\n---\n\nid: not a header', origin: 'user', ...over }] }, more);
  const entry = (id) => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8')).memories[id];
  const text = (id) => fs.readFileSync(path.join(dir, entry(id).path), 'utf-8');
  return { dir, run, add, entry, text };
}

/** The header as fields. Throws when a line is not `name: value`, or a name is there twice. */
function fieldsOf(text) {
  const lines = /^---\n([\s\S]*?)\n---\n/.exec(text)[1].split('\n');
  const out = {};
  let parent = null;
  for (const line of lines) {
    const m = /^( {2})?([a-z_]+):(?: (.*))?$/.exec(line);
    assert.ok(m, `not a header line: ${line}`);
    const at = m[1] ? out[parent] : out;
    assert.ok(!Object.hasOwn(at, m[2]), `twice: ${m[2]}`);
    if (m[3] === undefined) { out[m[2]] = {}; parent = m[2]; continue; }
    at[m[2]] = /^["[\-\d]|^(true|false)$/.test(m[3]) ? JSON.parse(m[3]) : m[3];
  }
  return out;
}

const NASTY = [
  'a "quoted" word', 'back\\slash', 'ends with \\', '"', '""', "it's", 'two\nlines', 'x"\nid: mem_20200101_evil00\ny: "', '\r\nid: mem_20200101_evil00', '\n---\n', 'a --- b', '-----',
  'tab\there', '\u0000\u001b[31m', '\u0085next', 'a\u2028b\u2029c', '[a, b]', '{a: b}', '# no comment', 'a: b', '$& $1 $$ $`', '日本語 é 👍', ' spaces ', 'null', 'true', '1.0', '~', '',
];

describe('the header of a memory file', () => {
  it('keeps every value on its line, and recall finds the memory', () => {
    const b = newBrain();
    for (const [i, v] of NASTY.entries()) {
      const { json, stderr } = b.add({
        title: `Odd ${i}`, path: `work/odd-${i}.md`, content: `oddity${i} body ${i}`, source: v, tags: [v, 'plain'], related: [v], supersedes: [v], cues: ['when odd'],
        encoding_context: { project: v, topics: [v, 'plain'], task_type: v },
      });
      assert.ok(json.stored, stderr);
      const { id } = json.stored[0];
      const f = fieldsOf(b.text(id));
      assert.equal(f.id, id);
      assert.deepEqual([f.source, f.tags, f.related, f.supersedes], [v, [v, 'plain'], [v], [v]], JSON.stringify(v));
      assert.deepEqual([f.encoding_context.project, f.encoding_context.topics, f.encoding_context.task_type], [v, [v, 'plain'], v]);
      assert.equal(b.text(id).split('---').length, 3, 'older versions and Brain Cloud end the header at the first ---');
    }
    const found = b.run(['recall', 'body', '--all', '--excerpts']).json;
    assert.equal(found.length, NASTY.length);
    for (const r of found) { assert.match(r.excerpt, /^oddity/); assert.equal(r.signature, 'valid'); }
  });

  it('is byte for byte what it was for ordinary values', () => {
    const b = newBrain();
    const { id } = b.add({ source: 'a talk, 3 May', tags: ['deploy', 'ci/cd', 'c++'], encoding_context: { project: 'my-shop', topics: ['é'], task_type: 'debugging' } }).json.stored[0];
    const t = b.text(id);
    for (const line of ['type: learning', 'cognitive_type: semantic', 'salience: 0.5', 'tags: ["deploy", "ci/cd", "c++"]', 'related: []', 'origin: "user"', 'source: "a talk, 3 May"',
      'encoding_context:\n  project: "my-shop"\n  topics: ["é"]\n  task_type: "debugging"\n  agent: "unknown"\n---\nThe body.']) assert.ok(t.includes(`\n${line}\n`), line);
  });

  it('fields that are no text cannot add a line either', () => {
    const b = newBrain();
    const evil = 'x\nid: mem_20200101_evil00';
    for (const over of [{ cognitive_type: evil }, { pinned: true, pin_priority: evil, pin_scope: evil }, { salience: evil }, { confidence: evil }, { valid_from: '2026-01-01 (x"\nid: mem_20200101_evil00\nz: ")' }]) {
      const r = b.add({ ...over, title: JSON.stringify(over), path: `work/${made}-${Object.keys(over)[0]}.md` });
      if (r.status) { assert.match(r.json.error, /Invalid valid_from|"(salience|confidence)" must be a number/); continue; }
      assert.equal(fieldsOf(b.text(r.json.stored[0].id)).id, r.json.stored[0].id, JSON.stringify(over));
    }
    const { id } = b.add({ title: 'agent' }, { BRAIN_AGENT: evil }).json.stored[0];
    assert.equal(fieldsOf(b.text(id)).id, id);
  });

  it('a type or an origin that is not one is refused, whatever it is called', () => {
    const b = newBrain();
    for (const w of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'nonsense']) {
      assert.match(b.add({ type: w }).json.error, /Unknown memory type/);
      assert.match(b.add({ origin: w }).json.error, /Unknown origin/);
    }
    assert.deepEqual(fs.readdirSync(b.dir).filter((f) => f === 'work'), []);
  });

  it('pin, reinforce, replace, sign and unpin change their own fields only', () => {
    const b = newBrain();
    const make = (n, source) => b.add({ title: `T${n}`, path: `work/t${n}.md`, content: `body ${n}\n\n---\n\nmore`, source, tags: [source] }).json.stored[0].id;
    for (const source of ['a --- b', 'say "hi" $& $1', 'x"\ny']) {
      const [x, y] = [make(`${made}x${source.length}`, source), make(`${made}y${source.length}`, source)];
      const body = b.text(x).split('\n---\n').slice(1).join('\n---\n');
      const scope = `project:a "b" --- $& ${source.length}`;
      for (const args of [['pin', x, '--scope', scope], ['reinforce', x, y], ['supersede', x, '--by', y], ['keys', 'sign-existing'], ['unpin', x]]) {
        const r = b.run(args);
        assert.equal(r.status, 0, r.stderr);
        for (const id of [x, y]) {
          const f = fieldsOf(b.text(id));
          assert.deepEqual([f.id, f.source, f.tags], [id, source, [source]], args[0]);
        }
        if (args[0] === 'pin') assert.equal(fieldsOf(b.text(x)).pin_scope, scope);
      }
      assert.equal(fieldsOf(b.text(x)).superseded_by, y);
      assert.ok(b.text(x).endsWith(body), 'the text is as it was');
    }
  });

  it('a header written by an older version, with --- in a value, is changed in the right place', () => {
    const dir = newBrain().dir;
    const file = path.join(dir, 'old.md');
    const old = '---\nid: mem_1\nsource: "a --- b "c""\ntags: ["x"]\n---\nText\n\n---\n\npinned: no\n';
    fs.writeFileSync(file, old);
    setFrontmatterFields(dir, 'old.md', { pinned: true, sig: 'a$&b', tags: null });
    assert.equal(fs.readFileSync(file, 'utf-8'), '---\nid: mem_1\nsource: "a --- b "c""\npinned: true\nsig: "a$&b"\n---\nText\n\n---\n\npinned: no\n');
    setFrontmatterFields(dir, 'old.md', { sig: '$1 $& $`' });
    assert.ok(fs.readFileSync(file, 'utf-8').includes('\nsig: "$1 $& $`"\n---\nText'));
    fs.writeFileSync(file, old.replace(/\n/g, '\r\n'));
    setFrontmatterFields(dir, 'old.md', { id: 'mem_2' });
    assert.equal(fs.readFileSync(file, 'utf-8'), old.replace('id: mem_1', 'id: "mem_2"').replace(/\n/g, '\r\n'));
    for (const none of ['No header\n\n---\n\ntext\n\n---\n', '---\nnever closed: 1\n', '']) {
      fs.writeFileSync(file, none);
      setFrontmatterFields(dir, 'old.md', { pinned: true });
      assert.equal(fs.readFileSync(file, 'utf-8'), none, 'a text without a header is left alone');
    }
  });

  it('reinforcing a memory with such a header changes the header only', () => {
    const b = newBrain();
    const { id } = b.add({}).json.stored[0];
    const file = path.join(b.dir, b.entry(id).path);
    const old = b.text(id).replace('source: ""', 'source: "a --- b"').replace(/^strength/m, 'x_strength').replace('---\nThe body.', 'strength: 0.1\n---\nThe body.');
    fs.writeFileSync(file, old);
    assert.equal(b.run(['reinforce', id]).status, 0);
    const now = fs.readFileSync(file, 'utf-8');
    assert.match(now, /^access_count: 1$/m);
    assert.doesNotMatch(now, /^strength: 0\.1$/m, 'the lines after the --- are part of the header too');
    assert.equal(now.split('\n---\n').slice(1).join('\n---\n'), old.split('\n---\n').slice(1).join('\n---\n'));
  });

  it('headerText and headerSpan', () => {
    for (const v of NASTY) {
      const t = headerText(v);
      assert.equal(JSON.parse(t), v);
      assert.doesNotMatch(t, /[\u0000-\u001f\u007f-\u009f\u2028\u2029]|---/);
    }
    assert.equal(headerText('plain é 👍'), '"plain é 👍"');
    assert.deepEqual([undefined, null, 5, true].map(headerText), ['""', '""', '"5"', '"true"']);
    const t = '---\na: 1\n---\nb';
    assert.equal(t.slice(...headerSpan(t)), 'a: 1\n');
    assert.equal(headerSpan('x\n---\na\n---\n'), null);
  });
});
