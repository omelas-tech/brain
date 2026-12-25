const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  checkGitAvailable,
  initSyncRepo,
  configureRemote,
  getStatus,
  push,
  pull,
  getSyncConfig,
  writeSyncConfig,
  copyBrainToRepo,
  copyRepoToBrain,
  resolvePaths,
} = require('../src/git-sync');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir, brainDir, bareRemote;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-gitsync-test-'));
  brainDir = path.join(tmpDir, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });

  // Create a bare git repo to act as the remote
  bareRemote = path.join(tmpDir, 'remote.git');
  fs.mkdirSync(bareRemote);
  execFileSync('git', ['init', '--bare', '-b', 'main'], { cwd: bareRemote, stdio: 'pipe' });
}

function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

/** An index a pull accepts: a repository without one is not a brain. */
const indexText = (extra = {}) => JSON.stringify({ version: 2, memories: {}, ...extra });
const readIndex = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));

function writeBrainFile(relPath, content) {
  const full = path.join(brainDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

// ===========================================================================
// checkGitAvailable
// ===========================================================================

describe('checkGitAvailable', () => {
  it('returns true when git is installed', () => {
    assert.equal(checkGitAvailable(), true);
  });
});

// ===========================================================================
// initSyncRepo
// ===========================================================================

describe('initSyncRepo', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('creates a git repo at .brain/.sync/repo/', () => {
    const { repoDir } = initSyncRepo(brainDir);
    assert.ok(fs.existsSync(path.join(repoDir, '.git')));
  });

  it('sets git config for user name and email', () => {
    const { repoDir } = initSyncRepo(brainDir);
    const email = execFileSync('git', ['config', 'user.email'], {
      cwd: repoDir, encoding: 'utf8', stdio: 'pipe',
    }).trim();
    assert.equal(email, 'brain-memory@local');
  });
});

// ===========================================================================
// configureRemote
// ===========================================================================

describe('configureRemote', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('adds a remote origin', () => {
    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);

    const { repoDir } = resolvePaths(brainDir);
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoDir, encoding: 'utf8', stdio: 'pipe',
    }).trim();
    assert.equal(url, bareRemote);
  });

  it('updates an existing remote', () => {
    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);
    configureRemote(brainDir, '/new/path');

    const { repoDir } = resolvePaths(brainDir);
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoDir, encoding: 'utf8', stdio: 'pipe',
    }).trim();
    assert.equal(url, '/new/path');
  });
});

// ===========================================================================
// copyBrainToRepo / copyRepoToBrain
// ===========================================================================

describe('copyBrainToRepo', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('copies files from .brain/ to repo, excluding .sync/', () => {
    writeBrainFile('index.json', '{"memories":[]}');
    writeBrainFile('professional/_meta.json', '{}');
    // .sync/ should be excluded
    fs.mkdirSync(path.join(brainDir, '.sync'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '.sync', 'config.json'), '{}');

    const { repoDir } = initSyncRepo(brainDir);
    copyBrainToRepo(brainDir, repoDir, null);

    assert.ok(fs.existsSync(path.join(repoDir, 'index.json')));
    assert.ok(fs.existsSync(path.join(repoDir, 'professional', '_meta.json')));
    assert.ok(!fs.existsSync(path.join(repoDir, '.sync')));
  });

  it('encrypts files when passphrase is provided', () => {
    writeBrainFile('index.json', '{"test":true}');
    const { repoDir } = initSyncRepo(brainDir);

    copyBrainToRepo(brainDir, repoDir, 'my-secret');

    const content = fs.readFileSync(path.join(repoDir, 'index.json'));
    // Encrypted content should NOT be valid JSON
    assert.throws(() => JSON.parse(content.toString('utf8')));
  });
});

describe('copyRepoToBrain', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('copies files from repo back to .brain/', () => {
    const { repoDir } = initSyncRepo(brainDir);

    // Write a file directly into the repo
    fs.writeFileSync(path.join(repoDir, 'new-file.json'), '{"new":true}');

    copyRepoToBrain(repoDir, brainDir, null);

    assert.ok(fs.existsSync(path.join(brainDir, 'new-file.json')));
    assert.equal(fs.readFileSync(path.join(brainDir, 'new-file.json'), 'utf8'), '{"new":true}');
  });
});

