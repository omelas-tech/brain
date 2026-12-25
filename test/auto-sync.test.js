/**
 * Automatic sync: the engine, on a simulated clock. Nothing here starts a
 * process or opens a connection; test/auto-sync-e2e.test.js does.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const auto = require('../src/auto-sync');
const cloud = require('../src/cloud-sync');

const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LINK = { api_url: 'https://store.example', access_token: 'secret-access', refresh_token: 'secret-refresh', brain_id: 'brain-1' };

let dir;
let clock;
const now = () => clock;
const file = (name) => path.join(dir, '.cloud', name);
const state = () => auto.readState(dir);
const setState = (s) => fs.writeFileSync(file('auto-state.json'), JSON.stringify(s));
const turnOn = (over = {}) => fs.writeFileSync(file('auto.json'), JSON.stringify({ enabled: true, brain_id: 'brain-1', api_url: LINK.api_url, ...over }));
const fail = (over) => Object.assign(new Error(over.message || 'nope'), over);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-auto-'));
  fs.writeFileSync(path.join(dir, 'index.json'), '{"memories":{}}');
  clock = Date.now() + DAY; // file times are real ones, so they read as long past
  cloud.writeConfig(dir, LINK);
  turnOn();
  setState({ last_check: clock, last_full: clock, last_success: clock });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Run the background process; `hook(ms)` runs during each of its waits. */
async function work({ results = [], hook, during, timing } = {}) {
  const calls = [];
  const out = await auto.runWorker(dir, {
    timing,
    now,
    sleep: async (ms) => { assert.ok(ms > 0 && ms <= 1000); clock += ms; if (hook) hook(clock); },
    sync: async (brainDir, opts) => {
      opts.before();
      clock += 1000; // an upload takes a moment, and changes can come in during it
      if (during) during(clock);
      calls.push({ at: clock - 1000, full: !opts.onlyIfRemoteChanged, strict: opts.strictLocal });
      const r = results.length ? results.shift() : { status: opts.onlyIfRemoteChanged ? 'unchanged' : 'uploaded' };
      if (typeof r === 'function') return r();
      if (r instanceof Error) throw r;
      return r;
    },
  });
  return { ...out, calls };
}

