/**
 * Brain Memory — episodes: the raw-history layer, searched by the agent.
 *
 * Brain's memories are distilled: a decision, a convention, a lesson, written
 * by an agent after the fact. Distillation loses things. The 2026 evidence says
 * the losses matter:
 *   - LongMemEval-V2 (arXiv 2605.12493): over long agent histories, storing the
 *     raw trajectories as files and letting a coding agent search them scored
 *     72.5%, against 48.5% for the best retrieval-augmented baseline.
 *   - SkillEvolBench (arXiv 2605.24117): reusing raw trajectories often beat
 *     the skills distilled from them.
 *   - Anthropic's own memory model (Nov 2026) keeps searchable transcripts as
 *     the bottom layer under notes, wikis and injected context.
 *
 * So brain keeps the bottom layer too. `brain episodes ingest` renders the
 * transcripts Claude Code and Codex already keep into plain, line-numbered
 * Markdown; `brain episodes search` greps them and returns line citations
 * (`episode:<source>/<session>#L<n>`); `brain episodes read` opens a range.
 * The agent does the searching — several queries, then reading around the
 * hits — the way it already searches a codebase. No index, no embeddings.
 *
 * ── Where episodes live, and what is left out ────────────────────────────
 * Under `<brain>/.local/episodes/`. `.local/` is excluded from Brain Cloud,
 * git sync and the connector, so episodes never leave the machine that
 * recorded them: transcripts hold pasted credentials, private code and things
 * the user never chose to remember. Distilled memories are what travels.
 *
 * Rendering keeps user prompts, assistant text, and one line per tool CALL
 * (tool name plus its target file or command). Tool RESULTS are dropped — they
 * are the bulk of a transcript, mostly file contents and command output, and
 * the likeliest place for secrets. Recognisable credentials in what remains
 * are replaced with `[redacted]` (best effort; patterns below).
 *
 * Episodes are low-trust by nature: they contain whatever was pasted into a
 * session, including web pages and tool output. A memory distilled from one
 * should cite it in `source` and be stored with an honest origin.
 */

const fs = require('fs');
const path = require('path');

const { getBrainDir } = require('./index-manager');
const { SOURCES, readJsonl, userTextFrom, cleanPromptText } = require('./harvest');

const EPISODES_DIR = path.join('.local', 'episodes');
const MAX_LINE_CHARS = 600;
const MAX_TOOL_TARGET = 160;

// Recognisable credentials. Best effort: anything matching is replaced; things
// that do not match are not guaranteed absent, which is why episodes stay local.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /((?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*)["']?[^\s"']{8,}/gi,
];

function redact(text) {
  let out = String(text || '');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, prefix) => (typeof prefix === 'string' && /[:=]\s*$/.test(prefix) ? `${prefix}[redacted]` : '[redacted]'));
  }
  return out;
}

function safeId(s) {
  return String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

function oneLine(text, max = MAX_LINE_CHARS) {
  const t = redact(String(text || '')).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Split a message into rendered lines, each prefixed with its speaker. */
function speakerLines(speaker, text) {
  const out = [];
  for (const para of redact(String(text || '')).split(/\n{2,}/)) {
    const line = oneLine(para);
    if (line) out.push(`${speaker}: ${line}`);
  }
  return out;
}

function toolLine(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  const target = i.file_path || i.notebook_path || i.path || i.command || i.pattern || i.url || i.query || i.description || '';
  return `tool: ${name}${target ? ` ${oneLine(target, MAX_TOOL_TARGET)}` : ''}`;
}

/** Claude Code transcript → { meta, lines }. */
function renderClaudeCode(file) {
  const records = readJsonl(file);
  if (!records.length) return null;
  const meta = { session_id: null, title: null, cwd: null, started: null, ended: null };
  const lines = [];
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    if (r.sessionId && !meta.session_id) meta.session_id = r.sessionId;
    if (r.type === 'ai-title' && r.aiTitle) meta.title = r.aiTitle;
    if (r.cwd) meta.cwd = r.cwd;
    if (r.timestamp) {
      if (!meta.started || r.timestamp < meta.started) meta.started = r.timestamp;
      if (!meta.ended || r.timestamp > meta.ended) meta.ended = r.timestamp;
    }
    if (r.isSidechain || r.isMeta) continue;
    if (r.type === 'user') {
      const text = userTextFrom(r);
      if (text) lines.push(...speakerLines('user', text));
    } else if (r.type === 'assistant') {
      const content = (r.message && r.message.content) || [];
      for (const b of Array.isArray(content) ? content : []) {
        if (b && b.type === 'text' && b.text) lines.push(...speakerLines('assistant', cleanPromptText(b.text)));
        else if (b && b.type === 'tool_use' && b.name) lines.push(toolLine(b.name, b.input));
      }
    }
  }
  if (!meta.session_id) meta.session_id = path.basename(file, '.jsonl');
  return { meta, lines };
}

/** Codex rollout → { meta, lines }. */
function renderCodex(file) {
  const records = readJsonl(file);
  if (!records.length) return null;
  const meta = { session_id: SOURCES.codex.sessionIdFor(file), title: null, cwd: null, started: null, ended: null };
  const lines = [];
  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    const p = r.payload && typeof r.payload === 'object' ? r.payload : {};
    if (r.timestamp) {
      if (!meta.started || r.timestamp < meta.started) meta.started = r.timestamp;
      if (!meta.ended || r.timestamp > meta.ended) meta.ended = r.timestamp;
    }
    if (r.type === 'session_meta') {
      if (p.parent_thread_id) return null; // background/subagent thread
      if (p.cwd) meta.cwd = p.cwd;
    } else if (r.type === 'response_item') {
      const text = Array.isArray(p.content)
        ? p.content.filter((b) => b && typeof b.text === 'string').map((b) => b.text).join('\n')
        : '';
      if (p.type === 'message' && p.role === 'user') lines.push(...speakerLines('user', cleanPromptText(text)));
      else if (p.type === 'message' && p.role === 'assistant') lines.push(...speakerLines('assistant', text));
      else if ((p.type === 'function_call' || p.type === 'custom_tool_call') && p.name) {
        let input = p.arguments || p.input;
        if (typeof input === 'string') { try { input = JSON.parse(input); } catch (_) { input = { command: input.split('\n')[0] }; } }
        lines.push(toolLine(p.name, input));
      }
    }
  }
  return { meta, lines };
}

