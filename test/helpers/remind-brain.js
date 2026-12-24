/**
 * A throwaway home with a brain in it, for the `brain remind` tests. `run` calls
 * the command inside this process, which is fast; `cli` starts it the way a
 * person or an agent does.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'bin', 'brain.js');
const EMPTY = '{"version":2,"memory_count":0,"memories":{}}';

/** Every file and link below a folder with what it holds, to compare before and after. */
function snapshot(root) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const at = path.posix.join(rel, e.name);
      if (e.isDirectory()) { out[`${at}/`] = ''; walk(at); } else {
        out[at] = e.isSymbolicLink() ? `-> ${fs.readlinkSync(path.join(root, at))}` : e.isFile() ? fs.readFileSync(path.join(root, at), 'latin1') : 'special';
      }
    }
  };
  walk('');
  return out;
}

/** The names that differ between two snapshots. `.local` holds this device's lock and key, not the brain. */
const changed = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k] && !k.startsWith('.local/')).sort();

function throwaway() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-remind-t-'));
  const dir = path.join(home, '.brain');
  const work = path.join(home, 'Shop');
  fs.mkdirSync(dir);
  fs.mkdirSync(work);
  const indexFile = path.join(dir, 'index.json');
  fs.writeFileSync(indexFile, EMPTY);
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, BRAIN_DIR: dir, TZ: 'Europe/Amsterdam', BRAIN_AGENT: 'tester',
    CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDECODE: '1', NODE_OPTIONS: '',
  };
  const b = {
    home, dir, work, env,
    index: () => JSON.parse(fs.readFileSync(indexFile, 'utf-8')),
    /** Change the index by hand, as a store, an import or an editor could. */
    edit: (fn) => { const i = b.index(); fn(i.memories, i); fs.writeFileSync(indexFile, JSON.stringify(i)); },
    settings: (o) => fs.writeFileSync(path.join(dir, 'config.json'), typeof o === 'string' ? o : JSON.stringify(o)),
    write: (rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; },
    snapshot: () => snapshot(dir),
    stateFiles: () => { try { return fs.readdirSync(path.join(dir, '_reminders')).sort(); } catch { return []; } },
    cli: (args, { input = '', cwd = work, env: more = {}, timeout = 30000, exe = CLI } = {}) =>
      spawnSync(process.execPath, [exe, ...args], { cwd, input, encoding: 'utf-8', timeout, env: { ...env, ...more } }),
    /** The hook a session starts with; returns the text the agent reads. */
    hook: (more = {}, input = {}) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'session-start.mjs')], {
        cwd: work, encoding: 'utf-8', timeout: 30000, env: { ...env, ...more },
        input: JSON.stringify({ session_id: `s${Math.random()}`, source: 'startup', cwd: work, ...input }),
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    },
    run: async (...args) => {
      const before = { BRAIN_DIR: process.env.BRAIN_DIR, HOME: process.env.HOME };
      Object.assign(process.env, { BRAIN_DIR: dir, HOME: home });
      try { return await require('../../bin/remind').run(args); } finally {
        for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    },
    /** Set one in project Shop and return its id. */
    set: async (title, ...more) => (await b.run('add', '--project', 'Shop', ...more, '--', title)).id,
    remove: () => fs.rmSync(home, { recursive: true, force: true }),
  };
  /** Expect a refusal that writes nothing at all. */
  b.refuses = async (want, ...args) => {
    const before = b.snapshot();
    await assert.rejects(b.run(...args), (err) => { assert.match(err.message, want); return true; }, JSON.stringify(args));
    assert.deepEqual(changed(before, b.snapshot()), [], `${JSON.stringify(args)} must not write`);
  };
  return b;
}

/** The context text inside a hook's answer, whichever host it is for. */
function contextOf(stdout) {
  const out = JSON.parse(stdout);
  return (out.hookSpecificOutput && out.hookSpecificOutput.additionalContext) || out.additionalContext || out.additional_context || '';
}

module.exports = { throwaway, snapshot, changed, contextOf, CLI, ROOT, EMPTY };
