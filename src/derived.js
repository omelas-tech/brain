/**
 * Brain Memory — derived memories whose source is no longer true
 *
 * Sleep writes memories built from other memories: a consolidation merges
 * several, a crystallization turns an event into a general lesson. Superseding
 * a source demotes that source only. The text derived from it still states the
 * old fact, at full weight, and nothing in recall shows it.
 *
 * This module finds those memories. It never changes one: a lesson often still
 * holds after the detail behind it changed, so rewriting is the user's call.
 *
 * Nothing is stored either. The answer is computed from `derived_from` and the
 * supersession links, so withdrawing a supersession withdraws the warning.
 */

const { readMemoryFile } = require('./memory-file');

const ID_RE = /^mem_[A-Za-z0-9_-]+$/;
const MAX_SOURCES = 50;

/** Valid, distinct memory ids from a caller-supplied `derived_from`. */
function cleanSources(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((s) => typeof s === 'string' && ID_RE.test(s)))].slice(0, MAX_SOURCES);
}

/**
 * The ids a memory was built from. Consolidations written before `derived_from`
 * existed name them only in the file, as `consolidated_from`.
 */
function sourcesOf(brainDir, id, entry) {
  if (Array.isArray(entry.derived_from)) return cleanSources(entry.derived_from);
  if (entry.type !== 'consolidated' && !String(entry.path || '').startsWith('_consolidated/')) return [];
  const file = readMemoryFile(brainDir, id, entry.path);
  const m = file && /^consolidated_from:\s*\[([^\]\n]*)\]/m.exec(file.raw);
  return m ? cleanSources(m[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''))) : [];
}

/**
 * Replaced id → ids of the memories that replaced it. Read from both ends of
 * the link: consolidation archives its sources, so a replaced source may have
 * no index entry left to carry `superseded_by`. A quarantined successor has
 * replaced nothing yet.
 */
function replacements(index) {
  const map = new Map();
  const add = (oldId, newId) => {
    const successor = index.memories[newId];
    if (!successor || successor.quarantined) return;
    if (!map.has(oldId)) map.set(oldId, new Set());
    map.get(oldId).add(newId);
  };
  for (const [id, e] of Object.entries(index.memories)) {
    if (e.superseded_by) add(id, e.superseded_by);
    for (const old of Array.isArray(e.supersedes) ? e.supersedes : []) add(old, id);
  }
  return map;
}

/**
 * Current memories built from a source that a later memory has replaced.
 *
 * A memory written after the replacement is left out: its author already had
 * the new fact.
 *
 * @param {string} brainDir
 * @param {Object} index - live index
 * @param {Object} [opts] - { replacedBy: only sources this memory replaced }
 * @returns {Array<{id, title, stale_sources: Array<{id, replaced_by}>}>}
 */
function staleDerivatives(brainDir, index, opts = {}) {
  if (!index || !index.memories) return [];
  const replaced = replacements(index);
  if (!replaced.size) return [];
  const out = [];
  for (const [id, e] of Object.entries(index.memories)) {
    if (e.quarantined || e.superseded_by) continue;
    const stale = [];
    for (const source of sourcesOf(brainDir, id, e)) {
      for (const by of replaced.get(source) || []) {
        if (by === id || (opts.replacedBy && by !== opts.replacedBy)) continue;
        if (Date.parse(index.memories[by].created) < Date.parse(e.created)) continue;
        stale.push({ id: source, replaced_by: by });
      }
    }
    if (stale.length) out.push({ id, title: e.title, stale_sources: stale });
  }
  return out;
}

module.exports = { cleanSources, staleDerivatives };
