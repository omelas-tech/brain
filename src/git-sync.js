/**
 * Brain Memory — Git Sync Engine
 *
 * Push/pull ~/.brain/ memories via any Git remote (GitHub, GitLab, Codeberg, etc.).
 * A hidden git repo lives at ~/.brain/.sync/repo/ — the project's own git history
 * is never touched.
 *
 * A pull merges memory by memory, with the merge Brain Cloud uses
 * (src/cloud-merge.js). Git can not do that part: every device rewrites
 * index.json, so two devices that both changed something always conflict there,
 * and copying the remote's index over the local one drops what is only here.
 * The last commit both sides have tells a new memory from a removed one.
 *
 * Erasing a memory for good (`/brain:forget --deep`) has to reach the earlier
 * commits as well. The next push then replaces the history with one commit, here
 * and on the remote, as Brain Cloud drops its earlier versions. Another computer
 * continues from the new history and never sends its old one again.
 *
 * Zero external dependencies — uses child_process.execFileSync to call the git binary.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { decrypt, encryptBuffer, decryptBuffer } = require('./crypto');
const { withBrainLock } = require('./brain-lock');
const { atomicWriteSync } = require('./index-manager');
const merge = require('./cloud-merge');
const { mergeCopy, noteEdits, dropKeptCopies } = require('./cloud-sync');
const { holdReminders, keepReminders } = require('./reminders');

const SYNC_DIR = '.sync';
const REPO_DIR = 'repo';
const CONFIG_FILE = 'config.json';

// Files/dirs inside ~/.brain/ that should NOT be synced. `.cloud` holds Brain
// Cloud OAuth tokens and pre-restore backups — credentials must never be
// committed to a git remote.
const EXCLUDED = new Set(['.sync', '.cloud', '.local', '.DS_Store']);

const INDEX_FILE = 'index.json';
const ARCHIVE_INDEX = '_archived/index.json';
// Present in .sync/ while earlier commits hold a memory that was erased.
const PURGE_FILE = 'purge.json';
// How the first commit of a replaced history begins, for the other computers.
const REPLACED = 'brain sync, history replaced after an erasure';
const SETTINGS_FILE = 'config.json';

// How the merge names the other side in its messages.
const WORDING = {
  other: 'the remote',
  damaged: 'If the repository is encrypted, set sync up again with its passphrase. If it is new, start with an empty one, without a README.',
  allow: 'If that is intended, pull again and allow the removals.',
  removed: 'removed on another device (git sync)',
};

/**
 * Check whether `git` is available on PATH.
 *
 * @returns {boolean}
 */