// ===========================================================================
// push / pull (integration with bare remote)
// ===========================================================================

describe('push', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('commits and pushes brain files to the bare remote', () => {
    writeBrainFile('index.json', '{"memories":[]}');
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: false });

    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);

    const result = push(brainDir, 'initial push');
    assert.equal(result.committed, true);
    assert.equal(result.pushed, true);

    // Verify the config was updated with lastPush
    const config = getSyncConfig(brainDir);
    assert.ok(config.lastPush);
  });

  it('returns no-op when there are no changes', () => {
    writeBrainFile('index.json', '{"memories":[]}');
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: false });

    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);
    push(brainDir, 'first');

    const result = push(brainDir, 'second');
    assert.equal(result.committed, false);
    assert.equal(result.pushed, false);
  });

  it('throws when sync is not configured', () => {
    assert.throws(() => push(brainDir, 'test'), /not configured/);
  });

  it('throws when encryption is enabled but no passphrase given', () => {
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: true });
    assert.throws(() => push(brainDir, 'test'), /passphrase/i);
  });

  it('works with encryption enabled', () => {
    writeBrainFile('index.json', '{"encrypted":true}');
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: true });

    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);

    const result = push(brainDir, 'encrypted push', 'secret123');
    assert.equal(result.committed, true);
    assert.equal(result.pushed, true);
  });
});

describe('pull', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('pulls remote changes into .brain/', () => {
    // First push from brain
    writeBrainFile('index.json', indexText());
    writeBrainFile('note.md', 'one');
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: false });
    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);
    push(brainDir, 'initial');

    // Simulate a remote change by cloning, modifying, pushing
    const cloneDir = path.join(tmpDir, 'clone');
    execFileSync('git', ['clone', bareRemote, cloneDir], { stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 'test@test.local'], { cwd: cloneDir, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: cloneDir, stdio: 'pipe' });
    const entry = { title: 'New', type: 'decision', path: 'professional/new.md' };
    fs.mkdirSync(path.join(cloneDir, 'professional'));
    fs.writeFileSync(path.join(cloneDir, 'professional/new.md'), 'A decision.');
    fs.writeFileSync(path.join(cloneDir, 'index.json'), indexText({ memories: { mem_new: entry } }));
    fs.writeFileSync(path.join(cloneDir, 'note.md'), 'two');
    execFileSync('git', ['add', '-A'], { cwd: cloneDir, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'remote update'], { cwd: cloneDir, stdio: 'pipe' });
    execFileSync('git', ['push'], { cwd: cloneDir, stdio: 'pipe' });

    // Pull into brain
    const result = pull(brainDir);
    assert.equal(result.pulled, true);
    assert.deepEqual(readIndex(brainDir).memories, { mem_new: entry });
    assert.equal(fs.readFileSync(path.join(brainDir, 'professional/new.md'), 'utf8'), 'A decision.');
    assert.equal(fs.readFileSync(path.join(brainDir, 'note.md'), 'utf8'), 'two');
  });

  it('throws when sync is not configured', () => {
    assert.throws(() => pull(brainDir), /not configured/);
  });

  it('works with encryption round-trip', () => {
    const passphrase = 'roundtrip-secret';

    // Push encrypted
    writeBrainFile('index.json', indexText());
    writeBrainFile('note.md', 'secret data');
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: true });
    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);
    push(brainDir, 'encrypted push', passphrase);

    // Create a fresh brain dir and pull
    const brainDir2 = path.join(tmpDir, '.brain2');
    fs.mkdirSync(brainDir2, { recursive: true });
    writeSyncConfig(brainDir2, { type: 'git', remote: bareRemote, branch: 'main', encrypt: true });
    initSyncRepo(brainDir2);
    configureRemote(brainDir2, bareRemote);

    const result = pull(brainDir2, passphrase);
    assert.equal(result.pulled, true);
    assert.deepEqual(readIndex(brainDir2).memories, {});
    assert.equal(fs.readFileSync(path.join(brainDir2, 'note.md'), 'utf8'), 'secret data');
  });

  it('a file that is not text arrives byte for byte through encrypted sync', () => {
    const passphrase = 'roundtrip-secret';
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0xc3, 0x28, 0x80, 0xbf]);

    writeBrainFile('index.json', indexText());
    fs.mkdirSync(path.join(brainDir, 'professional'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'professional', 'pic.png'), bytes);
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: true });
    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);
    push(brainDir, 'encrypted push', passphrase);

    const brainDir2 = path.join(tmpDir, '.brain2');
    fs.mkdirSync(brainDir2, { recursive: true });
    writeSyncConfig(brainDir2, { type: 'git', remote: bareRemote, branch: 'main', encrypt: true });
    initSyncRepo(brainDir2);
    configureRemote(brainDir2, bareRemote);
    pull(brainDir2, passphrase);
    assert.deepEqual(fs.readFileSync(path.join(brainDir2, 'professional', 'pic.png')), bytes);
  });
});

