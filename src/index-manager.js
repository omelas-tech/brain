/**
 * Brain Memory — Index Manager
 *
 * Utilities for reading, updating, and maintaining the ~/.brain/index.json
 * file. Used by hooks and external integrations.
 */

const fs = require('fs');
const path = require('path');
const { retryBusy, readReplaced } = require('./fs-retry');
const os = require('os');
const crypto = require('crypto');

const DEFAULT_BRAIN_DIR = path.join(os.homedir(), '.brain');
const INDEX_FILE = 'index.json';
const ASSOCIATIONS_FILE = 'associations.json';
const CONTEXTS_FILE = 'contexts.json';
const REVIEW_QUEUE_FILE = 'review-queue.json';
const ARCHIVE_INDEX_FILE = '_archived/index.json';
const SEARCH_INDEX_FILE = 'search-index.json';
const CONFIG_FILE = 'config.json';
const PINNED_FILE = 'pinned.json';
const SKILLS_INDEX_FILE = 'skills-index.json';

// CoALA Phase 0 — working-memory budget (token estimates, chars/4 heuristic).
// All values are conservative caps; the session-start aggregator never exceeds
// working_memory_budget_tokens and reports overflow rather than dropping silently.
const DEFAULT_CONFIG = {
  working_memory_budget_tokens: 3000,
  pin_budget_tokens: 1500,
  skills_index_budget_tokens: 800,
  recall_budget_tokens: 700,
  // Prompt-time recall (UserPromptSubmit hook): memories injected alongside a
  // user prompt. Small on purpose — it fires on every substantive prompt.
  prompt_recall_top: 3,
  prompt_recall_budget_tokens: 600,
  // Sensitive-topic consent (see src/sensitivity.js). Off by default: writes
  // classified `sensitive` are quarantined and hidden until the user opts in
  // here or approves them one by one with `brain verify approve`.
  sensitive_topics: false,
  // ASI06 quarantine for low-trust writes: 'off' (never flag), 'flag'
  // (recallable but marked + surfaced for verification), or 'enforce'
  // (excluded from recall/session-start until approved — the default).
  // Exclusion is evaluated at read time, so flipping the knob retroactively
  // hides/reveals already-pending memories. src/quarantine.js owns the
  // default; keep the two in step.
  quarantine_mode: 'enforce',
  // Most low-trust (tool-output / external) memories one recall result set
  // may hold, approved or not. See capLowTrust in src/provenance.js.
  recall_low_trust_max: 1,
  // Reminders (src/reminders.js). `reminders_show: false` keeps due ones out of
  // this device's sessions; the commands still work.
  reminders_show: true,
  // The time of day meant by a date without one, in this device's time zone.
  reminders_default_time: '00:00',
};

/**
 * Write data to a file atomically by writing to a temp file first,
 * then renaming. Prevents corruption if the process crashes mid-write.
 *
 * @param {string} filePath - Target file path
 * @param {string} data - Data to write
 */
function atomicWriteSync(filePath, data) {
  const tmpPath = filePath + '.tmp.' + crypto.randomBytes(4).toString('hex');
  fs.writeFileSync(tmpPath, data);
  retryBusy(() => fs.renameSync(tmpPath, filePath));
}

/**
 * Validate that a target path is within the brain directory.
 * Prevents path traversal attacks (e.g. categoryPath = '../../etc/passwd').
 *
 * @param {string} targetPath - The resolved path to validate
 * @param {string} brainDir - The brain directory root
 * @throws {Error} if targetPath is outside brainDir
 */
