/**
 * Computers that share a brain through a Git remote, for the Git sync tests.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const git = require('../src/git-sync');
const merge = require('../src/cloud-merge');

let tmp, remote, clock;

/** A new empty remote; call it before each test. */
function setup() {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-gitpull-'));
  remote = path.join(tmp, 'remote.git');
  clock = Date.parse('2026-12-01T08:00:00Z');
  execFileSync('git', ['init', '--bare', '-b', 'main', remote], { stdio: 'pipe' });
  return { tmp, remote };
}
const teardown = () => fs.rmSync(tmp, { recursive: true, force: true });

const tick = () => new Date((clock += 60000)).toISOString();
const readJSON = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
const writeFile = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const writeJSON = (dir, rel, data) => writeFile(dir, rel, JSON.stringify(data, null, 2) + '\n');
const has = (dir, rel) => fs.existsSync(path.join(dir, rel));

function computer(name, { encrypt = false } = {}) {
  const dir = path.join(tmp, name);
  writeJSON(dir, 'index.json', { version: 2, memory_count: 0, memories: {} });
  git.writeSyncConfig(dir, { type: 'git', remote, branch: 'main', encrypt });
  return dir;
}

const memoryText = (id, body) => `---\nid: ${id}\ntype: decision\n---\n${body}\n`;

function add(dir, id, body = `About ${id}.`, extra = {}) {
  const rel = extra.path || `professional/${id}.md`;
  const index = readJSON(dir, 'index.json');
  const now = tick();
  writeFile(dir, rel, memoryText(id, body));
  index.memories[id] = { title: id, type: 'decision', strength: 0.8, created: now, last_accessed: now, tags: [], ...extra, path: rel };
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(dir, 'index.json', index);
}

function change(dir, id, fields, body) {
  const index = readJSON(dir, 'index.json');
  Object.assign(index.memories[id], { last_accessed: tick() }, fields);
  writeJSON(dir, 'index.json', index);
  if (body !== undefined) writeFile(dir, index.memories[id].path, memoryText(id, body));
}

/** What `brain forget` leaves behind. */
function forget(dir, id) {
  const index = readJSON(dir, 'index.json');
  const entry = index.memories[id];
  delete index.memories[id];
  index.memory_count = Object.keys(index.memories).length;
  const archive = has(dir, '_archived/index.json') ? readJSON(dir, '_archived/index.json') : { version: 1, archived_count: 0, memories: {} };
  const to = `_archived/${entry.path}`;
  fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
  fs.renameSync(path.join(dir, entry.path), path.join(dir, to));
  archive.memories[id] = { ...entry, archived_path: to, archived_date: tick(), archived_reason: 'forgotten' };
  archive.archived_count = Object.keys(archive.memories).length;
  writeJSON(dir, '_archived/index.json', archive);
  writeJSON(dir, 'index.json', index);
}

const ids = (dir) => Object.keys(readJSON(dir, 'index.json').memories).sort();
const bodyOf = (dir, id) => merge.bodyOf(fs.readFileSync(path.join(dir, readJSON(dir, 'index.json').memories[id].path), 'utf8'));
const allFilesThere = (dir) => assert.deepEqual(merge.verifyBrain(dir).missing, []);
const ok = (r) => { assert.equal(r.pulled, true, r.message); return r; };
const sent = (r) => { assert.equal(r.pushed, true, r.message); return r; };

/** Two computers that share one memory. */
function pair(opts) {
  const a = computer('a', opts);
  add(a, 'mem_shared');
  sent(git.push(a, 'first', opts && opts.passphrase));
  const b = computer('b', opts);
  ok(git.pull(b, opts && opts.passphrase));
  assert.deepEqual(ids(b), ['mem_shared']);
  return { a, b };
}

// ─── A memory erased for good ───

const SECRET = 'The secret of mem_shared';
const inGit = (cwd, args, input) => execFileSync('git', args, { cwd, input, stdio: 'pipe', maxBuffer: Infinity });
const repoOf = (dir) => git.resolvePaths(dir).repoDir;
const commits = (cwd, ref = 'main') => inGit(cwd, ['rev-list', ref]).toString().trim().split('\n');
/** Everything the remote would hand out for main. */
const remoteHolds = (text) => {
  const objects = inGit(remote, ['rev-list', '--objects', '--no-object-names', 'main']);
  return inGit(remote, ['cat-file', '--batch'], objects).includes(text);
};
/** Any object left in this computer's repository, reachable or not. */
const repoHolds = (dir, text) => {
  const list = inGit(repoOf(dir), ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)']);
  return inGit(repoOf(dir), ['cat-file', '--batch'], list).includes(text);
};
const filesHold = (dir, text) => {
  const out = [];
  const visit = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '.git') visit(f); } else if (fs.readFileSync(f).includes(text)) out.push(path.relative(dir, f));
    }
  };
  visit(dir);
  return out;
};
const eraseCLI = (dir, id) => JSON.parse(execFileSync(process.execPath, [path.join(__dirname, '../bin/audit.js'), '--erase', id], { env: { ...process.env, BRAIN_DIR: dir, HOME: tmp }, encoding: 'utf8' }));
/** What `/brain:forget --deep` does to an active memory. */
function erase(dir, id) {
  const index = readJSON(dir, 'index.json');
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(dir, 'index.json', index);
  return eraseCLI(dir, id);
}
function shareSecret(opts) {
  const pass = opts && opts.passphrase;
  const { a, b } = pair(opts);
  change(a, 'mem_shared', {}, SECRET);
  add(a, 'mem_other');
  sent(git.push(a, null, pass));
  ok(git.pull(b, pass));
  assert.equal(bodyOf(b, 'mem_shared'), SECRET);
  return { a, b };
}

module.exports = {
  setup, teardown, tick, readJSON, writeFile, writeJSON, has, computer, add,
  change, forget, ids, bodyOf, allFilesThere, ok, sent, pair,
  SECRET, inGit, repoOf, commits, remoteHolds, repoHolds, filesHold, eraseCLI, erase, shareSecret,
};
