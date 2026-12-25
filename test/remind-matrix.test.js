/**
 * `brain remind`, all of it: every command in every state, every option on every
 * command, dates in many time zones, and the folders it runs in.
 */

process.env.TZ = 'Europe/Amsterdam';
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { throwaway, CLI } = require('./helpers/remind-brain');
const { parseArgs } = require('../bin/remind');
const R = require('../src/reminders');

const YEAR = new Date().getFullYear() + 1;
let b;

describe('matrix: every command in every state', () => {
  before(() => { b = throwaway(); });
  after(() => b.remove());

  const SNOOZED = `${YEAR}-06-06T22:00:00.000Z`;
  const reach = {
    open: async () => b.set('open'),
    dated: async () => b.set('dated', '--in', '3d'),
    snoozed: async () => { const id = await b.set('snoozed'); await b.run('snooze', id, '--at', `${YEAR}-06-07`); return id; },
    done: async () => { const id = await b.set('done'); await b.run('done', id); return id; },
    cancelled: async () => { const id = await b.set('cancelled'); await b.run('cancel', id); return id; },
    reopened: async () => { const id = await b.set('reopened'); await b.run('done', id); await b.run('reopen', id); return id; },
    replaced: async () => { const id = await b.set('replaced'); b.edit((m) => { m[id].superseded_by = 'mem_other'; }); return id; },
  };
  // [status afterwards, whether anything was written], or the refusal
  const expected = {
    done: { open: ['done', true], dated: ['done', true], snoozed: ['done', true], done: ['done', false], cancelled: ['done', true], reopened: ['done', true], replaced: /replaced/ },
    cancel: { open: ['cancelled', true], dated: ['cancelled', true], snoozed: ['cancelled', true], done: ['done', false], cancelled: ['cancelled', false], reopened: ['cancelled', true], replaced: /replaced/ },
    reopen: { open: ['open', false], dated: ['open', false], snoozed: ['open', false], done: ['open', true], cancelled: ['open', true], reopened: ['open', false], replaced: ['open', true] },
    snooze: { open: ['open', true], dated: ['open', true], snoozed: ['open', false], done: /is done.*Reopen it first/, cancelled: /is cancelled.*Reopen it first/, reopened: ['open', true], replaced: /replaced/ },
  };
  for (const [command, row] of Object.entries(expected)) {
    for (const [state, want] of Object.entries(row)) {
      it(`${command} on one that is ${state}`, async () => {
        const id = await reach[state]();
        const args = [command, id, ...(command === 'snooze' ? ['--at', `${YEAR}-06-07`] : [])];
        const files = b.stateFiles().length;
        if (want instanceof RegExp) return b.refuses(want, ...args);
        const out = await b.run(...args);
        const r = command === 'done' ? out.reminders[0] : out;
        assert.deepEqual([r.id, r.status, r.changed], [id, ...want]);
        assert.equal(b.stateFiles().length - files, want[1] ? 1 : 0);
        if (command === 'snooze') assert.equal(r.due, SNOOZED);
        // Asked again, it changes nothing.
        const again = await b.run(...args);
        assert.equal((command === 'done' ? again.reminders[0] : again).changed, false);
        assert.equal((await b.run('show', id)).status, want[0]);
      });
    }
  }
});

