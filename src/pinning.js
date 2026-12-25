/**
 * Brain Memory — Pinning (CoALA Phase 1)
 *
 * Pin/unpin a memory into the always-present semantic tier. Pinning is the fix
 * for the core reliability hole: a durable convention/preference must apply
 * every session regardless of recall score. A pinned memory is implicitly
 * decay-exempt (the scorer treats pinned || stable as exempt).
 *
 * The index entry is the source of truth read by recall/session-start; the
 * memory file's frontmatter is kept in sync for human-readability and git.
 */

const fs = require('fs');
const path = require('path');

const {
  getBrainDir,
  readIndex,
  writeIndex,
  readPinned,
  writePinned,
  validateBrainPath,
} = require('./index-manager');
const { withBrainLock } = require('./brain-lock');
const { keepBaseline } = require('./integrity');
const { headerText, headerSpan } = require('./file-header');

/** chars/4 token estimate; falls back to the title line for older entries. */
function estimateTokens(entry) {
  if (entry && typeof entry.token_estimate === 'number') return entry.token_estimate;
  return Math.ceil((((entry && entry.title) || '').length + 8) / 4);
}

/**
 * Update-or-insert scalar YAML frontmatter fields in a memory file (best effort;
 * the index entry remains the source of truth if the file is unreadable).
 *
 * A `null` value REMOVES the field's line (used by quarantine approval to strip
 * flags). Keys listed in `opts.raw` are written verbatim, without quoting —
 * for pre-formatted YAML values like inline arrays.
 */
function setFrontmatterFields(brainDir, memPath, fields, opts = {}) {
  const fullPath = path.join(brainDir, memPath);
  let content;
  // Best-effort contract: on a path violation (tampered/synced-in index entry
  // pointing outside ~/.brain) the file write is skipped — the index entry
  // remains the source of truth either way.
  try { validateBrainPath(fullPath, brainDir); } catch (_) { return; }
  try { content = fs.readFileSync(fullPath, 'utf-8'); } catch (_) { return; }

  const span = headerSpan(content);
  if (!span) return;

  const raw = new Set(opts.raw || []);
  let fm = content.slice(...span);
  const inserts = [];
  for (const [key, value] of Object.entries(fields)) {
    const re = new RegExp(`^(${key}:\\s*).*$`, 'm');
    if (value === null) {
      fm = fm.replace(new RegExp(`^${key}:.*\\n?`, 'm'), '');
      continue;
    }
    const formatted = raw.has(key) || typeof value !== 'string' ? String(value) : headerText(value);
    if (re.test(fm)) fm = fm.replace(re, (_, name) => name + formatted);
    else inserts.push(`${key}: ${formatted}\n`);
  }
  if (inserts.length) fm = fm.replace(/\s*$/, '\n') + inserts.join('');

  content = content.slice(0, span[0]) + fm + content.slice(span[1]);
  fs.writeFileSync(fullPath, content);
}

/**
 * Pin a memory (always-loaded). Sets pinned/pin_scope/pin_priority on the index
 * entry + frontmatter and records it in pinned.json.
 *
 * @param {string} [projectRoot] - Filesystem root (undefined = real ~/.brain)
 * @param {string} id - Memory ID
 * @param {Object} [opts] - { scope = "global"|"project:<name>", priority = 0 }
 * @returns {Object} Result or { error }
 */
/**
 * Whether a memory carrying an authorization claim (src/content-lint.js) may
 * be pinned. Only a user-origin claim qualifies, and only once it is backed by
 * the user's own words (`authorized_by`) or a human approved it in
 * `brain verify` — anything else would load a permission into every session on
 * the writer's say-so.
 */
function authorizationPinnable(entry) {
  if (!entry || !entry.authorization) return true;
  return entry.origin === 'user' && Boolean(entry.authorized_by || entry.vetted);
}

function pinMemory(projectRoot, id, opts = {}) {
  return withBrainLock(getBrainDir(projectRoot), () => pinMemoryUnlocked(projectRoot, id, opts));
}

function pinMemoryUnlocked(projectRoot, id, opts) {
  const scope = opts.scope || 'global';
  const priority = Number.isFinite(opts.priority) ? opts.priority : 0;
  // Session start loads a pin for `global` or for `project:<name>` only; any
  // other scope would be stored and never loaded.
  if (scope !== 'global' && !/^project:\S/.test(scope)) {
    return { error: `Invalid scope ${JSON.stringify(scope)}: use global or project:<name>` };
  }

  const index = readIndex(projectRoot);
  if (!index || !index.memories || !index.memories[id]) {
    return { error: `Memory not found: ${id}` };
  }

  const entry = index.memories[id];
  if (entry.type === 'reminder') {
    return { error: `A reminder is not pinned: it comes back by itself until it is handled (brain remind): ${id}` };
  }
  // ASI06: pinning is entrenchment — a memory still pending verification must
  // not reach the always-present tier. memorize already refuses born-pinned
  // low-trust writes; this closes the flag-then-pin bypass.
  if (entry.quarantined) {
    return {
      error: `Memory is pending verification — approve it first: brain verify approve ${id}`,
    };
  }
  if (!authorizationPinnable(entry)) {
    return {
      error: `Memory grants the agent a permission and is not backed by the user — ` +
        `only a user-origin claim with authorized_by, or one approved in brain verify, can be pinned: ${id}`,
    };
  }
  entry.pinned = true;
  entry.pin_scope = scope;
  entry.pin_priority = priority;

  // The file first, so its baseline follows brain's own write (see keepBaseline).
  const brainDir = getBrainDir(projectRoot);
  keepBaseline(brainDir, index, id, () => setFrontmatterFields(brainDir, entry.path, {
    pinned: true,
    pin_scope: scope,
    pin_priority: priority,
  }));
  writeIndex(index, projectRoot);

  const pinned = readPinned(projectRoot);
  pinned.pins = pinned.pins.filter((p) => p.id !== id);
  pinned.pins.push({ id, scope, priority, token_estimate: estimateTokens(entry) });
  writePinned(pinned, projectRoot);

  return { id, pinned: true, scope, priority };
}

/**
 * Unpin a memory. Clears the pinned flag and removes it from pinned.json. Leaves
 * an independent `stable` flag untouched.
 *
 * @param {string} [projectRoot] - Filesystem root (undefined = real ~/.brain)
 * @param {string} id - Memory ID
 * @returns {Object} Result or { error }
 */
function unpinMemory(projectRoot, id) {
  return withBrainLock(getBrainDir(projectRoot), () => unpinMemoryUnlocked(projectRoot, id));
}

function unpinMemoryUnlocked(projectRoot, id) {
  const index = readIndex(projectRoot);
  if (!index || !index.memories || !index.memories[id]) {
    return { error: `Memory not found: ${id}` };
  }

  const entry = index.memories[id];
  const wasPinned = !!entry.pinned;
  entry.pinned = false;

  const brainDir = getBrainDir(projectRoot);
  keepBaseline(brainDir, index, id, () => setFrontmatterFields(brainDir, entry.path, { pinned: false }));
  writeIndex(index, projectRoot);

  const pinned = readPinned(projectRoot);
  const before = pinned.pins.length;
  pinned.pins = pinned.pins.filter((p) => p.id !== id);
  writePinned(pinned, projectRoot);

  return { id, pinned: false, was_pinned: wasPinned, removed: before !== pinned.pins.length };
}

module.exports = {
  authorizationPinnable, pinMemory, unpinMemory, estimateTokens, setFrontmatterFields };
