/**
 * Brain Memory — Export / Import
 *
 * Single-file encrypted export/import for portable memory transfers.
 * Pack all ~/.brain/ files into one JSON blob, optionally AES-256-GCM encrypt,
 * and write a single .brain-export file. Import reverses the process.
 *
 * Zero external dependencies — uses only Node.js built-in fs and crypto.
 */

const fs = require('fs');
const path = require('path');
const { encrypt, decrypt } = require('./crypto');
const { withBrainLock } = require('./brain-lock');
const { holdReminders, keepReminders, isReminder } = require('./reminders');

// The pre-import backup lies where a Git pull puts its own (.sync/backups/):
// erasing a memory for good deletes that folder, so no copy outlives it.
const BACKUP_STATE_DIR = '.sync';
const BACKUP_PREFIX = 'pre-import';
const LISTED_MAX = 20; // memories named in a preview or a result; the rest are counted

// Top-level entries that never leave this device in an export: the Git sync
// state, the Brain Cloud session (tokens, backups) and the signing key.
const EXCLUDED = new Set(['.sync', '.cloud', '.local', '.DS_Store']);

// Top-level entries an import never writes, whatever the file holds: the three
// above, and config.json (this device's quarantine and consent settings). An
// export file may come from someone else, so it must not be able to plant a
// session or switch quarantine off. Compared case-folded, because the default
// file systems on macOS and Windows treat `.Cloud` and `.cloud` as one name.
const NEVER_IMPORTED = new Set(['.sync', '.cloud', '.local', 'config.json']);

function neverImported(relPath) {
  return NEVER_IMPORTED.has(relPath.split('/')[0].normalize('NFC').toLowerCase());
}

/**
 * Export the entire ~/.brain/ directory to a single file.
 *
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string} outputPath - Destination file path
 * @param {string|null} [passphrase] - If provided, encrypt the export
 * @returns {{ fileCount: number, outputPath: string }}
 */
function exportBrain(brainDir, outputPath, passphrase) {
  if (!fs.existsSync(brainDir)) {
    throw new Error('~/.brain/ directory not found. Reinstall with `npx brain-memory`, or run /brain:sync to create it.');
  }

  const files = {};
  const binary = {};
  collectFiles(brainDir, brainDir, files, binary);

  // `files` holds every file as text, as it always did, so an older version
  // imports this export exactly as before. A file that is not text (an image
  // in a skill folder) does not survive that, so its exact bytes are carried
  // beside it.
  const payload = JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), files,
    ...(Object.keys(binary).length ? { binary } : {}),
  });

  // Every memory is in this file: a new one is readable by its owner only. A
  // file that was already there keeps the mode its owner gave it.
  if (passphrase) {
    const encrypted = encrypt(payload, passphrase);
    fs.writeFileSync(outputPath, encrypted, { mode: 0o600 });
  } else {
    fs.writeFileSync(outputPath, payload, { encoding: 'utf8', mode: 0o600 });
  }

  return { fileCount: Object.keys(files).length, outputPath };
}

/**
 * Recursively collect all files from brainDir into a flat { relativePath: content } map.
 *
 * @param {string} dir - Current directory to scan
 * @param {string} brainDir - Root ~/.brain/ directory
 * @param {Object} files - Accumulator object
 */
function collectFiles(dir, brainDir, files, binary) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = path.relative(brainDir, path.join(dir, entry.name));
    const topLevel = rel.split(path.sep)[0];
    if (EXCLUDED.has(topLevel)) continue;

    const fullPath = path.join(dir, entry.name);
    // Symlinks are skipped entirely: following one would copy whatever it
    // points at (potentially outside ~/.brain, e.g. ~/.ssh keys) into an
    // export that may be transferred or synced.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      collectFiles(fullPath, brainDir, files, binary);
    } else {
      // Normalize path separators to forward slash for portability
      const key = rel.split(path.sep).join('/');
      const bytes = fs.readFileSync(fullPath);
      files[key] = bytes.toString('utf8');
      if (binary && !Buffer.from(files[key], 'utf8').equals(bytes)) binary[key] = bytes.toString('base64');
    }
  }
}

