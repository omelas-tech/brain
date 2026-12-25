#!/usr/bin/env node

/**
 * brain memorize — Store memories from AI agent input
 *
 * Accepts a JSON payload via stdin with memory definitions.
 * Handles all plumbing: ID generation, directory creation, file writing,
 * index updates, association edges, search index, and optional sync.
 *
 * Usage:
 *   brain memorize [--sync] <<'EOF'
 *   { "memories": [{ "title": "...", "type": "learning", ... }] }
 *   EOF
 *
 * The AI agent decides WHAT to remember. This CLI handles HOW to write it.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const {
  getBrainDir,
  readIndex,
  writeIndex,
  addMemory,
  generateId,
  readMeta,
  writeMeta,
  readAssociations,
  writeAssociations,
  reinforceEdge,
  readPinned,
  readArchiveIndex,
  writePinned,
  readConfig,
  atomicWriteSync,
  validateBrainPath,
} = require('../src/index-manager');
const { withBrainLock } = require('../src/brain-lock');
const { addDocument, bm25Search, createSearchIndex, readSearchIndex, writeSearchIndex } = require('../src/tfidf');
const { appendAudit, contentFields } = require('../src/audit');
const { lintMemoryContent } = require('../src/content-lint');
const { contentHash, textHash } = require('../src/integrity');
const { proposeSupersessions } = require('../src/contradiction');
const { quarantineDecision, isAuthorizationClaim, hidesPending } = require('../src/quarantine');
const { loadOrCreateKey, signFields, signatureMode } = require('../src/signing');
const {
  validateValidity,
  supersessionInstant,
  applySupersession,
} = require('../src/temporal');

// Best-effort detection of the host AI agent, recorded on each memory's
// encoding_context for "where your brain is used" analytics. An explicit
// BRAIN_AGENT env var always wins (a per-agent install can set it); otherwise we
// sniff known markers. Unrecognized hosts record "unknown" (the cloud tolerates
// it). The non-Claude markers are best-effort.
function detectAgent(named) {
  const e = process.env;
  if (e.BRAIN_AGENT) return e.BRAIN_AGENT;
  // A caller that serves several apps from one process (the hosted connector)
  // names the app in the input, since it cannot set a variable per call.
  if (typeof named === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(named)) return named;
  if (e.CLAUDECODE || e.CLAUDE_CODE_ENTRYPOINT) return 'claude-code';
  if (e.GEMINI_CLI || e.GEMINI_CLI_VERSION) return 'gemini-cli';
  if (e.CODEX_HOME || e.CODEX_SANDBOX) return 'codex';
  if (e.OPENCODE || e.OPENCODE_BIN) return 'opencode';
  // Pi gives the commands its agent runs the session they belong to.
  if (e.PI_SESSION_ID || e.PI_SESSION_FILE) return 'pi';
  return 'unknown';
}
// Set again at the start of every run (memorizeMain): a pooled worker runs many.
let HOST_AGENT = detectAgent();

// --- Type defaults ---

const TYPE_DEFAULTS = {
  decision:     { strength: 0.85, decay_rate: 0.995 },
  insight:      { strength: 0.90, decay_rate: 0.997 },
  goal:         { strength: 0.80, decay_rate: 0.993 },
  experience:   { strength: 0.75, decay_rate: 0.985 },
  learning:     { strength: 0.70, decay_rate: 0.990 },
  relationship: { strength: 0.70, decay_rate: 0.997 },
  preference:   { strength: 0.60, decay_rate: 0.998 },
  observation:  { strength: 0.40, decay_rate: 0.950 },
  // Must not fade (src/reminders.js). Created by `brain remind`.
  reminder:     { strength: 0.80, decay_rate: 0.9999 },
};

const COGNITIVE_ADJUSTMENTS = {
  episodic:   { strength_delta: +0.10, decay_multiplier: 0.995 },
  semantic:   { strength_delta: 0,     decay_multiplier: 1.0 },
  procedural: { strength_delta: -0.10, decay_multiplier: 1.003 },
};

// --- Provenance (OWASP ASI06: memory poisoning) ---
//
// Where a memory came from decides how much it is allowed to entrench itself.
// The policy table lives in src/provenance.js (shared with the recall-side
// trust weighting in src/scorer.js). The pin/stable restriction is the part
// that holds regardless of caller honesty: entrenchment is simply not
// reachable from this path without an explicit user origin.
const { ORIGIN_POLICY, DEFAULT_ORIGIN } = require('../src/provenance');
const { cleanSources, staleDerivatives } = require('../src/derived');
const { sensitivityDecision, SENSITIVE_OPT_OUT_REASON, isSensitiveHidden } = require('../src/sensitivity');
const { headerText, headerList } = require('../src/file-header');
const { setFrontmatterFields } = require('../src/pinning');
const { isMemoryPath } = require('../src/memory-file');
const { LIMITS, isReminder, prepareReminder, refusalOf, readReminders, readStateFiles, stateOf } = require('../src/reminders');

// --- Args ---

function parseArgs(argv) {
  const args = { sync: false };
  for (const arg of argv) {
    if (arg === '--sync') args.sync = true;
  }
  return args;
}

// --- Helpers ---

/**
 * Resolve a memory's origin and clamp its trust-bearing fields to what that
 * origin is permitted to claim.
 *
 * Returns `{ origin, policy, mem, clamps }` where `mem` is a sanitized copy and
 * `clamps` lists every explicit over-ask the policy lowered — surfaced in the
 * CLI output so a downgrade is never silent. Returns `{ error }` for requests
 * that have no benign reading.
 */
function applyOriginPolicy(mem) {
  const origin = mem.origin || DEFAULT_ORIGIN;
  const policy = Object.hasOwn(ORIGIN_POLICY, origin) && ORIGIN_POLICY[origin];
  if (!policy) {
    return { error: `Unknown origin "${origin}" (expected one of: ${Object.keys(ORIGIN_POLICY).join(', ')})` };
  }

  // Entrenchment — loading into every session, or exemption from decay — is a
  // capability, not a magnitude. Tool output and inbound email have no benign
  // reason to request it, so this is refused loudly rather than quietly capped.
  if (!policy.allow_entrench && (mem.pinned || mem.stable)) {
    const asked = [mem.pinned && 'pinned', mem.stable && 'stable'].filter(Boolean).join(' + ');
    return {
      error: `Origin "${origin}" may not set ${asked}. Entrenching a memory requires origin ` +
             `"user" — or pin it deliberately afterwards with \`brain pin <id>\`.`,
    };
  }

  const clamps = [];
  const clamp = (field, requested, fallback, max) => {
    const value = requested ?? fallback;
    if (value <= max) return value;
    // Only report a downgrade the caller actually asked for. A lowered default
    // is the policy working as designed, not a rejected claim.
    if (requested != null) clamps.push({ field, requested, allowed: max, origin });
    return max;
  };

  return {
    origin,
    policy,
    clamps,
    mem: {
      ...mem,
      salience: clamp('salience', mem.salience, 0.5, policy.max_salience),
      confidence: clamp('confidence', mem.confidence, 0.7, policy.max_confidence),
      // A non-user origin may lower a memory's base strength but never raise it.
      strength_adjustment: clamp(
        'strength_adjustment', mem.strength_adjustment, 0,
        policy.allow_entrench ? Infinity : 0
      ),
    },
  };
}

