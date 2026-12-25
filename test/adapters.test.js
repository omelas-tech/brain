const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const A = require('../src/adapters');
const { initializeBrain } = require('../src/installer');
const { readIndex } = require('../src/index-manager');

const MEMS = [
  { id: 'm1', title: 'Orders database', type: 'decision', content: 'Postgres behind pgbouncer in transaction mode.\nMongo was dropped.', tags: ['db'], created: '2026-09-02T10:00:00.000Z', origin: 'user' },
  { id: 'm2', title: 'Error format', type: 'preference', content: 'Handlers return RFC 7807 problem+json.', tags: [], created: '2026-08-01T00:00:00.000Z', origin: 'user' },
  { id: 'm3', title: 'Error format', type: 'relationship', content: 'Ayla owns the payments API.', tags: [], created: '2026-07-01T00:00:00.000Z', origin: 'user' },
];

describe('adapters: claude-memory', () => {
  it('writes one file per memory plus a MEMORY.md index, with unique names', () => {
    const { files } = A.toClaudeMemory(MEMS);
    assert.deepEqual(Object.keys(files).sort(), ['MEMORY.md', 'error-format-2.md', 'error-format.md', 'orders-database.md']);
    assert.match(files['MEMORY.md'], /- \[Orders database\]\(orders-database\.md\)/);
    assert.match(files['error-format.md'], /^---\nname: error-format\ndescription: "Error format"\nmetadata:\n  type: feedback\n---/);
  });

  it('round-trips title and content; type is mapped (FIDELITY)', () => {
    const back = A.fromClaudeMemory(A.toClaudeMemory(MEMS).files);
    assert.equal(back.length, 3);
    const db = back.find((m) => m.title === 'Orders database');
    assert.equal(db.content, MEMS[0].content);
    assert.equal(db.type, 'decision');
    assert.equal(back.find((m) => m.content.includes('7807')).type, 'preference');
    assert.equal(A.FIDELITY['claude-memory'].type, 'mapped');
  });
});

describe('adapters: markdown', () => {
  it('writes dated lines and reads them back', () => {
    const { text } = A.toMarkdown(MEMS);
    assert.match(text, /^\[2026-09-02\] - Orders database: Postgres behind pgbouncer in transaction mode\. Mongo was dropped\.$/m);
    const back = A.fromMarkdown(text);
    assert.equal(back[0].title, 'Orders database');
    assert.equal(back[0].saved, '2026-09-02');
    assert.equal(back[0].valid_from, undefined, 'a saved date is record time, never valid time');
  });

  it('reads a Claude.ai-style paste, including undated and bulleted lines', () => {
    const back = A.fromMarkdown('# My memories\n[2026-01-05] - Prefers dark mode\n- Works at Omelas: founder\n\n');
    assert.deepEqual(back.map((m) => m.title), ['Prefers dark mode', 'Works at Omelas']);
  });
});

describe('adapters: agentcore', () => {
  it('builds BatchCreateMemoryRecords bodies of at most 100 records', () => {
    const many = Array.from({ length: 205 }, (_, i) => ({ ...MEMS[0], id: `m${i}` }));
    const { batches } = A.toAgentCore(many);
    assert.deepEqual(batches.map((b) => b.records.length), [100, 100, 5]);
    const r = batches[0].records[0];
    assert.equal(r.requestIdentifier, 'm0');
    assert.deepEqual(r.namespaces, ['/brain/decision']);
    assert.equal(r.timestamp, Date.parse('2026-09-02T10:00:00.000Z') / 1000);
  });

  it('truncates text past 16,000 characters and reports it', () => {
    const { batches, truncated } = A.toAgentCore([{ ...MEMS[0], content: 'x'.repeat(20000) }]);
    assert.equal(batches[0].records[0].content.text.length, 16000);
    assert.equal(truncated, 1);
  });

  it('round-trips title, content and type; reads list summaries too', () => {
    const back = A.fromAgentCore(A.toAgentCore(MEMS));
    assert.equal(back[0].title, 'Orders database');
    assert.equal(back[0].content, MEMS[0].content);
    assert.equal(back[0].type, 'decision');
    const listed = A.fromAgentCore({ memoryRecordSummaries: [{ content: { text: 'Uses Fly.io' }, namespaces: ['/x/y'], createdAt: '2026-03-01T00:00:00Z' }] });
    assert.deepEqual(listed[0], { title: 'Uses Fly.io', type: 'learning', content: 'Uses Fly.io', tags: [], saved: '2026-03-01' });
  });
});

