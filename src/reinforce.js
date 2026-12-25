/**
 * Brain Memory — Reinforcement (library form)
 *
 * Spaced reinforcement + Hebbian co-retrieval, shared by `brain reinforce`
 * (explicit, agent-invoked) and the Stop hook (implicit: a memory the agent
 * cited with a verified receipt shaped the answer, so it was used).
 *
 * Why the implicit path exists: the whole strength model assumes recall makes
 * a memory stronger, but in practice agents almost never ran `brain reinforce`
 * after recalling — one real brain had 328 surfaced events and zero `used`
 * events across seven months, leaving 93% of memories at access_count 0. A
 * receipt in the final reply is a stronger "this memory was used" signal than
 * anything the agent would remember to report, and it is already verified
 * against the surfaced ledger by the citation lock.
 */

const fs = require('fs');
const path = require('path');

const {
  readIndex,
  writeIndex,
  readAssociations,
  writeAssociations,
  reinforceEdge,
  getBrainDir,
  validateBrainPath,
} = require('./index-manager');
const { reinforceStrength, improveDecayRate } = require('./scorer');
const { withBrainLock } = require('./brain-lock');
const { keepBaseline } = require('./integrity');
const { headerText, headerSpan } = require('./file-header');

// Recall-history rows kept per memory. Enough to fit an interval curve;
// small enough that a hot memory's frontmatter stays cheap to parse.
const RECALL_HISTORY_MAX = 50;

// A memory is strengthened at most once in this window: several recalls of the
// same memory within minutes are one use, not several.
const REINFORCE_MIN_INTERVAL_MS = 60 * 60 * 1000;

/**
 * When a memory was last strengthened, in ms, or NaN when it never was. Read
 * from what is already stored: the last recall-history row, or, for an entry
 * without history (written by an older version), its last access once it has
 * been recalled at all. A new memory's last access is its creation, which is
 * not a strengthening.
 */
function lastReinforcedMs(entry) {
  const history = Array.isArray(entry.recall_history) ? entry.recall_history : [];
  const last = history[history.length - 1];
  if (last && last.at) return Date.parse(last.at);
  return (entry.access_count || 0) > 0 ? Date.parse(entry.last_accessed) : NaN;
}

/**
 * Update a memory file's YAML frontmatter fields on disk (existing keys only).
 */
function updateMemoryFile(brainDir, memPath, updates) {
  const fullPath = path.join(brainDir, memPath);
  try {
    // The path comes from index.json — which syncs across devices, so a
    // tampered index entry must not become a write primitive outside ~/.brain.
    validateBrainPath(fullPath, brainDir);
    let content = fs.readFileSync(fullPath, 'utf-8');
    const span = headerSpan(content);
    if (!span) return;
    let frontmatter = content.slice(...span);
    for (const [key, value] of Object.entries(updates)) {
      // The value on the key's own line, and the indented or "- " lines under
      // it when the value was written over several lines (by hand, or by an
      // older version). Never the line of the next field.
      const regex = new RegExp(`^(${key}:)[ \\t]*.*$(?:\\r?\\n(?:[ \\t]+|-[ \\t]).*$)*`, 'm');
      // Arrays/objects are JSON-encoded (JSON is a YAML subset); String() would
      // render an array of objects as "[object Object]".
      const formatted = typeof value === 'string'
        ? headerText(value)
        : (value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value));
      if (regex.test(frontmatter)) frontmatter = frontmatter.replace(regex, (_, name) => `${name} ${formatted}`);
    }
    content = content.slice(0, span[0]) + frontmatter + content.slice(span[1]);
    fs.writeFileSync(fullPath, content);
  } catch { /* skip if file not readable/writable */ }
}

/**
 * Reinforce memories by id.
 *
 * @param {string[]} ids
 * @param {Object} [opts] - { now: Date, brainDir }
 * @returns {{ reinforced: Object[], edges_reinforced: number, skipped_recent: string[] }}
 *   `skipped_recent`: ids left as they were because they were strengthened
 *   less than an hour before `now`
 */
function reinforceMemories(ids, opts = {}) {
  return withBrainLock(opts.brainDir || getBrainDir(), () => reinforceMemoriesUnlocked(ids, opts));
}

function reinforceMemoriesUnlocked(ids, opts) {
  const now = opts.now || new Date();
  const nowISO = now.toISOString();
  const brainDir = opts.brainDir || getBrainDir();
  const index = readIndex();
  if (!index) throw new Error('Brain not initialized.');

  const unique = [...new Set((ids || []).filter(Boolean))];
  const reinforced = [];
  const skippedRecent = [];

  for (const memId of unique) {
    const entry = index.memories[memId];
    if (!entry) continue;

    // A time in the future (another device with its clock ahead) limits nothing.
    const sinceLast = now.getTime() - lastReinforcedMs(entry);
    if (sinceLast >= 0 && sinceLast < REINFORCE_MIN_INTERVAL_MS) {
      skippedRecent.push(memId);
      continue;
    }

    const lastAccessed = new Date(entry.last_accessed || entry.created);
    const daysSince = Math.max(0, (now - lastAccessed) / (1000 * 60 * 60 * 24));
    const accessCount = entry.access_count || 0;

    const oldStrength = entry.strength;
    const newStrength = reinforceStrength(oldStrength, daysSince, accessCount);
    const newDecayRate = improveDecayRate(entry.decay_rate);

    entry.strength = Math.round(newStrength * 1000) / 1000;
    entry.decay_rate = Math.round(newDecayRate * 10000) / 10000;
    entry.last_accessed = nowISO;
    entry.access_count = accessCount + 1;

    // One row per reinforcement, capped — the interval series is what makes
    // decay calibration possible (benchmark/harness/decay-calibration.js).
    const history = Array.isArray(entry.recall_history) ? entry.recall_history : [];
    history.push({
      at: nowISO,
      days_since_last: Math.round(daysSince * 100) / 100,
      strength_before: oldStrength,
      strength_after: entry.strength,
    });
    entry.recall_history = history.slice(-RECALL_HISTORY_MAX);

    // A recall is brain's own write: the file's baseline follows it (see keepBaseline).
    keepBaseline(brainDir, index, memId, () => updateMemoryFile(brainDir, entry.path, {
      strength: entry.strength,
      decay_rate: entry.decay_rate,
      last_accessed: nowISO,
      access_count: entry.access_count,
      recall_history: entry.recall_history,
    }));

    reinforced.push({
      id: memId,
      old_strength: oldStrength,
      new_strength: entry.strength,
      boost: Math.round((newStrength - oldStrength) * 1000) / 1000,
      decay_rate: entry.decay_rate,
    });
  }

  if (reinforced.length) writeIndex(index);

  // Hebbian co-retrieval: strengthen edges between every pair strengthened
  // together. A skipped memory takes no part, so a pair's edge grows at most
  // once per hour too.
  let edgesReinforced = 0;
  const present = reinforced.map((r) => r.id);
  if (present.length > 1) {
    const associations = readAssociations() || { version: 1, edges: {} };
    for (let i = 0; i < present.length; i++) {
      for (let j = i + 1; j < present.length; j++) {
        reinforceEdge(associations, present[i], present[j], 'co_retrieval');
        edgesReinforced++;
      }
    }
    writeAssociations(associations);
  }

  return { reinforced, edges_reinforced: edgesReinforced, skipped_recent: skippedRecent };
}

module.exports = { reinforceMemories, updateMemoryFile, RECALL_HISTORY_MAX, REINFORCE_MIN_INTERVAL_MS };