function validateBrainPath(targetPath, brainDir) {
  const resolved = path.resolve(targetPath);
  const resolvedBrain = path.resolve(brainDir);
  if (!resolved.startsWith(resolvedBrain + path.sep) && resolved !== resolvedBrain) {
    throw new Error(`Path traversal detected: ${targetPath} is outside ${brainDir}`);
  }

  // The string check above can be defeated by a symlink placed INSIDE the
  // brain dir (e.g. ~/.brain/professional/x -> /etc): the lexical path stays
  // inside while the write lands outside. Realpath the deepest existing
  // ancestor and require it to stay under the realpath'd brain root. Both
  // sides are realpath'd so a brain dir that is itself a symlink (BRAIN_DIR
  // pointing into Dropbox/iCloud) remains fully supported.
  let realBrain;
  try {
    realBrain = fs.realpathSync(resolvedBrain);
  } catch (_) {
    return; // brain dir doesn't exist yet (init paths) — nothing to escape from
  }

  // Refuse to write onto a path whose final component is itself a symlink —
  // whether it dangles or resolves, a memory file must be a regular file.
  let finalIsLink = false;
  try {
    finalIsLink = fs.lstatSync(resolved).isSymbolicLink();
  } catch (_) { /* doesn't exist — fine */ }
  if (finalIsLink) {
    throw new Error(`Refusing to write through symlink: ${targetPath}`);
  }

  let probe = resolved;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const realProbe = fs.realpathSync(probe);
  if (!realProbe.startsWith(realBrain + path.sep) && realProbe !== realBrain) {
    throw new Error(`Symlink escape detected: ${targetPath} resolves outside ${brainDir}`);
  }
}

/**
 * Resolve the brain directory path.
 *
 * Precedence: explicit `overrideBase` arg (tests / project-local brains) >
 * the `BRAIN_DIR` environment variable (point your brain at any synced folder —
 * Google Drive, Dropbox, iCloud, a git working copy, …) > the default `~/.brain`.
 *
 * `BRAIN_DIR` is the brain directory itself (the folder holding `index.json`),
 * not a parent. A leading `~/` is expanded since env vars are not shell-expanded.
 *
 * @param {string} [overrideBase] - Override base directory (for testing)
 * @returns {string} Absolute path to the brain directory
 */
function getBrainDir(overrideBase) {
  if (overrideBase) return path.join(overrideBase, '.brain');
  const env = process.env.BRAIN_DIR && process.env.BRAIN_DIR.trim();
  if (env) {
    const expanded = env === '~' || env.startsWith('~/')
      ? path.join(os.homedir(), env.slice(1))
      : env;
    return path.resolve(expanded);
  }
  return DEFAULT_BRAIN_DIR;
}

// Entries of an index that no command can use, by index object: see setAsideDamaged.
const damagedOf = new WeakMap();

/**
 * Take the entries out of an index that would stop every command: one that is not
 * an object, and one whose id every JavaScript object already has ("constructor").
 * writeIndex puts them back, so nothing the user has is thrown away.
 */
function setAsideDamaged(index) {
  const memories = index && index.memories;
  if (!memories || typeof memories !== 'object' || Array.isArray(memories)) return index;
  const usable = (id) => !(id in Object.prototype) && memories[id] !== null && typeof memories[id] === 'object' && !Array.isArray(memories[id]);
  const ids = Object.keys(memories);
  if (ids.every(usable)) return index;
  const pick = (keep) => Object.fromEntries(ids.filter((id) => usable(id) === keep).map((id) => [id, memories[id]]));
  index.memories = pick(true);
  damagedOf.set(index, pick(false));
  return index;
}

/** The ids that readIndex left out of `index.memories`. `brain audit` names them. */
function damagedEntries(index) {
  return Object.keys((index && damagedOf.get(index)) || {});
}

/**
 * Read and parse the brain index. Damaged entries are left out (setAsideDamaged).
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed index or null if not found
 */