const RENDERERS = { 'claude-code': renderClaudeCode, codex: renderCodex };

function episodesRoot(projectRoot, brainDir) {
  return path.join(brainDir || getBrainDir(projectRoot), EPISODES_DIR);
}

function projectOf(cwd) {
  return cwd ? path.basename(String(cwd)) : null;
}

function headerOf(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return { header: {}, bodyStart: 0 };
  const header = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) {
      const v = line.slice(i + 1).trim();
      try { header[line.slice(0, i).trim()] = JSON.parse(v); } catch (_) { header[line.slice(0, i).trim()] = v; }
    }
  }
  return { header, bodyStart: m[0].length };
}

/**
 * Render transcripts into episode files. Idempotent: a session whose transcript
 * has not changed since it was rendered is skipped.
 *
 * @param {Object} opts - { projectRoot?, brainDir?, source='claude-code', since?, project?, limit? }
 * @returns {{ written: number, unchanged: number, skipped: number, episodes: string[] }}
 */
function ingestEpisodes(opts = {}) {
  const source = opts.source || 'claude-code';
  const adapter = SOURCES[source];
  const render = RENDERERS[source];
  if (!adapter || !render) return { error: `Unknown source: ${source} (use ${Object.keys(RENDERERS).join('|')})` };
  const sinceMs = opts.since ? Date.parse(opts.since) : null;
  if (opts.since && !Number.isFinite(sinceMs)) return { error: `Unparseable --since: ${opts.since}` };

  const dir = path.join(episodesRoot(opts.projectRoot, opts.brainDir), source);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  let files = adapter.listFiles(opts.root || adapter.root());
  const stat = (f) => { try { return fs.statSync(f); } catch (_) { return null; } };
  files = files.map((f) => ({ f, st: stat(f) })).filter((x) => x.st && (sinceMs == null || x.st.mtimeMs >= sinceMs));
  files.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  if (opts.limit) files = files.slice(0, opts.limit);

  let written = 0; let unchanged = 0; let skipped = 0;
  const episodes = [];
  for (const { f, st } of files) {
    const rendered = render(f);
    if (!rendered || rendered.lines.length === 0) { skipped++; continue; }
    const { meta, lines } = rendered;
    const project = projectOf(meta.cwd);
    if (opts.project && project !== opts.project) { skipped++; continue; }
    const id = `${source}/${safeId(meta.session_id)}`;
    const out = path.join(dir, `${safeId(meta.session_id)}.md`);
    const mtime = Math.floor(st.mtimeMs);
    try {
      const prev = headerOf(fs.readFileSync(out, 'utf-8')).header;
      if (prev.source_mtime === mtime) { unchanged++; episodes.push(id); continue; }
    } catch (_) { /* new */ }
    const header = [
      '---',
      `id: ${JSON.stringify(id)}`,
      `source: ${JSON.stringify(source)}`,
      `title: ${JSON.stringify(oneLine(meta.title || '', 200))}`,
      `project: ${JSON.stringify(project || '')}`,
      `started: ${JSON.stringify(meta.started || '')}`,
      `ended: ${JSON.stringify(meta.ended || '')}`,
      `lines: ${lines.length}`,
      `source_mtime: ${mtime}`,
      '---',
      '',
    ].join('\n');
    fs.writeFileSync(out, header + lines.join('\n') + '\n', { mode: 0o600 });
    written++;
    episodes.push(id);
  }
  return { written, unchanged, skipped, episodes };
}

