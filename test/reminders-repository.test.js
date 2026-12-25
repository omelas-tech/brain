/**
 * A reminder set in a subfolder or in a linked Git worktree comes back in its
 * repository: it remembers the folder it was set in and the root of the
 * repository, and is shown when either is where the session runs.
 */

process.env.TZ = 'Europe/Amsterdam';
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { throwaway, contextOf } = require('./helpers/remind-brain');
const R = require('../src/reminders');

let b;
beforeEach(() => { b = throwaway(); });
afterEach(() => b.remove());

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
};
/** A repository `alpha` with a subfolder, and a linked worktree `fix-login` beside it. */
function repo() {
  const alpha = path.join(b.home, 'code', 'alpha');
  const sub = path.join(alpha, 'src', 'deep');
  const tree = path.join(b.home, 'trees', 'fix-login');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(path.dirname(tree), { recursive: true });
  git(alpha, 'init', '-q');
  git(alpha, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(alpha, 'worktree', 'add', '-q', tree, '-b', 'fix-login');
  return { alpha, sub, tree, treeSub: path.join(tree, 'docs') };
}
const set = (cwd, title, ...more) => {
  const r = b.cli(['remind', title, ...more], { cwd });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
/** The ids a session in this folder is shown, by the command and by the hook. */
const shown = (cwd, project = path.basename(cwd)) => {
  const r = b.cli(['session-start', '--project', project], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const byCommand = ((JSON.parse(r.stdout).reminders || {}).due || []).map((d) => d.id);
  const text = contextOf(b.hook({}, { cwd }));
  const byHook = byCommand.filter((id) => text.includes(id));
  assert.deepEqual(byHook, byCommand, 'the hook shows what the command shows');
  return byCommand;
};

describe('reminders: the folder it was set in, or the root of its repository', () => {
  it('set in a subfolder: shown at the root, and in the subfolder', () => {
    const { alpha, sub } = repo();
    const r = set(sub, 'From the subfolder');
    assert.equal(r.project, 'deep');
    assert.equal(r.repository, 'alpha');
    assert.deepEqual(b.index().memories[r.id].encoding_context, { project: 'deep', repository: 'alpha', task_type: 'reminder', agent: b.index().memories[r.id].encoding_context.agent });
    assert.deepEqual(shown(alpha), [r.id]);
    assert.deepEqual(shown(sub), [r.id]);
  });

  it('set in a linked worktree: shown in the main checkout, also after the worktree is gone', () => {
    const { alpha, tree } = repo();
    fs.mkdirSync(path.join(tree, 'docs'));
    const one = set(tree, 'From the worktree');
    const two = set(path.join(tree, 'docs'), 'From a folder in the worktree');
    assert.deepEqual([one.project, one.repository, two.project, two.repository], ['fix-login', 'alpha', 'docs', 'alpha']);
    assert.deepEqual(shown(alpha).sort(), [one.id, two.id].sort());
    git(alpha, 'worktree', 'remove', '--force', tree);
    assert.deepEqual(shown(alpha).sort(), [one.id, two.id].sort());
  });

  it('set at the root: shown in a subfolder and in a linked worktree; nothing new is stored', () => {
    const { alpha, sub, tree } = repo();
    const r = set(alpha, 'From the root');
    assert.equal(r.project, 'alpha');
    assert.equal('repository' in r, false);
    assert.equal('repository' in b.index().memories[r.id].encoding_context, false);
    assert.deepEqual(shown(sub), [r.id]);
    assert.deepEqual(shown(tree), [r.id]);
    assert.deepEqual(shown(alpha), [r.id]);
  });

  it('one of another project is still not shown, wherever it was set', () => {
    const { alpha, sub, tree } = repo();
    const beta = path.join(b.home, 'code', 'beta');
    fs.mkdirSync(path.join(beta, 'src', 'deep'), { recursive: true });
    git(beta, 'init', '-q');
    set(beta, 'Beta at its root');
    set(path.join(beta, 'src'), 'Beta in a subfolder');
    for (const cwd of [alpha, tree]) assert.deepEqual(shown(cwd), []);
    // The same folder name in two repositories: only the name of the folder is the same.
    const deep = set(path.join(beta, 'src', 'deep'), 'Beta in deep');
    assert.deepEqual(shown(sub), [deep.id]);
    assert.deepEqual(shown(alpha), []);
    const other = path.join(b.home, 'other');
    fs.mkdirSync(other);
    assert.deepEqual(shown(other), []);
  });

  it('an old reminder, without the second name, is shown where it was shown before', () => {
    const { alpha, sub } = repo();
    const old = set(sub, 'Old one');
    b.edit((m) => { delete m[old.id].encoding_context.repository; });
    assert.deepEqual(shown(sub), [old.id]);
    assert.deepEqual(shown(alpha), []);
    assert.deepEqual(shown(b.work), []);
    assert.equal(JSON.parse(b.cli(['remind', 'list', '--project', 'deep']).stdout).total, 1);
  });

  it('--project and --global name the project themselves: no second name', () => {
    const { sub, alpha } = repo();
    const named = set(sub, 'Named', '--project', 'Shop');
    const global = set(sub, 'Global', '--global');
    for (const r of [named, global]) assert.equal('repository' in b.index().memories[r.id].encoding_context, false);
    assert.deepEqual(shown(alpha), [global.id]);
    assert.deepEqual(shown(b.work).sort(), [named.id, global.id].sort());
  });

  it('outside a repository nothing changes; the home folder is never taken for one', () => {
    const plain = path.join(b.home, 'notes', 'today');
    fs.mkdirSync(plain, { recursive: true });
    git(b.home, 'init', '-q'); // dotfiles kept in the home folder
    const r = set(plain, 'Plain folder');
    assert.equal('repository' in b.index().memories[r.id].encoding_context, false);
    assert.deepEqual(shown(plain), [r.id]);
    assert.deepEqual(shown(path.dirname(plain)), []);
    assert.equal(R.repositoryName(plain, b.home), null);
  });

  it('list --project finds one by either name', () => {
    const { sub } = repo();
    const r = set(sub, 'From the subfolder');
    for (const name of ['deep', 'alpha', 'ALPHA']) assert.deepEqual(JSON.parse(b.cli(['remind', 'list', '--project', name]).stdout).reminders.map((x) => x.id), [r.id], name);
    assert.equal(JSON.parse(b.cli(['remind', 'list', '--project', 'Shop']).stdout).total, 0);
  });

  it('the name of the project used for memories and pins stays the folder name', () => {
    const { sub } = repo();
    const text = contextOf(b.hook({}, { cwd: sub }));
    assert.match(text, /session context \(project: "?deep"?\)/);
  });

  it('repositoryName: the root for a folder, the main checkout for a worktree, null elsewhere', () => {
    const { alpha, sub, tree } = repo();
    assert.equal(R.repositoryName(alpha, b.home), 'alpha');
    assert.equal(R.repositoryName(sub, b.home), 'alpha');
    assert.equal(R.repositoryName(tree, b.home), 'alpha');
    assert.equal(R.repositoryName(b.work, b.home), null);
    assert.equal(R.repositoryName(path.join(b.home, 'gone', 'x'), b.home), null);
    fs.writeFileSync(path.join(b.work, '.git'), 'gitdir: /nowhere/at/all\n');
    assert.equal(R.repositoryName(b.work, b.home), 'Shop');
  });
});
