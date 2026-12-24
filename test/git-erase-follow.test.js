/**
 * A memory erased for good on one computer: the others follow at their next pull.
 * On its own because it is slow on Windows, and files run side by side.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const git = require('../src/git-sync');
const {
  setup, teardown, readJSON, has, computer, add, forget, ids, ok, sent, SECRET, inGit, repoOf,
  remoteHolds, repoHolds, filesHold, erase, shareSecret,
} = require('./git-computers');

beforeEach(() => { setup(); });
afterEach(teardown);

describe('an erased memory leaves the history of the other computers too', () => {
  for (const how of ['nothing of its own', 'unpushed work', 'a refused push', 'a status check in between', 'a fetch outside brain', 'a fetch by an older version', 'the memory in its archive']) {
    it(`another computer follows: with ${how}`, () => {
      const { a, b } = shareSecret();
      if (how === 'the memory in its archive') forget(b, 'mem_shared');
      else if (how !== 'nothing of its own') add(b, 'mem_from_b');
      erase(a, 'mem_shared');
      forget(a, 'mem_other');
      add(a, 'mem_from_a');
      assert.equal(git.push(a).history, 'replaced');
      if (how === 'a refused push') assert.equal(git.push(b).pushed, false);
      if (how === 'a status check in between') assert.ok(git.getStatus(b).behind > 0);
      if (how.startsWith('a fetch')) inGit(repoOf(b), ['fetch', '-q', 'origin']);
      if (how === 'a fetch by an older version') inGit(repoOf(b), ['update-ref', '-d', 'refs/brain/shared']);

      ok(git.pull(b, null, { allowDeletions: true }));
      const own = !['nothing of its own', 'the memory in its archive'].includes(how) ? ['mem_from_b'] : [];
      assert.deepEqual(ids(b), ['mem_from_a', ...own], 'its own work stays, and what was forgotten there is still seen as forgotten');
      assert.deepEqual(filesHold(b, SECRET), [], 'no file has it, the archive included');
      assert.ok(!has(b, '.sync/backups'), 'and no backup, which is compressed');
      assert.ok(!readJSON(b, '_archived/index.json').memories.mem_shared);
      assert.ok(!repoHolds(b, SECRET), 'nor the old history here');

      git.push(b);
      assert.ok(!remoteHolds(SECRET), 'and it does not bring the old history back');
      ok(git.pull(a));
      assert.deepEqual(ids(a), ids(b));
      add(a, 'mem_more');
      assert.equal(sent(git.push(a)).history, undefined);
    });
  }

  it('another computer follows: with its sync set up again', () => {
    const { a, b } = shareSecret();
    add(b, 'mem_from_b');
    erase(a, 'mem_shared');
    sent(git.push(a));
    fs.rmSync(repoOf(b), { recursive: true });
    ok(git.pull(b));
    assert.deepEqual(ids(b), ['mem_from_b', 'mem_other']);
    assert.deepEqual(filesHold(b, SECRET), []);
    assert.ok(!has(b, '.sync/backups'), 'a backup is compressed, so it is checked by itself');
  });
});
