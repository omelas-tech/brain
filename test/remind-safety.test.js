/**
 * `brain remind` when something goes wrong: a program killed half-way, a full
 * disk, damaged files, many programs at once. And what it must leave alone.
 */

process.env.TZ = 'Europe/Amsterdam';
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { throwaway, changed, contextOf, CLI, EMPTY } = require('./helpers/remind-brain');
const R = require('../src/reminders');

const posix = { skip: process.platform === 'win32' };
const asUser = { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) };
let b;
beforeEach(() => { b = throwaway(); });
afterEach(() => b.remove());

/** Many commands at the same moment, each its own process. */
const atOnce = (list) => Promise.all(list.map((args) => new Promise((resolve) => {
  const c = spawn(process.execPath, [CLI, ...args], { cwd: b.work, env: b.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let [out, err] = ['', ''];
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('close', (status) => resolve({ args, status, out, err }));
})));
const memorize = (title, extra = {}) => JSON.parse(b.cli(['memorize'], { input: JSON.stringify({ memories: [{ type: 'decision', title, content: `About ${title}.`, path: `work/${title.toLowerCase().replace(/\W+/g, '-')}.md`, origin: 'user', tags: ['shop', 'plan'], encoding_context: { project: 'Shop' }, ...extra }] }) }).stdout).stored[0].id;

describe('safety: what each command may touch', () => {
  it('list and show write nothing at all', async () => {
    const id = await b.set('one');
    await b.run('done', id);
    const before = b.snapshot();
    for (const args of [['list'], ['list', '--all'], ['list', '--due'], ['list', '--project', 'x'], ['show', id]]) assert.equal(b.cli(['remind', ...args]).status, 0);
    assert.deepEqual(changed(before, b.snapshot()), []);
  });

  it('a change adds one state file and one line to the log, and alters nothing that was there', async () => {
    memorize('Use Postgres');
    const id = await b.set('one');
    for (const args of [['snooze', id, '--in', '3d'], ['done', id], ['reopen', id], ['cancel', id]]) {
      const before = b.snapshot();
      await b.run(...args);
      const after = b.snapshot();
      const diff = changed(before, after).filter((f) => f !== '_reminders/');
      assert.equal(diff.length, 2, `${args[0]}: ${diff}`);
      assert.match(diff[0], new RegExp(`^_reminders/${id}\\.${args[0]}\\.[0-9a-z]{8}\\.json$`));
      assert.equal(before[diff[0]], undefined);
      assert.equal(diff[1], 'audit.log');
      assert.ok(after['audit.log'].startsWith(before['audit.log']), 'the log only grows');
    }
  });

  it('creating one leaves every other memory as it was, in its file and in the index', async () => {
    const ids = ['Use Postgres', 'Deploy on Friday', 'Shop plan'].map((t) => memorize(t));
    const before = b.snapshot();
    const entries = b.index().memories;
    const id = await b.set('Look at the shop plan', '--note', 'Shop plan, Postgres, Friday.');
    const after = b.snapshot();
    for (const f of Object.keys(before).filter((x) => x.startsWith('work/'))) assert.equal(after[f], before[f]);
    const now = b.index().memories;
    for (const i of ids) assert.deepEqual({ ...now[i], related: 0 }, { ...entries[i], related: 0 });
    assert.equal(b.index().memory_count, 4);
    assert.ok(now[id]);
  });

  it('done with a wrong id among good ones changes none of them', async () => {
    const [x, y] = [await b.set('x'), await b.set('y')];
    for (const wrong of ['mem_none', x.slice(0, -1), 'x', memorize('Use Postgres')]) await b.refuses(/not found|Not a reminder/, 'done', x, y, wrong);
    assert.deepEqual((await b.run('done', x, y, x)).reminders.map((r) => [r.id, r.status, r.changed]), [[x, 'done', true], [y, 'done', true]]);
    assert.equal(b.stateFiles().length, 2);
  });
});

describe('safety: when something fails', () => {
  /** Make one file system call fail for names that match. */
  function failing(name, match, code, fn) {
    const real = fs[name];
    fs[name] = function broken(...args) {
      if (args.some((a) => typeof a === 'string' && match.test(a))) throw Object.assign(new Error(`${code}: simulated`), { code });
      return real.apply(this, args);
    };
    return Promise.resolve().then(fn).finally(() => { fs[name] = real; });
  }

  it('a full disk while a change is written: an error, no half file, and the state as before', async () => {
    const id = await b.set('one');
    for (const [call, code] of [['renameSync', 'EIO'], ['writeFileSync', 'ENOSPC']]) {
      await failing(call, /_reminders/, code, () => assert.rejects(b.run('done', id), new RegExp(code)));
      assert.deepEqual(b.stateFiles(), []);
      assert.equal((await b.run('list')).reminders[0].status, 'open');
    }
    assert.equal((await b.run('done', id)).reminders[0].status, 'done');
  });

  it('a full disk while one is created: an error, and nothing half-made is listed', async () => {
    const kept = await b.set('kept');
    await failing('renameSync', /index\.json/, 'ENOSPC', () => assert.rejects(b.run('add', '--global', 'lost'), /ENOSPC/));
    assert.deepEqual((await b.run('list')).reminders.map((r) => r.id), [kept]);
    assert.equal((await b.run('add', '--global', 'lost')).title, 'lost');
    assert.equal((await b.run('list')).total, 2);
  });

  it('a brain that cannot be written: reading works, writing says so', asUser, async () => {
    const id = await b.set('one');
    const chmod = (mode) => { for (const f of ['.', 'reminders', 'reminders/shop']) fs.chmodSync(path.join(b.dir, f), mode); };
    chmod(0o555);
    try {
      assert.equal(JSON.parse(b.cli(['remind', 'list']).stdout).total, 1);
      assert.match(contextOf(b.hook()), /⏰ Reminder from/);
      for (const args of [['two'], ['done', id]]) {
        const r = b.cli(['remind', ...args]);
        assert.equal(r.status, 1);
        assert.match(JSON.parse(r.stderr).error, /EACCES/);
      }
    } finally { chmod(0o755); }
    assert.equal((await b.run('list')).reminders[0].status, 'open');
  });

  it('killed at any moment: nothing it had reported is lost, and nothing is half-written', { timeout: 60000 }, async () => {
    const worker = path.join(b.home, 'worker.js');
    fs.writeFileSync(worker, `
      const { run } = require(${JSON.stringify(require.resolve('../bin/remind'))});
      const say = (...x) => require('fs').writeSync(1, x.join(' ') + '\\n');
      (async () => { for (let i = 0; ; i++) {
        const { id } = await run(['add', '--project', 'Shop', '--', 'n' + process.argv[2] + '-' + i]); say('open', id);
        if (i % 2) { await run(['done', id]); say('done', id); }
      } })();`);
    for (let round = 0; round < 4; round++) {
      const workers = [0, 1].map((n) => spawn(process.execPath, [worker, `${round}${n}`], { cwd: b.work, env: b.env, stdio: ['ignore', 'pipe', 'inherit'] }));
      const outs = await Promise.all(workers.map((c) => new Promise((resolve) => {
        let out = '';
        c.stdout.on('data', (d) => { out += d; if (out.split('\n').length > 4 + round * 3) for (const w of workers) w.kill('SIGKILL'); });
        c.on('close', () => resolve(out));
      })));
      // Killed between making the lock and filling it: the next one waits ten seconds. Not here.
      const local = path.join(b.dir, '.local');
      for (const f of fs.readdirSync(local)) if (/lock/.test(f)) fs.utimesSync(path.join(local, f), new Date(0), new Date(0));
      const told = {};
      for (const line of outs.join('').split('\n').filter(Boolean)) { const [status, id] = line.split(' '); told[id] = status; }
      assert.ok(Object.keys(told).length >= 2);
      const list = await b.run('list', '--all');
      assert.equal(list.skipped_files, undefined);
      const now = Object.fromEntries(list.reminders.map((r) => [r.id, r.status]));
      // A `done` may have been written just before the kill, without the word reaching us.
      for (const [id, status] of Object.entries(told)) assert.ok(now[id] === status || now[id] === 'done', `${id} was ${status}, is ${now[id]}`);
      for (const r of list.reminders) assert.notEqual((await b.run('show', r.id)).text, null);
      const entries = Object.values(b.index().memories);
      assert.equal(new Set(entries.map((e) => e.path)).size, entries.length, 'two reminders in one file');
    }
    await b.set('works after that');
  });

  it('what a killed program left behind is ignored, and damaged state files are counted', async () => {
    const id = await b.set('one');
    const good = JSON.stringify({ v: 1, id, event: 'done', at: '2026-12-02T08:00:00.000Z', by: 'cli' });
    b.write(`_reminders/${id}.done.abcdefgh.json.tmp.12345678`, good);
    b.write('_reminders/.DS_Store', 'x');
    b.write(`_reminders/${id}.done.aaaaaaaa.json`, good.slice(0, 40));
    fs.mkdirSync(path.join(b.dir, '_reminders', `${id}.done.bbbbbbbb.json`));
    const list = await b.run('list');
    assert.equal(list.reminders[0].status, 'open');
    assert.equal(list.skipped_files, 2);
    b.write(`_reminders/${id}.done.aaaaaaaa.json`, good);
    assert.equal((await b.run('list')).total, 0);
  });
});

describe('safety: a damaged brain', () => {
  for (const [what, text] of [['empty', ''], ['cut off', '{"version":2,"memor'], ['a list', '[]'], ['null', 'null'], ['memories is a list', '{"memories":[]}'], ['memories is null', '{"memories":null}'], ['memories is text', '{"memories":"x"}']]) {
    it(`index ${what}: every command says so, none overwrites it, a session still starts`, async () => {
      const file = path.join(b.dir, 'index.json');
      fs.writeFileSync(file, text);
      for (const args of [['add', '--global', 'x'], ['list'], ['show', 'mem_a'], ['done', 'mem_a'], ['snooze', 'mem_a', '--in', '3d'], ['reopen', 'mem_a'], ['cancel', 'mem_a']]) {
        await b.refuses(/cannot be read|not initialized/, ...args);
      }
      assert.equal(fs.readFileSync(file, 'utf-8'), text);
      b.hook();
    });
  }

  it('no brain at all: says how to get one, and creates nothing', () => {
    fs.rmSync(b.dir, { recursive: true });
    for (const args of [['x'], ['list'], ['done', 'mem_a']]) {
      const r = b.cli(['remind', ...args]);
      assert.equal(r.status, 1);
      assert.match(JSON.parse(r.stderr).error, /brain init/);
    }
    assert.ok(!fs.existsSync(b.dir));
  });

  it('odd entries next to a good one do not hide it', async () => {
    const good = await b.set('good');
    b.edit((m) => {
      Object.assign(m, { mem_a: 5, mem_b: 'x', mem_c: [], mem_d: {}, mem_e: { type: 'reminder' }, mem_f: { type: 'reminder', origin: 'user', title: { a: 1 }, created: {}, due: 5, tags: 'x', encoding_context: 'x', path: {} } });
    });
    const list = await b.run('list');
    assert.ok(list.reminders.some((r) => r.id === good));
    assert.equal((await b.run('done', good)).reminders[0].status, 'done');
    for (const r of list.reminders) await b.run('show', r.id);
  });

  it('a date that cannot be read shows the reminder at once instead of never', async () => {
    const id = await b.set('one', '--in', '3d');
    for (const due of ['soon', '2027-01-04', '', 5, null, '2027-13-45T00:00:00.000Z']) {
      b.edit((m) => { m[id].due = due; });
      const [r] = (await b.run('list', '--due')).reminders;
      assert.deepEqual([r.id, r.due, r.is_due], [id, null, true]);
    }
  });

  it('settings that make no sense fall back to the usual ones', async () => {
    for (const time of ['25:99', '9:00', 5, null, {}, '']) {
      b.settings({ reminders_default_time: time });
      assert.match((await b.run('add', '--global', '--at', `${new Date().getFullYear() + 1}-06-07`, `t ${JSON.stringify(time)}`)).due_local, /^\w{3} 7 Jun \d{4}$/);
    }
    b.settings('{ not json');
    assert.equal((await b.run('list')).total, 6);
    b.settings({ reminders_show: false });
    assert.equal((await b.run('list')).total, 6);
  });

  it('a damaged signing key does not lock a reminder: it can still be finished', async () => {
    const id = await b.set('one');
    const keys = fs.readdirSync(path.join(b.dir, '.local')).filter((f) => /key|\.pem$/.test(f));
    assert.ok(keys.length);
    for (const k of keys) fs.writeFileSync(path.join(b.dir, '.local', k), 'garbage');
    b.settings({ signature_mode: 'enforce' });
    await b.refuses(/hidden/, 'done', id); // nothing signed here can be checked any more
    b.settings({});
    assert.equal((await b.run('list')).total, 1);
    assert.equal((await b.run('done', id)).reminders[0].status, 'done');
    assert.throws(() => R.addState(b.dir, id, { event: 'cancel', config: { signature_mode: 'enforce' } }), /signing key of this device cannot be read/);
    assert.equal(b.stateFiles().length, 1);
  });
});

describe('safety: many programs at once', () => {
  it('24 of them create, finish and reopen: all are there, and the state is one of the two', { timeout: 60000 }, async () => {
    const id = await b.set('one');
    const results = await atOnce(Array.from({ length: 8 }, (_, i) => [['remind', `p${i}`], ['remind', 'done', id], ['remind', 'reopen', id]]).flat());
    assert.deepEqual(results.filter((r) => r.status !== 0).map((r) => r.err), []);
    const list = await b.run('list', '--all');
    assert.equal(list.total, 9);
    assert.equal(list.skipped_files, undefined);
    assert.equal(b.index().memory_count, 9);
    assert.match(list.reminders.find((r) => r.id === id).status, /^(open|done)$/);
    // Each change that said it changed something is one file: none overwrote another.
    const said = results.filter((r) => JSON.parse(r.out).changed || (JSON.parse(r.out).reminders || []).some((x) => x.changed)).length;
    assert.equal(b.stateFiles().length, said);
  });

  it('eight finish the same one at the same moment: one of them did it', { timeout: 60000 }, async () => {
    const id = await b.set('one');
    const results = await atOnce(Array.from({ length: 8 }, () => ['remind', 'done', id]));
    assert.deepEqual(results.map((r) => JSON.parse(r.out).reminders[0].status), Array(8).fill('done'));
    assert.equal(results.filter((r) => JSON.parse(r.out).reminders[0].changed).length, 1);
    assert.equal(b.stateFiles().length, 1);
  });

  it('it looks at the state only when no other program is changing it', async () => {
    const id = await b.set('one');
    const other = spawn(process.execPath, ['-e', `
      const { withBrainLock } = require(${JSON.stringify(require.resolve('../src/brain-lock'))});
      const R = require(${JSON.stringify(require.resolve('../src/reminders'))});
      withBrainLock(process.env.BRAIN_DIR, () => {
        require('fs').writeSync(1, 'locked');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
        R.addState(process.env.BRAIN_DIR, ${JSON.stringify(id)}, { event: 'done' });
      });`], { env: b.env, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve) => { other.stdout.once('data', resolve); });
    const [r] = await atOnce([['remind', 'done', id]]);
    assert.deepEqual([JSON.parse(r.out).reminders[0].status, JSON.parse(r.out).reminders[0].changed], ['done', false]);
    assert.equal(b.stateFiles().length, 1);
  });

  it('the limit of 200 open ones holds when several ask at the same moment', { timeout: 60000 }, async () => {
    const first = await b.set('n0');
    b.edit((m, index) => {
      for (let i = 1; i < 196; i++) m[`mem_20270101_${String(i).padStart(6, '0')}`] = { ...m[first], title: `n${i}`, path: `reminders/shop/n${i}.md` };
      index.memory_count = 196;
    });
    const results = await atOnce(Array.from({ length: 8 }, (_, i) => ['remind', `last ${i}`]));
    assert.equal(results.filter((r) => r.status === 0).length, 4);
    for (const r of results.filter((x) => x.status !== 0)) assert.match(JSON.parse(r.err).error, /200 open reminders already/);
    assert.equal((await b.run('list')).total, 200);
    await b.run('done', first);
    await b.set('room again');
  });

  it('with other memories stored at the same time, none is lost', { timeout: 60000 }, async () => {
    const input = (i) => JSON.stringify({ memories: [{ type: 'decision', title: `d${i}`, content: `c${i}`, path: `work/d${i}.md`, origin: 'user' }] });
    const store = (i) => new Promise((resolve) => {
      const c = spawn(process.execPath, [CLI, 'memorize'], { cwd: b.work, env: b.env, stdio: ['pipe', 'ignore', 'inherit'] });
      c.stdin.end(input(i));
      c.on('close', resolve);
    });
    const [codes, reminders] = await Promise.all([Promise.all([0, 1, 2, 3, 4, 5].map(store)), atOnce([0, 1, 2, 3, 4, 5].map((i) => ['remind', `r${i}`]))]);
    assert.deepEqual([...codes, ...reminders.map((r) => r.status)], Array(12).fill(0));
    assert.deepEqual(Object.values(b.index().memories).map((m) => m.title).sort(), ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
  });
});

describe('safety: together with the rest of brain', () => {
  const say = (args, opts) => { const r = b.cli(args, opts); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`); return r.stdout ? JSON.parse(r.stdout) : null; };

  it('forgotten: gone from every list, and its changes are refused; another with that title is fine', async () => {
    const id = await b.set('one');
    say(['forget', id]);
    assert.equal((await b.run('list', '--all')).total, 0);
    for (const c of ['done', 'cancel', 'reopen', 'show']) await b.refuses(/was forgotten/, c, id);
    assert.notEqual(await b.set('one'), id);
  });

  it('a reminder cannot be pinned, and one that was pinned elsewhere is no standing rule', async () => {
    const id = await b.set('one');
    const r = b.cli(['pin', id]);
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stderr).error, /comes back by itself/);
    b.edit((m) => { m[id].pinned = true; });
    await b.run('done', id);
    assert.deepEqual(say(['session-start', '--project', 'Shop']).pinned, []);
  });

  it('replaced by another memory: not shown, and it says so', async () => {
    const id = await b.set('one');
    say(['supersede', id, '--by', memorize('Use Postgres')]);
    assert.equal((await b.run('list', '--due')).total, 0);
    assert.equal((await b.run('list', '--all')).reminders[0].status, 'replaced');
    for (const c of [['done', id], ['cancel', id], ['snooze', id, '--in', '3d']]) await b.refuses(/replaced.*brain remind reopen/, ...c);
  });

  it('a memory stored with `supersedes` leaves a reminder open, replaces the other ids, and says so', async () => {
    const id = await b.set('Renew the certificate', '--in', '3d');
    const old = memorize('Use Postgres');
    const before = b.snapshot();
    const reminder = b.index().memories[id];
    const out = JSON.parse(b.cli(['memorize'], { input: JSON.stringify({ memories: [{ type: 'decision', title: 'Use SQLite', content: 'SQLite after all.', path: 'work/use-sqlite.md', origin: 'user', supersedes: [id, old, id] }] }) }).stdout).stored[0];
    assert.deepEqual(out.superseded.map((t) => t.id), [old]);
    assert.deepEqual(out.reminders_not_replaced, [id]);
    assert.match(out.reminders_note, new RegExp(`brain supersede <reminder id> --by ${out.id}`));
    assert.deepEqual(b.index().memories[id], reminder);
    assert.equal(b.snapshot()[reminder.path], before[reminder.path]);
    assert.equal((await b.run('show', id)).status, 'open');
    // The new memory does not claim what it did not do.
    assert.deepEqual(b.index().memories[out.id].supersedes, [old]);
    assert.doesNotMatch(b.snapshot()['work/use-sqlite.md'], new RegExp(id));
    assert.equal(b.index().memories[old].superseded_by, out.id);
    // The same write once more, and one that names only the reminder.
    const again = JSON.parse(b.cli(['memorize'], { input: JSON.stringify({ memories: [{ type: 'decision', title: 'Use SQLite', content: 'SQLite after all.', path: 'work/use-sqlite.md', origin: 'user', supersedes: [id, old] }] }) }).stdout).stored[0];
    assert.deepEqual([again.duplicate, again.reminders_not_replaced, again.superseded], [true, [id], undefined]);
    const only = JSON.parse(b.cli(['memorize'], { input: JSON.stringify({ memories: [{ type: 'learning', title: 'Certificate note', content: 'The certificate seems fine.', path: 'work/cert.md', origin: 'user', supersedes: [id] }] }) }).stdout).stored[0];
    assert.deepEqual([only.reminders_not_replaced, only.superseded, 'supersedes' in b.index().memories[only.id]], [[id], undefined, false]);
    assert.equal((await b.run('list', '--all')).reminders[0].status, 'open');
    // Without a reminder among them, the answer is as it always was.
    const plain = JSON.parse(b.cli(['memorize'], { input: JSON.stringify({ memories: [{ type: 'decision', title: 'Use DuckDB', content: 'DuckDB now.', path: 'work/use-duckdb.md', origin: 'user', supersedes: [out.id] }] }) }).stdout).stored[0];
    assert.deepEqual(['reminders_not_replaced' in plain, 'reminders_note' in plain, plain.superseded.map((t) => t.id)], [false, false, [out.id]]);
  });

  it('a memory that waits for review, approved later, leaves a reminder open too', async () => {
    const id = await b.set('Renew the certificate');
    const old = memorize('Use Postgres');
    const store = (title) => JSON.parse(b.cli(['memorize'], { input: JSON.stringify({ memories: [{ type: 'learning', title, content: `${title}, read on a page.`, path: `work/${title.toLowerCase().replace(/\W+/g, '-')}.md`, origin: 'external', supersedes: [id, old] }] }) }).stdout).stored[0];
    const out = store('From outside');
    assert.equal(out.quarantine_pending, true);
    assert.deepEqual([out.supersede_pending, out.reminders_not_replaced], [[old], [id]]);
    const approved = say(['verify', 'approve', out.id]);
    assert.deepEqual(approved.superseded[0].superseded.map((t) => t.id), [old]);
    assert.equal((await b.run('show', id)).status, 'open');
    // One stored by an earlier version still names the reminder: approving it replaces the memory only.
    const legacy = store('From an earlier version');
    b.edit((m) => { m[legacy.id].supersedes = [id]; });
    assert.equal(say(['verify', 'approve', legacy.id]).superseded, undefined);
    assert.equal((await b.run('show', id)).status, 'open');
    assert.equal('superseded_by' in b.index().memories[id], false);
  });

  it('replaced on purpose, then reopened: open again, the other memory as it was', async () => {
    const id = await b.set('one');
    const by = memorize('Use Postgres');
    const fresh = b.index().memories[id];
    const file = b.snapshot()[fresh.path];
    say(['supersede', id, '--by', by]);
    const successor = b.index().memories[by];
    const successorFile = b.snapshot()[successor.path];
    assert.deepEqual([b.index().memories[id].superseded_by, b.index().memories[id].valid_until_auto], [by, true]);
    const before = b.snapshot();
    const out = await b.run('reopen', id);
    assert.deepEqual([out.status, out.changed, out.is_due], ['open', true, true]);
    assert.deepEqual(b.index().memories[id], fresh);
    assert.equal(b.snapshot()[fresh.path], file);
    assert.deepEqual(b.index().memories[by], successor);
    assert.equal(b.snapshot()[successor.path], successorFile);
    const diff = changed(before, b.snapshot());
    assert.deepEqual(diff.map((f) => f.replace(/reopen\.\w+\.json$/, 'reopen.json')).sort(), [`_reminders/${id}.reopen.json`, '_reminders/', 'audit.log', 'index.json', fresh.path].sort());
    assert.match(b.snapshot()['audit.log'].trim().split('\n').pop(), new RegExp(`"event":"remind_reopen".*"id":"${id}".*"was_replaced_by":"${by}"`));
    assert.equal((await b.run('list', '--due')).total, 1);
    assert.match(JSON.stringify(say(['session-start', '--project', 'Shop']).reminders), new RegExp(id));
    assert.equal((await b.run('reopen', id)).changed, false);
    assert.deepEqual((await b.run('done', id)).reminders[0].status, 'done');
    // It can be replaced on purpose once more.
    await b.run('reopen', id);
    say(['supersede', id, '--by', by]);
    assert.equal((await b.run('show', id)).status, 'replaced');
  });

  it('finished, then replaced, then reopened: open; an end date set by hand is kept', async () => {
    const id = await b.set('one');
    await b.run('done', id);
    b.edit((m) => { m[id].valid_until = '2031-01-01T00:00:00.000Z'; });
    say(['supersede', id, '--by', memorize('Use Postgres')]);
    assert.equal((await b.run('show', id)).status, 'replaced');
    assert.deepEqual([(await b.run('reopen', id)).status, b.index().memories[id].valid_until], ['open', '2031-01-01T00:00:00.000Z']);
  });

  it('sent back to review: hidden and counted; approved again: shown again', async () => {
    const id = await b.set('one');
    say(['verify', 'requeue', id]);
    assert.deepEqual(await b.run('list'), { reminders: [], total: 0, hidden: 1 });
    await b.refuses(/waits for review/, 'done', id);
    say(['verify', 'approve', id]);
    assert.equal((await b.run('list')).total, 1);
  });

  it('thirty set in a minute are not taken for an attack', async () => {
    for (let i = 0; i < 30; i++) await b.set(`Thing ${i}`, '--note', `n${i}`);
    assert.deepEqual(say(['audit', '--window', '24h', '--apply']).findings, []);
    assert.equal((await b.run('list')).total, 30);
  });

  it('recall and reinforcement leave date, state and signature alone', async () => {
    b.settings({ signature_mode: 'enforce' });
    const id = await b.set('Renew the certificate', '--in', '3d');
    const before = b.index().memories[id];
    say(['recall', 'certificate']);
    say(['reinforce', id]);
    const after = b.index().memories[id];
    assert.deepEqual([after.due, after.sig, after.type], [before.due, before.sig, 'reminder']);
    assert.equal((await b.run('list')).total, 1);
    assert.match(fs.readFileSync(path.join(b.dir, after.path), 'utf-8'), new RegExp(`due: "${before.due}"`));
  });

  it('five years without being opened: it still comes back, and says how late it is', async () => {
    const id = await b.set('Old promise');
    b.edit((m) => { Object.assign(m[id], { created: '2021-01-04T08:00:00.000Z', last_accessed: '2021-01-04T08:00:00.000Z', due: '2022-01-04T08:00:00.000Z' }); });
    const [r] = (await b.run('list', '--due')).reminders;
    assert.equal(r.id, id);
    assert.match(contextOf(b.hook()), /⏰ Due 4 Jan 2022 \(\d{4} days ago\): Old promise/);
  });

  it('a big brain: 5,000 memories, 200 reminders and 2,000 changes are read in time, and three are shown', async () => {
    const id = await b.set('n0');
    b.edit((m, index) => {
      const base = m[id];
      for (let i = 1; i < 200; i++) m[`mem_20270101_${String(i).padStart(6, '0')}`] = { ...base, title: `n${i} ${'long title '.repeat(12)}`, due: '2026-01-04T08:00:00.000Z' };
      for (let i = 0; i < 5000; i++) m[`mem_20260101_${String(i).padStart(6, '0')}`] = { ...base, type: 'decision', title: `Decision ${i}`, path: `work/${i}.md` };
      index.memory_count = Object.keys(m).length;
    });
    for (let i = 0; i < 2000; i++) {
      const of = `mem_20270101_${String((i % 199) + 1).padStart(6, '0')}`;
      b.write(`_reminders/${of}.snooze.${String(i).padStart(8, '0')}.json`, JSON.stringify({ v: 1, id: of, event: 'snooze', at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), until: '2026-02-04T08:00:00.000Z', by: 'cli' }));
    }
    const t = Date.now();
    assert.equal(JSON.parse(b.cli(['remind', 'list']).stdout).total, 200);
    const took = Date.now() - t;
    assert.ok(took < 5000, `list took ${took} ms`);
    const text = contextOf(b.hook());
    assert.equal(text.split('\n').filter((l) => l.startsWith('`⏰')).length, 4);
    assert.match(text, /`⏰ 197 more due: brain remind list --due`/);
  });

  it('finished and reopened again and again works; more endings than one file can name are refused', async () => {
    const id = await b.set('one');
    for (let i = 0; i < 20; i++) {
      await b.run('done', id);
      assert.equal((await b.run('reopen', id)).status, 'open');
    }
    for (let i = 100; i < 220; i++) b.write(`_reminders/${id}.done.aaaaa${i}.json`, JSON.stringify({ v: 1, id, event: 'done', at: '2026-12-02T08:00:00.000Z', by: 'cli' }));
    await b.refuses(/too often/, 'reopen', id);
    assert.equal((await b.run('show', id)).status, 'done');
    assert.equal((await b.run('list', '--all')).skipped_files, undefined);
  });
});

describe('safety: who sees them', () => {
  it('every supported tool gets the lines once, with its own field, and a scripted run gets none', async () => {
    await b.set('Ask for the logo');
    const none = { CLAUDE_CODE_ENTRYPOINT: '', CLAUDECODE: '' };
    const hosts = {
      'claude-code': { CLAUDECODE: '1' }, codex: { CODEX_HOME: '/x' }, 'gemini-cli': { GEMINI_SESSION_ID: 's' }, 'qwen-code': { QWEN_PROJECT_DIR: '/x' },
      'factory-droid': { FACTORY_PROJECT_DIR: '/x' }, 'devin-cli': { DEVIN_PROJECT_DIR: b.work }, pi: { BRAIN_HOOK_HOST: 'pi' }, unknown: {},
    };
    for (const [host, env] of Object.entries(hosts)) {
      const out = b.hook({ ...none, ...env });
      assert.equal(out.split('Ask for the logo').length - 1, 1, host);
    }
    for (const entry of ['sdk-cli', 'sdk-ts', 'sdk-py', 'sdk']) assert.doesNotMatch(b.hook({ CLAUDE_CODE_ENTRYPOINT: entry }), /Ask for the logo/, entry);
    for (const entry of ['cli', 'claude-desktop', 'claude-vscode', 'remote', '', 'sdkish']) assert.match(b.hook({ CLAUDE_CODE_ENTRYPOINT: entry }), /Ask for the logo/, entry);
    assert.doesNotMatch(b.hook({}, { source: 'compact' }), /Ask for the logo/);
    for (const source of ['startup', 'resume', 'clear', undefined, 5]) assert.match(b.hook({}, { source }), /Ask for the logo/);
  });

  it('a prompt during the session never brings one up by itself', async () => {
    await b.set('Renew the certificate for the shop');
    const { spawnSync } = require('child_process');
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'hooks', 'prompt-recall.mjs')], {
      cwd: b.work, encoding: 'utf-8', env: b.env, input: JSON.stringify({ session_id: 's', prompt: 'renew the certificate for the shop please', cwd: b.work }),
    });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /certificate/);
  });

  it('the empty brain says nothing about reminders', () => {
    assert.equal(fs.readFileSync(path.join(b.dir, 'index.json'), 'utf-8'), EMPTY);
    assert.doesNotMatch(b.hook().replace(/brain[:-]remind/g, ''), /⏰|remind/i);
    assert.deepEqual(R.readReminders(b.dir, { index: b.index() }), { reminders: [], hidden: 0, skipped: 0, unsigned: 0 });
  });
});
