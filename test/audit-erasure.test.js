// Erasure in the audit trail and across sync.
//
// `/brain:forget --deep` removes a memory everywhere, but audit.log is
// append-only and travels with every sync. These tests pin down that an
// erased memory's title and path leave the trail on this device, stay out
// after a merge with a device or cloud copy that still holds the original
// lines, and that the memory itself is not taken back by a merge with no base.

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const {
  appendAudit, readAudit, recordErasure, redactRecord, redactText, erasedIdsIn, contentFields,
} = require('../src/audit');
const merge = require('../src/cloud-merge');

const AUDIT_CLI = path.join(__dirname, '..', 'bin', 'audit.js');

let dirs = [];
function tmp(label) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `brain-erase-${label}-`));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

const writeJSON = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2)); };
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf-8'));
const auditText = (dir) => { try { return fs.readFileSync(path.join(dir, 'audit.log'), 'utf-8'); } catch { return ''; } };

/** A brain with the given memory ids, each with a memorize record in audit.log. */
function brain(label, ids) {
  const d = tmp(label);
  const memories = {};
  for (const id of ids) {
    const rel = `personal/${id}-secret-title.md`;
    fs.mkdirSync(path.join(d, 'personal'), { recursive: true });
    fs.writeFileSync(path.join(d, rel), `---\nid: ${id}\n---\nbody of ${id}\n`);
    memories[id] = {
      path: rel, title: `Secret title ${id}`, type: 'learning',
      created: '2026-06-01T00:00:00.000Z', last_accessed: '2026-06-01T00:00:00.000Z',
    };
    appendAudit(d, { ts: '2026-06-01T00:00:00.000Z', event: 'memorize', id, title: memories[id].title, path: rel, origin: 'user' });
  }
  writeJSON(path.join(d, 'index.json'), { version: 1, memories });
  return d;
}

/** What `/brain:forget --deep` does to the memory itself: gone, nothing archived. */
function deepErase(dir, id, { ledger = true, trail = true } = {}) {
  const index = readJSON(path.join(dir, 'index.json'));
  fs.rmSync(path.join(dir, index.memories[id].path));
  delete index.memories[id];
  writeJSON(path.join(dir, 'index.json'), index);
  if (ledger) writeJSON(path.join(dir, '_erased.json'), { version: 1, erasures: [{ erased_id: id, erased_date: '2026-12-08T00:00:00.000Z' }] });
  if (trail) recordErasure(dir, id);
}

const ids = (dir) => Object.keys(readJSON(path.join(dir, 'index.json')).memories).sort();
const mergeInto = (local, remote, base) => merge.applyPlan(merge.planMerge({ localDir: local, remoteDir: remote, base }));

describe('audit: redaction helpers', () => {
  it('redactRecord drops title and path, keeps key order, and marks the record', () => {
    const rec = { ts: 't', event: 'memorize', id: 'mem_a', path: 'p', title: 'x', origin: 'user' };
    assert.deepEqual(Object.keys(redactRecord(rec)), ['ts', 'event', 'id', 'origin', 'redacted']);
    const plain = { ts: 't', event: 'supersede', id: 'mem_a' };
    assert.equal(redactRecord(plain), plain, 'nothing to strip: same object');
  });

  it('redactText is deterministic, so two devices produce identical lines', () => {
    const line = JSON.stringify({ ts: 't', event: 'memorize', id: 'mem_a', title: 'x', path: 'p' });
    const set = new Set(['mem_a']);
    assert.equal(redactText(line, set), redactText(line, set));
    assert.equal(redactText('not json', set), 'not json');
    assert.equal(redactText(line, new Set(['mem_b'])), line);
  });

  it('contentFields names a sensitive memory by id only', () => {
    assert.deepEqual(contentFields({ title: 't', path: 'p' }), { title: 't', path: 'p' });
    assert.deepEqual(contentFields({ title: 't', path: 'p', sensitivity: 'standard' }), { title: 't', path: 'p' });
    assert.deepEqual(contentFields({ title: 't', path: 'p', sensitivity: 'sensitive' }), {});
  });
});