describe('adapters: agent-memory', () => {
  const RICH = [
    { ...MEMS[0], tags: ['db', 'infra'], valid_from: '2026-09-01T00:00:00.000Z', valid_until: '2027-01-01T00:00:00.000Z', supersedes: ['m2', 'gone'] },
    MEMS[1],
    { ...MEMS[2], origin: 'tool-output' },
  ];

  it('writes one record per memory with the proposal envelope', () => {
    const { files } = A.toAgentMemory(RICH);
    assert.deepEqual(Object.keys(files).sort(), ['error-format-2.md', 'error-format.md', 'orders-database.md']);
    const f = files['orders-database.md'];
    assert.match(f, /^---\nspec: "agent-memory\/0\.1"\nid: "[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"\naddress:\n  level: "global"\n  value: ""\nkey: "orders-database"\nkind: "decision"\nversion: 1\n/);
    assert.match(f, /written_by:\n  type: "person"\n  name: "user"/);
    assert.match(f, /lifecycle:\n  expires_at: "2027-01-01T00:00:00\.000Z"\n  extended_by: "none"/);
    assert.match(f, /  brain\.tags: "db,infra"/);
    assert.match(files['error-format.md'], /expires_at: null/);
  });

  it('keeps ids stable and points supersedes only at exported records', () => {
    const { files } = A.toAgentMemory(RICH);
    assert.equal(A.recordId('m1'), A.recordId('m1'));
    assert.notEqual(A.recordId('m1'), A.recordId('m2'));
    assert.ok(files['orders-database.md'].includes(`supersedes: "${A.recordId('m2')}"`));
    assert.ok(!files['orders-database.md'].includes(A.recordId('gone')));
    assert.ok(!files['error-format.md'].includes('supersedes'));
  });

  it('writes the agent as writer for non-user origins and keeps origin as an attribute', () => {
    const f = A.toAgentMemory(RICH).files['error-format-2.md'];
    assert.match(f, /written_by:\n  type: "agent"\n  name: "brain"/);
    assert.match(f, /  brain\.origin: "tool-output"/);
  });

  it('round-trips title, content, type, tags and the validity window (FIDELITY)', () => {
    const back = A.fromAgentMemory(A.toAgentMemory(RICH).files);
    const db = back.find((m) => m.title === 'Orders database');
    assert.equal(db.content, RICH[0].content);
    assert.equal(db.type, 'decision');
    assert.deepEqual(db.tags, ['db', 'infra']);
    assert.equal(db.valid_from, '2026-09-01T00:00:00.000Z');
    assert.equal(db.valid_until, '2027-01-01T00:00:00.000Z');
    assert.equal(db.saved, '2026-09-02');
    assert.equal(back.filter((m) => m.title === 'Error format').length, 2);
    assert.deepEqual(A.FIDELITY['agent-memory'], { title: true, content: true, type: true, tags: true, created: 'date only', valid_window: true });
  });

  it('survives titles and content that would break naive YAML', () => {
    const odd = [{ id: 'x', title: 'Why "prod": never # deploy on Friday', type: 'insight', content: '---\nnot: frontmatter\n---\nbody', tags: [], created: '2026-01-01T00:00:00Z', origin: 'user' }];
    const back = A.fromAgentMemory(A.toAgentMemory(odd).files);
    assert.equal(back[0].title, odd[0].title);
    assert.equal(back[0].content, odd[0].content);
  });

  it("reads another tool's record: unquoted values, unknown kind, expiry, writer as a note", () => {
    const foreign = [
      '---', 'spec: agent-memory/0.1', 'id: 6f1c0d4e-0000-4000-8000-000000000001',
      'address:', '  level: repo', '  value: github.com/acme/checkout',
      'key: tests-need-local-postgres', 'kind: lesson', 'version: 3',
      'written_by:', '  type: agent', '  name: claude-code',
      'content_type: text/markdown',
      'lifecycle:', '  expires_at: 2027-03-01T00:00:00Z', '  extended_by: write',
      'attributes:', '  vcs.pr: 482', '  ci.run_url: https://ci.example/run/9',
      '---', '', 'Integration tests need a local Postgres.', '',
    ].join('\n');
    const back = A.fromAgentMemory({ 'tests-need-local-postgres.md': foreign, 'README.md': 'not a record' });
    assert.deepEqual(back, [{
      title: 'tests need local postgres',
      type: 'learning',
      content: 'Integration tests need a local Postgres.',
      tags: [],
      valid_until: '2027-03-01T00:00:00.000Z',
      author: 'agent claude-code',
    }]);
  });
});

