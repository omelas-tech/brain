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
  setup, teardown, tick, readJSON, writeFile, writeJSON, has, computer, add, change, forget, ids,
  bodyOf, ok, sent, pair, SECRET, inGit, repoOf, commits, remoteHolds, repoHolds, filesHold,
  eraseCLI, erase, shareSecret,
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
  const gone = (b, dir) => {
    assert.ok(!has(b, '.sync/backups'));
    assert.ok(!has(dir, 'professional/mem_shared.md'));
    assert.ok(has(dir, 'professional/mem_other.md'), 'the copy of another memory stays');
  };

  it('erased here', () => {
    const { b, dir } = withCopies();
    erase(b, 'mem_shared');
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
  const protect = (on) => inGit(remote, ['config', 'receive.denyNonFastForwards', String(on)]);

  it('the next push replaces it, here and on the remote', () => {
    const { a } = shareSecret();
    assert.ok(remoteHolds(SECRET) && repoHolds(a, SECRET));
    assert.match(erase(a, 'mem_shared').git_history, /next Git push/);

    const r = sent(git.push(a));
    assert.equal(r.history, 'replaced');
    // What a host does with the commits that were replaced is not in this tool's hands.
    assert.match(r.message, /The history of the repository was replaced/);
    assert.match(r.message, /host may keep the earlier commits/);
    assert.doesNotMatch(r.message, /earlier commits no longer hold/);
    assert.equal(commits(remote).length, 1);
    assert.ok(!remoteHolds(SECRET), 'the remote no longer hands it out');
    assert.ok(!repoHolds(a, SECRET), 'and no object is left here');
    assert.equal(git.getStatus(a).ahead + git.getStatus(a).behind, 0);

    add(a, 'mem_later');
    const next = sent(git.push(a));
    assert.equal(next.history, undefined, 'once is enough');
    assert.equal(commits(remote).length, 2);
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

  /** A computer that pushed with encryption, erased mem_early, and then pushed without. */
  function encryptedThenPlain(afterEncrypted = () => {}) {
    const a = computer('a');
    git.writeSyncConfig(a, { ...git.getSyncConfig(a), encrypt: true });
    add(a, 'mem_early');
    add(a, 'mem_other');
    sent(git.push(a, null, 'correct horse'));
    afterEncrypted(a);
    // Erased from the brain before the first plain commit, so no plain commit has it.
    git.writeSyncConfig(a, { ...git.getSyncConfig(a), encrypt: false });
    const index = readJSON(a, 'index.json');
    fs.rmSync(path.join(a, index.memories.mem_early.path));
    delete index.memories.mem_early;
    writeJSON(a, 'index.json', index);
    sent(git.push(a));
    return a;
  }
  const historyIsReplaced = (a) => {
    assert.ok(eraseCLI(a, 'mem_early').git_history);
    assert.equal(sent(git.push(a)).history, 'replaced');
    assert.equal(commits(remote).length, 1);
  };

  it('encryption turned off later: older commits that can not be searched count as holding it', () => {
    historyIsReplaced(encryptedThenPlain());
  });

  it('also when the encrypted index has one line that starts with a brace, as a plain index has', () => {
    // Encrypted bytes are random, so this happens: once in a hundred small indexes, far more often in a large one.
    // Bytes that are also valid text stand in for them here, since some systems do not search a file that is not.
    historyIsReplaced(encryptedThenPlain((a) => {
      const repo = repoOf(a);
      fs.writeFileSync(path.join(repo, 'index.json'), '{\u0001\u0013 stands for an encrypted index\n[\u0002');
      inGit(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--amend', '-a', '-m', 'encrypted']);
      inGit(repo, ['push', '-q', '-f', 'origin', 'main']);
    }));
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