describe('audit: recordErasure', () => {
  it('strips only the erased memory and appends an erase event with the id alone', () => {
    const d = brain('one', ['mem_a', 'mem_b']);
    appendAudit(d, { ts: '2026-07-01T00:00:00.000Z', event: 'forget', id: 'mem_a', title: 'Secret title mem_a', path: 'personal/mem_a-secret-title.md' });
    const { redacted } = recordErasure(d, 'mem_a', { title: 'must not land', reason: 'user request' });
    assert.equal(redacted, 2);
    const text = auditText(d);
    assert.ok(!text.includes('Secret title mem_a'));
    assert.ok(!text.includes('mem_a-secret-title'));
    assert.ok(!text.includes('must not land'));
    assert.ok(text.includes('Secret title mem_b'), 'other memories keep their trail');
    const last = readAudit(d).pop();
    assert.equal(last.event, 'erase');
    assert.equal(last.id, 'mem_a');
    assert.equal(last.reason, 'user request');
    assert.deepEqual([...erasedIdsIn(text)], ['mem_a']);
  });

  it('works with no audit log yet', () => {
    const d = tmp('empty');
    assert.deepEqual(recordErasure(d, 'mem_x'), { redacted: 0 });
    assert.equal(readAudit(d)[0].event, 'erase');
  });

  it('is exposed as `brain audit --erase <id>`', () => {
    const home = tmp('home');
    const brainDir = path.join(home, '.brain');
    fs.mkdirSync(brainDir);
    writeJSON(path.join(brainDir, 'index.json'), { version: 1, memories: {} });
    appendAudit(brainDir, { event: 'memorize', id: 'mem_a', title: 'Secret' });
    const out = JSON.parse(execFileSync('node', [AUDIT_CLI, '--erase', 'mem_a'], {
      env: { ...process.env, HOME: home, USERPROFILE: home, BRAIN_DIR: brainDir }, encoding: 'utf-8',
    }));
    assert.deepEqual(out, { erased: 'mem_a', redacted_records: 1 });
    assert.ok(!auditText(brainDir).includes('Secret'));
  });

  it('`brain audit --erase` refuses a memory that is still in the index', () => {
    const home = tmp('home-live');
    const brainDir = path.join(home, '.brain');
    fs.mkdirSync(brainDir);
    writeJSON(path.join(brainDir, 'index.json'), { version: 1, memories: { mem_live: { title: 'Live' } } });
    appendAudit(brainDir, { event: 'memorize', id: 'mem_live', title: 'Live' });
    const before = auditText(brainDir);
    for (const id of ['mem_live']) {
      const r = spawnSync('node', [AUDIT_CLI, '--erase', id], {
        env: { ...process.env, HOME: home, USERPROFILE: home, BRAIN_DIR: brainDir }, encoding: 'utf-8',
      });
      assert.equal(r.status, 1, id);
      assert.match(JSON.parse(r.stderr).error, /still exists/);
    }
    assert.equal(auditText(brainDir), before, 'no erase event, nothing redacted');
  });

  it('`brain audit` refuses a --window or --max-apply value it cannot read', () => {
    const home = tmp('home-args');
    const brainDir = path.join(home, '.brain');
    fs.mkdirSync(brainDir);
    writeJSON(path.join(brainDir, 'index.json'), { version: 1, memories: {} });
    const run = (...args) => spawnSync('node', [AUDIT_CLI, ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home, BRAIN_DIR: brainDir }, encoding: 'utf-8',
    });
    for (const args of [['--window', 'abc'], ['--window', '0'], ['--window', '1.5h'], ['--window', '30m'], ['--window'],
      ['--apply', '--max-apply', '0'], ['--max-apply', 'many']]) {
      const r = run(...args);
      assert.equal(r.status, 1, args.join(' '));
      assert.match(JSON.parse(r.stderr).error, /--window needs|--max-apply needs/);
    }
    assert.equal(JSON.parse(run('--window', '7d').stdout).window_hours, 168);
    assert.equal(run('--apply', '--max-apply', '5').status, 0);
  });
});

describe('cloud merge: erased memories stay erased', () => {
  it('a deep-erased memory is not taken back by a merge with no base', () => {
    const local = brain('l', ['mem_a', 'mem_b']);
    const remote = tmp('r');
    fs.cpSync(local, remote, { recursive: true });
    deepErase(local, 'mem_a');
    mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_b']);
    assert.ok(!fs.existsSync(path.join(local, 'personal/mem_a-secret-title.md')));
  });

  it('the erase event alone (no _erased.json, as with --no-trace) also holds', () => {
    const local = brain('l', ['mem_a', 'mem_b']);
    const remote = tmp('r');
    fs.cpSync(local, remote, { recursive: true });
    deepErase(local, 'mem_a', { ledger: false });
    mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_b']);
  });

  it('an erasure recorded only in _erased.json (before erase events existed) also holds', () => {
    const local = brain('l', ['mem_a', 'mem_b']);
    const remote = tmp('r');
    fs.cpSync(local, remote, { recursive: true });
    deepErase(local, 'mem_a', { trail: false });
    mergeInto(local, remote, null);
    assert.deepEqual(ids(local), ['mem_b']);
    const text = auditText(local);
    assert.ok(!text.includes('Secret title mem_a'), 'the remote original line is redacted on the way in');
    const erase = readAudit(local).filter((r) => r.event === 'erase');
    assert.deepEqual(erase.map((r) => [r.id, r.source]), [['mem_a', 'erased_ledger']], 'the ledger erasure gains an erase event, so other devices learn it');
  });

  it('the other side\'s original audit lines do not bring the erased title back', () => {
    const local = brain('l', ['mem_a', 'mem_b']);
    const remote = tmp('r');
    fs.cpSync(local, remote, { recursive: true });
    const base = merge.manifestOf(merge.loadSide(local));
    appendAudit(remote, { ts: '2026-08-01T00:00:00.000Z', event: 'verify_approve', id: 'mem_a', title: 'Secret title mem_a' });
    deepErase(local, 'mem_a');
    mergeInto(local, remote, base);
    const text = auditText(local);
    assert.ok(!text.includes('Secret title mem_a'));
    assert.ok(!text.includes('mem_a-secret-title'));
    assert.ok(text.includes('"verify_approve"'), 'the event itself is kept, redacted');
    assert.ok(text.includes('Secret title mem_b'));
  });

  it('an erase event that arrives from the other side redacts this device\'s log', () => {
    const local = brain('l', ['mem_a', 'mem_b']);
    const remote = tmp('r');
    fs.cpSync(local, remote, { recursive: true });
    const base = merge.manifestOf(merge.loadSide(local));
    deepErase(remote, 'mem_a');
    mergeInto(local, remote, base);
    assert.ok(!auditText(local).includes('Secret title mem_a'));
  });

  it('merging twice changes nothing more (the redacted logs converge)', () => {
    const local = brain('l', ['mem_a', 'mem_b']);
    const remote = tmp('r');
    fs.cpSync(local, remote, { recursive: true });
    deepErase(local, 'mem_a');
    mergeInto(local, remote, null);
    const once = auditText(local);
    const remoteText = auditText(remote);
    assert.equal(merge.mergeAuditLog(once, remoteText, []), null);
  });
});
