/**
 * Reminders between devices: a finished one never comes back, and none is lost,
 * also when an older copy of the brain is put back into the store.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-remind-sync-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

const merge = require('../src/cloud-merge');
const R = require('../src/reminders');
const git = require('../src/git-sync');
const { recordErasure } = require('../src/audit');
const forgetCli = require('../bin/forget');
const { reinforceMemories } = require('../src/reinforce');

const DUE = '2027-01-04T08:00:00.000Z';
const AT = '2026-12-01T08:00:00.000Z';
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const writeJSON = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const memories = (dir) => readJSON(path.join(dir, 'index.json')).memories;
let counter = 0;

function newBrain() {
  const dir = path.join(home, `b${++counter}`);
  writeJSON(path.join(dir, 'index.json'), { version: 2, created: AT, memory_count: 0, memories: {} });
  writeJSON(path.join(dir, 'associations.json'), { version: 1, edges: {} });
  writeJSON(path.join(dir, '_archived', 'index.json'), { version: 1, archived_count: 0, memories: {} });
  return dir;
}

function add(dir, id, type = 'reminder', at = AT) {
  const rel = type === 'reminder' ? `reminders/shop/${id}.md` : `work/${id}.md`;
  const index = readJSON(path.join(dir, 'index.json'));
  index.memories[id] = { title: id, path: rel, type, created: at, last_accessed: at, access_count: 0, strength: 0.8, decay_rate: 0.9999, tags: [], origin: 'user', ...(type === 'reminder' ? { due: DUE } : {}) };
  index.memory_count = Object.keys(index.memories).length;
  writeJSON(path.join(dir, 'index.json'), index);
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), `---\nid: ${id}\ntype: ${type}\nstrength: 0.8\ndecay_rate: 0.9999\naccess_count: 0\nlast_accessed: "${at}"\nrecall_history: []\n---\n\ntext of ${id}\n`);
}

/** Erase for good, as `brain audit --erase` does. */
function erase(dir, id) {
  const index = readJSON(path.join(dir, 'index.json'));
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  writeJSON(path.join(dir, 'index.json'), index);
  recordErasure(dir, id);
  R.dropState(dir, id);
}

/** These two find the brain through the environment, as the command line does. */
const inBrain = (dir, fn) => { process.env.BRAIN_DIR = dir; try { return fn(); } finally { delete process.env.BRAIN_DIR; } };
const archiveMemory = (dir, id) => inBrain(dir, () => forgetCli.archiveMemory(dir, id, { force: true }));

const act = (dir, id, event, extra = {}) => R.addState(dir, id, { event, now: new Date(AT), config: {}, ...extra });
const copy = (from) => { const to = path.join(home, `b${++counter}`); fs.cpSync(from, to, { recursive: true }); return to; };
const baseOf = (dir) => merge.manifestOf(merge.loadSide(dir));
const stateNames = (dir) => { try { return fs.readdirSync(path.join(dir, '_reminders')).sort(); } catch { return []; } };
const statuses = (dir) => Object.fromEntries(R.readReminders(dir, { index: { memories: memories(dir) }, config: {} }).reminders.map((r) => [r.id, r.status]).sort());
function mergeInto(local, remote, base, opts) {
  const plan = merge.planMerge({ localDir: local, remoteDir: remote, base, opts });
  if (plan.changesLocal || plan.conflicts.length) merge.applyPlan(plan);
  return plan.report;
}

/** This device and the store as they were at the last sync, with one reminder and one other memory. */
function shared({ done = false } = {}) {
  const here = newBrain();
  add(here, 'mem_r');
  add(here, 'mem_d', 'decision');
  if (done) act(here, 'mem_r', 'done');
  return { here, store: copy(here), base: baseOf(here) };
}

function dropFrom(dir, id) { // gone without a word: an older copy, not a decision
  const index = readJSON(path.join(dir, 'index.json'));
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  writeJSON(path.join(dir, 'index.json'), index);
}