function checkGitAvailable() {
  try {
    execFileSync('git', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Run a git command inside the sync repo.
 *
 * @param {string} repoDir - Absolute path to ~/.brain/.sync/repo/
 * @param {string[]} args - Git arguments
 * @param {Object} [opts] - Extra execFileSync options
 * @returns {string} stdout (trimmed)
 */
function git(repoDir, args, opts = {}) {
  return gitRaw(repoDir, args, opts).trim();
}

/** The same, with stdout as it is: a Buffer when `opts.encoding` is 'buffer'. */
function gitRaw(repoDir, args, opts = {}) {
  // Explicitly set GIT_DIR and GIT_WORK_TREE to prevent git from walking up
  // the directory tree and finding the parent project's .git directory.
  // Without this, if ~/.brain/.sync/repo/.git doesn't exist yet (first push or
  // failed init), git operations would silently affect the parent project repo.
  const env = {
    ...process.env,
    GIT_DIR: path.join(repoDir, '.git'),
    GIT_WORK_TREE: repoDir,
  };
  return execFileSync('git', args, {
    cwd: repoDir,
    stdio: 'pipe',
    encoding: 'utf8',
    env,
    ...opts,
  });
}

/**
 * Resolve paths for sync infrastructure.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @returns {{ syncDir: string, repoDir: string, configPath: string }}
 */
function resolvePaths(brainDir) {
  const syncDir = path.join(brainDir, SYNC_DIR);
  const repoDir = path.join(syncDir, REPO_DIR);
  const configPath = path.join(syncDir, CONFIG_FILE);
  return { syncDir, repoDir, configPath };
}

/**
 * Initialize a git repo inside ~/.brain/.sync/repo/.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @returns {{ repoDir: string }} Created repo path
 */
function initSyncRepo(brainDir) {
  const { repoDir } = resolvePaths(brainDir);
  fs.mkdirSync(repoDir, { recursive: true });

  git(repoDir, ['init', '-b', 'main']);
  git(repoDir, ['config', 'user.email', 'brain-memory@local']);
  git(repoDir, ['config', 'user.name', 'Brain Memory']);

  return { repoDir };
}

/**
 * Configure (or update) the remote URL for the sync repo.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} remoteUrl - Git remote URL (SSH or HTTPS)
 */
function configureRemote(brainDir, remoteUrl) {
  const { repoDir } = resolvePaths(brainDir);

  let current = null;
  try { current = git(repoDir, ['remote', 'get-url', 'origin']); } catch { /* no remote yet */ }
  if (current === null) {
    git(repoDir, ['remote', 'add', 'origin', remoteUrl]);
    return;
  }
  git(repoDir, ['remote', 'set-url', 'origin', remoteUrl]);
  // What the old remote held says nothing about the new one.
  if (current !== remoteUrl) for (const ref of [REMOTE_REF, SHARED_REF]) dropRef(repoDir, ref);
}

const LOCAL_REF = 'refs/heads/main';
const REMOTE_REF = 'refs/remotes/origin/main';
// The last commit this computer and the remote had in common. A replaced
// history has none in common with the old one, so it is noted while it is known:
// after a pull or a push, and before each fetch.
const SHARED_REF = 'refs/brain/shared';

function hasRef(repoDir, ref) {
  try { git(repoDir, ['rev-parse', '--verify', '--quiet', ref]); return true; } catch { return false; }
}

function dropRef(repoDir, ref) {
  if (hasRef(repoDir, ref)) git(repoDir, ['update-ref', '-d', ref]);
}

/** The commit a ref points to, or null. */
function commitOf(repoDir, ref) {
  return hasRef(repoDir, ref) ? git(repoDir, ['rev-parse', ref]) : null;
}

function isAncestor(repoDir, older, newer) {
  try { git(repoDir, ['merge-base', '--is-ancestor', older, newer]); return true; } catch { return false; }
}

/** The last commit two histories have in common, or null. */
function commonCommit(repoDir, a, b) {
  if (!a || !b) return null;
  try { return git(repoDir, ['merge-base', a, b]); } catch { return null; }
}

function noteShared(repoDir) {
  const shared = commonCommit(repoDir, commitOf(repoDir, LOCAL_REF), commitOf(repoDir, REMOTE_REF));
  if (shared) git(repoDir, ['update-ref', SHARED_REF, shared]);
}

function fetchRemote(repoDir, timeout) {
  noteShared(repoDir);
  git(repoDir, ['fetch', 'origin'], { timeout });
}

/**
 * Whether main has commits the remote is not known to hold: the merge a pull
 * made, or a commit whose push failed. Asks the local record, not the network.
 */
function hasUnsentCommits(repoDir) {
  if (!hasRef(repoDir, LOCAL_REF)) return false; // no commit yet
  if (!hasRef(repoDir, REMOTE_REF)) return true; // nothing was ever pushed there
  return git(repoDir, ['rev-list', '--count', `${REMOTE_REF}..${LOCAL_REF}`]) !== '0';
}

/**
 * Copy ~/.brain/ files into the sync repo, excluding .sync/.
 * If encryption is enabled, files are encrypted before writing.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} repoDir - Absolute path to ~/.brain/.sync/repo/
 * @param {string|null} passphrase - Encryption passphrase or null
 */
function copyBrainToRepo(brainDir, repoDir, passphrase) {
  return withBrainLock(brainDir, () => copyBrainToRepoUnlocked(brainDir, repoDir, passphrase));
}

function copyBrainToRepoUnlocked(brainDir, repoDir, passphrase) {
  // Clean existing tracked files in repo (except .git)
  const entries = fs.readdirSync(repoDir);
  for (const entry of entries) {
    if (entry === '.git') continue;
    fs.rmSync(path.join(repoDir, entry), { recursive: true, force: true });
  }

  // Recursively copy ~/.brain/ → repo/
  copyDir(brainDir, repoDir, brainDir, passphrase);
}

/**
 * Recursively copy a directory, excluding EXCLUDED entries.
 *
 * @param {string} srcDir - Source directory
 * @param {string} destDir - Destination directory
 * @param {string} brainDir - Root brain dir (for relative path calculation)
 * @param {string|null} passphrase - Encryption passphrase or null
 */
function copyDir(srcDir, destDir, brainDir, passphrase) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = path.relative(brainDir, path.join(srcDir, entry.name));
    const topLevel = rel.split(path.sep)[0];
    if (EXCLUDED.has(topLevel)) continue;

    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    // Symlinks are skipped: for a symlink entry isDirectory() is false, so the
    // else-branch would readFileSync THROUGH the link — copying whatever it
    // points at (e.g. ~/.ssh keys) into the sync repo and pushing it.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      copyDir(srcPath, destPath, brainDir, passphrase);
    } else {
      const content = fs.readFileSync(srcPath);
      if (passphrase) {
        // The bytes as they are: read as text, a file that is not text (an
        // image in a skill folder) would arrive damaged on the other device.
        fs.writeFileSync(destPath, encryptBuffer(content, passphrase));
      } else {
        fs.writeFileSync(destPath, content);
      }
    }
  }
}

/**
 * Copy files from the sync repo back into ~/.brain/.
 * If encryption is enabled, files are decrypted after reading.
 *
 * @param {string} repoDir - Absolute path to ~/.brain/.sync/repo/
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string|null} passphrase - Decryption passphrase or null
 */