// Portable exports use canonical forward-slash names. Reject platform aliases
// before deciding whether a destination belongs to protected device state.
function planImport(files, brainDir) {
  const planned = [];
  const names = new Set();
  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split('/');
    const invalid = parts.some(part => !part || part === '.' || part === '..' ||
      /[\\:\x00-\x1f<>|"?*]|[. ]$/.test(part) || /~\d+(?:\.|$)/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
    if (invalid) throw new Error('Invalid path in export file (traversal or nonportable name)');
    if (neverImported(relPath)) {
      planned.push({ relPath, ignored: true });
      continue;
    }
    const key = relPath.normalize('NFC').toLowerCase();
    if (names.has(key) || typeof content !== 'string') throw new Error('Invalid or duplicate export entry');
    names.add(key);
    let destPath = brainDir;
    for (const [i, part] of parts.entries()) {
      destPath = path.join(destPath, part);
      const st = fs.lstatSync(destPath, { throwIfNoEntry: false });
      if (st && (i === parts.length - 1 ? !st.isFile() || st.nlink !== 1 : !st.isDirectory())) {
        throw new Error('Invalid destination type in export file');
      }
    }
    planned.push({ relPath, destPath, content });
  }
  for (const name of names) {
    for (let parent = path.posix.dirname(name); parent !== '.'; parent = path.posix.dirname(parent)) {
      if (names.has(parent)) throw new Error('Conflicting file and directory in export');
    }
  }
  return planned;
}

/**
 * Import memories from a .brain-export file into ~/.brain/.
 *
 * @param {string} inputPath - Path to the export file
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string|null} [passphrase] - Decryption passphrase (if the export is encrypted)
 * @param {Object} [options]
 * @param {string} [options.mode='overwrite'] - 'overwrite' replaces all files; 'merge' only imports newer files
 * @returns {{ fileCount: number, skipped: number }} In overwrite mode also `backup`: the copy of the
 *   brain taken before anything was written (null when there was nothing to copy), and, when the
 *   import took memories out of the index, `unlisted`: `{ count, memories: [{ id, title }], more }`.
 */
function importBrain(inputPath, brainDir, passphrase, options = {}) {
  const mode = options.mode || 'overwrite';

  if (!fs.existsSync(inputPath)) {
    throw new Error(`Export file not found: ${inputPath}`);
  }

  const raw = fs.readFileSync(inputPath);
  let payload;

  if (passphrase) {
    try {
      payload = JSON.parse(decrypt(raw, passphrase));
    } catch (err) {
      if (err.message.includes('Unsupported state') || err.message.includes('unable to authenticate') || err.message.includes('Invalid encrypted data')) {
        throw new Error('Decryption failed — wrong passphrase or corrupted file.');
      }
      throw err;
    }
  } else {
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Error('Invalid export file. If the file is encrypted, provide a passphrase.');
    }
  }

  if (!payload || !payload.files || typeof payload.files !== 'object' || Array.isArray(payload.files)) {
    throw new Error('Invalid export format: missing files object.');
  }

  fs.mkdirSync(brainDir, { recursive: true });

  let imported = 0;
  let skipped = 0;
  let keptLocal = 0;
  let overwrote = null;

  withBrainLock(brainDir, () => {
    const reminders = holdReminders(brainDir);
    const localBefore = readIndexFile(path.join(brainDir, 'index.json'));
    const planned = planImport(payload.files, brainDir);
    // Overwrite puts the exported copy back, so first keep what is here now.
    const backup = mode === 'merge' ? null : backupBeforeOverwrite(brainDir);
    const written = new Set();
    for (const { ignored, relPath, destPath, content } of planned) {
      if (ignored) {
        skipped++;
        continue;
      }

      if (mode === 'merge' && fs.existsSync(destPath)) {
        // In merge mode, only import if the export's file is newer
        // We compare exportedAt vs local file mtime
        const localMtime = fs.statSync(destPath).mtime;
        const exportDate = new Date(payload.exportedAt);
        if (exportDate <= localMtime) {
          skipped++;
          continue;
        }
      }

      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const exact = exactBytes(payload, relPath);
      if (exact) fs.writeFileSync(destPath, exact);
      else fs.writeFileSync(destPath, content, 'utf8');
      written.add(relPath);
      imported++;
    }
    // Overwrite puts the exported copy back as it was: a memory made since is
    // no longer listed (its file stays). Merge promises both sides.
    const kept = mode === 'merge' ? keepEveryMemoryListed(brainDir, localBefore, parseIndex(payload.files['index.json'])) : 0;
    keepReminders(reminders, brainDir);
    keptLocal = kept;
    if (mode !== 'merge') {
      const after = readIndexFile(path.join(brainDir, 'index.json'));
      const gone = localBefore && after
        ? Object.entries(localBefore.memories).filter(([id]) => !Object.prototype.hasOwnProperty.call(after.memories, id))
        : [];
      overwrote = { backup, ...(gone.length ? { unlisted: listOf(gone) } : {}) };
    }
    refreshSearch(brainDir, written, localBefore);
  });

  return { fileCount: imported, skipped, ...(keptLocal ? { memories_kept: keptLocal } : {}), ...(overwrote || {}) };
}

