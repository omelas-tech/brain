/** The record around a sleep cycle: backup before, log and audit after, undo. */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const sleepRun = require('../src/sleep-run');
const { readAudit } = require('../src/audit');
const { computeSessionStart } = require('../bin/session-start');

const BRAIN = path.join(__dirname, '..', 'bin', 'brain.js');

let tmpDir;
let brainDir;

function writeBrain(ids) {
  const memories = {};
  for (const id of ids) {
    memories[id] = { id, title: id, path: `professional/${id}.md`, type: 'learning', created: '2026-01-01T00:00:00.000Z', strength: 0.7, decay_rate: 0.99 };
    fs.mkdirSync(path.join(brainDir, 'professional'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'professional', `${id}.md`), `---\nid: ${id}\n---\nbody of ${id}\n`);
  }
  fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify({ version: 2, memory_count: ids.length, memories }));
}

function removeMemory(id) {
  const index = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
  delete index.memories[id];
  fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify(index));
  fs.rmSync(path.join(brainDir, 'professional', `${id}.md`));
}

const cli = (...args) => spawnSync(process.execPath, [BRAIN, 'sleep', ...args], {
  encoding: 'utf-8',
  env: { ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, BRAIN_DIR: brainDir },
});

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-sleep-'));
  brainDir = path.join(tmpDir, '.brain');
  fs.mkdirSync(brainDir, { recursive: true });
  writeBrain(['mem_a', 'mem_b', 'mem_c']);
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('brain sleep begin', () => {
  it('copies the brain into .local, where it never syncs, and logs the start', () => {
    fs.mkdirSync(path.join(brainDir, '.cloud'));
    fs.writeFileSync(path.join(brainDir, '.cloud', 'config.json'), '{"token":"secret"}');
    fs.mkdirSync(path.join(brainDir, '_sleep_backups', 'old'), { recursive: true });

    const out = sleepRun.begin(brainDir, { now: new Date('2026-12-21T10:00:00.000Z') });

    assert.equal(out.backup, '2026-12-21T10-00-00-000Z');
    assert.equal(out.memories, 3);
    const backup = path.join(brainDir, '.local', 'sleep-backups', out.backup);
    assert.equal(fs.readFileSync(path.join(backup, 'professional', 'mem_a.md'), 'utf-8'), fs.readFileSync(path.join(brainDir, 'professional', 'mem_a.md'), 'utf-8'));
    assert.ok(fs.existsSync(path.join(backup, 'index.json')));
    assert.ok(!fs.existsSync(path.join(backup, '.cloud')), 'credentials are not copied');
    assert.ok(!fs.existsSync(path.join(backup, '_sleep_backups')), 'older backups are not copied into the new one');

    const events = readAudit(brainDir, { events: ['sleep_begin'] });
    assert.equal(events.length, 1);
    assert.equal(events[0].backup, out.backup);
    assert.equal(events[0].memories, 3);
  });

  it('keeps the newest three backups', () => {
    for (let day = 1; day <= 5; day++) sleepRun.begin(brainDir, { now: new Date(`2026-12-0${day}T10:00:00.000Z`) });
    assert.deepEqual(sleepRun.listBackups(brainDir).map((b) => b.name), [
      '2026-12-05T10-00-00-000Z', '2026-12-04T10-00-00-000Z', '2026-12-03T10-00-00-000Z',
    ]);
  });

  it('refuses when there is no brain', () => {
    fs.rmSync(path.join(brainDir, 'index.json'));
    assert.throws(() => sleepRun.begin(brainDir), /not initialized/);
    assert.ok(!fs.existsSync(path.join(brainDir, '.local', 'sleep-backups')));
  });

  it('keeps the newest three of the copies that undo moved aside', () => {
    sleepRun.begin(brainDir, { now: new Date('2026-12-01T10:00:00.000Z') });
    for (let day = 2; day <= 6; day++) sleepRun.undo(brainDir, { apply: true, now: new Date(`2026-12-0${day}T10:00:00.000Z`) });
    const dir = path.join(brainDir, '.local', 'sleep-backups');
    const copies = () => fs.readdirSync(dir).filter((n) => n.endsWith('-before-undo')).sort();
    assert.equal(copies().length, 5);
    const r = sleepRun.begin(brainDir, { now: new Date('2026-12-07T10:00:00.000Z') });
    assert.deepEqual(copies(), ['2026-12-04T10-00-00-000Z-before-undo', '2026-12-05T10-00-00-000Z-before-undo', '2026-12-06T10-00-00-000Z-before-undo']);
    assert.deepEqual(r.pruned_backups.sort(), ['2026-12-02T10-00-00-000Z-before-undo', '2026-12-03T10-00-00-000Z-before-undo']);
    assert.equal(sleepRun.listBackups(brainDir).length, 2);
  });

  it('refuses a brain whose index cannot be read, and keeps the backups it has', () => {
    for (let day = 1; day <= 3; day++) sleepRun.begin(brainDir, { now: new Date(`2026-12-0${day}T10:00:00.000Z`) });
    const before = sleepRun.listBackups(brainDir).map((b) => b.name);
    for (const damaged of ['{"version": "2.0", "memor', '']) {
      fs.writeFileSync(path.join(brainDir, 'index.json'), damaged);
      assert.throws(() => sleepRun.begin(brainDir, { now: new Date('2026-12-09T10:00:00.000Z') }), /cannot be read/);
    }
    assert.deepEqual(sleepRun.listBackups(brainDir).map((b) => b.name), before);
    assert.equal(JSON.parse(fs.readFileSync(path.join(brainDir, '.local', 'sleep-run.json'), 'utf-8')).backup, before[0]);
  });
});

