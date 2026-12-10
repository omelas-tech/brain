'use strict';
/**
 * Cues: the later situations in which a memory should come back, in the words
 * the user would use then. Indexed for search at tag weight (src/tfidf.js) and
 * never used for linking. Shared by bin/memorize.js and the benchmark harness.
 */
const MAX_CUES = 12;
const MAX_CUE_CHARS = 80;

/**
 * Normalize the optional `cues` list: strings only, trimmed, quotes and line
 * breaks removed (they are written into YAML frontmatter), deduplicated
 * case-insensitively, at most MAX_CUES of at most MAX_CUE_CHARS each.
 * Returns { cues } or { error }.
 */
function normalizeCues(value) {
  if (value == null) return { cues: [] };
  if (!Array.isArray(value)) return { error: 'cues must be an array of strings' };
  const seen = new Set(); const cues = [];
  for (const v of value) {
    if (typeof v !== 'string') return { error: 'cues must be an array of strings' };
    const c = v.replace(/["\\\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_CUE_CHARS).trim();
    if (!c || seen.has(c.toLowerCase())) continue;
    seen.add(c.toLowerCase()); cues.push(c);
    if (cues.length === MAX_CUES) break;
  }
  return { cues, truncated: value.length > cues.length && cues.length === MAX_CUES };
}

module.exports = { MAX_CUES, MAX_CUE_CHARS, normalizeCues };
