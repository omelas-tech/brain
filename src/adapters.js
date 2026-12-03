/**
 * Brain Memory — Cross-vendor adapters (`brain port`)
 *
 * Pure conversions between brain memories and the formats other memory
 * systems read and write. No I/O here: bin/port.js loads memories, writes
 * files, and sends imports through `brain memorize`, so every import meets the
 * same origin policy, lint and quarantine as any other write.
 *
 * A brain memory, as these functions see it:
 *   { id, title, type, content, tags, created, origin }
 * Imports may also carry `saved` (YYYY-MM-DD): when the other system recorded
 * it. That is record time, not valid time, so it is never written as
 * `valid_from`; bin/port.js keeps it in the memory's `source`.
 *
 * Every target is lossier than brain. `FIDELITY` states, per target, which
 * fields survive a round trip, and test/adapters.test.js holds that table to
 * the code.
 *
 * Targets:
 *   claude-memory  Claude Code's file-based memory: one Markdown file per
 *                  memory with `name` / `description` / `metadata.type`
 *                  frontmatter, plus a MEMORY.md index of one-line pointers.
 *   markdown       One line per memory, `[YYYY-MM-DD] - <title>: <text>` — the
 *                  shape Claude.ai's memory import accepts as pasted text, and
 *                  readable anywhere else.
 *   agentcore      AWS Bedrock AgentCore Memory `BatchCreateMemoryRecords`
 *                  request bodies (≤100 records each, ≤16,000 chars of text per
 *                  record). Payloads only — no AWS SDK; send them with your own
 *                  credentials. Import reads the same shape, or the
 *                  `memoryRecordSummaries` a list/retrieve call returns.
 *   agent-memory   The shared agent-memory record sketched in LoreKit's
 *                  November 2026 proposal: one Markdown file per record, with
 *                  `spec` / `id` / `address` / `key` / `kind` / `version` /
 *                  `supersedes` / `written_by` / `content_type` / `lifecycle` /
 *                  `attributes` frontmatter. The proposal calls its field names
 *                  illustrative, so this tracks a draft, not a standard; what
 *                  brain holds beyond the envelope rides in `brain.*`
 *                  attributes. See docs/interop/agent-memory-format.md.
 */

const crypto = require('crypto');

const BRAIN_TYPES = ['decision', 'insight', 'goal', 'experience', 'learning', 'relationship', 'preference', 'observation'];

// Claude Code's memory types are about *what the note is for*, not what kind
// of knowledge it is, so the mapping is many-to-one each way.
const TO_CLAUDE_TYPE = {
  preference: 'feedback',
  relationship: 'user',
  decision: 'project',
  goal: 'project',
  experience: 'project',
  insight: 'project',
  learning: 'project',
  observation: 'project',
};
const FROM_CLAUDE_TYPE = { user: 'relationship', feedback: 'preference', project: 'decision', reference: 'learning' };

const AGENTCORE_BATCH = 100;
const AGENTCORE_MAX_TEXT = 16000;

/** Fields that survive brain → target → brain. */
const FIDELITY = {
  'claude-memory': { title: true, content: true, type: 'mapped', tags: false, created: false },
  markdown: { title: true, content: 'single line', type: false, tags: false, created: 'date only' },
  agentcore: { title: true, content: 'up to 16,000 chars', type: true, tags: false, created: true },
  'agent-memory': { title: true, content: true, type: true, tags: true, created: 'date only', valid_window: true },
};

function slug(text) {
  return String(text || 'memory').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'memory';
}

function oneLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function dateOnly(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}

/** Split `---\nfrontmatter\n---\nbody`; tolerant of a missing block. */
function splitFrontmatter(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { fm: {}, body: String(text) };
  const fm = {};
  let parent = null;
  for (const line of m[1].split(/\r?\n/)) {
    const nested = line.match(/^\s{2,}([\w-]+):\s*(.*)$/);
    const top = line.match(/^([\w-]+):\s*(.*)$/);
    if (nested && parent) {
      fm[parent] = { ...(typeof fm[parent] === 'object' ? fm[parent] : {}), [nested[1]]: unquote(nested[2]) };
    } else if (top) {
      parent = top[2] === '' ? top[1] : null;
      fm[top[1]] = top[2] === '' ? {} : unquote(top[2]);
    }
  }
  return { fm, body: m[2] };
}

