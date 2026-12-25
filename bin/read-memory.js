'use strict';

const { getBrainDir, readIndex, readConfig } = require('../src/index-manager');
const { isSensitiveHidden } = require('../src/sensitivity');
const { hidesPending } = require('../src/quarantine');
const { signatureMode, verifyEntry } = require('../src/signing');
const { isLowTrust } = require('../src/provenance');
const { readMemoryFile } = require('../src/memory-file');

function readExcerpt(selector, key, from = 1, count = 200, projectRoot) {
  const unavailable = { error: 'Memory unavailable. Search again for a visible memory.' };
  if (!key || !['--id', '--path'].includes(selector)) return unavailable;
  const memories = readIndex(projectRoot)?.memories || {};
  let id = key;
  if (selector === '--path') {
    // Older memory-core callers pass the indexed path returned by search.
    const matches = Object.keys(memories).filter(id => memories[id].path === key);
    if (matches.length !== 1) return unavailable;
    id = matches[0];
  }
  if (!Object.hasOwn(memories, id)) return unavailable;
  const entry = memories[id];
  const config = readConfig(projectRoot);
  const hiddenPending = hidesPending(config);
  if (!entry || entry.sensitivity === 'blocked' || isSensitiveHidden(entry, config) ||
      (entry.quarantined && hiddenPending)) return unavailable;

  const root = getBrainDir(projectRoot);
  const file = readMemoryFile(root, id, entry.path);
  if (!file) return unavailable;
  let origin = entry.origin;
  const mode = signatureMode(config);
  const signature = mode === 'off' ? undefined : verifyEntry(root, id, entry, { raw: file.raw });
  if (mode === 'enforce' && signature !== 'valid') {
    if (hiddenPending) return unavailable;
    origin = 'external';
  }
  if (isLowTrust(origin) && config.recall_low_trust_max === 0) return unavailable;

  const lines = file.body.split('\n');
  const fromLine = Number.isSafeInteger(from) && from > 0 ? from : 1;
  const limit = Number.isSafeInteger(count) && count > 0 ? Math.min(count, 200) : 200;
  const selected = lines.slice(fromLine - 1, fromLine - 1 + limit);
  const next = fromLine + selected.length;
  const truncated = next <= lines.length;
  return { id, path: entry.path, content: selected.join('\n'), fromLine,
    lineCount: selected.length, totalLines: lines.length, truncated,
    ...(truncated ? { next: { from: next } } : {}),
    ...(entry.quarantined ? { quarantine_pending: true } : {}),
    ...(isLowTrust(origin) ? { low_trust: true } : {}),
    ...(signature ? { signature } : {}) };
}

function main([selector, key, from, count]) {
  let result;
  try {
    result = readExcerpt(selector, key, Number(from), Number(count));
  } catch (err) {
    // A damaged index.json: an error on stderr and exit 1, not a stack trace.
    console.error(JSON.stringify({ error: err instanceof SyntaxError ? `Corrupt index.json in ~/.brain/ — ${err.message}. Fix the JSON manually or restore from sync/backup.` : err.message }));
    process.exit(1);
  }
  console.log(JSON.stringify(result));
}

module.exports = { main, readExcerpt };
