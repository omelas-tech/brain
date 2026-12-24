/**
 * A memory erased for good (`/brain:forget --deep`) and Git sync: it leaves the
 * copies a pull keeps, the archive of the other computers, and the history.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const git = require('../src/git-sync');
const {
  setup, teardown, tick, readJSON, writeFile, writeJSON, has, computer, add,
  change, forget, ids, bodyOf, ok, sent, pair,
} = require('./git-computers');

let tmp, remote;
beforeEach(() => { ({ tmp, remote } = setup()); });
afterEach(teardown);

describe('an erased memory leaves the copies that pulls keep', () => {
  /** b holds a backup and two conflict copies, one of them of mem_shared. */
  function withCopies() {
    const { a, b } = pair();
    add(a, 'mem_other');
    sent(git.push(a));
    ok(git.pull(b));
    for (const id of ['mem_shared', 'mem_other']) change(b, id, {}, 'Written on b.');
    for (const id of ['mem_shared', 'mem_other']) change(a, id, { }, 'Written on a.');
    sent(git.push(a));
    const { conflicts_dir: dir, backup } = ok(git.pull(b));
    assert.ok(fs.existsSync(backup) && has(dir, 'professional/mem_shared.md') && has(dir, 'professional/mem_other.md'));
    return { a, b, dir };
  }
  const eraseCLI = (dir, id) => execFileSync(process.execPath, [path.join(__dirname, '../bin/audit.js'), '--erase', id], { env: { ...process.env, BRAIN_DIR: dir, HOME: tmp }, stdio: 'pipe' });
  const gone = (b, dir) => {
    assert.ok(!has(b, '.sync/backups'));
    assert.ok(!has(dir, 'professional/mem_shared.md'));
    assert.ok(has(dir, 'professional/mem_other.md'), 'the copy of another memory stays');
  };

  it('erased here', () => {
    const { b, dir } = withCopies();
    eraseCLI(b, 'mem_shared');
    gone(b, dir);
  });

  it('erased on the other computer', () => {
    const { a, b, dir } = withCopies();
    forget(a, 'mem_shared');
    const archive = readJSON(a, '_archived/index.json');
    fs.rmSync(path.join(a, archive.memories.mem_shared.archived_path));
    delete archive.memories.mem_shared;
    writeJSON(a, '_archived/index.json', archive);
    eraseCLI(a, 'mem_shared');
    sent(git.push(a));
    assert.equal(ok(git.pull(b)).backup, null);
    gone(b, dir);
    assert.deepEqual(ids(b), ['mem_other']);
  });
});