describe('automatic sync: the setting', () => {
  it('is off until it is turned on', () => {
    fs.rmSync(file('auto.json'));
    assert.equal(auto.mode(dir), 'off');
    assert.equal(auto.describe(dir), 'off');
    assert.equal(auto.attention(dir), null);
    let started = 0;
    for (const kind of ['write', 'read', 'start', 'end']) assert.equal(auto.trigger(dir, kind, { start: () => started++ }), false);
    assert.equal(started, 0);
    assert.equal(fs.existsSync(file('auto-pending.json')), false, 'and leaves no trace');
  });

  it('damaged or half-true settings count as off', () => {
    for (const text of ['', '{', 'null', '[]', '"on"', '{}', '{"enabled":"true"}', '{"enabled":1}']) {
      fs.writeFileSync(file('auto.json'), text);
      assert.equal(auto.mode(dir), 'off', text);
    }
  });

  it('belongs to one cloud brain: another brain or server is never synced into', () => {
    for (const change of [{ brain_id: 'brain-2' }, { api_url: 'https://elsewhere.example' }]) {
      cloud.writeConfig(dir, { ...LINK, ...change });
      assert.equal(auto.mode(dir), 'other_brain');
      assert.equal(auto.trigger(dir, 'write', { start: () => assert.fail('started') }), false);
      assert.equal(auto.attention(dir).kind, 'other_brain');
      assert.equal(auto.describe(dir), 'off for this brain');
    }
    cloud.writeConfig(dir, LINK); // and back
    assert.equal(auto.mode(dir), 'on');
  });

  it('a logout ends it, and nothing brings the credentials folder back', () => {
    cloud.logout(dir);
    assert.equal(auto.mode(dir), 'off');
    auto.trigger(dir, 'write', { start: () => assert.fail('started') });
    auto.noteSuccess(dir, { status: 'uploaded' });
    auto.noteFailure(dir, fail({ status: 500 }));
    assert.equal(auto.pause(dir, { reason: 'user' }), false);
    assert.equal(auto.resume(dir), 'off');
    assert.equal(fs.existsSync(path.join(dir, '.cloud')), false);
  });

  it('BRAIN_AUTO_SYNC=0 switches it off for one environment', () => {
    for (const v of ['0', 'false', 'OFF', 'no']) {
      assert.equal(auto.mode(dir, { BRAIN_AUTO_SYNC: v }), 'disabled', v);
      assert.equal(auto.trigger(dir, 'write', { env: { BRAIN_AUTO_SYNC: v }, start: () => assert.fail() }), false);
      assert.match(auto.describe(dir, { env: { BRAIN_AUTO_SYNC: v } }), /BRAIN_AUTO_SYNC/);
    }
    for (const v of ['', '1', 'true']) assert.equal(auto.mode(dir, { BRAIN_AUTO_SYNC: v }), 'on', v);
  });

  it('turning on syncs first, and stays off when that fails', async () => {
    fs.rmSync(file('auto.json'));
    await assert.rejects(auto.enable(dir, { sync: async () => { throw fail({ code: 'MASS_DELETION' }); } }));
    assert.equal(auto.mode(dir), 'off');
    let opts;
    const result = await auto.enable(dir, { sync: async (d, o) => { opts = o; return { status: 'merged' }; } });
    assert.equal(result.status, 'merged');
    assert.equal(opts.strictLocal, true);
    assert.equal(auto.mode(dir), 'on');
    assert.equal(auto.describe(dir), 'on, synced just now');
  });

  it('turning on needs a login, and the same login at the end', async () => {
    fs.rmSync(file('auto.json'));
    await assert.rejects(auto.enable(dir, { sync: async () => { cloud.writeConfig(dir, { ...LINK, brain_id: 'brain-2' }); return { status: 'in_sync' }; } }), /login changed/);
    assert.equal(auto.mode(dir), 'off');
    cloud.logout(dir);
    await assert.rejects(auto.enable(dir), /Not logged in/);
  });

  it('turning off removes what it kept, and only that', () => {
    auto.markPending(dir);
    assert.equal(auto.disable(dir), true);
    assert.equal(auto.disable(dir), false);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.cloud')), ['config.json']);
  });

  it('keeps its files private and free of credentials', { skip: process.platform === 'win32' }, () => {
    auto.trigger(dir, 'write', { start() {} });
    auto.noteFailure(dir, fail({ status: 500 }));
    for (const name of ['auto-pending.json', 'auto-state.json']) {
      assert.equal(fs.statSync(file(name)).mode & 0o777, 0o600);
      assert.ok(!fs.readFileSync(file(name), 'utf8').includes('secret'));
    }
  });
});

