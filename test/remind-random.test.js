/**
 * `brain remind` against a simple model: a few hundred commands in random order,
 * and after each one the list has to say what the model says. The seeds are fixed;
 * for other ones: REMIND_SEEDS=7,8,9 node --test test/remind-random.test.js
 */

process.env.TZ = 'Europe/Amsterdam';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { throwaway } = require('./helpers/remind-brain');

const SEEDS = (process.env.REMIND_SEEDS || '1,2,3,4').split(',').map(Number);
const YEAR = new Date().getFullYear() + 1;
const two = (n) => String(n).padStart(2, '0');

describe('remind: long random runs against a model', () => {
  // The model is what a person would expect; it knows nothing of files.
  for (const seed of SEEDS) {
    it(`seed ${seed}: 250 commands, and list always says what the model says`, async () => {
      const mine = throwaway();
      let s = seed * 7919;
      const next = (n) => (s = (s * 1103515245 + 12345) % 2147483648) % n;
      const model = new Map();
      try {
        for (let step = 0; step < 250; step++) {
          const ids = [...model.keys()];
          const id = ids.length ? ids[next(ids.length)] : null;
          const m = model.get(id);
          const when = `${YEAR}-${two(1 + next(12))}-${two(1 + next(28))}T${two(next(24))}:30:00Z`;
          const what = id && next(10) > 1 ? ['done', 'cancel', 'reopen', 'snooze', 'snooze', 'forget', 'recall'][next(ids.length > 4 ? 7 : 5)] : 'add';
          if (what === 'add') {
            const dated = next(2);
            const r = await mine.run('add', '--project', `p${next(3)}`, ...(dated ? ['--at', when] : []), `s${step}`);
            model.set(r.id, { status: 'open', due: dated ? new Date(when).toISOString() : null });
          } else if (what === 'done') { await mine.run('done', id); m.status = 'done'; } else if (what === 'cancel') {
            await mine.run('cancel', id); if (m.status === 'open') m.status = 'cancelled';
          } else if (what === 'reopen') { await mine.run('reopen', id); m.status = 'open'; } else if (what === 'snooze') {
            if (m.status === 'open') { await mine.run('snooze', id, '--at', when); m.due = new Date(when).toISOString(); } else await assert.rejects(mine.run('snooze', id, '--at', when), /Reopen it first/);
          } else if (what === 'recall') mine.edit((all) => { all[id].access_count = 9; all[id].last_accessed = new Date().toISOString(); });
          else { mine.edit((all) => { delete all[id]; }); model.delete(id); }
          const got = Object.fromEntries((await mine.run('list', '--all')).reminders.map((r) => [r.id, { status: r.status, due: r.due }]));
          assert.deepEqual(got, Object.fromEntries(model), `step ${step}: ${what} ${id}`);
        }
        const open = (await mine.run('list')).reminders;
        const dues = open.map((r) => r.due).filter(Boolean);
        assert.deepEqual(dues, [...dues].sort());
        assert.ok(open.findIndex((r) => !r.due) === -1 || open.slice(dues.length).every((r) => !r.due), 'those without a date come last');
      } finally { mine.remove(); }
    });
  }
});