function copyRepoToBrain(repoDir, brainDir, passphrase) {
  return withBrainLock(brainDir, () => copyRepoToBrainUnlocked(repoDir, brainDir, passphrase));
}

function copyRepoToBrainUnlocked(repoDir, brainDir, passphrase) {
  copyRepoDir(repoDir, brainDir, repoDir, passphrase);
}

/**
 * Recursively copy repo files back to brain.
 */
function copyRepoDir(srcDir, destDir, repoDir, passphrase) {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    // A push never commits the device's own state (EXCLUDED), so a repo that
    // holds it was written by something else: never copy a session, a signing
    // key or sync state in. Case-folded, since `.Cloud` is `.cloud` on the
    // default macOS and Windows file systems.
    if (srcDir === repoDir && EXCLUDED.has(entry.name.normalize('NFC').toLowerCase())) continue;

    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    // A symlink in the repo (a remote can commit one) is never materialized
    // into ~/.brain, and an existing symlink at the destination is removed
    // rather than written through.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      copyRepoDir(srcPath, destPath, repoDir, passphrase);
    } else {
      try {
        if (fs.lstatSync(destPath).isSymbolicLink()) fs.rmSync(destPath, { force: true });
      } catch (_) { /* destination doesn't exist */ }
      const content = fs.readFileSync(srcPath);
      if (passphrase) {
        fs.writeFileSync(destPath, decryptBuffer(content, passphrase));
      } else {
        fs.writeFileSync(destPath, content);
      }
    }
  }
}

/**
 * Get a summary of local vs remote sync status.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @returns {{ configured: boolean, remote: string|null, branch: string|null, ahead: number, behind: number, lastPush: string|null }}
 */
function getStatus(brainDir) {
  const { repoDir, configPath } = resolvePaths(brainDir);
  const config = readConfig(configPath);

  if (!config) {
    return { configured: false, remote: null, branch: null, ahead: 0, behind: 0, lastPush: null };
  }

  let ahead = 0;
  let behind = 0;

  if (fs.existsSync(path.join(repoDir, '.git'))) {
    try {
      fetchRemote(repoDir, 15000);
    } catch {
      // Offline or remote not reachable — use cached state
    }

    try {
      const counts = git(repoDir, ['rev-list', '--left-right', '--count', 'main...origin/main']);
      const parts = counts.split(/\s+/);
      ahead = parseInt(parts[0], 10) || 0;
      behind = parseInt(parts[1], 10) || 0;
    } catch {
      // No remote tracking yet (first push not done)
    }
  }

  return {
    configured: true,
    remote: config.remote || null,
    branch: config.branch || 'main',
    ahead,
    behind,
    lastPush: config.lastPush || null,
  };
}

/**
 * Push ~/.brain/ contents to the remote.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} [message] - Commit message (defaults to timestamp)
 * @param {string} [passphrase] - Encryption passphrase (if configured)
 * @returns {{ committed: boolean, pushed: boolean, message: string, history?: string }}
 *   `history` only after an erasure: 'replaced', or 'pending' when earlier commits still hold what was erased
 */
/**
 * Refuse a passphrase that does not open what `commit` holds, before anything
 * is written with it or removed for it. A typo would otherwise encrypt a push
 * or a safety snapshot under a passphrase nobody knows.
 *
 * One file is tried. A commit made before encryption was turned on holds
 * readable JSON and proves nothing, so it passes.
 */
function checkPassphrase(repoDir, commit, passphrase) {
  if (!passphrase || !commit) return;
  let content;
  try {
    const listed = gitRaw(repoDir, ['ls-tree', '-r', '-z', '--name-only', commit], { maxBuffer: Infinity }).split('\0').filter(Boolean);
    const file = listed.includes(INDEX_FILE) ? INDEX_FILE : listed[0];
    if (!file) return;
    content = gitRaw(repoDir, ['cat-file', 'blob', `${commit}:${file}`], { encoding: 'buffer', maxBuffer: Infinity });
  } catch {
    return; // nothing readable to try the passphrase on
  }
  try { JSON.parse(content.toString('utf8')); return; } catch { /* not plain JSON: encrypted */ }
  try {
    decrypt(content, passphrase);
  } catch {
    throw new Error('Wrong passphrase: it does not open the synced copy. Nothing was changed.');
  }
}

