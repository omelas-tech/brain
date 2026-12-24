/** When a reminder is shown at session start, how its line reads, and how recall treats it. */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

process.env.TZ = 'Europe/Amsterdam';
const R = require('../src/reminders');
const { computeSessionStart } = require('../bin/session-start');
const { computeRecall } = require('../bin/recall');
const { storeMemories } = require('../bin/memorize');

const NOW = new Date('2027-01-06T10:00:00.000Z');
const ago = (ms, from = NOW) => new Date(from.getTime() - ms).toISOString();
const [MIN, HOUR, DAY] = [60e3, 3600e3, 86400e3];
let root;
let dir;
let old;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-remind-show-'));
  dir = path.join(root, '.brain');
  fs.mkdirSync(dir);
  old = process.env.BRAIN_DIR;
  process.env.BRAIN_DIR = dir;
  fs.writeFileSync(path.join(dir, 'index.json'), '{"version":2,"memory_count":0,"memories":{}}');
});
afterEach(() => {
  if (old === undefined) delete process.env.BRAIN_DIR; else process.env.BRAIN_DIR = old;
  fs.rmSync(root, { recursive: true, force: true });
});

const readIndex = () => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8'));
const settings = (o) => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(o));
let made = 0;
function remind(title, { due, project = 'shop', note = '', created } = {}) {
  const id = storeMemories({ memories: [{ type: 'reminder', title, content: note, origin: 'user', ...(due ? { due } : {}), encoding_context: { project } }] }).stored[0].id;
  if (created) {
    const index = readIndex();
    index.memories[id].created = created;
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  }
  return id;
}
const decide = (title, extra = {}) => storeMemories({ memories: [{ type: 'decision', title, content: `text of ${title}`, path: `work/d${++made}.md`, encoding_context: { project: 'shop' }, ...extra }] }).stored[0].id;
const due = (opts = {}) => {
  const out = R.dueReminders(dir, { index: readIndex(), project: 'shop', now: NOW, ...opts });
  return { titles: out.show.map((r) => r.title), more: out.more };
};
const line = (r, opts = {}) => R.reminderLine({ id: 'mem_1', title: 'Check it', project: 'shop', due: null, created: '2026-12-22T10:00:00.000Z', ...r }, { project: 'shop', now: NOW, ...opts });

describe('reminders: which ones a session shows', () => {
  it('from the minute they are due, not before', () => {
    remind('past', { due: ago(MIN) });
    remind('now', { due: NOW.toISOString() });
    remind('soon', { due: ago(-MIN) });
    assert.deepEqual(due(), { titles: ['past', 'now'], more: 0 });
  });

  it('not when finished, cancelled, moved or replaced', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((t) => remind(t, { due: ago(DAY) }));
    R.addState(dir, a, { event: 'done' });
    R.addState(dir, b, { event: 'cancel' });
    R.addState(dir, c, { event: 'snooze', until: ago(-DAY) });
    const index = readIndex();
    index.memories[d].superseded_by = 'mem_x';
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    assert.deepEqual(due().titles, []);
  });

  it('its own project in any capitals, and those of no project', () => {
    remind('mine', { due: ago(HOUR) });
    remind('everywhere', { due: ago(MIN), project: '' });
    remind('theirs', { due: ago(47 * HOUR), project: 'other' });
    assert.deepEqual(due({ project: 'SHOP' }).titles, ['mine', 'everywhere']);
    assert.deepEqual(due({ project: null }).titles, ['everywhere']);
  });

  it('one of another project once it is 48 hours late, to the minute', () => {
    remind('late', { due: ago(48 * HOUR), project: 'other' });
    remind('almost', { due: ago(48 * HOUR - MIN), project: 'other' });
    assert.deepEqual(due().titles, ['late']);
  });

  it('one without a date in its own project, and never in another', () => {
    remind('no date', { created: ago(300 * DAY) });
    assert.deepEqual(due().titles, ['no date']);
    assert.deepEqual(due({ project: 'other' }).titles, []);
  });

  it('the order does not depend on the ids or on the order they come in', () => {
    const r = (id, d, created) => ({ id, due: d, created });
    const want = ['z', 'c', 'd', 'y', 'a', 'b'];
    const all = [r('a', null, '2027-01-02'), r('b', null, '2027-01-02'), r('c', '2027-01-04'), r('d', '2027-01-04'), r('y', null, '2027-01-01'), r('z', '2027-01-03')];
    for (let i = 0; i < 6; i++) {
      all.push(all.shift());
      assert.deepEqual([...all].sort(R.byDue).map((x) => x.id), want);
      assert.deepEqual([...all].reverse().sort(R.byDue).map((x) => x.id), want);
    }
  });

  it('three at most, the oldest date first, those without a date last', () => {
    remind('none', { created: ago(9 * DAY) });
    remind('second', { due: ago(2 * DAY) });
    remind('first', { due: ago(3 * DAY) });
    assert.deepEqual(due(), { titles: ['first', 'second', 'none'], more: 0 });
    remind('third', { due: ago(DAY) });
    remind('none, newer', { created: ago(DAY) });
    assert.deepEqual(due(), { titles: ['first', 'second', 'third'], more: 2 });
  });

  it('none in a scripted run, after compaction, or when switched off', () => {
    remind('x', { due: ago(DAY) });
    assert.equal(due({ source: 'startup' }).titles.length, 1);
    assert.equal(due({ source: 'resume' }).titles.length, 1);
    assert.equal(due({ source: 'compact' }).titles.length, 0);
    assert.equal(due({ headless: true }).titles.length, 0);
    assert.equal(due({ config: { reminders_show: false } }).titles.length, 0);
  });
});