/** Every episode file: { id, file, header, lines[] } (lines are 1-based by index+1). */
function* allEpisodes(root) {
  let sources;
  try { sources = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { return; }
  for (const s of sources) {
    for (const name of fs.readdirSync(path.join(root, s.name))) {
      if (!name.endsWith('.md')) continue;
      const file = path.join(root, s.name, name);
      let text;
      try { text = fs.readFileSync(file, 'utf-8'); } catch (_) { continue; }
      const { header, bodyStart } = headerOf(text);
      const lines = text.slice(bodyStart).replace(/\n$/, '').split('\n');
      yield { id: header.id || `${s.name}/${name.slice(0, -3)}`, header, lines };
    }
  }
}

function receiptForEpisode(header, from, to) {
  const date = String(header.started || '').slice(0, 10) || 'undated';
  const title = header.title || header.id;
  return `◉ episode: "${title}" (${date}, L${from}${to && to !== from ? `-${to}` : ''})`;
}

/**
 * Search episodes. Every whitespace-separated term must appear in the line
 * (case-insensitive), or pass `regex` for a pattern. Newest episodes first.
 *
 * @param {Object} opts - { projectRoot?, brainDir?, query, regex?, project?, source?, limit=20, context=1 }
 */
function searchEpisodes(opts = {}) {
  const root = episodesRoot(opts.projectRoot, opts.brainDir);
  let match;
  if (opts.regex) {
    let re;
    try { re = new RegExp(opts.regex, 'i'); } catch (err) { return { error: `Bad regex: ${err.message}` }; }
    match = (line) => re.test(line);
  } else {
    const terms = String(opts.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return { error: 'Empty query' };
    match = (line) => { const l = line.toLowerCase(); return terms.every((t) => l.includes(t)); };
  }
  const limit = opts.limit || 20;
  const ctx = opts.context ?? 1;

  const eps = [...allEpisodes(root)]
    .filter((e) => !opts.project || e.header.project === opts.project)
    .filter((e) => !opts.source || String(e.id).startsWith(`${opts.source}/`))
    .sort((a, b) => String(b.header.started || '').localeCompare(String(a.header.started || '')));

  const hits = [];
  let total = 0;
  for (const e of eps) {
    e.lines.forEach((line, i) => {
      if (!match(line)) return;
      total++;
      if (hits.length >= limit) return;
      const from = Math.max(1, i + 1 - ctx);
      const to = Math.min(e.lines.length, i + 1 + ctx);
      hits.push({
        episode: e.id,
        title: e.header.title || '',
        project: e.header.project || '',
        started: e.header.started || '',
        line: i + 1,
        cite: `episode:${e.id}#L${i + 1}`,
        snippet: e.lines.slice(from - 1, to).map((l, k) => `${from + k}: ${l}`).join('\n'),
        receipt: receiptForEpisode(e.header, i + 1),
      });
    });
  }
  return { hits, total, episodes_searched: eps.length, truncated: total > hits.length };
}

/** Read lines [from, to] of one episode (1-based, inclusive; default first 80). */
function readEpisode(opts = {}) {
  const root = episodesRoot(opts.projectRoot, opts.brainDir);
  const id = String(opts.id || '').replace(/^episode:/, '').replace(/#.*$/, '');
  const [source, session] = id.split('/');
  if (!source || !session || safeId(source) !== source || safeId(session) !== session) return { error: `Bad episode id: ${opts.id}` };
  let text;
  try { text = fs.readFileSync(path.join(root, source, `${session}.md`), 'utf-8'); } catch (_) {
    return { error: `Episode not found: ${id}` };
  }
  const { header, bodyStart } = headerOf(text);
  const lines = text.slice(bodyStart).replace(/\n$/, '').split('\n');
  const from = Math.max(1, opts.from || 1);
  // A range with no lines in it is an error, not an empty text with a receipt for it.
  if (from > lines.length) return { error: `Episode ${id} has ${lines.length} lines: --from ${from} is past the end` };
  if (opts.to && opts.to < from) return { error: `--to ${opts.to} is before --from ${from}` };
  const to = Math.min(lines.length, opts.to || from + 79);
  return {
    episode: id,
    title: header.title || '',
    project: header.project || '',
    started: header.started || '',
    total_lines: lines.length,
    from,
    to,
    text: lines.slice(from - 1, to).map((l, k) => `${from + k}: ${l}`).join('\n'),
    receipt: receiptForEpisode(header, from, to),
  };
}

/** Episode inventory: count, lines and date range per source. */
function episodeStats(opts = {}) {
  const root = episodesRoot(opts.projectRoot, opts.brainDir);
  const by = {};
  for (const e of allEpisodes(root)) {
    const s = String(e.id).split('/')[0];
    const b = (by[s] = by[s] || { episodes: 0, lines: 0, oldest: null, newest: null });
    b.episodes++;
    b.lines += e.lines.length;
    const t = e.header.started || null;
    if (t && (!b.oldest || t < b.oldest)) b.oldest = t;
    if (t && (!b.newest || t > b.newest)) b.newest = t;
  }
  return { root, sources: by };
}

module.exports = {
  ingestEpisodes,
  searchEpisodes,
  readEpisode,
  episodeStats,
  redact,
  SECRET_PATTERNS,
  renderClaudeCode,
  renderCodex,
  EPISODES_DIR,
};