function push(brainDir, message, passphrase) {
  const { repoDir, configPath } = resolvePaths(brainDir);
  const config = readConfig(configPath);
  if (!config) throw new Error('Sync not configured. Run /brain:sync setup first.');

  const pass = config.encrypt ? passphrase : null;
  if (config.encrypt && !passphrase) {
    throw new Error('Encryption is enabled but no passphrase provided.');
  }

  // Ensure repo exists
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    initSyncRepo(brainDir);
    if (config.remote) configureRemote(brainDir, config.remote);
  }

  // What is already there must open with this passphrase.
  checkPassphrase(repoDir, commitOf(repoDir, 'HEAD'), pass);

  // A text edited outside brain since the last commit is dated before it
  // leaves, so the device that merges it can tell the later of two edits.
  const last = commitOf(repoDir, 'HEAD');
  if (last) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-git-'));
    try { noteEdits(brainDir, sharedState(repoDir, last, path.join(tmp, 'last'), pass)); } catch { /* the stamp is advisory */ } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  // Copy brain files into repo
  copyBrainToRepo(brainDir, repoDir, pass);

  // Stage all changes
  git(repoDir, ['add', '-A']);

  // Commit what changed. With no change, earlier commits may still be waiting.
  const committed = git(repoDir, ['status', '--porcelain']) !== '';
  if (committed) {
    git(repoDir, ['commit', '-m', message || `brain sync ${new Date().toISOString()}`]);
  } else if (!purgePending(brainDir) && (!config.remote || !hasUnsentCommits(repoDir))) {
    return { committed: false, pushed: false, message: 'Nothing to push — no changes.' };
  }

  // Push
  let pushed = false;
  let history = null;
  try {
    if (purgePending(brainDir)) history = replaceHistory(brainDir, repoDir, Boolean(config.remote));
    if (config.remote) {
      git(repoDir, ['push', '-u', 'origin', 'main'], { timeout: 30000 });
      pushed = true;
      noteShared(repoDir);
    }
  } catch (err) {
    const what = committed ? 'Committed locally but push failed' : 'Earlier commits are still waiting: push failed';
    return { committed, pushed: false, message: `${what}: ${err.message}`, ...(history ? { history } : {}) };
  }

  // Update lastPush
  config.lastPush = new Date().toISOString();
  writeConfig(configPath, config);

  const about = {
    replaced: ' The history of the repository was replaced, so its branch no longer holds what was erased. The Git host may keep the earlier commits for a while, reachable by their id: if that matters, delete the repository there or ask the host to clean it up.',
    pending: ' The remote did not accept a new history, so its earlier commits still hold what was erased. Allow force pushes to main there and push again, or start a new repository.',
  };
  return {
    committed, pushed, message: `Pushed successfully at ${config.lastPush}${history ? `.${about[history]}` : ''}`,
    ...(history ? { history } : {}),
  };
}

/**
 * Write the files of a commit into an empty folder, decrypted.
 *
 * The blobs are read directly instead of checked out: a checkout can create
 * links, change line endings, and run what .gitattributes asks for.
 */
function readCommit(repoDir, commit, destDir, passphrase) {
  fs.mkdirSync(destDir, { recursive: true });
  const seen = new Set();
  const files = [];
  for (const line of gitRaw(repoDir, ['ls-tree', '-r', '-z', commit], { maxBuffer: Infinity }).split('\0')) {
    const m = /^100\d{3} blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line); // regular files only
    if (!m || !merge.safeRelPath(m[2])) continue;
    // Two spellings of one file: the merge takes the first, so keep that one.
    if (seen.has(merge.fold(m[2]))) continue;
    seen.add(merge.fold(m[2]));
    files.push({ blob: m[1], rel: m[2] });
  }
  if (files.length === 0) return;

  // Each answer is "<id> blob <size>\n<content>\n", in the order asked.
  const out = gitRaw(repoDir, ['cat-file', '--batch'], {
    input: Buffer.from(files.map((f) => f.blob + '\n').join('')), encoding: 'buffer', maxBuffer: Infinity,
  });
  let at = 0;
  for (const { rel } of files) {
    const eol = out.indexOf(10, at);
    const size = Number(out.toString('latin1', at, eol).split(' ')[2]);
    if (eol < 0 || !Number.isInteger(size)) throw new Error(`Git could not read ${rel} from the repository.`);
    const content = out.subarray(eol + 1, eol + 1 + size);
    at = eol + 1 + size + 1;
    const dest = path.join(destDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, passphrase ? decryptBuffer(content, passphrase) : content);
  }
}

/**
 * The brain as both sides last had it, or null when it is not known. Null makes
 * the merge a union: nothing is taken for removed.
 */
function sharedState(repoDir, commit, dir, passphrase) {
  // The commit can be from before encryption was turned on.
  for (const pass of passphrase ? [passphrase, null] : [null]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      readCommit(repoDir, commit, dir, pass);
      const side = merge.loadSide(dir, { untrusted: true });
      if (side.index && side.index.memories && typeof side.index.memories === 'object') return merge.manifestOf(side);
    } catch { /* not readable this way */ }
  }
  return null;
}

/**
 * Take the remote's settings file when this device did not change its own since
 * the last shared state, or has none. Otherwise this device keeps its settings.
 */
function takeSettings(plan, sharedDir) {
  const read = (dir) => {
    const file = path.join(dir, SETTINGS_FILE);
    try { return fs.lstatSync(file).isFile() ? fs.readFileSync(file) : null; } catch { return null; }
  };
  const theirs = read(plan.remoteDir);
  const mine = read(plan.localDir);
  if (!theirs || (mine && mine.equals(theirs))) return;
  const shared = read(sharedDir);
  if (mine && !(shared && shared.equals(mine))) return;
  plan.writes.push({ rel: SETTINGS_FILE, from: path.join(plan.remoteDir, SETTINGS_FILE) });
  plan.changesLocal = true;
}