function computeStrengthAndDecay(type, cognitiveType, strengthAdjustment = 0, originDecayMultiplier = 1.0) {
  const typeDefaults = TYPE_DEFAULTS[type] || TYPE_DEFAULTS.observation;
  const cogAdj = COGNITIVE_ADJUSTMENTS[cognitiveType] || COGNITIVE_ADJUSTMENTS.semantic;

  const strength = Math.max(0, Math.min(1.0,
    typeDefaults.strength + cogAdj.strength_delta + strengthAdjustment
  ));
  // Cap strictly below 1.0. Procedural memories are meant to decay *slowly*, but
  // a multiplier that pushed decay_rate >= 1.0 would make effective strength GROW
  // over time (strength * decay_rate^days) — inverted decay. 0.9999/day is
  // "extremely slow" (a memory loses ~3% of its strength per year) without ever
  // inverting.
  // The origin multiplier rides on top: memory sourced from untrusted content
  // fades faster, so a planted fact loses to a genuine one over time even if
  // nothing ever detects it as an attack.
  const decay_rate = Math.min(
    0.9999,
    typeDefaults.decay_rate * cogAdj.decay_multiplier * originDecayMultiplier
  );

  return { strength: Math.round(strength * 100) / 100, decay_rate };
}

function buildMemoryFileContent(mem, id, now, origin, originDecayMultiplier, quarantine) {
  const { strength, decay_rate } = computeStrengthAndDecay(
    mem.type, mem.cognitive_type, mem.strength_adjustment, originDecayMultiplier
  );

  const fmLines = [
    '---',
    `id: ${id}`,
    `type: ${mem.type}`,
    `cognitive_type: ${/^[a-z]+$/i.test(mem.cognitive_type || 'semantic') ? mem.cognitive_type || 'semantic' : headerText(mem.cognitive_type)}`,
    `created: "${now}"`,
    `last_accessed: "${now}"`,
    // The edit stamp: when this memory's text was last written through brain.
    // Recall, pinning and sync leave it alone, so a merge can tell which of two
    // rewrites is the later one (src/cloud-merge.js). Versions from before it
    // do not write it, and a memory without it is merged as it always was.
    // A reminder has none: its text is not rewritten, and its state has its
    // own files (src/reminders.js).
    ...(mem.type === 'reminder' ? [] : [`updated: "${now}"`]),
    `access_count: 0`,
    `recall_history: []`,
    `strength: ${strength}`,
    `decay_rate: ${decay_rate}`,
    `salience: ${mem.salience ?? 0.5}`,
    `confidence: ${mem.confidence ?? 0.7}`,
  ];
  // CoALA Phase 1: pinned (always-loaded) and stable (decay-exempt) are emitted
  // only when set, so ordinary memories keep their existing frontmatter shape.
  if (mem.pinned) {
    fmLines.push('pinned: true');
    fmLines.push(`pin_scope: ${headerText(mem.pin_scope || 'global')}`);
    fmLines.push(`pin_priority: ${mem.pin_priority || 0}`);
  }
  if (mem.stable) fmLines.push('stable: true');
  // ASI06 quarantine: pending-verification state travels with the memory —
  // same conditional-field pattern as pinned/stable, so it syncs and restores
  // with the file and syncs via the index entry.
  if (quarantine && quarantine.quarantined) {
    fmLines.push('quarantined: true');
    fmLines.push(`quarantine_reasons: ${headerList(quarantine.reasons)}`);
    fmLines.push(`quarantine_flagged: "${now}"`);
  }
  // Authorization claim (src/content-lint.js): the memory says the agent may
  // act without asking. Marked so recall and pinning can treat it apart, with
  // the user's own words alongside when the caller supplied them.
  if (mem.authorization) {
    fmLines.push('authorization: true');
    if (mem.authorized_by) fmLines.push(`authorized_by: ${headerText(JSON.stringify(mem.authorized_by))}`);
  }
  // Temporal invalidation: record which memories this one replaces. The
  // reciprocal `superseded_by` is stamped on those targets in main().
  if (mem.supersedes && mem.supersedes.length) {
    fmLines.push(`supersedes: ${headerList(mem.supersedes)}`);
  }
  // Bitemporal valid time — when the fact was true, as opposed to `created`
  // (when it was recorded). Emitted only when the author bounded it.
  // Memories this one was built from (src/derived.js), so it can be flagged when
  // one of them is later replaced.
  if (mem.derived_from && mem.derived_from.length) {
    fmLines.push(`derived_from: ${headerList(mem.derived_from)}`);
  }
  if (mem.valid_from) fmLines.push(`valid_from: ${headerText(mem.valid_from)}`);
  if (mem.valid_until) fmLines.push(`valid_until: ${headerText(mem.valid_until)}`);
  if (mem.due) fmLines.push(`due: ${headerText(mem.due)}`);
  // Consent tier (src/sensitivity.js) — only non-standard levels are written.
  if (mem.sensitivity && mem.sensitivity !== 'standard') fmLines.push(`sensitivity: "${mem.sensitivity}"`);
  // Signed provenance (src/signing.js): binds origin, title and body to the
  // writer's key. Lives in the file too, so a rebuilt index keeps it.
  if (mem.sig) fmLines.push(`sig: "${mem.sig}"`);
  fmLines.push(
    `tags: ${headerList(mem.tags || [])}`,
    ...((mem.cues || []).length ? [`cues: ${headerList(mem.cues)}`] : []),
    `related: ${headerList(mem.related || [])}`,
    `origin: "${origin}"`,
    `source: ${headerText(mem.source || '')}`,
    `encoding_context:`,
    `  project: ${headerText((mem.encoding_context && mem.encoding_context.project) || '')}`,
    `  topics: ${headerList((mem.encoding_context && mem.encoding_context.topics) || [])}`,
    `  task_type: ${headerText((mem.encoding_context && mem.encoding_context.task_type) || '')}`,
    `  agent: ${headerText(HOST_AGENT)}`,
    '---',
    '',
  );
  const frontmatter = fmLines.join('\n');

  return { fileContent: frontmatter + mem.content + '\n', strength, decay_rate };
}