describe('brain sleep end', () => {
  it('writes sleep-log.json that session start reads, keeps a history, and logs the end', () => {
    sleepRun.begin(brainDir, { now: new Date('2026-12-01T10:00:00.000Z') });
    removeMemory('mem_c');
    const first = sleepRun.end(brainDir, { phases: ['0-integrity', '7-prune'], now: new Date('2026-12-01T10:05:00.000Z') });
    assert.equal(first.had_begin, true);
    assert.equal(first.memories_before, 3);
    assert.equal(first.memories_after, 2);

    sleepRun.begin(brainDir, { now: new Date('2026-12-08T10:00:00.000Z') });
    sleepRun.end(brainDir, { phases: ['1-replay'], now: new Date('2026-12-08T10:03:00.000Z') });

    const log = JSON.parse(fs.readFileSync(path.join(brainDir, 'sleep-log.json'), 'utf-8'));
    assert.equal(log.last_sleep, '2026-12-08T10:03:00.000Z');
    assert.deepEqual(log.phases_run, ['1-replay']);
    assert.equal(log.runs.length, 2);
    assert.equal(log.runs[0].backup, '2026-12-01T10-00-00-000Z');
    assert.ok(!fs.existsSync(path.join(brainDir, '.local', 'sleep-run.json')));

    const ends = readAudit(brainDir, { events: ['sleep_end'] });
    assert.equal(ends.length, 2);
    assert.deepEqual(ends[0].phases, ['0-integrity', '7-prune']);
    assert.equal(ends[0].memories_after, 2);
  });

  it('still records a cycle that never ran begin, and says so', () => {
    const out = sleepRun.end(brainDir, { phases: ['1-replay'] });
    assert.equal(out.had_begin, false);
    assert.equal(out.backup, null);
    assert.ok(JSON.parse(fs.readFileSync(path.join(brainDir, 'sleep-log.json'), 'utf-8')).last_sleep);
  });

  it('quiets the sleep-due reminder', () => {
    const index = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
    for (let i = 0; i < 45; i++) index.memories[`mem_n${i}`] = { ...index.memories.mem_a, id: `mem_n${i}`, created: new Date(Date.now() - 3600e3).toISOString() };
    fs.writeFileSync(path.join(brainDir, 'index.json'), JSON.stringify(index));
    assert.equal(computeSessionStart(tmpDir, {}).sleep_due.due, true);
    sleepRun.end(brainDir, { phases: [] });
    assert.equal(computeSessionStart(tmpDir, {}).sleep_due, undefined);
  });
});