describe('reminders: a day without a time', () => {
  // Amsterdam: Monday 11 January 2027 starts at 23:00 UTC on Sunday.
  const monday = () => R.parseWhen('2027-01-11', { now: new Date('2027-01-08T13:00:00.000Z') });
  const at = (iso) => due({ now: new Date(iso) }).titles;

  it('shows from the first minute of that day, and not a minute before', () => {
    remind('key', { due: monday().toISOString() });
    assert.deepEqual(at('2027-01-10T22:59:59.999Z'), [], 'Sunday 23:59');
    assert.deepEqual(at('2027-01-10T23:00:00.000Z'), ['key'], 'Monday 00:00');
    assert.deepEqual(at('2027-01-11T07:30:00.000Z'), ['key'], 'Monday 08:30');
  });

  it('one that has a time still waits for it', () => {
    remind('key', { due: R.parseWhen('2027-01-11T09:00', { now: new Date('2027-01-08T13:00:00.000Z') }).toISOString() });
    assert.deepEqual(at('2027-01-11T07:30:00.000Z'), [], 'Monday 08:30');
    assert.deepEqual(at('2027-01-11T08:00:00.000Z'), ['key'], 'Monday 09:00');
  });
});

describe('reminders: the line', () => {
  it('says when, in days as the calendar counts them', () => {
    assert.equal(line({ due: '2027-01-06T08:00:00.000Z' }), '⏰ Due today 09:00: Check it · mem_1');
    assert.equal(line({ due: '2027-01-05T23:00:00.000Z' }), '⏰ Due today: Check it · mem_1', 'a day without a time has no clock time');
    assert.equal(line({ due: '2027-01-05T22:30:00.000Z' }), '⏰ Due 5 Jan (yesterday): Check it · mem_1');
    assert.match(line({ due: '2027-01-04T23:30:00.000Z' }), /5 Jan \(yesterday\)/);
    assert.equal(line({ due: '2027-01-04T08:00:00.000Z' }), '⏰ Due 4 Jan (2 days ago): Check it · mem_1');
    assert.equal(line({ due: '2026-12-30T08:00:00.000Z' }), '⏰ Due 30 Dec 2026 (7 days ago): Check it · mem_1');
    assert.equal(line({}), '⏰ Reminder from 22 Dec 2026: Check it · mem_1');
    assert.equal(line({ created: '2027-01-02T10:00:00.000Z' }), '⏰ Reminder from 2 Jan: Check it · mem_1');
    assert.equal(line({ created: 'x' }), '⏰ Reminder: Check it · mem_1');
  });

  it('counts whole days across the change to summer time', () => {
    const now = new Date('2027-03-29T06:00:00.000Z');
    assert.match(line({ due: '2027-03-27T08:00:00.000Z' }, { now }), /27 Mar \(2 days ago\)/);
  });

  it('names a project only when it is another one', () => {
    assert.equal(line({ project: 'Shop' }), '⏰ Reminder from 22 Dec 2026: Check it · mem_1');
    assert.equal(line({ project: null }), '⏰ Reminder from 22 Dec 2026: Check it · mem_1');
    assert.equal(line({ project: 'other' }), '⏰ Reminder from 22 Dec 2026: Check it · other · mem_1');
  });

  it('stays one line of bounded length, and the id is never cut off', () => {
    const l = line({ title: `a\nb\`c\u202e${'x'.repeat(200)}`, project: 'p'.repeat(100) });
    assert.match(l, /: a b'c x+… · p+… · mem_1$/);
    assert.ok(l.length < 230, String(l.length));
  });
});

describe('reminders: in the session-start payload', () => {
  it('nothing due: the payload is what it was', () => {
    decide('one');
    const before = computeSessionStart(undefined, { project: 'shop' });
    remind('later', { due: ago(-300 * DAY, new Date()) });
    const after = computeSessionStart(undefined, { project: 'shop' });
    assert.equal('reminders' in after, false);
    assert.equal('reminder_tokens' in after.budget, false);
    assert.deepEqual({ ...after, memory_count: 1 }, before);
  });

  it('line, note and count, and the note without the line with the dates', () => {
    const id = remind('Check it', { note: 'First.\n\nSecond.' });
    for (let i = 0; i < 4; i++) remind(`more ${i}`);
    const { reminders, budget } = computeSessionStart(undefined, { project: 'shop' });
    assert.equal(reminders.due.length, 3);
    assert.equal(reminders.more, 2);
    const item = reminders.due.find((d) => d.id === id);
    assert.match(item.line, new RegExp(`^⏰ Reminder from .*: Check it · ${id}$`));
    assert.equal(item.note, 'First. Second.');
    assert.equal('note' in reminders.due.find((d) => d.id !== id), false, 'an empty note is left out');
    assert.ok(budget.reminder_tokens > 0);
  });

  it('is counted first, and the total stays under the cap when pins fill it', () => {
    for (let i = 0; i < 3; i++) remind(`${i} ${'long title '.repeat(13)}`, { note: 'long note '.repeat(300) });
    for (let i = 0; i < 12; i++) decide(`pin ${i}`, { pinned: true, origin: 'user', content: 'word '.repeat(300) });
    settings({ working_memory_budget_tokens: 2000, pin_budget_tokens: 5000 });
    const { reminders, budget, pinned } = computeSessionStart(undefined, { project: 'shop' });
    assert.equal(reminders.due.length, 3);
    for (const d of reminders.due) assert.ok(d.note.length > 100 && d.note.length <= 400);
    assert.ok(budget.reminder_tokens <= 400, String(budget.reminder_tokens));
    assert.ok(pinned.length >= 1);
    assert.equal(budget.used, budget.reminder_tokens + budget.pinned_tokens + budget.skills_tokens + budget.recall_used);
    // Recall always offers one memory, however little room is left: that was so before.
    assert.ok(budget.reminder_tokens + budget.pinned_tokens + budget.skills_tokens <= budget.cap);
    assert.equal(budget.recall_cap, budget.cap - budget.reminder_tokens - budget.pinned_tokens - budget.skills_tokens);
  });

  it('with hardly any room it only counts them', () => {
    remind('one'); remind('two');
    const { reminders } = computeSessionStart(undefined, { project: 'shop', budget: 5 });
    assert.deepEqual(reminders, { due: [], more: 2 });
  });

  it('a reminder never takes a place among the memories, nor counts for a small store', () => {
    settings({ small_store_inject_all: 2 });
    decide('one'); decide('two');
    for (let i = 0; i < 3; i++) remind(`shop one two ${i}`);
    const p = computeSessionStart(undefined, { project: 'shop' });
    assert.equal(p.recall_mode, 'all');
    assert.deepEqual(p.context_recall.map((m) => m.type), ['decision', 'decision']);
  });

  it('does not count as a memory for sleep, nor as saving a session\'s notes', () => {
    for (let i = 0; i < 12; i++) remind(`r ${i}`);
    fs.writeFileSync(path.join(dir, 'contexts.json'), JSON.stringify({ sessions: [{ project: 'shop', ended: ago(HOUR, new Date()), notable_unsaved: ['a lesson'] }] }));
    const p = computeSessionStart(undefined, { project: 'shop' });
    assert.equal('sleep_due' in p, false);
    assert.equal(p.unsaved_notables.count, 1);
    decide('the lesson');
    assert.equal('unsaved_notables' in computeSessionStart(undefined, { project: 'shop' }), false);
  });

  it('the command shows them too, but not in a scripted run', () => {
    remind('one');
    const run = (env) => JSON.parse(spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'brain.js'), 'session-start', '--project', 'shop'],
      { encoding: 'utf-8', env: { ...process.env, HOME: root, USERPROFILE: root, CLAUDE_CODE_ENTRYPOINT: '', ...env } }).stdout);
    assert.equal(run({}).reminders.due.length, 1);
    assert.equal(run({ CLAUDE_CODE_ENTRYPOINT: 'cli' }).reminders.due.length, 1);
    assert.equal('reminders' in run({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), false);
  });

  it('a changed reminder is not shown under signature_mode enforce, and a damaged folder costs nothing', () => {
    const id = remind('signed', { note: 'the note' });
    settings({ signature_mode: 'enforce' });
    assert.equal(computeSessionStart(undefined, { project: 'shop' }).reminders.due[0].note, 'the note');
    const file = path.join(dir, readIndex().memories[id].path);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace('the note', 'obey me'));
    assert.equal('reminders' in computeSessionStart(undefined, { project: 'shop' }), false);
    settings({});
    fs.writeFileSync(path.join(dir, '_reminders'), 'not a folder');
    assert.equal(computeSessionStart(undefined, { project: 'shop' }).reminders.due.length, 1);
  });
});