const CREDENTIAL_WARNING = 'This looks like it holds a password or a key. It was stored as written, and it goes along with every sync. ' +
  'Tell the user. To take it out, erase this memory for good and store it again without the value.';

// Cues: anticipatory search phrases. Bounded so a write cannot stuff the index
// (a memory with hundreds of cues would surface for almost any query).
const { MAX_CUES, normalizeCues } = require('../src/cues');

/**
 * Validate the optional `authorized_by` backing for an authorization claim:
 * `{ quote, session_id? }`, where `quote` is the user's own words granting the
 * permission. Bounded so a memory cannot smuggle a transcript in through it.
 */
function normalizeAuthorizedBy(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'authorized_by must be an object: { quote, session_id? }' };
  }
  const quote = typeof value.quote === 'string' ? value.quote.trim() : '';
  if (!quote) return { error: 'authorized_by.quote must be the user\'s own words, non-empty' };
  if (quote.length > 500) return { error: 'authorized_by.quote is longer than 500 characters' };
  const out = { quote };
  if (typeof value.session_id === 'string' && value.session_id.trim()) out.session_id = value.session_id.trim().slice(0, 120);
  return out;
}

function buildIndexEntry(mem, id, strength, decayRate, now, origin, quarantine) {
  const entry = {
    title: mem.title,
    path: mem.path,
    type: mem.type,
    cognitive_type: mem.cognitive_type || 'semantic',
    created: now,
    last_accessed: now,
    ...(mem.type === 'reminder' ? {} : { updated: now }), // the edit stamp, as in the file
    access_count: 0,
    strength,
    decay_rate: decayRate,
    // Provenance travels with the index entry so recall can weigh and flag it
    // without having to open every memory file.
    origin,
    salience: mem.salience ?? 0.5,
    confidence: mem.confidence ?? 0.7,
    tags: mem.tags || [],
    ...((mem.cues || []).length ? { cues: mem.cues } : {}),
    related: mem.related || [],
    encoding_context: { ...(mem.encoding_context || {}), agent: HOST_AGENT },
    // CoALA Phase 0: cheap chars/4 token estimate for working-memory budgeting.
    token_estimate: Math.ceil((mem.content || '').length / 4),
  };
  // CoALA Phase 1: only set when present — keeps existing index entries lean.
  if (mem.pinned) {
    entry.pinned = true;
    entry.pin_scope = mem.pin_scope || 'global';
    entry.pin_priority = mem.pin_priority || 0;
  }
  if (mem.stable) entry.stable = true;
  if (quarantine && quarantine.quarantined) {
    entry.quarantined = true;
    entry.quarantine_reasons = quarantine.reasons;
    entry.quarantine_flagged = now;
  }
  if (mem.authorization) {
    entry.authorization = true;
    if (mem.authorized_by) entry.authorized_by = mem.authorized_by;
  }
  if (mem.supersedes && mem.supersedes.length) entry.supersedes = mem.supersedes;
  if (mem.derived_from && mem.derived_from.length) entry.derived_from = mem.derived_from;
  if (mem.valid_from) entry.valid_from = mem.valid_from;
  if (mem.valid_until) entry.valid_until = mem.valid_until;
  if (mem.due) entry.due = mem.due;
  if (mem.sensitivity && mem.sensitivity !== 'standard') entry.sensitivity = mem.sensitivity;
  return entry;
}

function updateMetaFiles(brainDir, memPath) {
  const parts = memPath.split('/');
  // Walk up the directory chain, updating _meta.json at each level
  for (let i = 1; i <= parts.length - 1; i++) {
    const dirParts = parts.slice(0, i);
    const categoryPath = dirParts.join('/');
    const fullDir = path.join(brainDir, categoryPath);

    if (!fs.existsSync(fullDir)) continue;

    const metaPath = path.join(fullDir, '_meta.json');
    let meta;
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    } catch {
      meta = { description: categoryPath, memory_count: 0, subcategories: [] };
    }

    meta.memory_count = (meta.memory_count || 0) + 1;

    // Add subcategory if this isn't the leaf directory
    if (i < parts.length - 1) {
      const subcat = parts[i];
      if (!meta.subcategories) meta.subcategories = [];
      if (!meta.subcategories.includes(subcat)) {
        meta.subcategories.push(subcat);
      }
    }

    atomicWriteSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
  }
}

function findTagOverlaps(index, newTags, newId, minOverlap = 2) {
  const overlaps = [];
  if (!newTags || newTags.length < minOverlap) return overlaps;

  const newTagSet = new Set(newTags);
  for (const [id, entry] of Object.entries(index.memories)) {
    if (id === newId) continue;
    const entryTags = Array.isArray(entry.tags) ? entry.tags : [];
    const shared = entryTags.filter(t => newTagSet.has(t));
    if (shared.length >= minOverlap) {
      overlaps.push(id);
    }
  }
  return overlaps;
}

// A new memory is linked to at most this many memories that share its tags.
// Without a limit, memories that all carry the same two tags are each linked
// to every other one, and associations.json grows with the square of them.
const TAG_LINK_MAX = 20;

/** The memories of `ids` to link: most tags shared first, then the newest. */
function closestTagOverlaps(index, ids, newTags, limit = TAG_LINK_MAX) {
  if (ids.length <= limit) return ids;
  const newTagSet = new Set(newTags);
  const rank = new Map(ids.map((id) => {
    const entry = index.memories[id];
    return [id, [new Set(entry.tags.filter((t) => newTagSet.has(t))).size, Date.parse(entry.created) || 0]];
  }));
  return [...ids].sort((a, b) => {
    const [sa, ca] = rank.get(a);
    const [sb, cb] = rank.get(b);
    return (sb - sa) || (cb - ca) || (a < b ? -1 : a > b ? 1 : 0);
  }).slice(0, limit);
}

// Smallest text similarity (normalized BM25, which already folds in how much of
// the new memory's wording the neighbour covers) for a neighbour to become a
// candidate. On a real brain the nearest same-type neighbour of an unrelated
// memory scores p50 0.017, p90 0.038, max 0.097; a restated fact scores well
// above (0.23 for a real supersede pair). Without it every write proposed its
// nearest neighbour, however unrelated.
const TEXT_NEIGHBOR_MIN = 0.1;

const projectOf = (entry) => ((entry && entry.encoding_context) || {}).project || '';

