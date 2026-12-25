/**
 * Git sync between computers that each have a brain of their own.
 *
 * A pull used to copy the repository's files over the local ones, index
 * included, and left two changed indexes to git, which can not merge them.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const git = require('../src/git-sync');
const merge = require('../src/cloud-merge');
const {
  setup, teardown, tick, readJSON, writeFile, writeJSON, has, computer, add,
  change, forget, ids, bodyOf, allFilesThere, ok, sent, pair,
} = require('./git-computers');

let tmp, remote;
beforeEach(() => { ({ tmp, remote } = setup()); });
afterEach(teardown);

describe('git pull keeps what was never pushed', () => {
  it('a new memory, when the other computer pushed something else', () => {
    const { a, b } = pair();
    add(a, 'mem_from_a');
    sent(git.push(a));
    add(b, 'mem_from_b');

    const r = ok(git.pull(b));
    assert.equal(r.changed, true);
    assert.deepEqual(ids(b), ['mem_from_a', 'mem_from_b', 'mem_shared']);
    assert.equal(readJSON(b, 'index.json').memory_count, 3);
    allFilesThere(b);

    sent(git.push(b));
    ok(git.pull(a));
    assert.deepEqual(ids(a), ['mem_from_a', 'mem_from_b', 'mem_shared']);
    allFilesThere(a);
  });

  it('a new memory and a changed one, when the remote has nothing new', () => {
    const { b } = pair();
    add(b, 'mem_new');
    change(b, 'mem_shared', { superseded_by: 'mem_new' });
    const before = fs.readFileSync(path.join(b, 'index.json'), 'utf8');

    const r = ok(git.pull(b));
    assert.equal(r.changed, false);
    assert.equal(fs.readFileSync(path.join(b, 'index.json'), 'utf8'), before);
  });

  it('pins, links, the review queue and the audit log', () => {
    const { a, b } = pair();
    for (const [dir, id] of [[a, 'mem_from_a'], [b, 'mem_from_b']]) {
      add(dir, id);
      writeJSON(dir, 'pinned.json', { version: 1, pins: [{ id, pinned_at: tick() }] });
      writeJSON(dir, 'associations.json', { version: 1, edges: { [id]: { mem_shared: { weight: 0.5, last_activated: tick() } } } });
      writeJSON(dir, 'review-queue.json', { version: 1, items: [{ memory_id: id, next_review: tick() }] });
      writeFile(dir, 'audit.log', JSON.stringify({ ts: tick(), event: 'memorize', id }) + '\n');
    }
    sent(git.push(a));
    ok(git.pull(b));
    const both = ['mem_from_a', 'mem_from_b'];
    assert.deepEqual(readJSON(b, 'pinned.json').pins.map((p) => p.id).sort(), both);
    assert.deepEqual(Object.keys(readJSON(b, 'associations.json').edges).sort(), both);
    assert.deepEqual(readJSON(b, 'review-queue.json').items.map((q) => q.memory_id).sort(), both);
    for (const id of both) assert.match(fs.readFileSync(path.join(b, 'audit.log'), 'utf8'), new RegExp(id));
  });

  it('a new memory at a path the other computer also used', () => {
    const { a, b } = pair();
    add(a, 'mem_20261201_aaaaaa', 'Theirs.', { path: 'professional/database.md' });
    sent(git.push(a));
    add(b, 'mem_20261201_bbbbbb', 'Mine.', { path: 'professional/database.md' });
    ok(git.pull(b));
    assert.equal(bodyOf(b, 'mem_20261201_bbbbbb'), 'Mine.');
    assert.equal(bodyOf(b, 'mem_20261201_aaaaaa'), 'Theirs.');
  });

  it('settings changed here; settings changed only there still arrive', () => {
    const { a, b } = pair();
    writeJSON(a, 'config.json', { working_memory_tokens: 1000 });
    sent(git.push(a));
    ok(git.pull(b));
    assert.deepEqual(readJSON(b, 'config.json'), { working_memory_tokens: 1000 }, 'none here yet: taken');

    writeJSON(a, 'config.json', { working_memory_tokens: 2000 });
    sent(git.push(a));
    ok(git.pull(b));
    assert.deepEqual(readJSON(b, 'config.json'), { working_memory_tokens: 2000 }, 'unchanged here: taken');

    writeJSON(a, 'config.json', { working_memory_tokens: 3000 });
    sent(git.push(a));
    writeJSON(b, 'config.json', { working_memory_tokens: 5 });
    ok(git.pull(b));
    assert.deepEqual(readJSON(b, 'config.json'), { working_memory_tokens: 5 }, 'changed here: kept');
  });
});

describe('git pull joins two sides that both moved on', () => {
  it('both pushed: the refused push goes through after a pull', () => {
    const { a, b } = pair();
    add(a, 'mem_from_a');
    sent(git.push(a));
    add(b, 'mem_from_b');
    assert.equal(git.push(b).pushed, false, 'the remote moved');

    ok(git.pull(b));
    assert.deepEqual(ids(b), ['mem_from_a', 'mem_from_b', 'mem_shared']);
    const again = sent(git.push(b));
    assert.equal(again.committed, false, 'the pull already committed the merged brain');
    ok(git.pull(a));
    assert.deepEqual(ids(a), ids(b));
    assert.equal(git.getStatus(a).ahead + git.getStatus(a).behind, 0);
  });

  for (const pushedFirst of [false, true]) {
    it(`a computer that already had a brain joins${pushedFirst ? ', after a refused push' : ''}`, () => {
      const a = computer('a');
      add(a, 'mem_from_a');
      sent(git.push(a));
      const b = computer('b');
      add(b, 'mem_from_b');
      if (pushedFirst) assert.equal(git.push(b).pushed, false);
      ok(git.pull(b));
      assert.deepEqual(ids(b), ['mem_from_a', 'mem_from_b']);
      sent(git.push(b));
      ok(git.pull(a));
      assert.deepEqual(ids(a), ['mem_from_a', 'mem_from_b']);
    });
  }

  it('both rewrote one memory: the later one wins and the other is kept', () => {
    const { a, b } = pair();
    change(b, 'mem_shared', {}, 'Rewritten on b.');
    change(a, 'mem_shared', {}, 'Rewritten on a, later.');
    sent(git.push(a));
    const r = ok(git.pull(b));
    assert.equal(bodyOf(b, 'mem_shared'), 'Rewritten on a, later.');
    assert.equal(r.report.conflicts, 1);
    assert.ok(r.conflicts_dir.startsWith(path.join(b, '.sync', 'conflicts')), r.conflicts_dir);
    assert.match(fs.readFileSync(path.join(r.conflicts_dir, 'professional/mem_shared.md'), 'utf8'), /Rewritten on b/);
    assert.ok(!has(b, '.cloud'), 'nothing of Brain Cloud on a computer that does not use it');
  });

  it('only recalled here, rewritten there: the text from there', () => {
    const { a, b } = pair();
    change(a, 'mem_shared', {}, 'Rewritten.');
    sent(git.push(a));
    change(b, 'mem_shared', { strength: 0.9 });
    ok(git.pull(b));
    assert.equal(bodyOf(b, 'mem_shared'), 'Rewritten.');
  });
});

describe('git pull and removals', () => {
  it('forgotten there: archived here. Forgotten here: stays forgotten', () => {
    const { a, b } = pair();
    add(a, 'mem_two');
    sent(git.push(a));
    ok(git.pull(b));
    forget(a, 'mem_shared');
    sent(git.push(a));
    forget(b, 'mem_two');
    ok(git.pull(b));
    assert.deepEqual(ids(b), []);
    assert.deepEqual(Object.keys(readJSON(b, '_archived/index.json').memories).sort(), ['mem_shared', 'mem_two']);
    assert.ok(!has(b, 'professional/mem_shared.md'));
    assert.ok(has(b, '_archived/professional/mem_shared.md'));
    sent(git.push(b));
    ok(git.pull(a));
    assert.deepEqual(ids(a), []);
  });

  it('a pull that would remove a large share stops, and goes on when allowed', () => {
    const a = computer('a');
    for (let i = 0; i < 20; i++) add(a, `mem_${i}`);
    sent(git.push(a));
    const b = computer('b');
    ok(git.pull(b));
    for (let i = 0; i < 10; i++) forget(a, `mem_${i}`);
    sent(git.push(a));

    const r = git.pull(b);
    assert.equal(r.pulled, false);
    assert.equal(r.code, 'MASS_DELETION');
    assert.match(r.message, /10 of 20 memories/);
    assert.doesNotMatch(r.message, /cloud/i);
    assert.equal(ids(b).length, 20);
    ok(git.pull(b, null, { allowDeletions: true }));
    assert.equal(ids(b).length, 10);
    assert.equal(readJSON(b, '_archived/index.json').memories.mem_0.archived_reason, 'forgotten');
  });

  it('a brain folder that was emptied gets its memories back', () => {
    const { b } = pair();
    fs.rmSync(path.join(b, 'index.json'));
    fs.rmSync(path.join(b, 'professional'), { recursive: true });
    ok(git.pull(b));
    assert.deepEqual(ids(b), ['mem_shared']);
    allFilesThere(b);
  });
});

describe('git pull with encryption', () => {
  const opts = { encrypt: true, passphrase: 'correct horse' };

  it('merges, and the repository holds no readable memory', () => {
    const { a, b } = pair(opts);
    add(a, 'mem_from_a', 'Secret of a.');
    sent(git.push(a, null, opts.passphrase));
    add(b, 'mem_from_b', 'Secret of b.');
    assert.equal(git.push(b, null, opts.passphrase).pushed, false);
    ok(git.pull(b, opts.passphrase));
    assert.deepEqual(ids(b), ['mem_from_a', 'mem_from_b', 'mem_shared']);
    assert.ok(!fs.readFileSync(path.join(git.resolvePaths(b).repoDir, 'professional/mem_from_b.md')).includes('Secret'));
    sent(git.push(b, null, opts.passphrase));
    ok(git.pull(a, opts.passphrase));
    assert.equal(bodyOf(a, 'mem_from_b'), 'Secret of b.');
  });

  it('a wrong passphrase changes nothing', () => {
    const { a, b } = pair(opts);
    add(a, 'mem_from_a');
    sent(git.push(a, null, opts.passphrase));
    const before = fs.readFileSync(path.join(b, 'index.json'), 'utf8');
    assert.throws(() => git.pull(b, 'wrong'), /^Error: Wrong passphrase: it does not open the synced copy\. Nothing was changed\.$/);
    assert.equal(fs.readFileSync(path.join(b, 'index.json'), 'utf8'), before);
  });

  it('encryption turned on later: the shared state from before is still understood', () => {
    const { a, b } = pair();
    for (const dir of [a, b]) git.writeSyncConfig(dir, { ...git.getSyncConfig(dir), encrypt: true });
    forget(a, 'mem_shared');
    sent(git.push(a, null, opts.passphrase));
    add(b, 'mem_from_b');
    ok(git.pull(b, opts.passphrase));
    assert.deepEqual(ids(b), ['mem_from_b'], 'the removal is seen as one');
  });

  it('an encrypted repository read without a passphrase changes nothing', () => {
    const { b } = pair(opts);
    const plain = computer('plain');
    add(plain, 'mem_mine');
    const r = git.pull(plain);
    assert.equal(r.pulled, false);
    assert.equal(r.code, 'REMOTE_DAMAGED');
    assert.match(r.message, /encrypted/);
    assert.deepEqual(ids(plain), ['mem_mine']);
    assert.ok(ids(b).length === 1);
  });
});

describe('git pull takes nothing unsafe from the repository', () => {
  /** Commit files to the remote with plain git, as something other than brain could. */
  function plant(files) {
    const clone = path.join(tmp, 'clone');
    const run = (...args) => execFileSync('git', args, { cwd: clone, stdio: 'pipe' });
    execFileSync('git', ['clone', '-q', remote, clone], { stdio: 'pipe' });
    for (const [rel, text] of Object.entries(files)) writeFile(clone, rel, text);
    run('add', '-A', '-f');
    run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'planted');
    run('push', '-q');
  }

  it('no session, key or sync state, and no memory entry that points outside', () => {
    const { b } = pair();
    const index = readJSON(b, 'index.json');
    index.memories.mem_evil = { title: 'x', type: 'decision', path: '../outside.md' };
    plant({ '.cloud/config.json': '{}', '.local/signing-key.pem': 'x', '.Sync/config.json': '{}', 'index.json': JSON.stringify(index) });
    const sync = fs.readFileSync(path.join(b, '.sync/config.json'), 'utf8');
    ok(git.pull(b));
    assert.ok(!has(b, '.cloud') && !has(b, '.local/signing-key.pem'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(b, '.sync/config.json'), 'utf8')).remote, JSON.parse(sync).remote);
    assert.deepEqual(ids(b), ['mem_shared']);
  });

  it('no file outside the folder it is read into, from a commit made by hand', () => {
    const { b } = pair();
    const outside = `brain-escape-${path.basename(tmp)}.md`;
    const run = (args, input) => execFileSync('git', args, { cwd: remote, input, encoding: 'utf8' }).trim();
    const tree = (lines) => run(['mktree'], lines.join('\n') + '\n');
    const blob = run(['hash-object', '-w', '--stdin'], 'planted');
    const up = tree([`040000 tree ${tree([`100644 blob ${blob}\t${outside}`])}\t..`]);
    const root = tree([...run(['ls-tree', 'main']).split('\n'), `040000 tree ${up}\t..`]);
    const commit = run(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', root, '-p', 'main', '-m', 'planted']);
    run(['update-ref', 'refs/heads/main', commit]);
    assert.match(run(['ls-tree', '-r', 'main']), /\.\.\/\.\.\/brain-escape/, 'the commit does hold such a path');
    const target = path.join(os.tmpdir(), outside);
    try {
      try { git.pull(b); } catch { /* git may refuse the commit itself */ }
      assert.ok(!fs.existsSync(target));
    } finally { fs.rmSync(target, { force: true }); }
    assert.deepEqual(ids(b), ['mem_shared']);
  });

  it('a repository without a brain changes nothing', () => {
    const seed = path.join(tmp, 'seed');
    execFileSync('git', ['clone', '-q', remote, seed], { stdio: 'pipe' });
    writeFile(seed, 'README.md', '# brain-data\n');
    for (const args of [['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'readme'], ['push', '-q', 'origin', 'HEAD:main']]) execFileSync('git', args, { cwd: seed, stdio: 'pipe' });
    const b = computer('b');
    add(b, 'mem_mine');
    const r = git.pull(b);
    assert.equal(r.pulled, false);
    assert.match(r.message, /no readable index/);
    assert.deepEqual(ids(b), ['mem_mine']);
    assert.ok(!has(b, 'README.md'));
  });
});

it('three computers that push and pull in any order end up equal, with nothing lost', () => {
  let state = 7;
  const pick = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
  const all = ['a', 'b', 'c'].map((name) => computer(name));
  const alive = new Set();
  let made = 0;
  for (let step = 0; step < 90; step++) {
    const dir = all[pick(3)];
    const here = ids(dir);
    const what = pick(10);
    if (what < 4 || here.length === 0) { const id = `mem_${made++}`; add(dir, id); alive.add(id); }
    else if (what === 4) change(dir, here[pick(here.length)], {}, `Rewritten in step ${step}.`);
    else if (what === 5) { const id = here[pick(here.length)]; forget(dir, id); alive.delete(id); }
    else if (what < 8) git.push(dir);
    else { const r = git.pull(dir, null, { allowDeletions: true }); assert.ok(r.pulled || /no commits/.test(r.message), r.message); }
    allFilesThere(dir);
  }
  for (let round = 0; round < 2; round++) for (const dir of all) { git.pull(dir, null, { allowDeletions: true }); git.push(dir); }
  for (const dir of all) ok(git.pull(dir));
  const [a, b, c] = all.map((dir) => merge.manifestOf(merge.loadSide(dir)));
  assert.ok(merge.sameContent(a, b) && merge.sameContent(b, c), 'the three brains are equal');
  assert.deepEqual(ids(all[0]), [...alive].sort());
});