describe('reminders: merging two sides', () => {
  it('missing in the store without a record: the reminder stays here, another memory is archived as before', () => {
    const { here, store, base } = shared();
    dropFrom(store, 'mem_r');
    dropFrom(store, 'mem_d');
    const report = mergeInto(here, store, base);
    assert.deepEqual(Object.keys(memories(here)), ['mem_r']);
    assert.equal(report.removed_here, 1);
    assert.equal(report.to_cloud_updated, 1, 'it goes up again');
  });

  it('forgotten elsewhere: it leaves this device too, and is kept in the archive', () => {
    const { here, store, base } = shared();
    archiveMemory(store, 'mem_r');
    mergeInto(here, store, base);
    assert.deepEqual(Object.keys(memories(here)), ['mem_d']);
    assert.ok(fs.existsSync(path.join(here, '_archived', 'reminders', 'shop', 'mem_r.md')));
  });

  it('missing here without a record: it comes back; forgotten here: it stays away', () => {
    const a = shared();
    dropFrom(a.here, 'mem_r');
    dropFrom(a.here, 'mem_d');
    mergeInto(a.here, a.store, a.base);
    assert.deepEqual(Object.keys(memories(a.here)), ['mem_r'], 'the other memory was removed here, as before');
    const b = shared();
    archiveMemory(b.here, 'mem_r');
    mergeInto(b.here, b.store, b.base);
    assert.deepEqual(Object.keys(memories(b.here)), ['mem_d']);
  });

  it('a store without the "done" does not reopen the reminder, and gets it back', () => {
    const { here, store, base } = shared({ done: true });
    fs.rmSync(path.join(store, '_reminders'), { recursive: true });
    mergeInto(here, store, base);
    assert.deepEqual(statuses(here), { mem_r: 'done' });
    assert.equal(stateNames(here).length, 1);
  });

  it('a device without the "done" takes it from the store again', () => {
    const { here, store, base } = shared({ done: true });
    fs.rmSync(path.join(here, '_reminders'), { recursive: true });
    mergeInto(here, store, base);
    assert.deepEqual(statuses(here), { mem_r: 'done' });
  });

  it('changes on both sides add up', () => {
    const { here, store, base } = shared();
    act(here, 'mem_r', 'snooze', { until: '2027-02-01T08:00:00.000Z' });
    act(store, 'mem_r', 'done');
    mergeInto(here, store, base);
    assert.deepEqual(statuses(here), { mem_r: 'done' });
    assert.equal(stateNames(here).length, 2);
  });

  it('a state file next to a file that is removed as before', () => {
    const { here, store } = shared({ done: true });
    for (const d of [here, store]) { fs.mkdirSync(path.join(d, 'notes')); fs.writeFileSync(path.join(d, 'notes', 'x.txt'), 'x'); }
    const base = baseOf(here);
    fs.rmSync(path.join(store, 'notes'), { recursive: true });
    fs.rmSync(path.join(store, '_reminders'), { recursive: true });
    mergeInto(here, store, base);
    assert.ok(!fs.existsSync(path.join(here, 'notes', 'x.txt')));
    assert.equal(stateNames(here).length, 1);
  });

  it('erased for good on either side: its state files go and are not taken back', () => {
    const a = shared({ done: true });
    erase(a.store, 'mem_r');
    mergeInto(a.here, a.store, a.base);
    assert.deepEqual([Object.keys(memories(a.here)), stateNames(a.here)], [['mem_d'], []]);
    const b = shared();
    act(b.store, 'mem_r', 'done');
    erase(b.here, 'mem_r');
    mergeInto(b.here, b.store, b.base);
    assert.deepEqual([Object.keys(memories(b.here)), stateNames(b.here)], [['mem_d'], []]);
  });

  it('a store that lost a hundred state files does not stop the sync', () => {
    const { here, store } = shared();
    for (let i = 0; i < 100; i++) act(here, 'mem_r', 'snooze', { until: DUE });
    const base = baseOf(here);
    const report = mergeInto(here, store, base);
    assert.equal(report.files_removed_here, 0);
    assert.equal(stateNames(here).length, 100);
  });

  it('with no shared history both sides are joined', () => {
    const [a, b] = [newBrain(), newBrain()];
    add(a, 'mem_a'); add(b, 'mem_b');
    act(a, 'mem_a', 'done'); act(b, 'mem_b', 'cancel');
    mergeInto(a, b, null);
    assert.deepEqual(statuses(a), { mem_a: 'done', mem_b: 'cancelled' });
  });
});