function readIndex(projectRoot) {
  const indexPath = path.join(getBrainDir(projectRoot), INDEX_FILE);
  let text;
  try { text = readReplaced(indexPath); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  return setAsideDamaged(JSON.parse(text));
}

/**
 * Write the brain index back to disk.
 *
 * @param {Object} index - The index object to write
 * @param {string} [projectRoot] - Project root directory
 */
function writeIndex(index, projectRoot) {
  const indexPath = path.join(getBrainDir(projectRoot), INDEX_FILE);
  index.last_updated = new Date().toISOString();
  const damaged = damagedOf.get(index);
  const whole = damaged ? { ...index, memories: { ...damaged, ...index.memories } } : index;
  atomicWriteSync(indexPath, JSON.stringify(whole, null, 2) + '\n');
}

/**
 * Add a memory entry to the index.
 *
 * @param {Object} index - The index object
 * @param {string} id - Memory ID
 * @param {Object} entry - Memory index entry
 * @returns {Object} Updated index
 */
function addMemory(index, id, entry) {
  index.memories[id] = entry;
  index.memory_count = Object.keys(index.memories).length;
  return index;
}

/**
 * Remove a memory entry from the index.
 *
 * @param {Object} index - The index object
 * @param {string} id - Memory ID to remove
 * @returns {Object} Updated index
 */
function removeMemory(index, id) {
  delete index.memories[id];
  index.memory_count = Object.keys(index.memories).length;
  return index;
}

/**
 * Update a memory entry in the index (partial update).
 *
 * @param {Object} index - The index object
 * @param {string} id - Memory ID
 * @param {Object} updates - Fields to update
 * @returns {Object} Updated index
 */
function updateMemory(index, id, updates) {
  if (index.memories[id]) {
    Object.assign(index.memories[id], updates);
  }
  return index;
}

/**
 * Generate a new memory ID.
 *
 * @returns {string} Memory ID in format mem_YYYYMMDD_<6-hex>
 */
function generateId() {
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const hex = Math.random().toString(16).slice(2, 8);
  return `mem_${date}_${hex}`;
}

/**
 * Read a _meta.json file from a brain subdirectory.
 *
 * @param {string} categoryPath - Relative path within ~/.brain/
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed meta or null
 */
function readMeta(categoryPath, projectRoot) {
  const brainDir = getBrainDir(projectRoot);
  const metaPath = path.join(brainDir, categoryPath, '_meta.json');
  validateBrainPath(metaPath, brainDir);
  try {
    return JSON.parse(retryBusy(() => fs.readFileSync(metaPath, 'utf-8')));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Write a _meta.json file to a brain subdirectory.
 *
 * @param {string} categoryPath - Relative path within ~/.brain/
 * @param {Object} meta - Meta object to write
 * @param {string} [projectRoot] - Project root directory
 */
function writeMeta(categoryPath, meta, projectRoot) {
  const brainDir = getBrainDir(projectRoot);
  const metaPath = path.join(brainDir, categoryPath, '_meta.json');
  validateBrainPath(metaPath, brainDir);
  fs.mkdirSync(path.dirname(metaPath), { recursive: true });
  atomicWriteSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
}

/**
 * Get all memories grouped by category.
 *
 * @param {Object} index - The index object
 * @returns {Object} Map of category => [memory entries]
 */
function groupByCategory(index) {
  const groups = {};
  for (const [id, entry] of Object.entries(index.memories)) {
    const category = entry.path.split('/')[0];
    if (!groups[category]) groups[category] = [];
    groups[category].push({ id, ...entry });
  }
  return groups;
}

// --- Associations (Phase 1: Associative Network) ---

/**
 * Read the associations graph.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed associations or null
 */
function readAssociations(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), ASSOCIATIONS_FILE);
  if (!fs.existsSync(filePath)) return null;
  return normalizeAssociations(JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8'))));
}

/**
 * Fold flat `"a::b": {source, target, weight, …}` edges into the nested
 * adjacency map (`edges[a][b]`) every reader expects.
 *
 * The sleep cycle is agent-driven and some agents wrote propagation / dream /
 * manual links in the flat shape. The scorer looks edges up by memory id, so a
 * flat key could never match a node: those links were stored but never fired
 * during spreading activation. Normalizing on read repairs existing brains on
 * the next write, and any future flat edge is absorbed the same way.
 * Bidirectional, like reinforceEdge; an existing nested edge keeps the higher
 * weight.
 *
 * @param {Object} associations
 * @returns {Object} the same object, normalized in place
 */
function normalizeAssociations(associations) {
  if (!associations || typeof associations !== 'object') return associations;
  const edges = associations.edges;
  if (!edges || typeof edges !== 'object') return associations;
  for (const key of Object.keys(edges)) {
    if (!key.includes('::')) continue;
    const flat = edges[key];
    delete edges[key];
    if (!flat || typeof flat !== 'object') continue;
    const [a, b] = key.split('::');
    const src = flat.source || a;
    const dst = flat.target || b;
    if (!src || !dst || src === dst) continue;
    const edge = {
      weight: typeof flat.weight === 'number' ? flat.weight : 0.2,
      co_retrievals: flat.co_retrievals ?? flat.co_activations ?? 0,
      last_activated: flat.last_activated || flat.created || new Date().toISOString(),
      origin: flat.origin || 'manual',
    };
    for (const extra of ['note', 'insight', 'dream_score']) {
      if (flat[extra] !== undefined) edge[extra] = flat[extra];
    }
    for (const [from, to] of [[src, dst], [dst, src]]) {
      if (!edges[from] || typeof edges[from] !== 'object') edges[from] = {};
      const existing = edges[from][to];
      if (!existing || (existing.weight ?? 0) < edge.weight) edges[from][to] = { ...edge };
    }
  }
  return associations;
}

/**
 * Write the associations graph to disk.
 *
 * @param {Object} associations - The associations object
 * @param {string} [projectRoot] - Project root directory
 */
function writeAssociations(associations, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), ASSOCIATIONS_FILE);
  atomicWriteSync(filePath, JSON.stringify(associations, null, 2) + '\n');
}