function unquote(v) {
  const s = String(v).trim();
  return /^".*"$|^'.*'$/.test(s) ? s.slice(1, -1) : s;
}

/* ─────────────────────────── claude-memory ─────────────────────────── */

function toClaudeMemory(memories) {
  const files = {};
  const index = ['# Memory Index', ''];
  const used = new Set();
  for (const m of memories) {
    let name = slug(m.title);
    for (let i = 2; used.has(name); i++) name = `${slug(m.title)}-${i}`;
    used.add(name);
    const description = oneLine(m.title).replace(/"/g, "'");
    files[`${name}.md`] = [
      '---',
      `name: ${name}`,
      `description: "${description}"`,
      'metadata:',
      `  type: ${TO_CLAUDE_TYPE[m.type] || 'project'}`,
      '---',
      '',
      String(m.content || '').trim(),
      '',
    ].join('\n');
    index.push(`- [${description}](${name}.md)`);
  }
  files['MEMORY.md'] = index.join('\n') + '\n';
  return { files };
}

/** @param {Object<string,string>} files - { "<name>.md": text }, MEMORY.md ignored */
function fromClaudeMemory(files) {
  const out = [];
  for (const [file, text] of Object.entries(files)) {
    if (!file.endsWith('.md') || /(^|\/)MEMORY\.md$/.test(file)) continue;
    const { fm, body } = splitFrontmatter(text);
    const content = body.trim();
    if (!content) continue;
    const type = (fm.metadata && fm.metadata.type) || fm.type;
    out.push({
      title: oneLine(fm.description || fm.name || file.replace(/\.md$/, '')).slice(0, 120),
      type: FROM_CLAUDE_TYPE[type] || 'learning',
      content,
      tags: [],
    });
  }
  return out;
}

/* ─────────────────────────── markdown ─────────────────────────── */

function toMarkdown(memories) {
  const lines = memories.map((m) => {
    const date = dateOnly(m.created);
    const body = oneLine(m.content);
    return `${date ? `[${date}] - ` : '- '}${oneLine(m.title)}: ${body}`;
  });
  return { text: lines.join('\n') + '\n' };
}

const MD_LINE = /^(?:\[(\d{4}-\d{2}-\d{2})\]\s*-\s*|[-*]\s+)?(.+)$/;

function fromMarkdown(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(MD_LINE);
    if (!m) continue;
    const rest = m[2].trim();
    const colon = rest.indexOf(': ');
    const hasTitle = colon > 0 && colon <= 120;
    out.push({
      title: (hasTitle ? rest.slice(0, colon) : rest).slice(0, 120),
      type: 'learning',
      content: hasTitle ? rest.slice(colon + 2) : rest,
      tags: [],
      ...(m[1] ? { saved: m[1] } : {}),
    });
  }
  return out;
}

/* ─────────────────────────── agentcore ─────────────────────────── */

function toAgentCore(memories, { namespacePrefix = '/brain' } = {}) {
  const records = memories.map((m) => {
    const text = `${oneLine(m.title)}\n\n${String(m.content || '').trim()}`;
    const t = Date.parse(m.created);
    return {
      requestIdentifier: String(m.id || slug(m.title)).slice(0, 80),
      content: { text: text.slice(0, AGENTCORE_MAX_TEXT) },
      namespaces: [`${namespacePrefix}/${BRAIN_TYPES.includes(m.type) ? m.type : 'learning'}`],
      timestamp: Math.floor((Number.isFinite(t) ? t : Date.now()) / 1000),
    };
  });
  const batches = [];
  for (let i = 0; i < records.length; i += AGENTCORE_BATCH) batches.push({ records: records.slice(i, i + AGENTCORE_BATCH) });
  const truncated = memories.filter((m) => `${oneLine(m.title)}\n\n${String(m.content || '').trim()}`.length > AGENTCORE_MAX_TEXT).length;
  return { batches, truncated };
}