describe('reminders: through a Git remote', () => {
  it('done on one computer, only looked up on the other: done on both', () => {
    const remote = path.join(home, 'remote.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
    const [a, b] = [newBrain(), newBrain()];
    for (const dir of [a, b]) git.writeSyncConfig(dir, { type: 'git', remote, branch: 'main', encrypt: false });
    const sync = (dir) => { const r = git.pull(dir); assert.equal(r.pulled, true, r.message); git.push(dir); };
    add(a, 'mem_r');
    git.push(a);
    sync(b);
    act(a, 'mem_r', 'done');
    sync(a);
    inBrain(b, () => reinforceMemories(['mem_r'], { now: new Date(), brainDir: b }));
    add(b, 'mem_new');
    for (const dir of [b, a, b]) sync(dir);
    for (const dir of [a, b]) assert.deepEqual(statuses(dir), { mem_new: 'open', mem_r: 'done' });
  });
});

describe('reminders: three devices at random', () => {
  // One device now and then replaces the store with its own copy, as a forced
  // push or a restored backup does. The seeds are fixed, so a failure repeats.
  for (let seed = 1; seed <= 12; seed++) {
    it(`seed ${seed}: all agree, none is lost, none that was finished is open again`, () => {
      let x = seed * 7919;
      const rand = (n) => { x = (x * 1103515245 + 12345) & 0x7fffffff; return (x >> 8) % n; };
      const devices = [newBrain(), newBrain(), newBrain()];
      const base = [null, null, null];
      const store = path.join(home, `store${seed}`);
      let clock = Date.parse(AT);
      const now = () => new Date(clock += 60000);
      const upload = (i) => { fs.rmSync(store, { recursive: true, force: true }); fs.cpSync(devices[i], store, { recursive: true }); base[i] = baseOf(devices[i]); };
      const sync = (i) => {
        if (fs.existsSync(store)) mergeInto(devices[i], store, base[i], { allowDeletions: true });
        upload(i);
      };
      const ever = new Map(); // state file → its content, as written on a device
      const [made, forgotten] = [[], new Set()];
      for (let step = 0; step < 60; step++) {
        const i = rand(3);
        const dir = devices[i];
        const here = Object.keys(memories(dir));
        const pick = here.length ? here[rand(here.length)] : null;
        const op = ['add', 'add', 'done', 'cancel', 'snooze', 'reopen', 'recall', 'recall', 'forget', 'force', 'sync', 'sync', 'sync'][rand(13)];
        if (op === 'sync') sync(i);
        else if (op === 'force') { if (!rand(2)) upload(i); }
        else if (op === 'add') { const id = `mem_${seed}_${step}`; add(dir, id, 'reminder', now().toISOString()); made.push(id); }
        else if (!pick) continue;
        // A memory is strengthened at most once per hour, so a recall moves the
        // clock on by an hour: each one still rewrites the memory.
        else if (op === 'recall') inBrain(dir, () => reinforceMemories([pick], { now: new Date(clock += 3600000), brainDir: dir }));
        else if (op === 'forget') { if (!rand(3)) { archiveMemory(dir, pick); forgotten.add(pick); } }
        else {
          const files = R.readStateFiles(dir, {}).byId.get(pick) || [];
          const closing = R.closingFiles(files).map((f) => f.name);
          if (op === 'reopen' && !closing.length) continue;
          const extra = op === 'snooze' ? { until: `2027-02-0${1 + rand(8)}T08:00:00.000Z` } : op === 'reopen' ? { withdraws: closing } : {};
          const had = new Set(stateNames(dir));
          act(dir, pick, op, { now: now(), ...extra });
          for (const n of stateNames(dir)) if (!had.has(n)) ever.set(n, fs.readFileSync(path.join(dir, '_reminders', n), 'utf-8'));
        }
      }
      for (let round = 0; round < 3; round++) for (let i = 0; i < 3; i++) sync(i);

      // What every change ever made adds up to, whoever made it and whenever it was sent.
      const truth = newBrain();
      for (const id of made) if (!forgotten.has(id)) add(truth, id);
      fs.mkdirSync(path.join(truth, '_reminders'));
      for (const [n, text] of ever) fs.writeFileSync(path.join(truth, '_reminders', n), text);
      for (const d of devices) {
        assert.deepEqual(statuses(d), statuses(truth));
        assert.deepEqual(stateNames(d), [...ever.keys()].sort());
        assert.ok(merge.verifyBrain(d).ok);
      }
    });
  }
});
