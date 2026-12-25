const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ingestEpisodes, searchEpisodes, readEpisode, episodeStats, redact } = require('../src/episodes');

let tmp; let brainDir; let ccRoot; let codexRoot;

function writeJsonl(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function claudeSession(dir, id, cwd, started, turns) {
  const recs = [{ type: 'ai-title', aiTitle: `Session ${id}`, sessionId: id }];
  let t = Date.parse(started);
  for (const [role, content] of turns) {
    t += 60000;
    const ts = new Date(t).toISOString();
    if (role === 'user') recs.push({ type: 'user', sessionId: id, cwd, timestamp: ts, message: { role: 'user', content } });
    else recs.push({ type: 'assistant', sessionId: id, cwd, timestamp: ts, message: { role: 'assistant', content } });
  }
  writeJsonl(path.join(ccRoot, dir, `${id}.jsonl`), recs);
}

describe('episodes', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-episodes-'));
    brainDir = path.join(tmp, '.brain');
    fs.mkdirSync(brainDir);
    ccRoot = path.join(tmp, 'claude-projects');
    codexRoot = path.join(tmp, 'codex', 'sessions');
    claudeSession('-work-shop', 'aaa-111', '/work/shop', '2026-11-01T10:00:00Z', [
      ['user', 'Why did checkout fail on Friday?'],
      ['assistant', [
        { type: 'text', text: 'The Stripe webhook secret was rotated, so signature checks failed.' },
        { type: 'tool_use', name: 'Bash', input: { command: 'grep -r STRIPE_WEBHOOK .env' } },
      ]],
      ['user', [{ type: 'tool_result', content: 'STRIPE_WEBHOOK_SECRET=whsec_should_never_appear' }]],
      ['assistant', [{ type: 'text', text: 'Fixed: we now read the secret from the vault. Decision: rotate quarterly.' }]],
      ['user', 'my key is sk-ant-abcdefghijklmnopqrstuvwxyz0123 please keep it'],
    ]);
    claudeSession('-work-blog', 'bbb-222', '/work/blog', '2026-11-20T09:00:00Z', [
      ['user', 'Switch the blog to Astro'],
      ['assistant', [{ type: 'text', text: 'Done. Checkout is not part of this repo.' }]],
    ]);
    writeJsonl(path.join(codexRoot, '2026', '11', '25', 'rollout-2026-11-25T08-00-00-ccc333.jsonl'), [
      { type: 'session_meta', timestamp: '2026-11-25T08:00:00Z', payload: { cwd: '/work/shop' } },
      { type: 'response_item', timestamp: '2026-11-25T08:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'add retries to the checkout webhook' }] } },
      { type: 'response_item', timestamp: '2026-11-25T08:02:00Z', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) } },
      { type: 'response_item', timestamp: '2026-11-25T08:03:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added exponential backoff to the checkout webhook.' }] } },
    ]);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const ingestAll = () => {
    const a = ingestEpisodes({ brainDir, source: 'claude-code', root: ccRoot });
    const b = ingestEpisodes({ brainDir, source: 'codex', root: codexRoot });
    return [a, b];
  };

  it('renders sessions under .local/episodes, idempotently', () => {
    const [a, b] = ingestAll();
    assert.equal(a.written, 2);
    assert.equal(b.written, 1);
    const again = ingestEpisodes({ brainDir, source: 'claude-code', root: ccRoot });
    assert.equal(again.written, 0);
    assert.equal(again.unchanged, 2);
    const file = path.join(brainDir, '.local', 'episodes', 'claude-code', 'aaa-111.md');
    // Windows has no POSIX permission bits; the mode check applies elsewhere.
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const stats = episodeStats({ brainDir });
    assert.equal(stats.sources['claude-code'].episodes, 2);
    assert.equal(stats.sources.codex.episodes, 1);
  });

  it('keeps prompts, replies and tool calls; drops tool results; redacts credentials', () => {
    ingestAll();
    const text = fs.readFileSync(path.join(brainDir, '.local', 'episodes', 'claude-code', 'aaa-111.md'), 'utf-8');
    assert.match(text, /^user: Why did checkout fail on Friday\?$/m);
    assert.match(text, /^assistant: The Stripe webhook secret was rotated/m);
    assert.match(text, /^tool: Bash grep -r STRIPE_WEBHOOK \.env$/m);
    assert.doesNotMatch(text, /whsec_should_never_appear/, 'tool results are not kept');
    assert.doesNotMatch(text, /sk-ant-abcdefghijklmnopqrstuvwxyz0123/, 'credentials redacted');
    assert.match(text, /\[redacted\]/);
  });

  it('search: all terms on a line, newest episode first, with citations and receipts', () => {
    ingestAll();
    const r = searchEpisodes({ brainDir, query: 'checkout webhook' });
    assert.equal(r.total, 2);
    assert.equal(r.hits[0].episode, 'codex/ccc333', 'newest first');
    assert.match(r.hits[0].cite, /^episode:codex\/ccc333#L\d+$/);
    assert.match(r.hits[0].receipt, /^◉ episode: ".*" \(2026-11-25, L\d+\)$/);
    const shopOnly = searchEpisodes({ brainDir, query: 'checkout', project: 'blog' });
    assert.equal(shopOnly.total, 1);
    assert.equal(searchEpisodes({ brainDir, regex: 'rotate (quarterly|yearly)' }).total, 1);
    assert.ok(searchEpisodes({ brainDir, regex: '(' }).error);
    assert.ok(searchEpisodes({ brainDir, query: '  ' }).error);
  });

  it('read: a cited range, and nothing outside the episodes folder', () => {
    ingestAll();
    const hit = searchEpisodes({ brainDir, query: 'decision rotate' }).hits[0];
    const r = readEpisode({ brainDir, id: hit.cite, from: hit.line - 1, to: hit.line });
    assert.equal(r.from, hit.line - 1);
    assert.match(r.text, /Decision: rotate quarterly/);
    assert.ok(readEpisode({ brainDir, id: 'claude-code/../../index' }).error);
    assert.ok(readEpisode({ brainDir, id: 'claude-code/nope' }).error);
  });

  it('read: a range with no lines in it is an error', () => {
    ingestAll();
    const hit = searchEpisodes({ brainDir, query: 'decision rotate' }).hits[0];
    const whole = readEpisode({ brainDir, id: hit.cite });
    assert.match(readEpisode({ brainDir, id: hit.cite, from: whole.total_lines + 50 }).error, /past the end/);
    assert.match(readEpisode({ brainDir, id: hit.cite, from: 2, to: 1 }).error, /before --from/);
    const last = readEpisode({ brainDir, id: hit.cite, from: whole.total_lines, to: whole.total_lines + 50 });
    assert.deepEqual([last.from, last.to], [whole.total_lines, whole.total_lines]);
  });

  it('redact handles the common credential shapes', () => {
    for (const s of ['AKIAABCDEFGHIJKLMNOP', 'ghp_' + 'a'.repeat(36), 'xoxb-1234567890-abc', 'password: hunter2hunter2', 'sk_live_' + 'b'.repeat(24)]) {
      assert.doesNotMatch(redact(`x ${s} y`), new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), s);
    }
    assert.equal(redact('token = abcdefghijk'), 'token = [redacted]');
  });
});