/**
 * Reinforce (or create) an edge between two memories.
 *
 * @param {Object} associations - The associations object
 * @param {string} idA - First memory ID
 * @param {string} idB - Second memory ID
 * @param {string} origin - Origin type (manual, tag_overlap, co_retrieval, propagation, creative)
 * @param {number} [initialWeight=0.20] - Weight for new edges
 * @returns {Object} Updated associations
 */
function reinforceEdge(associations, idA, idB, origin, initialWeight = 0.20) {
  if (idA === idB) return associations;
  if (!associations.edges) associations.edges = {};

  // Ensure bidirectional entries
  for (const [src, dst] of [[idA, idB], [idB, idA]]) {
    if (!associations.edges[src]) associations.edges[src] = {};
    const edge = associations.edges[src][dst];
    if (edge) {
      // Hebbian reinforcement: new_weight = min(1.0, weight + 0.10 * (1.0 - weight))
      edge.weight = Math.min(1.0, edge.weight + 0.10 * (1.0 - edge.weight));
      edge.co_retrievals = (edge.co_retrievals || 0) + 1;
      edge.last_activated = new Date().toISOString();
    } else {
      associations.edges[src][dst] = {
        weight: initialWeight,
        co_retrievals: 0,
        last_activated: new Date().toISOString(),
        origin: origin,
      };
    }
  }
  return associations;
}

/**
 * Get all neighbors of a memory with their edge weights.
 *
 * @param {Object} associations - The associations object
 * @param {string} id - Memory ID
 * @returns {Object[]} Array of {id, weight, co_retrievals, last_activated, origin}
 */
function getNeighbors(associations, id) {
  if (!associations || !associations.edges || !associations.edges[id]) return [];
  return Object.entries(associations.edges[id]).map(([neighborId, edge]) => ({
    id: neighborId,
    ...edge,
  }));
}

/**
 * Apply time-based decay to all association weights and prune weak links.
 *
 * @param {Object} associations - The associations object
 * @param {number} [decayBase=0.998] - Daily decay base
 * @param {number} [pruneThreshold=0.05] - Prune links below this weight
 * @returns {Object} Updated associations with decayed/pruned edges
 */
function decayAssociations(associations, decayBase = 0.998, pruneThreshold = 0.05) {
  if (!associations || !associations.edges) return associations;
  const now = new Date();

  for (const srcId of Object.keys(associations.edges)) {
    for (const dstId of Object.keys(associations.edges[srcId])) {
      const edge = associations.edges[srcId][dstId];
      const lastActivated = new Date(edge.last_activated);
      const daysSince = (now - lastActivated) / (1000 * 60 * 60 * 24);
      edge.weight = edge.weight * Math.pow(decayBase, daysSince);

      if (edge.weight < pruneThreshold) {
        delete associations.edges[srcId][dstId];
      }
    }
    // Clean up empty neighbor maps
    if (Object.keys(associations.edges[srcId]).length === 0) {
      delete associations.edges[srcId];
    }
  }
  return associations;
}

// --- Contexts (Phase 2: Context-Dependent Memory) ---