/**
 * Memories in the same scope whose text is closest to the new one — the second
 * candidate source for contradiction proposals.
 *
 * Tag overlap alone misses the commonest reversal: a fact restated in new
 * words with different tags ("mortgage" one day, "home-loan" the next; "primary
 * domain migrated to brainmemory.ai" vs an older "API lives at
 * api.brainmemory.work"). Lexical neighbours catch those.
 *
 * Scope is the project, and memories with no project (personal facts, and
 * every write from a chat host such as the hosted connector) form one scope of
 * their own, so a generic word overlap across unrelated work never becomes a
 * proposal. Candidates must clear an absolute similarity floor and stay close
 * to the best match, and are capped small: each still has to pass
 * proposeSupersessions' type filter and the agent's judgement.
 */
function findTextNeighbors(searchIndex, index, mem, newId, limit = 3) {
  try {
    const project = projectOf(mem);
    const query = `${mem.title || ''} ${mem.content || ''}`.slice(0, 2000);
    const scores = bm25Search(searchIndex, query);
    const ranked = Object.entries(scores)
      .filter(([mid]) => mid !== newId && index.memories[mid] && !isReminder(index.memories[mid]))
      .filter(([mid]) => projectOf(index.memories[mid]) === project)
      .filter(([, sc]) => sc >= TEXT_NEIGHBOR_MIN)
      .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1));
    if (!ranked.length) return [];
    const top = ranked[0][1];
    // Relative floor: only neighbours close to the best match, not the tail.
    return ranked.filter(([, sc]) => sc >= top * 0.6).slice(0, limit).map(([mid]) => mid);
  } catch {
    return [];
  }
}

function trySync() {
  const brainDir = getBrainDir();

  // Try cloud sync first
  const cloudConfig = path.join(brainDir, '.cloud', 'config.json');
  if (fs.existsSync(cloudConfig)) {
    try {
      execSync('brain cloud push', { stdio: 'pipe', timeout: 30000 });
      return { method: 'cloud', success: true };
    } catch (err) {
      return { method: 'cloud', success: false, error: err.message };
    }
  }

  // Try git sync
  const gitConfig = path.join(brainDir, '.sync', 'config.json');
  if (fs.existsSync(gitConfig)) {
    try {
      const result = require('../src/git-sync').push(brainDir);
      return result.pushed
        ? { method: 'git', success: true, ...(result.history ? { message: result.message } : {}) }
        : { method: 'git', success: false, error: result.message };
    } catch (err) {
      return { method: 'git', success: false, error: err.message };
    }
  }

  return { method: 'none', success: false, error: 'No sync configured (cloud or git)' };
}

// --- Main ---

// --- Replay protection -------------------------------------------------------
//
// A tool call can be executed twice: a client retries after a timeout, or a host
// replays an approved write. Without a guard the second run stores the same
// memory again under a new id. A write is treated as a replay — and answered
// with the memory already stored — when title, type, origin, path and content
// all match a memory created inside this window. Outside it, storing the same
// text again is taken to be deliberate.
const REPLAY_WINDOW_MS = 10 * 60 * 1000;

function bodyHash(content) {
  return contentHash(String(content).trim());
}

/** The id of a just-stored memory this write repeats, or null. */
function findReplay(brainDir, index, mem, origin, hash, now) {
  const nowMs = Date.parse(now);
  for (const [id, entry] of Object.entries(index.memories || {})) {
    if (entry.body_hash !== hash) continue;
    // Asked for again after it was finished: that is a new reminder, not a repeat.
    if (isReminder(entry) && stateOf(entry, readStateFiles(brainDir).byId.get(id)).status !== 'open') continue;
    if (entry.title !== mem.title || entry.type !== mem.type || entry.origin !== origin) continue;
    // The first write may have been moved off an occupied path (uniquePath).
    if (entry.path !== mem.path && entry.path !== suffixedPath(mem.path, id)) continue;
    const age = nowMs - Date.parse(entry.created);
    if (age >= 0 && age <= REPLAY_WINDOW_MS) return id;
  }
  return null;
}

/** `notes/x.md` → `notes/x-<id suffix>.md`. */
function suffixedPath(relPath, id) {
  const ext = path.posix.extname(relPath);
  return `${relPath.slice(0, relPath.length - ext.length)}-${id.split('_').pop()}${ext}`;
}

/**
 * A path no other memory occupies. Two memories with the same title derive the
 * same path; writing the second over the first would destroy the first one's
 * content while its index entry lived on, pointing at the wrong file.
 */
function uniquePath(brainDir, index, relPath, id) {
  const taken = (p) =>
    fs.existsSync(path.join(brainDir, p)) ||
    Object.values(index.memories || {}).some((e) => e.path === p);
  return taken(relPath) ? suffixedPath(relPath, id) : relPath;
}

const MAX_TITLE_CHARS = 200;
// The reading limit of src/memory-file.js, less what the header gains later:
// the signature and up to 50 rows of recall history.
const MAX_FILE_BYTES = 1024 * 1024 - 6 * 1024;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Check the shape of one memory's fields, so a wrong one is refused by name
 * and never stored as a broken value. A number sent as text is read as the
 * number; a salience or confidence below 0 becomes 0.
 *
 * @returns {{mem: Object}|{error: string}}
 */
function checkShape(raw) {
  const mem = { ...raw };
  for (const field of ['title', 'type', 'path', 'content']) {
    if (mem[field] != null && typeof mem[field] !== 'string') return { error: `"${field}" must be text` };
  }
  // A title is one line: it is quoted in the one-line receipt and kept in the
  // index, where every recall returns it.
  if (typeof mem.title === 'string') {
    const chars = Array.from(mem.title.replace(/\s+/g, ' ').trim());
    mem.title = chars.length > MAX_TITLE_CHARS ? chars.slice(0, MAX_TITLE_CHARS - 1).join('') + '…' : chars.join('');
  }
  for (const field of ['salience', 'confidence', 'strength_adjustment']) {
    if (mem[field] == null) continue;
    const text = typeof mem[field] === 'string' ? mem[field].trim() : null;
    const n = typeof mem[field] === 'number' ? mem[field] : (text ? Number(text) : NaN);
    if (!Number.isFinite(n)) return { error: `"${field}" must be a number` };
    mem[field] = field === 'strength_adjustment' ? n : Math.max(0, n);
  }
  const list = (value, name, { numbers = false } = {}) => {
    if (value == null) return { value };
    if (!Array.isArray(value)) return { error: `"${name}" must be a list` };
    const out = [];
    for (const item of value) {
      if (typeof item === 'string') out.push(item);
      else if (numbers && typeof item === 'number' && Number.isFinite(item)) out.push(String(item));
      else return { error: `"${name}" must be a list of text values` };
    }
    return { value: out };
  };
  for (const field of ['tags', 'related', 'supersedes']) {
    const r = list(mem[field], field, { numbers: field === 'tags' });
    if (r.error) return r;
    mem[field] = r.value;
  }
  if (mem.encoding_context != null) {
    if (!isPlainObject(mem.encoding_context)) return { error: '"encoding_context" must be an object: { project, topics, task_type }' };
    const r = list(mem.encoding_context.topics, 'encoding_context.topics', { numbers: true });
    if (r.error) return r;
    mem.encoding_context = { ...mem.encoding_context, topics: r.value };
    if (r.value == null) delete mem.encoding_context.topics;
  }
  return { mem };
}