describe('automatic sync: what starts it', () => {
  it('knows which commands change a brain', () => {
    const is = (kind, ...cases) => { for (const c of cases) { const [cmd, ...a] = c.split(' '); assert.equal(auto.kindOf(cmd, a), kind, c); } };
    is('write', 'memorize', 'memorize --sync', 'supersede a --by b', 'pin x', 'unpin x', 'forget x --force', 'skill add s', 'skill remove s',
      'verify approve x', 'verify reject x', 'verify requeue x', 'audit --erase x', 'audit --window 7d --apply', 'port import --from markdown f',
      'remind Call --at 2027-01-04', 'remind add list', 'remind done x', 'remind cancel x', 'remind snooze x --in 3d', 'remind reopen x');
    is('read', 'recall q', 'reinforce x', 'read-memory --id x', 'session-start', 'review', 'skill list', 'skill', 'verify list', 'verify', 'audit', 'port export', 'episodes search x', 'remind list', 'remind list --due', 'remind show x');
    is(null, 'cloud sync', 'restore --list', 'install', 'import', 'keys show', 'nonsense', '--help');
  });

  it('a change always counts; reading looks for news every 15 minutes, a session start every 2', () => {
    const at = (kind, since) => auto.shouldStart(dir, kind, { now: clock + since });
    assert.equal(at('write', 0), true);
    assert.equal(at('end', 0), true);
    assert.equal(at('read', 15 * MIN - 1), false);
    assert.equal(at('read', 15 * MIN), true);
    assert.equal(at('start', 2 * MIN - 1), false);
    assert.equal(at('start', 2 * MIN), true);
    auto.markPending(dir, { at: clock });
    assert.equal(at('read', 0), true, 'something is still waiting to go up');
  });

  it('a clock that jumped does not silence it', () => {
    setState({ last_check: clock + 30 * DAY });
    assert.equal(auto.shouldStart(dir, 'read', { now: clock }), true);
    setState({ last_check: clock, next_attempt: clock + 30 * DAY, error: { kind: 'offline' } });
    assert.equal(auto.shouldStart(dir, 'write', { now: clock }), true);
  });

  it('starts one background process, however many commands run', () => {
    let started = 0;
    const start = () => { started++; fs.writeFileSync(file('auto-worker.lock'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 't' })); };
    for (let i = 0; i < 20; i++) auto.trigger(dir, 'write', { start, now: clock });
    assert.equal(started, 1);
    fs.writeFileSync(file('auto-worker.lock'), JSON.stringify({ pid: 2 ** 30, host: os.hostname(), token: 't' })); // it died
    assert.equal(auto.trigger(dir, 'write', { start, now: clock }), true);
  });

  it('never throws into the command it follows', () => {
    assert.equal(auto.trigger(dir, 'write', { start() { throw new Error('no more processes'); } }), false);
    assert.ok(auto.readPending(dir), 'but the change is remembered');
    fs.rmSync(path.join(dir, '.cloud'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.cloud'), 'not a folder');
    assert.equal(auto.trigger(dir, 'write'), false);
    assert.equal(auto.trigger('/nonexistent/brain', 'end'), false);
  });

  it('waits out a failure, longer each time, but tries again at the next session', () => {
    const waits = [];
    for (let i = 0; i < 9; i++) { auto.noteFailure(dir, fail({ code: 'ENOTFOUND' }), { now: clock }); waits.push((state().next_attempt - clock) / MIN); }
    assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
    assert.equal(auto.shouldStart(dir, 'write', { now: clock + 59 * MIN }), false);
    assert.equal(auto.shouldStart(dir, 'write', { now: clock + 60 * MIN }), true);
    assert.equal(auto.shouldStart(dir, 'start', { now: clock + MIN }), false);
    assert.equal(auto.shouldStart(dir, 'start', { now: clock + 2 * MIN }), true);
    assert.equal(auto.shouldStart(dir, 'end', { now: clock + 2 * MIN }), true);
  });

  it('does not hammer at something only the user can fix', () => {
    auto.noteFailure(dir, fail({ status: 413 }), { now: clock });
    for (const kind of ['write', 'read', 'start', 'end']) assert.equal(auto.shouldStart(dir, kind, { now: clock + 6 * HOUR - 1 }), false, kind);
    assert.equal(auto.shouldStart(dir, 'write', { now: clock + 6 * HOUR }), true);
  });

  it('honours Retry-After, within reason', () => {
    auto.noteFailure(dir, fail({ status: 429, retry_after: 600 }), { now: clock });
    assert.equal(state().next_attempt - clock, 10 * MIN);
    auto.noteFailure(dir, fail({ status: 429, retry_after: 1e9 }), { now: clock });
    assert.equal(state().next_attempt - clock, HOUR);
  });
});

describe('automatic sync: the background process', () => {
  it('uploads a change once it has been quiet for a minute', async () => {
    auto.markPending(dir, { at: clock });
    const began = clock;
    const { calls, syncs } = await work();
    assert.equal(syncs, 1);
    assert.deepEqual(calls, [{ at: began + MIN, full: true, strict: true }]);
    assert.equal(auto.readPending(dir), null);
    assert.equal(fs.existsSync(file('auto-worker.lock')), false);
    assert.equal(state().last_upload, began + MIN + 1000);
  });

  it('many changes become one upload, after the last of them', async () => {
    auto.markPending(dir, { at: clock });
    const began = clock;
    let n = 0;
    const { calls } = await work({ hook: (t) => { if (t - began >= (n + 1) * 20000 && n < 6) { n++; auto.markPending(dir, { at: t }); } } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].at, began + 120000 + MIN);
  });

  it('changes that never stop still go up every five minutes', async () => {
    auto.markPending(dir, { at: clock });
    const began = clock;
    const { calls } = await work({ hook: (t) => { if (t - began < 12 * MIN) auto.markPending(dir, { at: t }); }, during: (t) => { if (t - began < 12 * MIN) auto.markPending(dir, { at: t }); } });
    assert.equal(calls[0].at - began, 5 * MIN);
    assert.ok(calls.length >= 3 && calls.length <= 4, `${calls.length} uploads in 12 minutes`);
    for (let i = 1; i < calls.length; i++) assert.ok(calls[i].at - calls[i - 1].at >= 30000);
  });

  it('the end of a session cuts the wait short', async () => {
    auto.markPending(dir, { at: clock });
    const began = clock;
    const { calls } = await work({ hook: (t) => { if (t - began === 10000) auto.markPending(dir, { at: t, now: true }); } });
    assert.equal(calls[0].at, began + 10000);
  });

  it('many sessions ending together stay within the store\'s limit', async () => {
    const began = clock;
    auto.markPending(dir, { at: clock, now: true });
    const { calls } = await work({ hook: (t) => { if (t - began < 3 * MIN) auto.markPending(dir, { at: t, now: true }); }, during: (t) => { if (t - began < 3 * MIN) auto.markPending(dir, { at: t, now: true }); } });
    const inFirstMinute = calls.filter((c) => c.at - began < MIN).length;
    assert.ok(calls.length >= 4);
    assert.ok(inFirstMinute <= 2, `${inFirstMinute} uploads in a minute, 5 are allowed for all devices together`);
  });

  it('waits for an agent that edits the files directly', async () => {
    auto.markPending(dir, { at: clock });
    const touch = (t) => fs.utimesSync(path.join(dir, 'index.json'), t / 1000, t / 1000);
    const began = clock;
    const { calls } = await work({ hook: (t) => { if (t - began <= 90000) touch(t); } });
    assert.ok(calls[0].at - began >= 90000 + MIN - 1000);
  });

  it('a wrong clock delays an upload, never forever', async () => {
    auto.markPending(dir, { at: clock + 365 * DAY });
    setState({ last_upload: clock + 365 * DAY });
    const began = clock;
    const { calls } = await work();
    assert.equal(calls.length, 1);
    assert.ok(calls[0].at - began <= 5 * MIN + 1000);
  });

  it('a change made while it uploads is not lost', async () => {
    auto.markPending(dir, { at: clock });
    const { calls } = await work({ results: [() => { auto.markPending(dir, { at: clock }); return { status: 'uploaded' }; }] });
    assert.equal(calls.length, 2);
    assert.equal(auto.readPending(dir), null);
  });

  it('a change made just as it finishes is not lost either', async () => {
    const real = fs.rmSync;
    let slipped = false;
    fs.rmSync = (f, ...rest) => {
      if (String(f).endsWith('auto-worker.lock') && !slipped) {
        slipped = true;
        // Exactly the gap: the lock is still held, so this trigger starts nothing.
        assert.equal(auto.trigger(dir, 'write', { start: () => assert.fail('started a second one') }), false);
      }
      return real(f, ...rest);
    };
    try {
      const { calls } = await work();
      assert.equal(calls.length, 2);
      assert.equal(calls[1].full, true);
      assert.equal(auto.readPending(dir), null);
    } finally { fs.rmSync = real; }
  });

  it('with nothing to upload it only asks whether there is news', async () => {
    const { calls } = await work();
    assert.deepEqual(calls.map((c) => c.full), [false]);
    assert.equal(state().last_upload, undefined);
  });

  it('usage counters go up after six hours where no hook reports a session end', async () => {
    setState({ last_full: clock - 6 * HOUR });
    assert.equal((await work()).calls[0].full, true);
    setState({ last_full: clock - 6 * HOUR + 1000 });
    assert.equal((await work()).calls[0].full, false);
  });

  it('a failure keeps the change, notes why, and stops', async () => {
    auto.markPending(dir, { at: clock });
    const { calls, reason } = await work({ results: [fail({ code: 'ECONNREFUSED' })] });
    assert.equal(calls.length, 1);
    assert.equal(reason, 'failed');
    assert.ok(auto.readPending(dir));
    assert.equal(state().error.kind, 'offline');
    assert.equal(fs.existsSync(file('auto-worker.lock')), false);
    clock += HOUR;
    await work();
    assert.equal(state().error, undefined);
    assert.equal(state().failures, undefined);
    assert.equal(auto.readPending(dir), null);
  });

  it('does nothing while another one is running, or when it is off or paused', async () => {
    fs.writeFileSync(file('auto-worker.lock'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 't' }));
    assert.deepEqual((({ ran, syncs, reason }) => ({ ran, syncs, reason }))(await work()), { ran: false, syncs: 0, reason: 'already_running' });
    fs.rmSync(file('auto-worker.lock'));
    auto.pause(dir, { reason: 'user', until: clock + HOUR });
    assert.equal((await work()).reason, 'off');
    auto.disable(dir);
    assert.equal((await work()).reason, 'off');
  });

  for (const [what, act] of [
    ['turned off', () => auto.disable(dir)],
    ['paused', () => auto.pause(dir, { reason: 'user', until: clock + HOUR })],
    ['logged out', () => cloud.logout(dir)],
    ['switched to another brain', () => cloud.writeConfig(dir, { ...LINK, brain_id: 'brain-2' })],
  ]) {
    it(`stops without syncing when ${what} during the wait`, async () => {
      auto.markPending(dir, { at: clock });
      let n = 0;
      const { calls } = await work({ hook: () => { if (++n === 5) act(); } });
      assert.equal(calls.length, 0);
    });
  }

  it('stops when paused while it waited for another sync to finish', async () => {
    auto.markPending(dir, { at: clock });
    let reached = false;
    const out = await auto.runWorker(dir, {
      now, sleep: async (ms) => { clock += ms; },
      sync: async (d, o) => { auto.pause(dir, { reason: 'restore' }); o.before(); reached = true; },
    });
    assert.equal(reached, false);
    assert.equal(out.reason, 'off');
    assert.equal(state().error, undefined, 'being called off is not a failure');
    assert.ok(auto.readPending(dir));
  });

  it('gives up its turn after half an hour', async () => {
    auto.markPending(dir, { at: clock });
    const began = clock;
    const { reason } = await work({ hook: (t) => auto.markPending(dir, { at: t }), during: (t) => auto.markPending(dir, { at: t }) });
    assert.equal(reason, 'lifetime');
    assert.ok(clock - began <= 36 * MIN);
    assert.ok(auto.readPending(dir), 'the next command carries on');
  });

  it('survives damaged notes and state', async () => {
    fs.writeFileSync(file('auto-pending.json'), '{"at":"soon"}');
    fs.writeFileSync(file('auto-state.json'), '[1,2');
    const { calls } = await work();
    assert.ok(calls.length >= 1);
    assert.ok(Number.isFinite(state().last_success));
  });
});