/**
 * Read the contexts file.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed contexts or null
 */
function readContexts(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), CONTEXTS_FILE);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8')));
}

/**
 * Write the contexts file to disk.
 *
 * @param {Object} contexts - The contexts object
 * @param {string} [projectRoot] - Project root directory
 */
function writeContexts(contexts, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), CONTEXTS_FILE);
  atomicWriteSync(filePath, JSON.stringify(contexts, null, 2) + '\n');
}

// --- Review Queue (Phase 4: Spaced Repetition) ---

/**
 * Read the review queue.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed review queue or null
 */
function readReviewQueue(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), REVIEW_QUEUE_FILE);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8')));
}

/**
 * Write the review queue to disk.
 *
 * @param {Object} queue - The review queue object
 * @param {string} [projectRoot] - Project root directory
 */
function writeReviewQueue(queue, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), REVIEW_QUEUE_FILE);
  atomicWriteSync(filePath, JSON.stringify(queue, null, 2) + '\n');
}

// --- Archive Index (Phase 4: Archive Search) ---

/**
 * Read the archive index.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed archive index or null
 */
function readArchiveIndex(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), ARCHIVE_INDEX_FILE);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8')));
}

/**
 * Write the archive index to disk.
 *
 * @param {Object} archiveIndex - The archive index object
 * @param {string} [projectRoot] - Project root directory
 */
function writeArchiveIndex(archiveIndex, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), ARCHIVE_INDEX_FILE);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteSync(filePath, JSON.stringify(archiveIndex, null, 2) + '\n');
}

/**
 * Remove ALL association edges involving a memory (both directions).
 *
 * Deletes the memory's own neighbor map and removes it from every other
 * memory's neighbor map. Cleans up empty neighbor maps afterward.
 *
 * @param {Object} associations - The associations object
 * @param {string} memoryId - Memory ID to remove
 * @returns {Object} Updated associations
 */
function removeEdgesForMemory(associations, memoryId) {
  if (!associations || !associations.edges) return associations;

  // Remove the memory's own outgoing edges
  delete associations.edges[memoryId];

  // Remove all incoming edges from other memories
  for (const srcId of Object.keys(associations.edges)) {
    delete associations.edges[srcId][memoryId];
    // Clean up empty neighbor maps
    if (Object.keys(associations.edges[srcId]).length === 0) {
      delete associations.edges[srcId];
    }
  }

  return associations;
}

/**
 * Remove a memory from the review queue.
 *
 * Filters out any items matching the given memory ID.
 *
 * @param {Object} queue - The review queue object (with items array)
 * @param {string} memoryId - Memory ID to remove
 * @returns {Object} Updated queue
 */
function removeFromReviewQueue(queue, memoryId) {
  const field = reviewQueueField(queue);
  if (!field) return queue;
  queue[field] = queue[field].filter((item) => !item || item.memory_id !== memoryId);
  return queue;
}

/**
 * The name of the array that holds the review queue's entries. A new brain is
 * created with `items`; a queue written during sleep has used `queue`. Both are
 * read everywhere, and a file is rewritten under the name it already uses.
 *
 * @param {Object} queue - The parsed review-queue.json
 * @returns {'items'|'queue'|null}
 */
function reviewQueueField(queue) {
  if (!queue || typeof queue !== 'object') return null;
  const has = (f) => Array.isArray(queue[f]);
  if (has('items') && has('queue')) return queue.queue.length > queue.items.length ? 'queue' : 'items';
  return has('items') ? 'items' : has('queue') ? 'queue' : null;
}

// --- Search Index (TF-IDF) ---

/**
 * Read the TF-IDF search index.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object|null} Parsed search index or null
 */
function readSearchIndex(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), SEARCH_INDEX_FILE);
  try {
    // Required here, not at the top: tfidf.js is loaded after this module.
    const { reviveSearchIndex } = require('./tfidf');
    return reviveSearchIndex(JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8'))));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Write the TF-IDF search index to disk.
 *
 * @param {Object} searchIndex - The search index object
 * @param {string} [projectRoot] - Project root directory
 */
function writeSearchIndex(searchIndex, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), SEARCH_INDEX_FILE);
  atomicWriteSync(filePath, JSON.stringify(searchIndex, null, 2) + '\n');
}