describe('an erased memory leaves the history too', () => {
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
  const protect = (on) => inGit(remote, ['config', 'receive.denyNonFastForwards', String(on)]);

  it('the next push replaces it, here and on the remote', () => {
    const { a } = shareSecret();
    assert.ok(remoteHolds(SECRET) && repoHolds(a, SECRET));
    assert.match(erase(a, 'mem_shared').git_history, /next Git push/);

    const r = sent(git.push(a));
    assert.equal(r.history, 'replaced');
    assert.equal(commits(remote).length, 1);
    assert.ok(!remoteHolds(SECRET), 'the remote no longer hands it out');
    assert.ok(!repoHolds(a, SECRET), 'and no object is left here');
    assert.equal(git.getStatus(a).ahead + git.getStatus(a).behind, 0);

    add(a, 'mem_later');
    const next = sent(git.push(a));
    assert.equal(next.history, undefined, 'once is enough');
    assert.equal(commits(remote).length, 2);
  });

  for (const how of ['nothing of its own', 'unpushed work', 'a refused push', 'a status check in between', 'a fetch outside brain', 'a fetch by an older version', 'the memory in its archive']) {
    it(`another computer follows: with ${how}`, () => {
      const { a, b } = shareSecret();
      if (how === 'the memory in its archive') forget(b, 'mem_shared');
      else if (how !== 'nothing of its own') add(b, 'mem_from_b');
      erase(a, 'mem_shared');
      forget(a, 'mem_other');
      add(a, 'mem_from_a');
      assert.equal(git.push(a).history, 'replaced');
      if (how === 'a refused push') assert.equal(git.push(b).pushed, false);
      if (how === 'a status check in between') assert.ok(git.getStatus(b).behind > 0);
      if (how.startsWith('a fetch')) inGit(repoOf(b), ['fetch', '-q', 'origin']);
      if (how === 'a fetch by an older version') inGit(repoOf(b), ['update-ref', '-d', 'refs/brain/shared']);

      ok(git.pull(b, null, { allowDeletions: true }));
      const own = !['nothing of its own', 'the memory in its archive'].includes(how) ? ['mem_from_b'] : [];
      assert.deepEqual(ids(b), ['mem_from_a', ...own], 'its own work stays, and what was forgotten there is still seen as forgotten');
      assert.deepEqual(filesHold(b, SECRET), [], 'no file has it, the archive included');
      assert.ok(!has(b, '.sync/backups'), 'and no backup, which is compressed');
      assert.ok(!readJSON(b, '_archived/index.json').memories.mem_shared);
      assert.ok(!repoHolds(b, SECRET), 'nor the old history here');

      git.push(b);
      assert.ok(!remoteHolds(SECRET), 'and it does not bring the old history back');
      ok(git.pull(a));
      assert.deepEqual(ids(a), ids(b));
      add(a, 'mem_more');
      assert.equal(sent(git.push(a)).history, undefined);
    });
  }

  it('another computer follows: with its sync set up again', () => {
    const { a, b } = shareSecret();
    add(b, 'mem_from_b');
    erase(a, 'mem_shared');
    sent(git.push(a));
    fs.rmSync(repoOf(b), { recursive: true });
    ok(git.pull(b));
    assert.deepEqual(ids(b), ['mem_from_b', 'mem_other']);
    assert.deepEqual(filesHold(b, SECRET), []);
    assert.ok(!has(b, '.sync/backups'), 'a backup is compressed, so it is checked by itself');
  });

  it('a push that lands between the look and the replacement is not lost', { skip: process.platform === 'win32' }, () => {
    const { a, b } = shareSecret();
    const before = commits(remote)[0];
    add(b, 'mem_from_b');
    sent(git.push(b));
    const theirs = commits(remote)[0];
    inGit(remote, ['update-ref', 'refs/heads/main', before]);
    erase(a, 'mem_shared');

    // A git that lets the other push arrive just before a forced one starts.
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFile(tmp, 'bin/git', `#!/bin/sh\ncase "$*" in *--force*) "${real}" --git-dir="${remote}" update-ref refs/heads/main ${theirs};; esac\nexec "${real}" "$@"\n`);
    fs.chmodSync(path.join(tmp, 'bin/git'), 0o755);
    const PATH = process.env.PATH;
    process.env.PATH = `${path.join(tmp, 'bin')}${path.delimiter}${PATH}`;
    try { assert.equal(git.push(a).pushed, false); } finally { process.env.PATH = PATH; }
    assert.equal(commits(remote)[0], theirs);

    ok(git.pull(a));
    assert.equal(sent(git.push(a)).history, 'replaced');
    assert.deepEqual(ids(a), ['mem_from_b', 'mem_other']);
  });

  it('a remote that refuses still gets the memories, and never the commits it did not have', () => {
    const { a } = shareSecret();
    change(a, 'mem_shared', {}, 'Never pushed text');
    fs.renameSync(remote, `${remote}.away`);
    assert.equal(git.push(a).pushed, false, 'offline');
    fs.renameSync(`${remote}.away`, remote);
    erase(a, 'mem_shared');
    add(a, 'mem_new');
    protect(true);

    const r = sent(git.push(a));
    assert.equal(r.history, 'pending');
    assert.match(r.message, /did not accept/);
    assert.ok(inGit(remote, ['show', 'main:index.json']).includes('mem_new'));
    assert.ok(!remoteHolds('Never pushed text'));
    assert.ok(remoteHolds(SECRET), 'what it had, it still has');

    assert.equal(git.push(a).history, 'pending', 'it keeps saying so');
    protect(false);
    assert.equal(sent(git.push(a)).history, 'replaced');
    assert.ok(!remoteHolds(SECRET));
  });

  for (const looked of [false, true]) {
    it(`never replaces what another computer pushed in the meantime${looked ? ', also when a status check already saw it' : ''}`, () => {
      const { a, b } = shareSecret();
      erase(a, 'mem_shared');
      add(b, 'mem_from_b');
      sent(git.push(b));
      if (looked) git.getStatus(a);
      const r = git.push(a);
      assert.equal(r.pushed, false);
      assert.ok(inGit(remote, ['show', 'main:index.json']).includes('mem_from_b'));

      ok(git.pull(a));
      assert.deepEqual(ids(a), ['mem_from_b', 'mem_other'], 'and the erased one does not come back');
      assert.equal(sent(git.push(a)).history, 'replaced');
      assert.ok(!remoteHolds(SECRET));
      ok(git.pull(b));
      assert.deepEqual(ids(b), ['mem_from_b', 'mem_other']);
      assert.deepEqual(filesHold(b, SECRET), []);
    });
  }

  it('keeps the history when no commit holds the memory', () => {
    const { a } = shareSecret();
    const before = commits(remote).length;
    add(a, 'mem_brief');
    assert.equal(erase(a, 'mem_brief').git_history, undefined);
    assert.equal(sent(git.push(a)).history, undefined);
    assert.equal(commits(remote).length, before + 1);
  });

  it('works with encryption', () => {
    const opts = { encrypt: true, passphrase: 'correct horse' };
    const { a, b } = shareSecret(opts);
    erase(a, 'mem_shared');
    assert.equal(sent(git.push(a, null, opts.passphrase)).history, 'replaced');
    assert.equal(commits(remote).length, 1);
    add(b, 'mem_from_b');
    ok(git.pull(b, opts.passphrase));
    assert.deepEqual(ids(b), ['mem_from_b', 'mem_other']);
    assert.equal(commits(repoOf(b)).length, 1);
    assert.deepEqual(filesHold(b, SECRET), []);
  });

  it('encryption turned off later: older commits that can not be searched count as holding it', () => {
    const a = computer('a');
    git.writeSyncConfig(a, { ...git.getSyncConfig(a), encrypt: true });
    add(a, 'mem_early');
    add(a, 'mem_other');
    sent(git.push(a, null, 'correct horse'));
    // Erased from the brain before the first plain commit, so no plain commit has it.
    git.writeSyncConfig(a, { ...git.getSyncConfig(a), encrypt: false });
    const index = readJSON(a, 'index.json');
    fs.rmSync(path.join(a, index.memories.mem_early.path));
    delete index.memories.mem_early;
    writeJSON(a, 'index.json', index);
    sent(git.push(a));
    assert.ok(eraseCLI(a, 'mem_early').git_history);
    assert.equal(sent(git.push(a)).history, 'replaced');
    assert.equal(commits(remote).length, 1);
  });

  it('its file that comes back without an entry is not taken, and leaves the history too', () => {
    const { a, b } = shareSecret();
    const { path: rel } = readJSON(b, 'index.json').memories.mem_shared;
    const text = fs.readFileSync(path.join(b, rel), 'utf8');
    erase(a, 'mem_shared');
    sent(git.push(a));
    ok(git.pull(b));
    // A version that did not know better picked it up from somewhere and shares it.
    writeFile(b, rel, text);
    add(b, 'mem_from_b');
    sent(git.push(b));
    assert.ok(remoteHolds(SECRET));

    ok(git.pull(a));
    assert.deepEqual(ids(a), ['mem_from_b', 'mem_other']);
    assert.ok(!has(a, rel), 'not taken');
    assert.equal(sent(git.push(a)).history, 'replaced');
    assert.ok(!remoteHolds(SECRET) && !repoHolds(a, SECRET));
    assert.deepEqual(filesHold(a, SECRET), []);
    ok(git.pull(b));
    assert.deepEqual(filesHold(b, SECRET), []);
    assert.deepEqual(ids(b), ids(a));
  });

  it('erasing again reaches a file that only the history holds, without an entry', () => {
    const { a } = shareSecret();
    writeFile(a, 'professional/stray.md', '---\nid: mem_stray\n---\nNo entry in any index\n');
    sent(git.push(a));
    fs.rmSync(path.join(a, 'professional/stray.md'));
    assert.ok(eraseCLI(a, 'mem_stray').git_history);
    assert.equal(sent(git.push(a)).history, 'replaced');
    assert.ok(!remoteHolds('No entry in any index'));
  });

  it('restoring an older state before the push brings it back, on every computer alike', () => {
    const { a, b } = shareSecret();
    const before = commits(repoOf(a))[0];
    erase(a, 'mem_shared');
    add(a, 'mem_after');
    git.restoreTo(a, before);
    assert.deepEqual(ids(a), ['mem_other', 'mem_shared']);
    assert.equal(sent(git.push(a)).history, 'replaced');
    add(b, 'mem_from_b');
    ok(git.pull(b));
    assert.deepEqual(ids(b), ['mem_from_b', 'mem_other', 'mem_shared']);
    assert.equal(bodyOf(b, 'mem_shared'), SECRET);
    sent(git.push(b));
    ok(git.pull(a));
    assert.deepEqual(ids(a), ids(b));
  });

  it('after the push there is no restore point left that holds it', () => {
    const { a } = shareSecret();
    const before = commits(repoOf(a))[0];
    erase(a, 'mem_shared');
    sent(git.push(a));
    assert.equal(git.listRestorePoints(a).length, 1);
    assert.throws(() => git.restoreTo(a, before), /Unknown restore point/);
    assert.deepEqual(ids(a), ['mem_other']);
  });

  it('a repository that says a large share was erased is not followed without a yes', () => {
    const a = computer('a');
    for (let i = 0; i < 20; i++) add(a, `mem_${i}`);
    sent(git.push(a));
    const b = computer('b');
    ok(git.pull(b));
    for (let i = 0; i < 10; i++) forget(b, `mem_${i}`);
    writeFile(a, 'audit.log', Array.from({ length: 10 }, (_, i) => JSON.stringify({ ts: tick(), event: 'erase', id: `mem_${i}` })).join('\n') + '\n');
    const index = readJSON(a, 'index.json');
    for (let i = 0; i < 10; i++) delete index.memories[`mem_${i}`];
    writeJSON(a, 'index.json', index);
    sent(git.push(a));
    const r = git.pull(b);
    assert.equal(r.code, 'MASS_DELETION');
    assert.equal(Object.keys(readJSON(b, '_archived/index.json').memories).length, 10);
  });

  it('another repository does not count as the shared state', () => {
    const { b } = shareSecret();
    const other = path.join(tmp, 'other.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', other], { stdio: 'pipe' });
    const c = computer('c');
    git.writeSyncConfig(c, { ...git.getSyncConfig(c), remote: other });
    add(c, 'mem_from_c');
    sent(git.push(c));
    git.writeSyncConfig(b, { ...git.getSyncConfig(b), remote: other });
    git.configureRemote(b, other);
    ok(git.pull(b));
    assert.deepEqual(ids(b), ['mem_from_c', 'mem_other', 'mem_shared']);
  });
});