describe('automatic sync: pauses', () => {
  it('a timed pause ends by itself', () => {
    auto.pause(dir, { reason: 'user', until: clock + HOUR });
    assert.equal(auto.shouldStart(dir, 'write', { now: clock + HOUR - 1 }), false);
    assert.equal(auto.shouldStart(dir, 'write', { now: clock + HOUR }), true);
    assert.match(auto.describe(dir, { now: clock }), /^paused for 60 more minutes/);
    assert.equal(auto.attention(dir, { now: clock }), null, 'the user knows');
  });

  it('resume picks up what changed meanwhile', () => {
    auto.pause(dir, { reason: 'user', until: clock + HOUR });
    assert.equal(auto.resume(dir), 'resumed');
    assert.ok(auto.readPending(dir));
    assert.equal(state().paused, undefined);
  });

  it('after a restore only a sync the user runs starts it again', async () => {
    auto.pause(dir, { reason: 'restore' });
    auto.pause(dir, { reason: 'user', until: clock + MIN }); // a sleep cycle runs
    assert.equal(auto.resume(dir), 'restore');
    clock += DAY;
    for (const kind of ['write', 'read', 'start', 'end']) assert.equal(auto.shouldStart(dir, kind, { now: clock }), false, kind);
    assert.equal(auto.attention(dir, { now: clock }).kind, 'restored');
    auto.noteSuccess(dir, { status: 'uploaded' }); // a background sync that was already running
    assert.ok(state().paused);
    await auto.manual(dir, async () => ({ status: 'uploaded' }));
    assert.equal(state().paused, undefined);
    assert.equal(auto.attention(dir, { now: clock }), null);
  });

  it('a manual sync does not end the user\'s own pause', async () => {
    auto.pause(dir, { reason: 'user', until: clock + HOUR });
    await auto.manual(dir, async () => ({ status: 'in_sync' }));
    assert.ok(state().paused);
  });

  it('manual() clears the note, unless something changed meanwhile, and lets errors through', async () => {
    auto.markPending(dir);
    await auto.manual(dir, async () => { auto.markPending(dir); return { status: 'uploaded' }; });
    assert.ok(auto.readPending(dir));
    await auto.manual(dir, async () => ({ status: 'uploaded' }));
    assert.equal(auto.readPending(dir), null);
    await assert.rejects(auto.manual(dir, async () => { throw new Error('boom'); }), /boom/);
    auto.disable(dir);
    assert.equal(await auto.manual(dir, async () => 7), 7);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.cloud')), ['config.json']);
  });
});