describe('brain sleep undo', () => {
  it('shows what it would restore and changes nothing without --yes', () => {
    sleepRun.begin(brainDir, { now: new Date('2026-12-01T10:00:00.000Z') });
    removeMemory('mem_c');
    const before = fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8');

    const r = cli('undo');
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.dry_run, true);
    assert.equal(out.memories_now, 2);
    assert.equal(out.memories_in_backup, 3);
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'), before);
  });

  it('puts the backup back, moves the current state aside, and keeps the audit trail', () => {
    sleepRun.begin(brainDir, { now: new Date('2026-12-01T10:00:00.000Z') });
    removeMemory('mem_c');
    fs.writeFileSync(path.join(brainDir, 'professional', 'mem_new.md'), 'written during sleep\n');
    sleepRun.end(brainDir, { phases: ['7-prune'], now: new Date('2026-12-01T10:05:00.000Z') });

    const r = cli('undo', '--yes');
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.restored, true);

    assert.ok(fs.existsSync(path.join(brainDir, 'professional', 'mem_c.md')), 'the archived memory is back');
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8')).memories).length, 3);
    assert.ok(!fs.existsSync(path.join(brainDir, 'professional', 'mem_new.md')));
    assert.equal(fs.readFileSync(path.join(out.moved_aside, 'professional', 'mem_new.md'), 'utf-8'), 'written during sleep\n');
    assert.ok(!fs.existsSync(path.join(brainDir, 'sleep-log.json')), 'the brain is as it was before the cycle');

    const events = readAudit(brainDir).map((e) => e.event);
    assert.deepEqual(events, ['sleep_begin', 'sleep_end', 'sleep_undo']);
  });

  it('a memory erased for good is taken out of every sleep backup, and undo brings back the rest only', () => {
    fs.writeFileSync(path.join(brainDir, 'professional', 'mem_c.md'), '---\nid: mem_c\n---\nSYNTHETIC-SECRET-VALUE\n');
    require('../src/audit').appendAudit(brainDir, { event: 'memorize', id: 'mem_c', title: 'SYNTHETIC-SECRET-TITLE', path: 'professional/mem_c.md' });
    fs.writeFileSync(path.join(brainDir, 'search-index.json'), JSON.stringify({ docs: { mem_c: ['SYNTHETIC-SECRET-VALUE'] } }));
    sleepRun.begin(brainDir, { now: new Date('2026-12-01T10:00:00.000Z') });
    sleepRun.begin(brainDir, { now: new Date('2026-12-02T10:00:00.000Z') });
    removeMemory('mem_c');
    removeMemory('mem_b'); // what the sleep cycle did
    fs.rmSync(path.join(brainDir, 'search-index.json'));
    const erase = spawnSync(process.execPath, [BRAIN, 'audit', '--erase', 'mem_c'], {
      encoding: 'utf-8', env: { ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, BRAIN_DIR: brainDir },
    });
    assert.equal(erase.status, 0, erase.stderr);
    assert.equal(JSON.parse(erase.stdout).sleep_backups_cleaned, 2);

    const grep = spawnSync('grep', ['-rl', 'SYNTHETIC-SECRET', brainDir], { encoding: 'utf-8' });
    assert.equal(grep.stdout, '', 'no copy of the erased text is left on disk');

    const r = cli('undo', '--yes');
    assert.equal(r.status, 0, r.stderr);
    const index = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
    assert.deepEqual(Object.keys(index.memories).sort(), ['mem_a', 'mem_b']);
    assert.equal(index.memory_count, 2);
    assert.ok(!fs.existsSync(path.join(brainDir, 'professional', 'mem_c.md')), 'the erased memory stays erased');
    assert.ok(fs.existsSync(path.join(brainDir, 'professional', 'mem_b.md')), 'what sleep removed is back');
  });

  it('undo leaves out a memory whose erasure arrived without cleaning the backups', () => {
    // An erasure made on another device arrives by sync as an audit event.
    fs.writeFileSync(path.join(brainDir, 'professional', 'mem_c.md'), '---\nid: mem_c\n---\nSYNTHETIC-SECRET-VALUE\n');
    sleepRun.begin(brainDir, { now: new Date('2026-12-01T10:00:00.000Z') });
    removeMemory('mem_c');
    removeMemory('mem_b');
    require('../src/audit').appendAudit(brainDir, { event: 'erase', id: 'mem_c' });

    const out = sleepRun.undo(brainDir, { apply: true, now: new Date('2026-12-01T11:00:00.000Z') });
    assert.equal(out.restored, true);
    assert.deepEqual(out.erased_left_out, ['mem_c']);
    const index = JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'));
    assert.deepEqual(Object.keys(index.memories).sort(), ['mem_a', 'mem_b']);
    assert.ok(!fs.existsSync(path.join(brainDir, 'professional', 'mem_c.md')), 'the erased memory stays erased');
    assert.ok(fs.existsSync(path.join(brainDir, 'professional', 'mem_b.md')), 'what sleep removed is back');
    const grep = spawnSync('grep', ['-rl', 'SYNTHETIC-SECRET', brainDir], { encoding: 'utf-8' });
    assert.equal(grep.stdout, '', 'and the backup no longer holds it either');
  });

  it('fails without changing anything when there is no backup', () => {
    const before = fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8');
    const r = cli('undo', '--yes');
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stderr).error, /No sleep backup/);
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf-8'), before);
  });
});

describe('brain sleep (CLI)', () => {
  it('begin, end and status round-trip through the brain command', () => {
    const begun = JSON.parse(cli('begin', '--scope', 'professional').stdout);
    assert.match(begun.backup, /^\d{4}-\d{2}-\d{2}T/);
    const ended = JSON.parse(cli('end', '--phases', '0-integrity, 1-replay').stdout);
    assert.deepEqual(ended.phases_run, ['0-integrity', '1-replay']);
    assert.equal(ended.scope, 'professional');
    const status = JSON.parse(cli('status').stdout);
    assert.equal(status.runs.length, 1);
    assert.deepEqual(status.backups, [begun.backup]);
    assert.equal(status.in_progress, null);
  });

  it('rejects an unknown subcommand', () => {
    const r = cli('nap');
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stderr).error, /Usage: brain sleep/);
  });
});