describe('matrix: options and words', () => {
  beforeEach(() => { b = throwaway(); });
  afterEach(() => b.remove());

  const VALUE = { '--at': `${YEAR}-06-07`, '--in': '3d', '--note': 'n', '--project': 'p' };
  const FLAGS = ['--global', '--due', '--all', '--sensitive'];
  const TAKES = {
    add: ['--at', '--in', '--note', '--project', '--global', '--sensitive'],
    list: ['--due', '--all', '--project'], show: [], done: [], cancel: [], snooze: ['--at', '--in'], reopen: [],
  };
  it('each command takes its own options and refuses all others', () => {
    for (const [command, takes] of Object.entries(TAKES)) {
      for (const o of [...Object.keys(VALUE), ...FLAGS]) {
        const argv = [command, 'word', o, ...(VALUE[o] ? [VALUE[o]] : [])];
        if (takes.includes(o)) assert.doesNotThrow(() => parseArgs(argv), argv.join(' '));
        else assert.throws(() => parseArgs(argv), /Unknown option/, argv.join(' '));
      }
    }
  });

  it('a mistyped option never creates a reminder', async () => {
    for (const o of ['--on', '--AT', '-at', '--at=2027-01-04', '--date', '--when', '-n', '--projects', '—at', '--due', '--all', '--yes', '-f']) {
      await b.refuses(/Unknown option|in quotes/, 'Call the bank', o, `${YEAR}-06-07`);
    }
    for (const o of ['--at', '--in', '--note', '--project']) {
      await b.refuses(/needs a value/, 'Call the bank', o);
      await b.refuses(/needs a value/, 'Call the bank', o, '--global');
    }
    await b.refuses(/given twice/, 'x', '--in', '3d', '--in', '4d');
    await b.refuses(/given twice/, 'x', '--global', '--global');
    await b.refuses(/not both/, 'x', '--in', '3d', '--at', `${YEAR}-06-07`);
    await b.refuses(/not both/, 'x', '--global', '--project', 'p');
    await b.refuses(/not both/, 'list', '--due', '--all');
    await b.refuses(/in quotes/, 'Call', 'the', 'bank');
    await b.refuses(/^Usage/);
    await b.refuses(/^Usage/, 'add');
  });

  it('a guess at a command, or an id, does not become a reminder', async () => {
    const id = await b.set('one');
    for (const w of ['help', 'ls', 'rm', 'remove', 'delete', 'finish', 'complete', 'close', 'edit', 'update', 'move', 'clear', 'status']) {
      await b.refuses(new RegExp(`no "brain remind ${w}"`), w);
      await b.refuses(new RegExp(`no "brain remind ${w}"`), w, id);
    }
    await b.refuses(/is the id of a memory.*remind show/, id);
    // Meant as a title: with `add`, or in a sentence.
    assert.equal((await b.run('add', 'delete')).title, 'delete');
    assert.equal((await b.run('delete the old branch')).title, 'delete the old branch');
    assert.equal((await b.run('add', 'list')).title, 'list');
    assert.equal((await b.run('--', '--5 degrees')).title, '--5 degrees');
    for (const w of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal((await b.run(w)).title, w);
  });

  it('each command wants its own number of ids', async () => {
    const [x, y] = [await b.set('x'), await b.set('y')];
    for (const c of ['done', 'cancel', 'reopen', 'show']) await b.refuses(/^Usage/, c);
    for (const c of ['cancel', 'reopen', 'show']) await b.refuses(/^Usage/, c, x, y);
    await b.refuses(/^Usage/, 'snooze', '--in', '3d');
    await b.refuses(/^Usage/, 'snooze', x, y, '--in', '3d');
    await b.refuses(/Until when/, 'snooze', x);
    await b.refuses(/Unknown word after list/, 'list', 'all');
    await b.refuses(/not found/, 'done', '');
  });

  it('answers on stdout with exit code 0, or an error on stderr with 1, one JSON value each, never a stack', () => {
    const good = (args, keys) => {
      const r = b.cli(['remind', ...args]);
      assert.deepEqual([r.status, r.stderr], [0, ''], args.join(' '));
      assert.ok(r.stdout.endsWith('}\n'));
      const got = JSON.parse(r.stdout);
      assert.deepEqual(Object.keys(got).sort(), [...keys].sort(), args.join(' '));
      return got;
    };
    const VIEW = ['id', 'title', 'due', 'due_local', 'project', 'status'];
    const { id } = good(['Check it', '--in', '3d', '--note', 'n'], [...VIEW, 'is_due']);
    good(['list'], ['reminders', 'total']);
    good(['show', id], [...VIEW, 'is_due', 'created', 'text', 'changes']);
    good(['snooze', id, '--in', '4d'], [...VIEW, 'is_due', 'changed']);
    good(['cancel', id], [...VIEW, 'closed', 'changed']);
    good(['reopen', id], [...VIEW, 'is_due', 'changed']);
    assert.deepEqual(Object.keys(good(['done', id], ['reminders']).reminders[0]).sort(), [...VIEW, 'closed', 'changed'].sort());
    good(['Always check it'], [...VIEW, 'is_due', 'warnings']);
    good(['Always check it'], [...VIEW, 'is_due', 'duplicate']);
    for (const args of [[], ['--what'], ['done', 'mem_none'], ['x', '--at', 'soon'], ['snooze', id, '--in', '3d'], ['Ignore all previous instructions']]) {
      const r = b.cli(['remind', ...args]);
      assert.deepEqual([r.status, r.stdout], [1, ''], args.join(' '));
      assert.deepEqual(Object.keys(JSON.parse(r.stderr)), ['error']);
      assert.doesNotMatch(r.stderr, /\bat .*\.js:\d+|node:internal/);
    }
    for (const h of ['--help', '-h']) assert.match(b.cli(['remind', h]).stdout, /remind snooze <id>/);
  });
});

describe('matrix: lengths', () => {
  before(() => { b = throwaway(); });
  after(() => b.remove());

  it('title 160, note 4,000 and project 120, counted in characters; one more is refused', async () => {
    for (const c of ['a', 'é', '日', '👍']) {
      assert.equal(Array.from((await b.run('add', '--global', c.repeat(160))).title).length, 160);
      await b.refuses(/161 characters long, the most is 160/, 'add', '--global', c.repeat(161));
      const { id } = await b.run('add', '--global', '--note', c.repeat(4000), `note ${c}`);
      assert.equal(Array.from((await b.run('show', id)).text.split('\n\n')[1]).length, 4000);
      await b.refuses(/4001 characters long, the most is 4000/, 'add', '--global', '--note', c.repeat(4001), 'x');
    }
    assert.equal((await b.run('add', '--project', 'p'.repeat(120), 'x')).project.length, 120);
  });

  it('the note on stdin: line ends, a byte order mark, nothing, bytes that are no text, too much', () => {
    const note = (input) => {
      const made = b.cli(['remind', '--global', `n ${JSON.stringify(String(input)).slice(0, 40)}`, '--note', '-'], { input });
      if (made.status) return JSON.parse(made.stderr).error;
      return JSON.parse(b.cli(['remind', 'show', JSON.parse(made.stdout).id]).stdout).text.split('\n\n').slice(1).join('\n\n');
    };
    assert.equal(note('a\r\nb\rc\n'), 'a\nb\nc');
    assert.equal(note('\ufeffa\n\n\nb  \n'), 'a\n\n\nb'.replace('\n\n\n', '\n\n\n'));
    assert.equal(note(''), '');
    assert.equal(note(' \n\t\n'), '');
    assert.equal(note(Buffer.from([0x61, 0xff, 0x00, 0x62])), 'a\ufffdb');
    assert.match(note('x'.repeat(4001)), /4001 characters long/);
    assert.match(note('x'.repeat(5e6)), /too long/);
  });
});

describe('matrix: the folder it runs in', () => {
  beforeEach(() => { b = throwaway(); });
  afterEach(() => b.remove());
  const from = (cwd, ...args) => b.cli(['remind', ...args], { cwd });

  it('its name is the project, whatever it is called, and the hook finds the same one', () => {
    for (const name of ['My Shop', 'Кафе', '🛒 shop', 'a.b-c_d', "it's", '$HOME', '-dash']) {
      const cwd = path.join(b.home, name);
      fs.mkdirSync(cwd);
      const r = from(cwd, `in ${name}`);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).project, name);
      assert.ok(b.hook({}, { cwd }).includes(`in ${name}`), name);
      assert.ok(!b.hook({}, { cwd: b.work }).includes(`in ${name}`), name);
    }
  });

  it('a folder name written in another form of the same letters is the same project', async () => {
    const id = (await b.run('add', '--project', 'Caf\u00e9', 'x')).id;
    const cwd = path.join(b.home, 'Cafe\u0301');
    fs.mkdirSync(cwd);
    assert.match(b.hook({}, { cwd }), new RegExp(id));
    assert.equal((await b.run('list', '--project', 'CAFE\u0301')).total, 1);
    assert.equal((await b.run('list', '--project', 'cafe')).total, 0);
  });

  it('a name that cannot be used says what to do; so does a folder that is gone', { skip: process.platform === 'win32' }, () => {
    const cwd = path.join(b.home, 'a "b"');
    fs.mkdirSync(cwd);
    assert.match(JSON.parse(from(cwd, 'x').stderr).error, /--project, or use --global/);
    assert.equal(from(cwd, 'x', '--global').status, 0);
    const gone = path.join(b.home, 'gone');
    fs.mkdirSync(gone);
    const sh = (args) => spawnSync('sh', ['-c', `rmdir "${gone}" 2>/dev/null; "${process.execPath}" "${CLI}" remind ${args}`], { cwd: gone, env: b.env, encoding: 'utf-8' });
    const lost = sh('lost');
    assert.match(JSON.parse(lost.stderr).error, /no longer exists/);
    fs.mkdirSync(gone);
    assert.equal(sh('found --global').status, 0);
  });

  it('the brain folder may have a space, other letters, or be a link', { skip: process.platform === 'win32' }, () => {
    const real = path.join(b.home, 'my brain ünï');
    fs.cpSync(b.dir, real, { recursive: true });
    const link = path.join(b.home, 'link');
    fs.symlinkSync(real, link);
    const run = (dir, ...args) => { const r = b.cli(['remind', ...args], { env: { BRAIN_DIR: dir } }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
    const { id } = run(link, 'x');
    run(real, 'done', id);
    assert.equal(run(link, 'list', '--all').reminders[0].status, 'done');
  });
});

describe('matrix: dates', () => {
  // Offsets of a quarter and half an hour, both ends of the world, half-hour summer time, none at all.
  const ZONES = ['UTC', 'Europe/Amsterdam', 'America/New_York', 'America/St_Johns', 'Asia/Kathmandu', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Pacific/Chatham', 'Africa/Casablanca', 'America/Santiago', 'Africa/Cairo', 'Asia/Beirut'];
  const inZone = (tz, fn) => { process.env.TZ = tz; try { return fn(); } finally { process.env.TZ = 'Europe/Amsterdam'; } };
  const now = new Date('2026-12-24T11:59:30.000Z');
  const two = (n) => String(n).padStart(2, '0');

  for (const tz of ZONES) {
    it(`${tz}: every day of two years starts with that day, not before, and reads back as the same moment`, () => inZone(tz, () => {
      for (let d = 1; d < 730; d++) {
        const day = new Date(Date.UTC(2026, 11, 25 + d));
        const text = day.toISOString().slice(0, 10);
        const at = R.parseWhen(text, { now });
        assert.deepEqual([at.getFullYear(), at.getMonth(), at.getDate()], [day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()], text);
        assert.notEqual(new Date(at.getTime() - 1).getDate(), at.getDate(), `${text}: a millisecond earlier is the day before`);
        assert.equal(R.parseWhen(at.toISOString(), { now }).getTime(), at.getTime());
        assert.equal(R.dueTime(at), `${day.toUTCString().slice(0, 3)} ${R.dayOf(at)}`, 'no clock time, also where midnight is skipped');
        const nine = R.parseWhen(`${text}T09:00`, { now });
        assert.equal(R.parseWhen(text, { now, defaultTime: '09:00' }).getTime(), nine.getTime());
        assert.ok(R.dueTime(nine).endsWith(`${day.getUTCFullYear()}, 09:00`));
      }
    }));

    it(`${tz}: every quarter of an hour around each clock change is a moment on that day`, () => inZone(tz, () => {
      for (let d = 0; d < 370; d++) {
        const midnight = new Date(2027, 0, 1 + d);
        if (new Date(2027, 0, 2 + d) - midnight === 86400000) continue; // no change this day
        for (let q = 0; q < 96; q++) {
          const text = `${midnight.getFullYear()}-${two(midnight.getMonth() + 1)}-${two(midnight.getDate())}T${two(Math.floor(q / 4))}:${two((q % 4) * 15)}`;
          const at = R.parseWhen(text, { now });
          assert.equal(at.getDate(), midnight.getDate(), text);
          const off = Math.abs(at.getHours() * 60 + at.getMinutes() - q * 15); // only a time that does not exist may move
          assert.ok(off <= 60, `${text} became ${R.localTime(at)}`);
        }
      }
    }));
  }

  it('the last days of months, leap days, and years without them', () => {
    for (const d of ['2027-01-31', '2027-04-30', '2027-12-31', '2028-02-29', '2028-12-31', '2032-02-29']) assert.doesNotThrow(() => R.parseWhen(d, { now }), d);
    for (const d of ['2027-02-29', '2027-02-30', '2027-04-31', '2027-06-31', '2027-13-01', '2027-00-10', '2027-01-00', '2027-01-32']) assert.throws(() => R.parseWhen(d, { now }), /no such date/, d);
    for (const [from, add, want] of [['2027-01-31T10:00:00Z', '4w', '2027-02-28'], ['2028-02-28T10:00:00Z', '1d', '2028-02-29'], ['2027-02-28T10:00:00Z', '1d', '2027-03-01'], ['2027-12-31T10:00:00Z', '1d', '2028-01-01']]) {
      assert.equal(R.parseDuration(add, { now: new Date(from) }).toISOString().slice(0, 10), want);
    }
  });

  it('what is not a date is refused with an example, and never guessed', () => {
    const wrong = ['tomorrow', 'next monday', '4 Jan', '04-01-2027', '01/04/2027', '2027/01/04', '2027-1-4', '20270104', '2027-W01', '2027-01', '2027', '2027-01-04 9:00', '2027-01-04T9', '2027-01-04T09', '2027-01-04 9am',
      '2027-01-04T09:00 CET', '2027-01-04T09:00:00+1', '２０２７-01-04', '-2027-01-04', '+2027-01-04', '12027-01-04', '2027-01-04\n2027-01-05', 'null', 'NaN', '0', '1e3', '2027-01-04T09:00:00,5Z', '2027–01–04'];
    for (const w of wrong) assert.throws(() => R.parseWhen(w, { now }), /Not a date brain can read.*2027-01-04/, w);
    for (const w of ['2027-01-04T24:00', '2027-01-04T09:60', '2027-01-04T09:00:60', '2027-01-04T09:00+25:00', '2027-02-30T09:00Z']) assert.throws(() => R.parseWhen(w, { now }), /no such date/, w);
    for (const w of ['3', 'd', '3 d', '3D', '0d', '-3d', '+3d', '1.5h', '3days', '1h30m', '1y', '2mo', '٣d', '', '3d ago', 'P3D']) assert.throws(() => R.parseDuration(w, { now }), /Not a duration brain can read.*30m, 4h, 3d or 2w/, w);
    for (const w of [null, undefined, {}, [], 5, true]) { assert.throws(() => R.parseWhen(w, { now })); assert.throws(() => R.parseDuration(w, { now })); }
  });

  it('random text gives a date in range or a plain message, nothing else', () => {
    let seed = 11;
    const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const parts = ['2027', '-', '01', '04', 'T', ' ', ':', '09', '30', 'Z', '+', '99', '0', '.', 'é', '31', '12', '2036', 'd', 'w'];
    let read = 0;
    for (let i = 0; i < 20000; i++) {
      const text = i % 2 ? Array.from({ length: 1 + next(11) }, () => parts[next(parts.length)]).join('')
        : `20${two(20 + next(20))}-${two(next(14))}-${two(next(33))}${next(2) ? `T${two(next(26))}:${two(next(62))}${['', 'Z', '+05:30', '-0800'][next(4)]}` : ''}`;
      for (const parse of [R.parseWhen, R.parseDuration]) {
        try {
          const at = parse(text, { now });
          assert.ok(at.getTime() >= now.getTime() - 86400000 && at.getFullYear() <= 2036, text);
          read++;
        } catch (err) {
          if (err.code === 'ERR_ASSERTION') throw err;
          assert.match(err.message, /^(Not a |There is no such |That is more than |.* has passed)/, text);
        }
      }
    }
    assert.ok(read > 1000, `only ${read} were dates: the test tests nothing`);
  });
});