describe('automatic sync: when it speaks up', () => {
  it('sorts failures into "needs you" and "will pass"', () => {
    const k = (e) => { const { kind, blocked } = auto.classify(e); return `${kind}${blocked ? '!' : ''}`; };
    const cases = [
      [{ code: 'NEEDS_LOGIN' }, 'login!'], [{ status: 401 }, 'login!'], [{ status: 403 }, 'login!'],
      [{ code: 'MASS_DELETION' }, 'deletions!'], [{ status: 409 }, 'deletions!'],
      [{ code: 'LOCAL_UNREADABLE' }, 'unreadable!'], [{ status: 413 }, 'storage!'], [{ status: 507 }, 'storage!'], [{ status: 404 }, 'brain_missing!'],
      [{ code: 'SYNC_BUSY' }, 'busy'], [{ code: 'LINK_CHANGED' }, 'busy'],
      [{ code: 'ENOTFOUND' }, 'offline'], [{ code: 'ECONNRESET' }, 'offline'], [{ message: 'Request timed out' }, 'offline'], [{ message: 'socket hang up' }, 'offline'],
      [{ status: 429 }, 'error'], [{ status: 500 }, 'error'], [{ status: 502 }, 'error'], [{}, 'error'], [null, 'error'], [undefined, 'error'],
    ];
    for (const [e, want] of cases) assert.equal(k(e), want, JSON.stringify(e));
  });

  it('says what to do for everything only the user can fix', () => {
    for (const e of [{ code: 'NEEDS_LOGIN' }, { status: 413 }, { status: 404 }, { code: 'MASS_DELETION' }, { code: 'LOCAL_UNREADABLE' }]) {
      auto.noteFailure(dir, fail(e), { now: clock });
      const a = auto.attention(dir, { now: clock });
      assert.match(a.message, /^Automatic sync stopped because /);
      assert.match(auto.describe(dir, { now: clock }), /^stopped, /);
    }
  });

  it('stays quiet about trouble that passes, until it has lasted three days', () => {
    auto.noteFailure(dir, fail({ code: 'ENOTFOUND' }), { now: clock });
    const first = clock;
    for (let i = 0; i < 50; i++) auto.noteFailure(dir, fail({ status: 500 }), { now: (clock += HOUR) });
    assert.equal(auto.attention(dir, { now: first + 3 * DAY - 1 }), null);
    assert.match(auto.attention(dir, { now: first + 3 * DAY }).message, /has not worked for 3 days/);
    assert.match(auto.describe(dir, { now: first + HOUR }), /^on, .*will try again/);
    auto.noteSuccess(dir, { status: 'uploaded' }, { now: clock });
    assert.equal(auto.attention(dir, { now: first + 9 * DAY }), null);
  });

  it('mentions a conflict for a day, and where the other version is', () => {
    auto.noteSuccess(dir, { status: 'merged', report: { conflicts: 2 }, conflicts_dir: '/b/.cloud/conflicts/x' }, { now: clock });
    assert.match(auto.attention(dir, { now: clock }).message, /^2 memories were .*\/b\/\.cloud\/conflicts\/x/);
    // Which of the two is the later edit is not known, so the message does not say.
    assert.match(auto.attention(dir, { now: clock }).message, /One version of each was kept; the other is in /);
    assert.doesNotMatch(auto.attention(dir, { now: clock }).message, /newer/);
    assert.match(auto.describe(dir, { now: clock }), /^on, /);
    auto.noteSuccess(dir, { status: 'unchanged' }, { now: clock + HOUR });
    assert.ok(auto.attention(dir, { now: clock + HOUR }), 'the next sync does not hide it');
    assert.equal(auto.attention(dir, { now: clock + DAY }), null);
    auto.noteSuccess(dir, { status: 'merged', report: { conflicts: 1 } }, { now: clock });
    assert.match(auto.attention(dir, { now: clock }).message, /^1 memory was /);
  });

  it('never stores more than the start of an error message', () => {
    auto.noteFailure(dir, fail({ message: 'x'.repeat(5000) }));
    assert.equal(state().error.message.length, 300);
    auto.noteFailure(dir, 'just a string');
    assert.equal(state().error.message, 'just a string');
  });

  it('describes the last sync in words', () => {
    const d = (ms) => { setState({ last_success: clock - ms }); return auto.describe(dir, { now: clock }); };
    assert.equal(d(0), 'on, synced just now');
    assert.equal(d(-HOUR), 'on, synced just now');
    assert.equal(d(MIN), 'on, synced 1 minute ago');
    assert.equal(d(59 * MIN), 'on, synced 59 minutes ago');
    assert.equal(d(HOUR), 'on, synced 1 hour ago');
    assert.equal(d(2 * DAY), 'on, synced 2 days ago');
    setState({});
    assert.equal(auto.describe(dir), 'on, not synced yet');
    auto.markPending(dir);
    assert.equal(auto.describe(dir), 'on, not synced yet, changes waiting');
    auto.pause(dir, { reason: 'restore' });
    assert.equal(auto.describe(dir), 'paused, not synced yet');
  });
});