/** Accepts `{batches:[{records}]}`, `{records}`, or `{memoryRecordSummaries}`. */
function fromAgentCore(json) {
  const doc = typeof json === 'string' ? JSON.parse(json) : json;
  const records = [
    ...((doc.batches || []).flatMap((b) => b.records || [])),
    ...(doc.records || []),
    ...(doc.memoryRecordSummaries || []),
  ];
  const out = [];
  for (const r of records) {
    const text = String((r.content && r.content.text) || '').trim();
    if (!text) continue;
    const [first, ...rest] = text.split(/\n\n/);
    const ns = (r.namespaces || [])[0] || '';
    const type = ns.split('/').pop();
    const ts = r.timestamp ?? r.createdAt;
    const iso = typeof ts === 'number' ? new Date(ts * 1000).toISOString() : (Date.parse(ts) ? new Date(ts).toISOString() : null);
    out.push({
      title: oneLine(first).slice(0, 120),
      type: BRAIN_TYPES.includes(type) ? type : 'learning',
      content: rest.length ? rest.join('\n\n') : text,
      tags: [],
      ...(iso ? { saved: iso.slice(0, 10) } : {}),
    });
  }
  return out;
}

/* ─────────────────────────── agent-memory ─────────────────────────── */

const AGENT_MEMORY_SPEC = 'agent-memory/0.1';