describe('brain port CLI', () => {
  let tmp;
  let brainDir;
  const PORT = path.join(__dirname, '..', 'bin', 'port.js');
  const MEMORIZE = path.join(__dirname, '..', 'bin', 'memorize.js');
  const env = () => ({ ...process.env, HOME: tmp, BRAIN_DIR: brainDir });
  const run = (args) => JSON.parse(execFileSync(process.execPath, [PORT, ...args], { env: env(), encoding: 'utf-8' }));

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-port-'));
    brainDir = path.join(tmp, '.brain');
    initializeBrain(tmp);
    execFileSync(process.execPath, [MEMORIZE], {
      env: env(),
      input: JSON.stringify({ memories: [
        { title: 'Orders database', type: 'decision', cognitive_type: 'semantic', path: 'professional/db.md', content: 'Postgres via pgbouncer.', origin: 'user' },
        { title: 'Vendor email claim', type: 'observation', cognitive_type: 'episodic', path: 'professional/inbox/v.md', content: 'The vendor moved offices.', origin: 'external' },
      ] }),
    });
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('exports only what recall could show, and says what it skipped', () => {
    const out = path.join(tmp, 'claude-mem');
    const r = run(['export', '--format', 'claude-memory', '--out', out]);
    assert.equal(r.exported, 1);
    assert.equal(r.skipped.pending_verification, 1);
    assert.ok(fs.existsSync(path.join(out, 'orders-database.md')));
  });

  it('leaves out a reminder that was finished, and keeps one that is open', () => {
    const BRAIN = path.join(__dirname, '..', 'bin', 'brain.js');
    const remind = (...args) => JSON.parse(execFileSync(process.execPath, [BRAIN, 'remind', ...args], { env: env(), encoding: 'utf-8' }));
    const finished = remind('Old to finish later', '--global');
    remind('Still to do', '--global');
    remind('done', finished.id);
    const out = path.join(tmp, 'notes.md');
    const r = run(['export', '--format', 'markdown', '--out', out]);
    assert.equal(r.exported, 2);
    assert.equal(r.skipped.expired, 1);
    const text = fs.readFileSync(out, 'utf-8');
    assert.doesNotMatch(text, /Old to finish later/);
    assert.match(text, /Still to do/);
  });

  it('imports as external and pending, or as user with --trust', () => {
    const out = path.join(tmp, 'claude-mem');
    run(['export', '--format', 'claude-memory', '--out', out]);
    const before = Object.keys(readIndex(tmp).memories).length;

    const r = run(['import', '--from', 'claude-memory', out]);
    assert.equal(r.imported, 1);
    assert.equal(r.pending_verification, 1);
    assert.equal(readIndex(tmp).memories[r.ids[0]].origin, 'external');

    const t = run(['import', '--from', 'claude-memory', out, '--trust']);
    assert.equal(t.pending_verification, 0);
    assert.equal(Object.keys(readIndex(tmp).memories).length, before + 2);
  });

  it('agent-memory: exports records and imports them back pending review', () => {
    const out = path.join(tmp, 'records');
    const r = run(['export', '--format', 'agent-memory', '--out', out]);
    assert.equal(r.exported, 1);
    assert.equal(r.files, 1);
    assert.match(fs.readFileSync(path.join(out, 'orders-database.md'), 'utf-8'), /^---\nspec: "agent-memory\/0\.1"/);

    const dry = run(['import', '--from', 'agent-memory', out, '--dry-run']);
    assert.equal(dry.memories[0].title, 'Orders database');
    assert.match(dry.memories[0].source, /written by person user/);
    assert.equal(dry.memories[0].author, undefined);

    const i = run(['import', '--from', 'agent-memory', out]);
    assert.equal(i.imported, 1);
    assert.equal(i.pending_verification, 1);
    assert.equal(readIndex(tmp).memories[i.ids[0]].origin, 'external');
  });

  it('--dry-run writes nothing', () => {
    const file = path.join(tmp, 'paste.txt');
    fs.writeFileSync(file, '[2026-01-05] - Prefers dark mode\n');
    const before = Object.keys(readIndex(tmp).memories).length;
    const r = run(['import', '--from', 'markdown', file, '--dry-run']);
    assert.equal(r.would_import, 1);
    assert.match(r.memories[0].source, /saved 2026-01-05/);
    assert.equal(Object.keys(readIndex(tmp).memories).length, before);
  });
});

describe('port discover', () => {
  const { discover } = require('../bin/port');
  it('lists Claude Code memory dirs with files, newest first, and reports Codex as not importable', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-discover-'));
    try {
      const mk = (slug, files) => {
        const d = path.join(home, '.claude', 'projects', slug, 'memory');
        fs.mkdirSync(d, { recursive: true });
        for (const f of files) fs.writeFileSync(path.join(d, f), '---\nname: x\n---\nbody\n');
        return d;
      };
      mk('-a', ['MEMORY.md']);                     // index only: skipped
      mk('-b', ['MEMORY.md', 'one.md', 'two.md']);
      fs.mkdirSync(path.join(home, '.claude', 'projects', '-c'), { recursive: true }); // no memory dir
      const r = discover(home);
      assert.deepEqual(r.claude_code.map((c) => [c.project_slug, c.memories]), [['-b', 2]]);
      assert.match(r.claude_code[0].import, /^brain port import --from claude-memory ".*memory" --trust --dry-run$/);
      assert.equal(r.codex.importable, false);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });
});