/**
 * Note in the sync repo that this brain now includes the remote's commit, so
 * the next push is accepted and the next pull starts from there. When this
 * computer has commits the remote does not, the merged brain is committed.
 *
 * That commit follows both sides, except when the two histories have nothing in
 * common: then only the remote's goes on. Joining an old history to a replaced
 * one would send what was erased back to the remote.
 */
function recordMerge(brainDir, repoDir, passphrase, { mine, theirs, common, shared }) {
  let next = theirs;
  if (mine && !(shared && isAncestor(repoDir, mine, shared))) {
    copyBrainToRepo(brainDir, repoDir, passphrase);
    git(repoDir, ['add', '-A']);
    const tree = git(repoDir, ['write-tree']);
    const parents = common ? ['-p', mine, '-p', theirs] : ['-p', theirs];
    next = git(repoDir, ['commit-tree', tree, ...parents, '-m', `brain merge ${new Date().toISOString()}`]);
  }
  git(repoDir, ['reset', '--hard', next]);
}

// ---------------------------------------------------------------------------
// Erased memories
// ---------------------------------------------------------------------------

function purgePending(brainDir) {
  return fs.existsSync(path.join(resolvePaths(brainDir).syncDir, PURGE_FILE));
}

function requestPurge(brainDir) {
  writeConfig(path.join(resolvePaths(brainDir).syncDir, PURGE_FILE), { since: new Date().toISOString() });
}

/** Whether a commit here holds one of these memories, or can not be searched because it is encrypted. */
function historyHolds(brainDir, ids) {
  const { repoDir, configPath } = resolvePaths(brainDir);
  if (!fs.existsSync(path.join(repoDir, '.git')) || !hasRef(repoDir, LOCAL_REF)) return false;
  const config = readConfig(configPath);
  if (config && config.encrypt) return true;
  // -m: a memory can enter with a merge commit.
  const changes = (pattern, files, ...more) => git(repoDir, [
    '-c', 'log.showRoot=true', 'log', '-m', '-1', '--format=%H', `-S${pattern}`, '--pickaxe-regex', ...more, LOCAL_REF,
    '--', ...files,
  ]) !== '';
  const any = `(${ids.map((id) => id.replace(/\./g, '\\.')).join('|')})`;
  const indexes = [INDEX_FILE, ARCHIVE_INDEX];
  // A commit that turned encryption on or off changed an existing index between
  // plain and encrypted. A plain index names its memories once; encrypted bytes
  // do not hold that text. An index without the name still has one line that
  // starts with a brace, its first, but so have some encrypted ones, by chance.
  return changes(`"${any}"`, indexes) || changes('"memories"[ \t]*:', indexes, '--diff-filter=M')
    || changes('^\\{', indexes, '--diff-filter=M')
    || changes(`^id:[ \t]*["']?${any}["']?[ \t\r]*$`, ['*.md']); // a file no index lists
}

/** Remove every object of the sync repo that no branch leads to any more. */
function dropUnreachable(repoDir) {
  dropRef(repoDir, SHARED_REF);
  git(repoDir, ['reflog', 'expire', '--expire=now', '--all']);
  for (const name of ['ORIG_HEAD', 'FETCH_HEAD']) fs.rmSync(path.join(repoDir, '.git', name), { force: true });
  git(repoDir, ['gc', '--prune=now', '--quiet']);
}

/**
 * Replace the history with one commit that holds the brain as it is now, on the
 * remote and here. The current state must be committed.
 *
 * The remote only takes it while it still is where we last saw it, so what
 * another computer pushed is never replaced. A remote that refuses (a protected
 * branch) gets an ordinary commit from the push that follows; commits it did
 * not have are folded into that one first, since they can hold the memory too.
 *
 * @returns {'replaced'|'pending'}
 */
function replaceHistory(brainDir, repoDir, hasRemote) {
  if (hasRemote) fetchRemote(repoDir, 30000);
  const mine = commitOf(repoDir, LOCAL_REF);
  const sent = hasRemote ? commitOf(repoDir, REMOTE_REF) : null;
  if (sent && !isAncestor(repoDir, sent, mine)) return 'pending'; // a pull comes first

  const commit = (...args) => git(repoDir, ['commit-tree', `${mine}^{tree}`, ...args]);
  const now = new Date().toISOString();
  const fresh = commit('-m', `${REPLACED} ${now}`);
  if (sent) {
    try {
      git(repoDir, ['push', `--force-with-lease=main:${sent}`, 'origin', `${fresh}:${LOCAL_REF}`], { timeout: 30000 });
    } catch {
      if (sent !== mine) git(repoDir, ['update-ref', LOCAL_REF, commit('-p', sent, '-m', `brain sync ${now}`)]);
      return 'pending';
    }
  }
  git(repoDir, ['reset', '--hard', fresh]);
  dropUnreachable(repoDir);
  fs.rmSync(path.join(resolvePaths(brainDir).syncDir, PURGE_FILE), { force: true });
  return 'replaced';
}