// ===========================================================================
// getStatus
// ===========================================================================

describe('getStatus', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('returns configured:false when no config exists', () => {
    const status = getStatus(brainDir);
    assert.equal(status.configured, false);
  });

  it('returns configured:true with remote info', () => {
    writeBrainFile('index.json', '{}');
    writeSyncConfig(brainDir, { type: 'git', remote: bareRemote, branch: 'main', encrypt: false });
    initSyncRepo(brainDir);
    configureRemote(brainDir, bareRemote);
    push(brainDir, 'init');

    const status = getStatus(brainDir);
    assert.equal(status.configured, true);
    assert.equal(status.remote, bareRemote);
    assert.equal(status.branch, 'main');
  });
});

// ===========================================================================
// getSyncConfig / writeSyncConfig
// ===========================================================================

describe('getSyncConfig / writeSyncConfig', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('returns null when no config exists', () => {
    assert.equal(getSyncConfig(brainDir), null);
  });

  it('round-trips config', () => {
    const config = { type: 'git', remote: 'git@example.com:repo.git', branch: 'main', encrypt: false };
    writeSyncConfig(brainDir, config);
    const loaded = getSyncConfig(brainDir);
    assert.deepEqual(loaded, config);
  });
});

// ===========================================================================
// pull: divergence, merge conflicts & unreachable remote (lines 335-372)
// ===========================================================================
describe('pull conflict & failure handling', () => {
  beforeEach(setup);
  afterEach(teardown);

  const gitCfg = () => ({ type: 'git', remote: bareRemote, branch: 'main', encrypt: false });

  it('non-fast-forward push is reported as committed-but-not-pushed', () => {
    writeSyncConfig(brainDir, gitCfg());
    writeBrainFile('index.json', indexText());
    writeBrainFile('note.md', 'ORIGINAL\n');
    assert.equal(push(brainDir, 'init').pushed, true);

    // A second brain advances the remote behind brain1's back.
    const dir2 = path.join(tmpDir, 'brain2');
    fs.mkdirSync(dir2, { recursive: true });
    writeSyncConfig(dir2, gitCfg());
    assert.equal(pull(dir2).pulled, true);
    fs.writeFileSync(path.join(dir2, 'note.md'), 'FROM-BRAIN-2\n');
    assert.equal(push(dir2, 'b2').pushed, true);

    // brain1 commits a conflicting change → push is rejected (non-fast-forward).
    writeBrainFile('note.md', 'FROM-BRAIN-1\n');
    const p = push(brainDir, 'b1');
    assert.equal(p.committed, true);
    assert.equal(p.pushed, false);
    assert.match(p.message, /push failed/i);
  });

  it('a file changed on both sides stays as it is here, and the other one is kept aside', () => {
    writeSyncConfig(brainDir, gitCfg());
    writeBrainFile('index.json', indexText());
    writeBrainFile('note.md', 'ORIGINAL\n');
    push(brainDir, 'init');

    const dir2 = path.join(tmpDir, 'brain2');
    fs.mkdirSync(dir2, { recursive: true });
    writeSyncConfig(dir2, gitCfg());
    pull(dir2);
    fs.writeFileSync(path.join(dir2, 'note.md'), 'FROM-BRAIN-2\n');
    push(dir2, 'b2');

    writeBrainFile('note.md', 'FROM-BRAIN-1\n');
    push(brainDir, 'b1'); // commits locally, push rejected

    const r = pull(brainDir);
    assert.equal(r.pulled, true, r.message);
    assert.equal(fs.readFileSync(path.join(brainDir, 'note.md'), 'utf8'), 'FROM-BRAIN-1\n');
    assert.equal(fs.readFileSync(path.join(r.conflicts_dir, 'note.md'), 'utf8'), 'FROM-BRAIN-2\n');

    // Nothing is left half merged, and the push that was refused goes through.
    const { repoDir } = resolvePaths(brainDir);
    assert.ok(!fs.existsSync(path.join(repoDir, '.git', 'MERGE_HEAD')));
    assert.equal(push(brainDir).pushed, true);
  });

  it('reports an unreachable remote instead of throwing', () => {
    writeSyncConfig(brainDir, { ...gitCfg(), remote: path.join(tmpDir, 'ghost.git') });
    writeBrainFile('a.md', 'x');
    push(brainDir); // commits locally; push to the bogus remote fails silently
    const r = pull(brainDir);
    assert.equal(r.pulled, false);
    assert.match(r.message, /unreachable/i);
  });
});