/**
 * A full copy of the brain as it is, taken the way a sync takes one before it
 * changes anything (same archive, same rotation, and like a cloud pull only
 * when there is an index: without one no memory is listed here yet). When the
 * copy cannot be made the import does not go on.
 *
 * @returns {string|null} path of the backup
 */
function backupBeforeOverwrite(brainDir) {
  if (!fs.existsSync(path.join(brainDir, 'index.json'))) return null;
  try {
    return require('./cloud-sync').backupBrain(brainDir, BACKUP_PREFIX, BACKUP_STATE_DIR);
  } catch (err) {
    throw new Error(`A backup of this brain could not be taken, so nothing was imported: ${err.message}`);
  }
}

/** Index entries as a short list for people: the first few by id and title, and how many more. */
function listOf(entries) {
  const memories = entries.slice(0, LISTED_MAX).map(([id, entry]) => ({ id, title: entry && typeof entry.title === 'string' ? entry.title : '' }));
  return { count: entries.length, memories, more: entries.length - memories.length };
}

/**
 * The memories an overwrite would take out of the index: listed here and not in
 * the export. Their files stay, but recall no longer finds them. Reminders are
 * left out, because an import keeps those. An export without an index leaves
 * the index here as it is.
 */
function notInExport(payload, brainDir) {
  const local = readIndexFile(path.join(brainDir, 'index.json'));
  const text = payload.files['index.json'];
  if (!local || typeof text !== 'string') return listOf([]);
  const exported = parseIndex(text);
  return listOf(Object.entries(local.memories).filter(([id, entry]) =>
    !isReminder(entry) && !(exported && Object.prototype.hasOwnProperty.call(exported.memories, id))));
}

/**
 * Recall matches the words in the search index, so the memories this import
 * wrote must be found by the words they have now. Their entries are refreshed
 * one by one; an entry of a memory that is no longer listed is taken out.
 *
 * The search index is itself a file of the export. When the import wrote it, it
 * describes the exported brain as that brain last indexed it, so every memory
 * listed here now is checked against it. Never fails an import: a search index
 * that is missing or cannot be read is rebuilt by the next recall, as before.
 *
 * @param {Set<string>} written the files this import wrote, as paths in the brain
 * @param {Object|null} before the index as it was before the import
 */
function refreshSearch(brainDir, written, before) {
  try {
    const index = readIndexFile(path.join(brainDir, 'index.json'));
    if (!index) return;
    const tfidf = require('./tfidf');
    let ids = null; // every memory
    if (!written.has(tfidf.SEARCH_INDEX_FILE)) {
      const was = (before && before.memories) || {};
      const words = (e) => JSON.stringify([e && e.title, e && e.tags, e && e.cues]);
      ids = Object.entries(index.memories).filter(([id, entry]) => entry && typeof entry === 'object' && (
        (typeof entry.path === 'string' && written.has(entry.path.split(path.sep).join('/')))
        || !Object.prototype.hasOwnProperty.call(was, id) || words(was[id]) !== words(entry)
      )).map(([id]) => id);
    }
    tfidf.refreshDocuments(brainDir, index, ids);
  } catch { /* the next recall rebuilds it */ }
}

/** The exact bytes of a file that is not text, when the export carries them. */
function exactBytes(payload, relPath) {
  const binary = payload.binary;
  if (!binary || typeof binary !== 'object' || Array.isArray(binary)) return null;
  if (!Object.prototype.hasOwnProperty.call(binary, relPath)) return null;
  const encoded = binary[relPath];
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return null;
  return Buffer.from(encoded, 'base64');
}