/** Whether a history began as a replacement of an older one. */
function wasReplaced(repoDir, commit) {
  return git(repoDir, ['log', '--max-parents=0', '--format=%s', commit]).split('\n').some((s) => s.startsWith(REPLACED));
}

/**
 * Remove what the pulls kept of erased memories: every backup, since each holds
 * the whole brain, and their files among the conflict copies.
 */
function dropCopies(brainDir, ids) {
  const { syncDir } = resolvePaths(brainDir);
  const erased = new Set(ids);
  fs.rmSync(path.join(syncDir, 'backups'), { recursive: true, force: true });
  const visit = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { visit(file); continue; }
      if (erased.has(merge.memoryIdOf(fs.readFileSync(file, 'utf8')))) fs.rmSync(file, { force: true });
    }
  };
  visit(path.join(syncDir, 'conflicts'));
}

/**
 * The Git sync part of erasing memories on this computer: remove the copies the
 * pulls kept, and have the next push replace the history if a commit holds one.
 *
 * @param {string} brainDir
 * @param {string[]} ids
 * @returns {{ history: boolean }} whether the next push replaces the history
 */
function dropErased(brainDir, ids) {
  dropCopies(brainDir, ids);
  dropKeptCopies(brainDir, ids); // and those the Brain Cloud syncs kept here
  const history = historyHolds(brainDir, ids);
  if (history) requestPurge(brainDir);
  return { history };
}

/** The entries of an index file: id → entry. */
function entriesOf(dir, rel) {
  try {
    const { memories } = JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
    return memories && typeof memories === 'object' ? memories : {};
  } catch { return {}; }
}

/** Take memories that were erased elsewhere out of the archive here, with their files. */
function eraseArchived(brainDir, ids) {
  withBrainLock(brainDir, () => {
    const file = path.join(brainDir, ARCHIVE_INDEX);
    const held = ids.filter((id) => Object.hasOwn(entriesOf(brainDir, ARCHIVE_INDEX), id));
    if (held.length === 0) return;
    const index = JSON.parse(fs.readFileSync(file, 'utf8'));
    const files = held.map((id) => index.memories[id] && index.memories[id].archived_path);
    for (const id of held) delete index.memories[id];
    index.archived_count = Object.keys(index.memories).length;
    atomicWriteSync(file, JSON.stringify(index, null, 2) + '\n');
    for (const rel of files) {
      if (typeof rel !== 'string') continue;
      const clean = rel.split(path.sep).join('/');
      if (clean.startsWith('_archived/') && merge.safeRelPath(clean)) fs.rmSync(path.join(brainDir, clean), { force: true });
    }
  });
}

/**
 * Merge what the remote holds into ~/.brain/.
 *
 * Memories that exist only here stay, memories that exist only there arrive,
 * and what the other side forgot is moved to the archive here. When both sides
 * rewrote a memory the newer one wins, and the other is kept in
 * ~/.brain/.sync/conflicts/. A backup goes to ~/.brain/.sync/backups/ before
 * the first change. What the other side erased for good is erased here as well,
 * archive and backups included. Nothing is pushed.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} [passphrase] - Decryption passphrase (if configured)
 * @param {Object} [opts]
 * @param {boolean} [opts.allowDeletions] - Go on when a large share of the brain would be removed
 * @returns {{ pulled: boolean, changed: boolean, message: string, code?: string, report?: Object, backup?: string|null, conflicts_dir?: string|null }}
 *   `code` is 'MASS_DELETION' when the pull stopped because it would remove a large share
 */