// ===========================================================================
// push: commits the remote has not seen
// ===========================================================================
describe('push sends commits that are waiting, with no new change to commit', () => {
  beforeEach(setup);
  afterEach(teardown);

  const cfg = (remote = bareRemote) => ({ type: 'git', remote, branch: 'main', encrypt: false });
  const rev = (dir, ref) => execFileSync('git', ['rev-parse', ref], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  const head = () => rev(resolvePaths(brainDir).repoDir, 'HEAD');

  it('the merge commit a pull made', () => {
    writeSyncConfig(brainDir, cfg());
    writeBrainFile('index.json', indexText());
    writeBrainFile('note.md', 'ORIGINAL\n');
    push(brainDir, 'init');
    const dir2 = path.join(tmpDir, 'brain2');
    fs.mkdirSync(dir2, { recursive: true });
    writeSyncConfig(dir2, cfg());
    pull(dir2);
    fs.writeFileSync(path.join(dir2, 'theirs.md'), 'from brain 2\n');
    push(dir2, 'b2');
    writeBrainFile('mine.md', 'from brain 1\n');
    assert.equal(push(brainDir, 'b1').pushed, false, 'the remote moved');
    assert.equal(pull(brainDir).pulled, true);
    assert.equal(getStatus(brainDir).ahead, 2);

    const r = push(brainDir, 'after the merge');
    assert.equal(r.committed, false);
    assert.equal(r.pushed, true);
    assert.doesNotMatch(r.message, /nothing to push/i);
    assert.equal(rev(bareRemote, 'main'), head());
    assert.equal(getStatus(brainDir).ahead, 0);
    assert.match(push(brainDir).message, /nothing to push/i);
    pull(dir2);
    // Git on Windows may check the file out with CRLF.
    assert.equal(fs.readFileSync(path.join(dir2, 'mine.md'), 'utf8').trim(), 'from brain 1');
  });

  it('a first commit whose push failed', () => {
    const late = path.join(tmpDir, 'late.git');
    writeSyncConfig(brainDir, cfg(late));
    writeBrainFile('a.md', 'x');
    assert.equal(push(brainDir).pushed, false);
    const again = push(brainDir);
    assert.equal(again.pushed, false);
    assert.match(again.message, /push failed/i, 'still failing is not "nothing to push"');
    execFileSync('git', ['init', '--bare', '-b', 'main', late], { stdio: 'pipe' });
    assert.equal(push(brainDir).pushed, true);
    assert.equal(rev(late, 'main'), head());
  });

  it('everything, when the remote was changed to another one', () => {
    writeSyncConfig(brainDir, cfg());
    writeBrainFile('a.md', 'x');
    push(brainDir);
    const other = path.join(tmpDir, 'other.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', other], { stdio: 'pipe' });
    writeSyncConfig(brainDir, cfg(other));
    configureRemote(brainDir, other);
    assert.equal(push(brainDir).pushed, true);
    assert.equal(rev(other, 'main'), head());
  });

  it('an empty brain has nothing to push', () => {
    writeSyncConfig(brainDir, cfg());
    assert.match(push(brainDir).message, /nothing to push/i);
  });
});