function parseIndex(text) {
  try {
    const index = JSON.parse(text);
    return index && typeof index === 'object' && index.memories && typeof index.memories === 'object' && !Array.isArray(index.memories) ? index : null;
  } catch { return null; }
}

function readIndexFile(file) {
  try { return parseIndex(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * For merge mode. Files are imported one by one, and index.json is one of
 * them: whichever index ends up on disk lists only its own side's memories. The memories of
 * the other side are still there as files, but recall can not find a memory
 * that is not listed. So list them: a memory that was here before the import,
 * or came with it, and has its file, stays findable.
 *
 * A memory this brain forgot or erased is not brought back.
 *
 * @returns {number} how many entries were added to the index
 */
function keepEveryMemoryListed(brainDir, localBefore, fromExport) {
  const file = path.join(brainDir, 'index.json');
  const index = readIndexFile(file);
  if (!index) return 0;
  const merge = require('./cloud-merge');
  const gone = new Set(merge.erasedIds(brainDir));
  const archived = readIndexFile(path.join(brainDir, '_archived', 'index.json'));
  if (archived) for (const id of Object.keys(archived.memories)) gone.add(id);

  const taken = new Set(Object.values(index.memories).map((e) => e && typeof e.path === 'string' && merge.fold(e.path)));
  let added = 0;
  for (const side of [localBefore, fromExport]) {
    if (!side) continue;
    for (const [id, entry] of Object.entries(side.memories)) {
      if (Object.prototype.hasOwnProperty.call(index.memories, id) || gone.has(id)) continue;
      if (!merge.safeId(id) || !entry || typeof entry !== 'object' || typeof entry.path !== 'string' || !merge.safeRelPath(entry.path)) continue;
      if (taken.has(merge.fold(entry.path))) continue;
      let isFile = false;
      try { isFile = fs.lstatSync(path.join(brainDir, ...entry.path.split('/'))).isFile(); } catch { isFile = false; }
      if (!isFile) continue;
      index.memories[id] = entry;
      taken.add(merge.fold(entry.path));
      added++;
    }
  }
  if (added === 0) return 0;
  index.memory_count = Object.keys(index.memories).length;
  require('./index-manager').atomicWriteSync(file, JSON.stringify(index, null, 2) + '\n');
  return added;
}

/**
 * Preview what an import would do without writing any files.
 *
 * @param {string} inputPath - Path to the export file
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string|null} [passphrase] - Decryption passphrase
 * @returns {{ totalFiles: number, newFiles: string[], existingFiles: string[], ignoredFiles: string[], exportedAt: string,
 *   notInExport: { count: number, memories: { id: string, title: string }[], more: number } }}
 *   `notInExport`: memories listed here and not in the export. An import in overwrite mode
 *   takes them out of the index; one in merge mode keeps them.
 */
function previewImport(inputPath, brainDir, passphrase) {
  const raw = fs.readFileSync(inputPath);
  let payload;

  if (passphrase) {
    try {
      payload = JSON.parse(decrypt(raw, passphrase));
    } catch (err) {
      if (err.message.includes('Unsupported state') || err.message.includes('unable to authenticate') || err.message.includes('Invalid encrypted data')) {
        throw new Error('Decryption failed — wrong passphrase or corrupted file.');
      }
      throw err;
    }
  } else {
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Error('Invalid export file. If the file is encrypted, provide a passphrase.');
    }
  }

  if (!payload || !payload.files || typeof payload.files !== 'object' || Array.isArray(payload.files)) {
    throw new Error('Invalid export format: missing files object.');
  }

  const files = planImport(payload.files, brainDir);
  const newFiles = [];
  const existingFiles = [];
  const ignoredFiles = [];

  for (const { relPath, destPath, ignored } of files) {
    if (ignored) {
      ignoredFiles.push(relPath);
      continue;
    }
    if (fs.existsSync(destPath)) {
      existingFiles.push(relPath);
    } else {
      newFiles.push(relPath);
    }
  }

  return {
    totalFiles: files.length,
    newFiles,
    existingFiles,
    ignoredFiles,
    exportedAt: payload.exportedAt,
    notInExport: notInExport(payload, brainDir),
  };
}

module.exports = {
  exportBrain,
  importBrain,
  previewImport,
};