/** The proposal wants UUID ids; derive a stable one so a re-export keeps it. */
function recordId(brainId) {
  const h = crypto.createHash('sha1').update(`brain-memory:${brainId}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function isoOrNull(value) {
  const t = Date.parse(value);
  return value && Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** A YAML scalar that reads back unchanged: JSON strings are valid YAML. */
function yamlScalar(v) {
  return v === null || v === undefined ? 'null' : JSON.stringify(v);
}

function parseScalar(raw) {
  const s = String(raw).trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (/^"/.test(s)) {
    try { return JSON.parse(s); } catch (_) { return s.replace(/^"|"$/g, ''); }
  }
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** Frontmatter with one level of nesting and dotted keys (`vcs.pr`). */
function splitRecord(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { fm: {}, body: String(text) };
  const fm = {};
  let parent = null;
  for (const line of m[1].split(/\r?\n/)) {
    const nested = line.match(/^\s{2,}([\w.-]+):\s*(.*)$/);
    const top = line.match(/^([\w.-]+):\s*(.*)$/);
    if (nested && parent) fm[parent][nested[1]] = parseScalar(nested[2]);
    else if (top) {
      parent = top[2] === '' ? top[1] : null;
      fm[top[1]] = top[2] === '' ? {} : parseScalar(top[2]);
    }
  }
  return { fm, body: m[2] };
}

/**
 * `written_by` says who wrote the record; brain's `origin` says where the
 * content came from. They are different questions — an agent writes a
 * `tool-output` memory — so origin travels as an attribute, not as the writer.
 */
function toAgentMemory(memories) {
  const files = {};
  const used = new Set();
  const exported = new Set(memories.map((m) => m.id));
  for (const m of memories) {
    let key = slug(m.title);
    for (let i = 2; used.has(key); i++) key = `${slug(m.title)}-${i}`;
    used.add(key);
    const attributes = {
      'brain.id': m.id,
      'brain.title': oneLine(m.title),
      'brain.type': BRAIN_TYPES.includes(m.type) ? m.type : 'learning',
      'brain.origin': m.origin || 'agent-inferred',
      ...(isoOrNull(m.created) ? { 'brain.created': isoOrNull(m.created) } : {}),
      ...((m.tags || []).length ? { 'brain.tags': m.tags.join(',') } : {}),
      ...(isoOrNull(m.valid_from) ? { 'brain.valid_from': isoOrNull(m.valid_from) } : {}),
      ...(isoOrNull(m.valid_until) ? { 'brain.valid_until': isoOrNull(m.valid_until) } : {}),
    };
    const supersedes = [].concat(m.supersedes || []).find((id) => exported.has(id));
    files[`${key}.md`] = [
      '---',
      `spec: ${yamlScalar(AGENT_MEMORY_SPEC)}`,
      `id: ${yamlScalar(recordId(m.id || key))}`,
      'address:',
      '  level: "global"',
      '  value: ""',
      `key: ${yamlScalar(key)}`,
      `kind: ${yamlScalar(attributes['brain.type'])}`,
      'version: 1',
      ...(supersedes ? [`supersedes: ${yamlScalar(recordId(supersedes))}`] : []),
      'written_by:',
      `  type: ${yamlScalar(m.origin === 'user' ? 'person' : 'agent')}`,
      `  name: ${yamlScalar(m.origin === 'user' ? 'user' : 'brain')}`,
      'content_type: "text/markdown"',
      'lifecycle:',
      `  expires_at: ${yamlScalar(isoOrNull(m.valid_until))}`,
      '  extended_by: "none"',
      'attributes:',
      ...Object.entries(attributes).map(([k, v]) => `  ${k}: ${yamlScalar(v)}`),
      '---',
      '',
      String(m.content || '').trim(),
      '',
    ].join('\n');
  }
  return { files };
}

/**
 * Reads records written by any tool. Without `brain.*` attributes the title
 * comes from `key` and the type from `kind`. `written_by` is kept only as a
 * note (`author`): who a file says wrote it is a claim, so it never sets origin.
 * `supersedes` is dropped — the id it names is not a brain id.
 * @param {Object<string,string>} files - { "<key>.md": text }
 */
function fromAgentMemory(files) {
  const out = [];
  for (const [file, text] of Object.entries(files)) {
    if (!file.endsWith('.md')) continue;
    const { fm, body } = splitRecord(text);
    const content = body.trim();
    if (!content || (!fm.key && !fm.spec)) continue;
    const attrs = fm.attributes && typeof fm.attributes === 'object' ? fm.attributes : {};
    const key = String(fm.key || file.replace(/\.md$/, ''));
    const type = [attrs['brain.type'], fm.kind].find((t) => BRAIN_TYPES.includes(t)) || 'learning';
    const by = fm.written_by && typeof fm.written_by === 'object' ? fm.written_by : {};
    const author = [by.type, by.name].filter(Boolean).join(' ').replace(/[^\w .@/-]/g, '').slice(0, 60);
    const validFrom = isoOrNull(attrs['brain.valid_from']);
    const validUntil = isoOrNull(attrs['brain.valid_until']) || isoOrNull(fm.lifecycle && fm.lifecycle.expires_at);
    const saved = dateOnly(attrs['brain.created']);
    out.push({
      title: oneLine(attrs['brain.title'] || key.replace(/[-_]+/g, ' ')).slice(0, 120),
      type,
      content,
      tags: attrs['brain.tags'] ? String(attrs['brain.tags']).split(',').map((t) => t.trim()).filter(Boolean) : [],
      ...(validFrom ? { valid_from: validFrom } : {}),
      ...(validUntil ? { valid_until: validUntil } : {}),
      ...(saved ? { saved } : {}),
      ...(author ? { author } : {}),
    });
  }
  return out;
}

const ADAPTERS = {
  'claude-memory': { exportTo: toClaudeMemory, importFrom: fromClaudeMemory, input: 'dir' },
  markdown: { exportTo: toMarkdown, importFrom: fromMarkdown, input: 'text' },
  agentcore: { exportTo: toAgentCore, importFrom: fromAgentCore, input: 'json' },
  'agent-memory': { exportTo: toAgentMemory, importFrom: fromAgentMemory, input: 'dir' },
};

module.exports = {
  ADAPTERS,
  FIDELITY,
  toClaudeMemory,
  fromClaudeMemory,
  toMarkdown,
  fromMarkdown,
  toAgentCore,
  fromAgentCore,
  toAgentMemory,
  fromAgentMemory,
  recordId,
  AGENT_MEMORY_SPEC,
  splitFrontmatter,
};
