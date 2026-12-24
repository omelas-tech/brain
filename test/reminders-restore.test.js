/**
 * Putting an older copy of the brain back: a reminder made since is still there,
 * one finished since stays finished, one forgotten or erased since stays away.
 * Everything else goes back, as an undo or a restore promises.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-remind-restore-'));
process.env.HOME = home;
process.env.USERPROFILE = home;

const { spawnSync } = require('child_process');
const { startReferenceStore } = require('../store/conformance/helpers');
const cloud = require('../src/cloud-sync');
const git = require('../src/git-sync');
const sleepRun = require('../src/sleep-run');
const { exportBrain, importBrain } = require('../src/export-import');
const { storeMemories } = require('../bin/memorize');
const { archiveMemory } = require('../bin/forget');
const R = require('../src/reminders');

let store;
let counter = 0;
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }));

const read = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf-8'));
const memories = (dir) => read(dir, 'index.json').memories;
const cli = (dir, ...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'brain.js'), ...args], { encoding: 'utf-8', env: { ...process.env, BRAIN_DIR: dir } });
const statuses = (dir) => Object.fromEntries(R.readReminders(dir, { index: read(dir, 'index.json'), config: {} }).reminders.map((r) => [r.title, r.status]));

function newBrain() {
  const dir = path.join(home, `b${++counter}`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
  process.env.BRAIN_DIR = dir;
  return dir;
}
const remind = (title) => storeMemories({ memories: [{ type: 'reminder', title, content: `note of ${title}`, origin: 'user', encoding_context: { project: 'Shop' } }] }).stored[0].id;
const decide = (title) => storeMemories({ memories: [{ type: 'decision', title, content: `text of ${title}`, path: `work/${title}.md` }] }).stored[0].id;

// Each way back: `save` makes the older copy, `back` puts it in place.
const WAYS = {
  'brain sleep undo': {
    save: (dir) => { sleepRun.begin(dir); },
    back: (dir) => { sleepRun.undo(dir, { apply: true }); },
  },
  'brain restore (Git)': {
    save: (dir) => { git.writeSyncConfig(dir, { encrypt: false }); git.push(dir); return git.listRestorePoints(dir)[0]; },
    back: (dir, point) => { git.restoreTo(dir, point.hash || point.commit || point.ref); },
  },
  'brain restore --from cloud': {
    store: true,
    save: async (dir) => {
      await cloud.loginWithToken(dir, store.url, store.token);
      await cloud.useBrain(dir, `restore${counter}`, { create: true });
      await cloud.push(dir);
    },
    // The store keeps what this replaces as a version. A push after the erasure removes those.
    beforeErase: async (dir) => { await cloud.push(dir, { force: true }); },
    back: async (dir) => { await cloud.restoreVersion(dir, (await cloud.listVersions(dir))[0].version); },
  },
  'brain cloud pull --overwrite': {
    store: true,
    save: async (dir) => {
      await cloud.loginWithToken(dir, store.url, store.token);
      await cloud.useBrain(dir, `pull${counter}`, { create: true });
      await cloud.push(dir);
    },
    back: async (dir) => { await cloud.pull(dir, { overwrite: true }); },
  },
  'importing an older export': {
    save: (dir) => { const file = path.join(home, `${path.basename(dir)}.brain-export`); exportBrain(dir, file, null); return file; },
    back: (dir, file) => { importBrain(file, dir, null); },
  },
};

for (const [name, way] of Object.entries(WAYS)) {
  describe(`reminders through ${name}`, () => {
    if (way.store) { // inside `describe`: Node 18 does not run these at the top of a file
      before(async () => { store = await startReferenceStore({ maxBrains: 0 }); });
      after(() => store.close());
    }
    it('keeps what was made, finished, forgotten and erased since', async () => {
      const dir = newBrain();
      const ids = Object.fromEntries(['finish', 'forget', 'erase', 'leave'].map((t) => [t, remind(t)]));
      const old = decide('old');
      R.addState(dir, ids.erase, { event: 'done' });
      const saved = await way.save(dir);

      const made = remind('made since');
      remind('another');
      const madeDone = remind('made and done since');
      const recent = decide('recent');
      R.addState(dir, ids.finish, { event: 'done' });
      R.addState(dir, madeDone, { event: 'done' });
      archiveMemory(dir, ids.forget, { force: true });
      if (way.beforeErase) await way.beforeErase(dir);
      const index = read(dir, 'index.json');
      fs.rmSync(path.join(dir, index.memories[ids.erase].path)); // as /brain:forget --deep does
      delete index.memories[ids.erase];
      fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
      assert.equal(cli(dir, 'audit', '--erase', ids.erase).status, 0);
      await way.back(dir, saved);

      assert.deepEqual(statuses(dir), { finish: 'done', leave: 'open', another: 'open', 'made since': 'open', 'made and done since': 'done' });
      const now = memories(dir);
      assert.ok(now[old] && !now[recent], 'another memory made since is gone, as before');
      assert.equal(read(dir, 'index.json').memory_count, Object.keys(now).length);
      for (const [id, e] of Object.entries(now)) assert.match(fs.readFileSync(path.join(dir, e.path), 'utf-8'), new RegExp(`id: "?${id}`));

      // Forgotten: out of the index, still in the archive. Erased: nowhere.
      const kept = read(dir, '_archived/index.json').memories[ids.forget];
      assert.match(fs.readFileSync(path.join(dir, kept.archived_path), 'utf-8'), /note of forget/);
      const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => !/^\.|_sleep_backups/.test(f) && fs.statSync(path.join(dir, f)).isFile());
      assert.deepEqual(files.filter((f) => f.startsWith('reminders') && /forget|erase/.test(f)), []);
      assert.deepEqual(files.filter((f) => /note of erase/.test(fs.readFileSync(path.join(dir, f), 'utf-8'))), []);
      assert.deepEqual(files.filter((f) => f.startsWith('_reminders') && f.includes(ids.erase)), []);

      const found = JSON.parse(cli(dir, 'recall', 'made since', '--project', 'Shop').stdout).map((r) => r.id);
      assert.ok(found.includes(made), 'recall finds it');
    });
  });
}

describe('reminders: details of putting an older copy back', () => {
  it('two different reminders under one file name both survive', () => {
    const dir = newBrain();
    const a = remind('call');
    const older = fs.readFileSync(path.join(dir, 'index.json'));
    const olderFile = fs.readFileSync(path.join(dir, memories(dir)[a].path));
    const rel = memories(dir)[a].path;
    archiveMemory(dir, a, { force: true });
    fs.rmSync(path.join(dir, '_archived'), { recursive: true }); // no record that it was forgotten
    const b = storeMemories({ memories: [{ type: 'reminder', title: 'Call', content: 'someone else', origin: 'user', encoding_context: { project: 'Shop' } }] }).stored[0].id;
    assert.equal(memories(dir)[b].path, rel);
    const held = R.holdReminders(dir);
    fs.writeFileSync(path.join(dir, 'index.json'), older);
    fs.writeFileSync(path.join(dir, rel), olderFile);
    R.keepReminders(held, dir);
    assert.match(fs.readFileSync(path.join(dir, memories(dir)[a].path), 'utf-8'), /note of call/);
    assert.match(fs.readFileSync(path.join(dir, memories(dir)[b].path), 'utf-8'), /someone else/);
  });

  it('a brain without reminders is left byte for byte as the older copy has it', () => {
    const dir = newBrain();
    decide('one');
    const held = R.holdReminders(dir);
    const text = '{"version":2,"memories":{},"memory_count":0}';
    fs.writeFileSync(path.join(dir, 'index.json'), text);
    R.keepReminders(held, dir);
    assert.equal(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8'), text);
    assert.ok(!fs.existsSync(path.join(dir, '_reminders')));
  });

  it('a damaged brain can still be restored', () => {
    const dir = newBrain();
    remind('one');
    sleepRun.begin(dir);
    fs.writeFileSync(path.join(dir, 'index.json'), '{ broken');
    fs.writeFileSync(path.join(dir, '_reminders'), 'not a folder');
    sleepRun.undo(dir, { apply: true });
    assert.deepEqual(statuses(dir), { one: 'open' });
  });

  it('an entry whose path leaves the brain is not written', () => {
    const dir = newBrain();
    const id = remind('one');
    const held = R.holdReminders(dir);
    held.active.get(id).entry = { ...held.active.get(id).entry, path: '../outside.md' };
    fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memories":{},"memory_count":0}');
    R.keepReminders(held, dir);
    assert.deepEqual(memories(dir), {});
    assert.ok(!fs.existsSync(path.join(dir, '..', 'outside.md')));
  });

  it('an entry whose path is no text costs only itself', () => {
    const dir = newBrain();
    const [bad, good] = [remind('one'), remind('two')];
    const index = read(dir, 'index.json');
    index.memories[bad].path = [index.memories[bad].path]; // as text it reads like the right one
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    const held = R.holdReminders(dir);
    fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memories":{},"memory_count":0}');
    R.keepReminders(held, dir);
    assert.deepEqual(Object.keys(memories(dir)), [good]);
  });
});