function pull(brainDir, passphrase, opts = {}) {
  const { repoDir, configPath } = resolvePaths(brainDir);
  const config = readConfig(configPath);
  if (!config) throw new Error('Sync not configured. Run /brain:sync setup first.');

  const pass = config.encrypt ? passphrase : null;
  if (config.encrypt && !passphrase) {
    throw new Error('Encryption is enabled but no passphrase provided.');
  }

  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    initSyncRepo(brainDir);
    if (config.remote) configureRemote(brainDir, config.remote);
  }

  try {
    fetchRemote(repoDir, 30000);
  } catch {
    return { pulled: false, changed: false, message: 'Remote is unreachable.' };
  }
  const theirs = commitOf(repoDir, REMOTE_REF);
  if (!theirs) return { pulled: false, changed: false, message: 'Remote has no commits yet.' };
  const mine = commitOf(repoDir, LOCAL_REF);
  checkPassphrase(repoDir, theirs, pass);

  const done = (result) => {
    config.lastPull = new Date().toISOString();
    writeConfig(configPath, config);
    return { pulled: true, ...result };
  };

  // A folder without an index is not a brain that removed everything: it takes
  // all the repository has.
  const hasBrain = fs.existsSync(path.join(brainDir, INDEX_FILE));
  const upToDate = mine !== null && isAncestor(repoDir, theirs, mine);
  if (upToDate && hasBrain) return done({ changed: false, message: 'The remote has nothing new.' });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-git-'));
  try {
    const remoteDir = path.join(tmp, 'remote');
    const sharedDir = path.join(tmp, 'shared');
    readCommit(repoDir, upToDate ? mine : theirs, remoteDir, pass);
    const common = commonCommit(repoDir, mine, theirs);
    // With a replaced history: the noted commit, or what the remote was before
    // when a version that did not note it has fetched already.
    const shared = common || (mine && (commitOf(repoDir, SHARED_REF) || commonCommit(repoDir, mine, `${REMOTE_REF}@{1}`)));
    const base = hasBrain && shared ? sharedState(repoDir, shared, sharedDir, pass) : null;

    // Erased there, and not known here yet.
    const tombs = merge.erasedIds(brainDir);
    const theirIds = entriesOf(remoteDir, INDEX_FILE);
    const erased = [...merge.erasedIds(remoteDir)].filter((id) => merge.safeId(id) && !tombs.has(id) && !Object.hasOwn(theirIds, id));
    const active = entriesOf(brainDir, INDEX_FILE);
    const archived = entriesOf(brainDir, ARCHIVE_INDEX);
    const held = erased.filter((id) => Object.hasOwn(active, id) || Object.hasOwn(archived, id));
    const total = Object.keys(active).length + Object.keys(archived).length;
    // Unlike the rest of a merge this can not be taken back, so a large share needs a yes.
    if (!opts.allowDeletions && held.length > 5 && held.length > Math.ceil(total * 0.2)) {
      throw new merge.MergeError(`This pull would erase ${held.length} of ${total} memories from this device for good, so nothing was changed. ${WORDING.allow}`, 'MASS_DELETION');
    }

    const merged = mergeCopy(brainDir, {
      remoteDir, base, tombs, erased: new Set(erased),
      backupPrefix: 'pre-pull', stateDir: SYNC_DIR, wording: WORDING,
      allowDeletions: opts.allowDeletions,
      extend: (plan) => takeSettings(plan, sharedDir),
    });
    if (held.length) eraseArchived(brainDir, held);
    const dropped = held.length > 0 || merged.leftovers > 0 || (shared !== null && erased.length > 0);
    if (dropped) dropCopies(brainDir, erased);
    if (merged.leftovers) requestPurge(brainDir); // the commit it came with still holds it
    if (!upToDate) recordMerge(brainDir, repoDir, pass, { mine, theirs, common, shared });
    if (mine && !common && wasReplaced(repoDir, theirs)) dropUnreachable(repoDir);
    noteShared(repoDir);

    const { report } = merged;
    const gone = held.filter((id) => Object.hasOwn(active, id)).length; // counted as archived by the merge
    const news = [
      `${report.from_cloud_new} new`, `${report.from_cloud_updated} updated`, `${report.removed_here - gone} archived`,
      ...(held.length ? [`${held.length} erased`] : []),
      ...(report.conflicts ? [`${report.conflicts} changed on both sides`] : []),
    ];
    return done({
      changed: merged.changed || held.length > 0, report, backup: dropped ? null : merged.backup, conflicts_dir: merged.conflicts_dir,
      message: `Pulled and merged: ${news.join(', ')}.`,
    });
  } catch (err) {
    if (err instanceof merge.MergeError) return { pulled: false, changed: false, code: err.code, message: err.message };
    throw err;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * List restore points — the commits in the sync repo's history, newest first.
 *
 * A restore point exists for every push (and every pre-restore safety
 * snapshot), so granularity follows how often the brain is pushed.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {number} [limit=20] - Maximum entries to return
 * @returns {Array<{ commit: string, date: string, message: string }>}
 */
function listRestorePoints(brainDir, limit = 20) {
  const { repoDir, configPath } = resolvePaths(brainDir);
  const config = readConfig(configPath);
  if (!config) throw new Error('Sync not configured. Run /brain:sync setup first.');
  if (!fs.existsSync(path.join(repoDir, '.git'))) return [];

  let out;
  try {
    out = git(repoDir, ['log', '--pretty=format:%H%x09%cI%x09%s', '-n', String(limit)]);
  } catch {
    return []; // repo initialized but no commits yet
  }
  if (!out) return [];
  return out.split('\n').map((line) => {
    const [commit, date, ...subject] = line.split('\t');
    return { commit, date, message: subject.join('\t') };
  });
}

/**
 * Remove everything inside ~/.brain/ except the excluded infrastructure
 * entries (.sync/), so a restore can't leave orphaned post-snapshot files
 * behind. Only called after the current state is committed to sync history.
 */
function clearBrainDir(brainDir) {
  for (const entry of fs.readdirSync(brainDir)) {
    if (EXCLUDED.has(entry)) continue;
    fs.rmSync(path.join(brainDir, entry), { recursive: true, force: true });
  }
}

/**
 * Restore ~/.brain/ to a previous restore point.
 *
 * History only moves forward: the current brain state is first committed as a
 * pre-restore safety snapshot (when it differs from HEAD), then the target
 * tree is materialized as a NEW commit on main — so the restore itself is
 * always undoable via another restore.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} ref - Commit hash (or any git ref) to restore to
 * @param {string} [passphrase] - Encryption passphrase (if configured)
 * @returns {{ restored_to: string, safety_commit: string|null, restore_commit: string }}
 */
function restoreTo(brainDir, ref, passphrase) {
  const { repoDir, configPath } = resolvePaths(brainDir);
  const config = readConfig(configPath);
  if (!config) throw new Error('Sync not configured. Run /brain:sync setup first.');

  const pass = config.encrypt ? passphrase : null;
  if (config.encrypt && !passphrase) {
    throw new Error('Encryption is enabled but no passphrase provided.');
  }
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    throw new Error('No sync history yet — push at least once before restoring.');
  }

  // Validate the ref up front (also resolves short hashes / dates via git).
  let target;
  try {
    target = git(repoDir, ['rev-parse', '--verify', `${ref}^{commit}`]);
  } catch {
    throw new Error(`Unknown restore point "${ref}". Use --list to see available points.`);
  }

  // The safety snapshot is encrypted with this passphrase and the target is
  // opened with it: check both before anything is written or removed.
  checkPassphrase(repoDir, commitOf(repoDir, 'HEAD'), pass);
  checkPassphrase(repoDir, target, pass);

  // Safety snapshot: commit the CURRENT brain state before touching anything,
  // so even unsynced work survives the restore in history.
  copyBrainToRepo(brainDir, repoDir, pass);
  git(repoDir, ['add', '-A']);
  let safetyCommit = null;
  if (git(repoDir, ['status', '--porcelain'])) {
    git(repoDir, ['commit', '-m', `pre-restore snapshot ${new Date().toISOString()}`]);
    safetyCommit = git(repoDir, ['rev-parse', 'HEAD']);
  }

  // Materialize the target tree in the worktree and commit it forward.
  // Wipe first so files absent in the target don't survive, then let
  // `git add -A` stage those deletions alongside the checked-out content.
  for (const entry of fs.readdirSync(repoDir)) {
    if (entry === '.git') continue;
    fs.rmSync(path.join(repoDir, entry), { recursive: true, force: true });
  }
  git(repoDir, ['checkout', target, '--', '.']);
  git(repoDir, ['add', '-A']);
  if (git(repoDir, ['status', '--porcelain'])) {
    git(repoDir, ['commit', '-m', `restore to ${target.slice(0, 12)}`]);
  }
  const restoreCommit = git(repoDir, ['rev-parse', 'HEAD']);

  // Only now mutate the live brain — the snapshot above makes this recoverable.
  // audit.log is deliberately carried across the swap: the append-only trail
  // must record history *through* a restore, not be rolled back by one.
  const auditPath = path.join(brainDir, 'audit.log');
  let auditTrail = null;
  try { auditTrail = fs.readFileSync(auditPath); } catch { auditTrail = null; }

  //
  // The target is first opened into a staging folder. Only when every file of
  // it could be read is the live brain cleared: a file that does not open
  // (wrong passphrase, damaged commit) must not leave an empty brain behind.
  const staging = fs.mkdtempSync(path.join(resolvePaths(brainDir).syncDir, 'restore-'));
  try {
    try {
      copyRepoDir(repoDir, staging, repoDir, pass);
    } catch (err) {
      throw new Error(`The restore point could not be read, so the brain was left as it is (${err.message}).`);
    }
    withBrainLock(brainDir, () => {
      const reminders = holdReminders(brainDir);
      clearBrainDir(brainDir);
      fs.cpSync(staging, brainDir, { recursive: true });
      if (auditTrail !== null) fs.writeFileSync(auditPath, auditTrail, { mode: 0o600 });
      keepReminders(reminders, brainDir);
    });
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }

  return { restored_to: target, safety_commit: safetyCommit, restore_commit: restoreCommit };
}

/**
 * Read sync config from ~/.brain/.sync/config.json.
 *
 * @param {string} configPath - Absolute path to config.json
 * @returns {Object|null}
 */
function readConfig(configPath) {
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Write sync config to ~/.brain/.sync/config.json.
 *
 * @param {string} configPath - Absolute path to config.json
 * @param {Object} config
 */
function writeConfig(configPath, config) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
}

/**
 * Read the sync config for a brain directory.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @returns {Object|null}
 */
function getSyncConfig(brainDir) {
  const { configPath } = resolvePaths(brainDir);
  return readConfig(configPath);
}

/**
 * Write the sync config for a brain directory.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {Object} config
 */
function writeSyncConfig(brainDir, config) {
  const { configPath } = resolvePaths(brainDir);
  writeConfig(configPath, config);
}

module.exports = {
  checkGitAvailable,
  initSyncRepo,
  configureRemote,
  getStatus,
  push,
  pull,
  dropErased,
  listRestorePoints,
  restoreTo,
  getSyncConfig,
  writeSyncConfig,
  // Internal — exported for testing
  copyBrainToRepo,
  copyRepoToBrain,
  resolvePaths,
};