// --- Config (CoALA Phase 0: working-memory budget) ---

/**
 * Read the brain config, merged over safe defaults. Created lazily — a missing
 * or unreadable config falls back to DEFAULT_CONFIG so session-start is robust.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object} Config with all budget keys guaranteed present
 */
function readConfig(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), CONFIG_FILE);
  let onDisk = {};
  try {
    onDisk = JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8')));
  } catch (_) {
    // ENOENT (not yet created) or corrupt JSON → fall back to defaults.
    // Budgets are non-critical; a broken config must not break startup.
    onDisk = {};
  }
  return { ...DEFAULT_CONFIG, ...onDisk };
}

/**
 * Write the brain config to disk atomically.
 *
 * @param {Object} config - The config object
 * @param {string} [projectRoot] - Project root directory
 */
function writeConfig(config, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), CONFIG_FILE);
  atomicWriteSync(filePath, JSON.stringify(config, null, 2) + '\n');
}

// --- Pinned manifest (CoALA Phase 1: always-present semantic tier) ---

/**
 * Read the pinned-memory manifest. Lets session-start load pins without
 * scanning the whole index. Missing/corrupt → empty manifest.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object} { version, pins: [{ id, scope, priority, token_estimate }] }
 */
function readPinned(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), PINNED_FILE);
  try {
    const data = JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8')));
    if (data && Array.isArray(data.pins)) return data;
  } catch (_) { /* fall through */ }
  return { version: 1, pins: [] };
}

/**
 * Write the pinned-memory manifest to disk atomically.
 *
 * @param {Object} pinned - The pinned manifest
 * @param {string} [projectRoot] - Project root directory
 */
function writePinned(pinned, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), PINNED_FILE);
  atomicWriteSync(filePath, JSON.stringify(pinned, null, 2) + '\n');
}

// --- Skills index (CoALA Phase 2: procedural progressive disclosure) ---

/**
 * Read the lightweight skills index (the L0 advertised list). Missing/corrupt
 * → empty index.
 *
 * @param {string} [projectRoot] - Project root directory
 * @returns {Object} { version, skills: [{ name, description, triggers, path, strength, use_count, fail_count, last_used }] }
 */
function readSkillsIndex(projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), SKILLS_INDEX_FILE);
  try {
    const data = JSON.parse(retryBusy(() => fs.readFileSync(filePath, 'utf-8')));
    if (data && Array.isArray(data.skills)) return data;
  } catch (_) { /* fall through */ }
  return { version: 1, skills: [] };
}

/**
 * Write the skills index to disk atomically.
 *
 * @param {Object} skillsIndex - The skills index
 * @param {string} [projectRoot] - Project root directory
 */
function writeSkillsIndex(skillsIndex, projectRoot) {
  const filePath = path.join(getBrainDir(projectRoot), SKILLS_INDEX_FILE);
  atomicWriteSync(filePath, JSON.stringify(skillsIndex, null, 2) + '\n');
}

module.exports = {
  getBrainDir,
  DEFAULT_CONFIG,
  readConfig,
  writeConfig,
  readPinned,
  writePinned,
  readSkillsIndex,
  writeSkillsIndex,
  readIndex,
  setAsideDamaged,
  damagedEntries,
  writeIndex,
  addMemory,
  removeMemory,
  updateMemory,
  generateId,
  readMeta,
  writeMeta,
  groupByCategory,
  // Phase 1: Associative Network
  readAssociations,
  normalizeAssociations,
  writeAssociations,
  reinforceEdge,
  getNeighbors,
  decayAssociations,
  // Phase 2: Context-Dependent Memory
  readContexts,
  writeContexts,
  // Phase 4: Spaced Repetition & Archive
  readReviewQueue,
  writeReviewQueue,
  readArchiveIndex,
  writeArchiveIndex,
  // Search Index (TF-IDF)
  readSearchIndex,
  writeSearchIndex,
  // Deep erasure utilities
  removeEdgesForMemory,
  removeFromReviewQueue,
  reviewQueueField,
  // Security utilities
  atomicWriteSync,
  validateBrainPath,
};