/** A write that is turned down. `payload` is what the command prints on stderr. */
class MemorizeError extends Error {
  constructor(payload) {
    super(payload.error);
    this.payload = payload;
  }
}

function refuse(payload) {
  throw new MemorizeError(payload);
}

/**
 * Store the memories of one input and return what the command prints. Shared with
 * `brain remind`; prints nothing and never ends the process.
 *
 * @param {Object} input - { memories: [...], agent? }
 * @returns {Object} { stored, total, index_count, ... }
 * @throws {MemorizeError} when a memory is refused
 */
function storeMemories(input) {
  HOST_AGENT = detectAgent(input && input.agent);

  if (!isPlainObject(input) || !Array.isArray(input.memories) || input.memories.length === 0) {
    refuse({ error: 'Input must have a non-empty "memories" array' });
  }

  const brainDir = getBrainDir();

  // Validate brain exists
  if (!fs.existsSync(path.join(brainDir, 'index.json'))) {
    refuse({ error: 'Brain not initialized. Run `brain init` first.' });
  }

  // Read current state. Nobody else may write from here until ours is written.
  return withBrainLock(brainDir, () => storeLocked(brainDir, input));
}

function storeLocked(brainDir, input) {
  let index;
  try {
    index = readIndex();
  } catch (err) {
    refuse({
      error: `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.`,
    });
  }

  let associations;
  try {
    associations = readAssociations() || { version: 1, edges: {} };
  } catch (err) {
    refuse({
      error: `Corrupt associations.json in ~/.brain/ — ${err.message}`,
    });
  }

  let searchIndex;
  try {
    searchIndex = readSearchIndex(brainDir) || createSearchIndex();
  } catch (err) {
    // Search index is non-critical — rebuild from scratch
    searchIndex = createSearchIndex();
  }

  const now = new Date().toISOString();
  // Quarantine mode ('off' | 'flag' | 'enforce', default 'flag') — read once;
  // readConfig tolerates a missing/corrupt config.json by falling back to defaults.
  const config = readConfig();
  const results = [];
  const newIds = [];
  const pinnedToAdd = [];
  const clampsReported = [];
  const auditErrors = [];
  let signingKey = null;
  let archivedIds = null;

  // Every memory of the input is checked before the first one is written, so
  // a refused memory never leaves the ones before it half stored.
  const prepared = [];
  let openReminders = null;
  for (const given of input.memories) {
    if (!isPlainObject(given)) refuse({ error: 'Each memory must be an object with title, type, path and content' });
    // A reminder decides its own place and first line, and cannot fade (src/reminders.js).
    let rawMem = given;
    if (isReminder(given)) {
      try { rawMem = prepareReminder(given, { now: new Date(now), config }); } catch (err) {
        refuse({ error: `${err.message} — memory: ${JSON.stringify(given.title || 'untitled')}` });
      }
    }

    const shape = checkShape(rawMem);
    if (shape.error) {
      refuse({ error: `${shape.error} — memory: ${JSON.stringify(typeof rawMem.title === 'string' ? rawMem.title : 'untitled')}` });
    }
    rawMem = shape.mem;

    // Validate required fields
    if (![rawMem.title, rawMem.type, rawMem.path, rawMem.content].every((v) => v && v.trim())) {
      refuse({
        error: `Memory missing required fields (title, type, path, content): ${JSON.stringify(rawMem.title || 'untitled')}`,
      });
    }

    if (!Object.hasOwn(TYPE_DEFAULTS, rawMem.type)) {
      refuse({ error: `Unknown memory type: ${rawMem.type}` });
    }

    // Bitemporal window, if the author bounded one. Rejected at write time
    // rather than stored: an inverted window makes the memory invisible to
    // every as-of query, which is far harder to notice than a failed write.
    const validity = validateValidity(rawMem);
    if (validity) {
      refuse({ error: `${validity.error} — memory: ${JSON.stringify(rawMem.title)}` });
    }

    // Provenance gate (ASI06) — decide what this origin is allowed to claim
    // before anything reaches disk.
    const policy = applyOriginPolicy(rawMem);
    if (policy.error) {
      refuse({ error: `${policy.error} — memory: ${JSON.stringify(rawMem.title)}` });
    }
    const { origin } = policy;
    const mem = policy.mem;
    if (!isReminder(mem)) delete mem.due; // means nothing on other types
    for (const c of policy.clamps) clampsReported.push({ ...c, title: rawMem.title });

    const cueCheck = normalizeCues(mem.cues);
    if (cueCheck.error) {
      refuse({ error: `${cueCheck.error} — memory: ${JSON.stringify(rawMem.title)}` });
    }
    mem.cues = cueCheck.cues;
    mem.derived_from = cleanSources(mem.derived_from);

    // ASI06 content lint + quarantine decision. Lint runs for every origin
    // (cheap, and the flags feed forensics even when nothing is quarantined);
    // the decision flags low-trust origins and injection-shaped content.
    const lint = lintMemoryContent(mem);
    const authorizedBy = normalizeAuthorizedBy(mem.authorized_by);
    if (authorizedBy && authorizedBy.error) {
      refuse({ error: `${authorizedBy.error} — memory: ${JSON.stringify(rawMem.title)}` });
    }
    const quarantine = quarantineDecision({ origin, lintResult: lint, config, authorizedBy });
    mem.authorization = isAuthorizationClaim(lint);
    mem.authorized_by = mem.authorization ? authorizedBy : undefined;

    // Sensitive-topic consent (src/sensitivity.js). `blocked` content is
    // refused outright; `sensitive` content is stored only after the user
    // opted in — otherwise it lands quarantined and hidden, and approving it
    // is the per-item consent. Evaluated after the origin gate so a refusal
    // names the real reason, and before anything reaches disk.
    const sensitivity = sensitivityDecision(mem, config);
    if (sensitivity.error) {
      refuse({ error: `${sensitivity.error} — memory: ${JSON.stringify(rawMem.title)}` });
    }
    if (sensitivity.action === 'refuse') {
      // The refusal is part of the trail too: it records that a write was
      // attempted and why it was refused, never what it said (no title, no
      // content, no path). A trail failure must not turn a refusal into a write.
      try {
        appendAudit(brainDir, {
          ts: now,
          event: 'memorize_refused',
          origin,
          agent: HOST_AGENT,
          type: mem.type,
          sensitivity: 'blocked',
          sensitivity_categories: sensitivity.categories,
          declared: sensitivity.requested === 'blocked',
        });
      } catch (_) { /* the refusal below still stands */ }
      refuse({
        error: `Refused: content classified "blocked" (${sensitivity.categories.join(', ') || 'declared by caller'}) — ` +
               `identification numbers, criminal history and immigration status are never stored — memory: ${JSON.stringify(rawMem.title)}`,
        sensitivity: 'blocked',
        categories: sensitivity.categories,
      });
    }
    if (sensitivity.action === 'quarantine') {
      quarantine.quarantined = true;
      quarantine.reasons = [...quarantine.reasons, SENSITIVE_OPT_OUT_REASON];
    }
    mem.sensitivity = sensitivity.level;
    if (isReminder(mem)) {
      const refusal = refusalOf({ lint, quarantine });
      if (refusal) refuse({ error: refusal });
    }
    // A write that lands pending verification cannot be born pinned: the pin
    // would load an unreviewed memory into every session. Dropped, not
    // refused, so the memory itself is kept — the result says why.
    const pinDropped = Boolean(mem.pinned && quarantine.quarantined);
    if (pinDropped) mem.pinned = false;
    mem.pin_priority = Number.isFinite(Number(mem.pin_priority)) ? Number(mem.pin_priority) : 0;

    // A path given without an extension ("professional/projects/acme") is how
    // agents and older integrations have always written one: it is read as
    // that name with .md, so the save goes through and can be read back.
    if (typeof mem.path === 'string' && !/\.[^/.]*$/.test(mem.path) && !mem.path.endsWith('/') && isMemoryPath(`${mem.path}.md`)) {
      mem.path = `${mem.path}.md`;
    }
    // A traversal attempt is refused, here and not at the write.
    validateBrainPath(path.join(brainDir, mem.path), brainDir);
    // The same rule the reading side applies (src/memory-file.js): anything
    // else would be stored and then never read back, or land on one of
    // brain's own files.
    if (!isMemoryPath(mem.path)) {
      refuse({
        error: `Invalid path ${JSON.stringify(mem.path)}: a memory path is relative to the brain, ends in .md and has no ` +
               `folder or file name starting with a dot (for example "professional/notes/title.md") — memory: ${JSON.stringify(rawMem.title)}`,
      });
    }

    // No reader opens a memory file above 1 MiB (src/memory-file.js), so text
    // that large would be stored and never found again. Measured as the file
    // will be written, the id aside, with room left for what recalls add.
    const fileBytes = Buffer.byteLength(
      buildMemoryFileContent(mem, 'mem_00000000_000000', now, origin, policy.policy.decay_multiplier, quarantine).fileContent, 'utf-8');
    if (fileBytes > MAX_FILE_BYTES) {
      refuse({
        error: `Content too large: with its header this memory takes ${fileBytes.toLocaleString('en-US')} bytes, and a memory ` +
               `holds at most ${MAX_FILE_BYTES.toLocaleString('en-US')}. Store it in parts — memory: ${JSON.stringify(rawMem.title)}`,
      });
    }

    const hash = bodyHash(mem.content);
    const sameWrite = (p) => p.hash === hash && p.origin === origin &&
      p.mem.title === mem.title && p.mem.type === mem.type && p.mem.path === mem.path;
    if (isReminder(mem) && !findReplay(brainDir, index, mem, origin, hash, now) && !prepared.some(sameWrite)) {
      if (openReminders == null) {
        openReminders = readReminders(brainDir, { index, config }).reminders.filter((x) => x.status === 'open').length;
      }
      if (openReminders >= LIMITS.open) {
        refuse({ error: `There are ${LIMITS.open} open reminders already. Finish or cancel some first (brain remind list)` });
      }
      openReminders++;
    }

    prepared.push({ rawMem, mem, origin, policy, lint, quarantine, sensitivity, cueCheck, pinDropped, hash });
  }

  for (const { rawMem, mem, origin, policy, lint, quarantine, sensitivity, cueCheck, pinDropped, hash } of prepared) {
    // A reminder is the user's note, open until the user finishes it: storing a
    // memory does not replace one. Its id is taken out of what this memory
    // replaces, and the answer says so. `brain supersede` does it on purpose.
    const keptReminders = [...new Set(Array.isArray(mem.supersedes) ? mem.supersedes : [])]
      .filter((t) => typeof t === 'string' && Object.hasOwn(index.memories, t) && isReminder(index.memories[t]));
    if (keptReminders.length) mem.supersedes = mem.supersedes.filter((t) => !keptReminders.includes(t));
    const remindersKept = (id) => (keptReminders.length ? {
      reminders_not_replaced: keptReminders,
      reminders_note: `A reminder is not replaced by storing a memory: it is still open. To finish it: brain remind done <reminder id>. To replace it on purpose: brain supersede <reminder id> --by ${id}`,
    } : {});
    // Replay protection: an identical write that just landed is answered with
    // the memory already stored, not stored again.
    const replayId = findReplay(brainDir, index, mem, origin, hash, now);
    if (replayId) {
      const prior = index.memories[replayId];
      // The repeat may add what the first write lacked: the memories this one
      // replaces. Applied to the memory already stored, as `brain supersede`
      // does. Held back when either write waits for review (see below).
      const added = [...new Set(Array.isArray(mem.supersedes) ? mem.supersedes : [])].filter((t) =>
        t !== replayId && index.memories[t] && prior.superseded_by !== t &&
        index.memories[t].superseded_by !== replayId);
      const held = added.length > 0 && Boolean(prior.quarantined || quarantine.quarantined);
      let replaced = [];
      let staleAfterReplay = [];
      if (added.length && !held) {
        replaced = applySupersession(brainDir, index, replayId, added, { validUntil: supersessionInstant(prior) });
      }
      if (replaced.length) {
        prior.supersedes = [...new Set([...(prior.supersedes || []), ...replaced.map((t) => t.id)])];
        setFrontmatterFields(brainDir, prior.path, { supersedes: headerList(prior.supersedes) }, { raw: ['supersedes'] });
        for (const t of replaced) reinforceEdge(associations, replayId, t.id, 'manual', 0.20);
        try {
          appendAudit(brainDir, { ts: now, event: 'supersede', id: replayId, superseded: replaced.map((t) => t.id), valid_until: supersessionInstant(prior) });
        } catch (err) {
          auditErrors.push({ id: replayId, error: err.message });
        }
        staleAfterReplay = staleDerivatives(brainDir, index, { replacedBy: replayId });
      }
      results.push({
        id: replayId,
        title: prior.title,
        path: prior.path,
        type: prior.type,
        cognitive_type: prior.cognitive_type,
        strength: prior.strength,
        decay_rate: prior.decay_rate,
        origin: prior.origin,
        salience: prior.salience,
        confidence: prior.confidence,
        tags: prior.tags || [],
        edges_created: 0,
        duplicate: true,
        ...(prior.quarantined
          ? { quarantine_pending: true, quarantine_reasons: prior.quarantine_reasons || [] }
          : {}),
        ...(prior.due ? { due: prior.due } : {}),
        ...(replaced.length ? { superseded: replaced } : {}),
        ...(staleAfterReplay.length ? { stale_derivatives: staleAfterReplay } : {}),
        ...(held ? { supersede_not_applied: added, supersede_note: 'This memory waits for review. After `brain verify approve`, run `brain supersede <old_id> --by <this id>`.' } : {}),
        ...remindersKept(replayId),
      });
      continue;
    }

    // Generate ID
    // An id already in use, live or archived, is never given out again: the
    // second memory would take the first one's place in the index.
    if (!archivedIds) {
      // A damaged archive index must not stop a write.
      try { archivedIds = new Set(Object.keys(((readArchiveIndex() || {}).memories) || {})); } catch (_) { archivedIds = new Set(); }
    }
    let id = generateId();
    while (index.memories[id] || archivedIds.has(id)) id = generateId();
    newIds.push(id);

    // Validated before it is made unique, so a traversal attempt is refused
    // rather than renamed.
    validateBrainPath(path.join(brainDir, mem.path), brainDir);
    mem.path = uniquePath(brainDir, index, mem.path, id);

    // Signed provenance: sign the trust-bearing fields before anything is
    // written, so the file and the index entry carry the same signature.
    if (signatureMode(config) !== 'off') {
      signingKey = signingKey || loadOrCreateKey(brainDir);
      mem.sig = signFields(signingKey, {
        id, type: mem.type, origin, created: now, title: mem.title, body: mem.content, authorization: mem.authorization,
      });
    }

    // Compute strength/decay
    const { fileContent, strength, decay_rate } = buildMemoryFileContent(
      mem, id, now, origin, policy.policy.decay_multiplier, quarantine
    );

    // Create directories
    const fullPath = path.join(brainDir, mem.path);
    validateBrainPath(fullPath, brainDir);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });

    // Write memory file
    atomicWriteSync(fullPath, fileContent);

    // Record the write before reporting success. An audit failure is surfaced
    // rather than thrown: the memory is already on disk, and silently dropping
    // the trail would be the worse outcome of the two.
    try {
      appendAudit(brainDir, {
        ts: now,
        event: 'memorize',
        id,
        origin,
        agent: HOST_AGENT,
        type: mem.type,
        // A sensitive memory's title and path (a slug of the title) usually
        // state the sensitive fact itself. The trail is append-only and travels
        // with every sync, so it names such a memory by id only.
        ...contentFields(mem),
        salience: mem.salience ?? 0.5,
        confidence: mem.confidence ?? 0.7,
        decay_rate,
        entrenched: Boolean(mem.pinned || mem.stable),
        clamped: policy.clamps.map((c) => c.field),
        ...(lint.flags.length ? { lint: lint.flags.map((f) => f.rule) } : {}),
        ...(quarantine.quarantined ? { quarantined: true, quarantine_reasons: quarantine.reasons } : {}),
        ...(mem.sensitivity !== 'standard' ? { sensitivity: mem.sensitivity, sensitivity_categories: sensitivity.categories } : {}),
      });
    } catch (err) {
      auditErrors.push({ id, error: err.message });
    }

    // Update index
    const indexEntry = buildIndexEntry(mem, id, strength, decay_rate, now, origin, quarantine);
    // Integrity baseline (OWASP ASI06, Store phase): record what this memory
    // said the moment the brain agreed with it, hashed from the exact bytes
    // just written. `brain audit` compares against this to catch edits that
    // never came through a write path — the one poisoning route every other
    // defense here is blind to. See src/integrity.js.
    indexEntry.content_hash = contentHash(fileContent);
    // The content alone, so a repeat of this write can be recognised.
    indexEntry.body_hash = hash;
    // The text the edit stamp belongs to, and the text brain last saw here: an
    // edit made outside brain is told from them (src/integrity.js).
    if (indexEntry.updated) indexEntry.updated_hash = indexEntry.text_seen = textHash(fileContent);
    if (mem.sig) indexEntry.sig = mem.sig;
    addMemory(index, id, indexEntry);

    // CoALA Phase 1: register a born-pinned memory in the pinned manifest
    if (mem.pinned) {
      pinnedToAdd.push({
        id,
        scope: mem.pin_scope || 'global',
        priority: mem.pin_priority || 0,
        token_estimate: indexEntry.token_estimate,
      });
    }

    // Temporal invalidation: stamp `superseded_by` on each memory this one
    // replaces (index + frontmatter), plus the valid-time boundary the
    // replacement implies. The scorer strongly demotes a superseded memory so
    // the successor wins, without dropping it — "this was true until now"
    // stays answerable. Unknown target ids are skipped silently (they may have
    // been forgotten).
    //
    // ASI06: a quarantined write must NOT demote anything yet. Supersession is
    // a write against *existing, already-trusted* memory — a poisoned external
    // page claiming "the deploy target changed" would otherwise knock the real
    // memory down 4x at recall before any human looked at it, which is the
    // whole harm quarantine exists to prevent. The intent is recorded on the
    // pending memory and applied by `brain verify approve`.
    const targets = mem.supersedes || [];
    const deferSupersede = targets.length > 0 && quarantine.quarantined;
    let supersededNow = [];

    if (targets.length > 0 && !deferSupersede) {
      supersededNow = applySupersession(brainDir, index, id, targets, {
        validUntil: supersessionInstant({ valid_from: mem.valid_from, created: now }),
      });
      for (const t of supersededNow) reinforceEdge(associations, id, t.id, 'manual', 0.20);
    }

    const staleDerived = targets.length && !deferSupersede
      ? staleDerivatives(brainDir, index, { replacedBy: id })
      : [];

    // Update associations — explicit related links
    for (const relatedId of (mem.related || [])) {
      if (index.memories[relatedId]) {
        reinforceEdge(associations, id, relatedId, 'manual', 0.20);
      }
    }

    // Update associations — tag overlaps
    const tagOverlaps = findTagOverlaps(index, mem.tags, id);
    const tagLinks = closestTagOverlaps(index, tagOverlaps, mem.tags);
    for (const overlapId of tagLinks) {
      reinforceEdge(associations, id, overlapId, 'tag_overlap', 0.10);
    }

    // Tier B §10.2: surface potential contradictions so the agent can
    // adjudicate — never auto-resolved here. Each proposal carries the
    // `valid_until` a supersede would stamp, so the agent can offer the
    // boundary ("shall I mark the old one as ended on <date>?") instead of
    // leaving two unbounded facts competing in every future recall.
    const potentialConflicts = proposeSupersessions(
      index,
      { ...mem, created: now },
      // A proposal carries the other memory's title. One that recall would not
      // show (waiting for review, or a sensitive topic without the opt-in)
      // must not reach the agent this way either.
      [...new Set([...tagOverlaps, ...findTextNeighbors(searchIndex, index, mem, id)])].filter((otherId) => {
        const other = index.memories[otherId];
        return other && !(other.quarantined && hidesPending(config)) && !isSensitiveHidden(other, config);
      }),
      { now },
    );

    // Update search index
    addDocument(searchIndex, id, {
      title: mem.title,
      tags: mem.tags,
      cues: mem.cues,
      body: mem.content,
    });

    // Update _meta.json files
    updateMetaFiles(brainDir, mem.path);

    const edgesCreated = (mem.related || []).filter(r => index.memories[r]).length + tagLinks.length;

    results.push({
      id,
      title: mem.title,
      path: mem.path,
      type: mem.type,
      cognitive_type: mem.cognitive_type || 'semantic',
      strength,
      decay_rate,
      origin,
      salience: mem.salience ?? 0.5,
      confidence: mem.confidence ?? 0.7,
      tags: mem.tags || [],
      ...((mem.cues || []).length ? { cues: mem.cues } : {}),
      ...(cueCheck.truncated ? { cues_truncated_to: MAX_CUES } : {}),
      edges_created: edgesCreated,
      ...(potentialConflicts.length ? { potential_conflicts: potentialConflicts } : {}),
      // Surfaced so the agent can tell the user a write went to pending
      // verification (and why) — mirrors provenance_clamps reporting.
      ...(quarantine.quarantined
        ? { quarantine_pending: true, quarantine_reasons: quarantine.reasons }
        : {}),
      ...(lint.flags.length ? { lint_flags: lint.flags.map((f) => f.rule) } : {}),
      ...(lint.flags.some((f) => f.rule === 'credential') ? { credential_warning: CREDENTIAL_WARNING } : {}),
      // Consent tier. `sensitive_opt_out` means the memory is stored but hidden
      // until the user opts in (config) or approves it (`brain verify approve`).
      ...(mem.sensitivity !== 'standard' ? { sensitivity: mem.sensitivity } : {}),
      ...(sensitivity.action === 'quarantine' ? { sensitive_opt_out: true } : {}),
      ...(mem.authorization ? { authorization_claim: true } : {}),
      ...(pinDropped ? { pin_dropped: 'pending verification — pin it after `brain verify approve`' } : {}),
      ...(supersededNow.length ? { superseded: supersededNow } : {}),
      // Summaries and lessons built from a memory just replaced: they still
      // state the old fact (src/derived.js).
      ...(staleDerived.length ? { stale_derivatives: staleDerived } : {}),
      // Held back until verification — surfaced so the agent can tell the user
      // the replacement it asked for has not taken effect yet.
      ...(deferSupersede ? { supersede_pending: targets } : {}),
      ...remindersKept(id),
      ...(mem.valid_from ? { valid_from: mem.valid_from } : {}),
      ...(mem.valid_until ? { valid_until: mem.valid_until } : {}),
      ...(mem.due ? { due: mem.due } : {}),
    });
  }

  // Write all updated state
  writeIndex(index);
  writeAssociations(associations);
  writeSearchIndex(brainDir, searchIndex);

  // CoALA Phase 1: persist any born-pinned memories to the pinned manifest
  if (pinnedToAdd.length > 0) {
    const pinned = readPinned();
    for (const p of pinnedToAdd) {
      pinned.pins = pinned.pins.filter((x) => x.id !== p.id);
      pinned.pins.push(p);
    }
    writePinned(pinned);
  }

  return {
    stored: results,
    total: results.length,
    index_count: index.memory_count,
    // Only present when the provenance policy actually lowered something, so
    // the agent can tell the user a claim was downgraded and why.
    ...(clampsReported.length ? { provenance_clamps: clampsReported } : {}),
    ...(auditErrors.length ? { audit_errors: auditErrors } : {}),
  };
}