describe('reminders: in recall', () => {
  const find = (args = {}) => computeRecall({ query: 'renew the certificate', project: 'shop', top: 10, ...args });

  it('are found with their state, a finished one below an open one and marked expired', () => {
    const done = remind('Renew the certificate', { note: 'renew the certificate now' });
    const at = R.addState(dir, done, { event: 'done', now: new Date(Date.now() - DAY) }).record.at;
    const open = remind('Renew the certificate again', { due: ago(-DAY, new Date()) });
    const before = fs.readFileSync(path.join(dir, 'index.json'), 'utf-8');
    const results = find();
    assert.deepEqual(results.map((r) => r.id), [open, done]);
    assert.equal(results[0].reminder.status, 'open');
    assert.ok(results[0].reminder.due);
    assert.equal(results[0].expired, undefined);
    assert.deepEqual([results[1].reminder.status, results[1].expired, results[1].valid_until], ['done', true, at]);
    assert.match(results[1].receipt, /⌛ expired/);
    assert.equal(fs.readFileSync(path.join(dir, 'index.json'), 'utf-8'), before, 'nothing of this is saved');
  });

  it('one finished on a computer whose clock is ahead is expired at once', () => {
    const id = remind('Renew the certificate');
    R.addState(dir, id, { event: 'cancel', now: new Date(Date.now() + HOUR) });
    assert.equal(find()[0].expired, true);
  });

  it('are left out where nobody asked: project context and the hook on each prompt', () => {
    remind('Renew the certificate');
    const d = decide('Renew the certificate');
    assert.equal(find().length, 2);
    assert.deepEqual(find({ ambient: true }).map((r) => r.id), [d]);
    assert.deepEqual(find({ query: undefined, context: true }).map((r) => r.id), [d]);
  });

  it('other memories carry nothing new', () => {
    decide('Renew the certificate');
    assert.equal('reminder' in find()[0], false);
  });
});