/**
 * @param {string} [inputText] the JSON input, for a caller that runs this in its
 *   own process (the connector's engine worker). Omitted on the command line,
 *   where the input is read from stdin.
 */
async function memorizeMain(inputText) {
  const args = parseArgs(process.argv.slice(2));

  // Read JSON from stdin
  let inputData = '';
  if (typeof inputText === 'string') {
    inputData = inputText;
  } else {
    if (process.stdin.isTTY) {
      console.error(JSON.stringify({ error: 'No input provided. Pipe JSON via stdin.' }));
      process.exit(1);
    }

    // Read stdin as a stream. The '/dev/stdin' path fails with ENXIO on Linux CI
    // and doesn't exist on Windows; readFileSync(0) throws EAGAIN on macOS when
    // the parent hands over a non-blocking pipe. The stream handles both.
    process.stdin.setEncoding('utf-8');
    for await (const chunk of process.stdin) inputData += chunk;
  }

  let input;
  try {
    input = JSON.parse(inputData);
  } catch (err) {
    console.error(JSON.stringify({ error: `Invalid JSON input: ${err.message}` }));
    process.exit(1);
  }

  const output = storeMemories(input);

  // Sync if requested
  if (args.sync || input.auto_sync) {
    const syncResult = trySync();
    output.sync = syncResult;
  }

  console.log(JSON.stringify(output, null, 2));
}

// An error is reported as JSON on stderr with exit code 1. Anything thrown that
// is not an Error passes through untouched: a host that runs this in its own
// process replaces process.exit with a throw of its own, and that must reach it.
async function main(inputText) {
  try {
    await memorizeMain(inputText);
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    console.error(JSON.stringify(err instanceof MemorizeError ? err.payload : { error: err.message }));
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { main, storeMemories, MemorizeError, detectAgent };
