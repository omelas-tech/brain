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
  collectFiles(brainDir, brainDir, files);

  const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), files });

  if (passphrase) {
    const encrypted = encrypt(payload, passphrase);
    fs.writeFileSync(outputPath, encrypted);
  } else {
    fs.writeFileSync(outputPath, payload, 'utf8');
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
function collectFiles(dir, brainDir, files) {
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
      collectFiles(fullPath, brainDir, files);
    } else {
      // Normalize path separators to forward slash for portability
      const key = rel.split(path.sep).join('/');
      files[key] = fs.readFileSync(fullPath, 'utf8');
    }
  }
}

/**
 * Reject export entries whose path would land outside ~/.brain/ — absolute
 * paths or any `..` segment. A hostile .brain-export must fail loudly, not
 * write ~/.ssh/authorized_keys.
 *
 * @param {string} relPath - Forward-slash relative path from the export file
 * @returns {string} The OS-native relative path
 * @throws {Error} on traversal
 */
function safeNativePath(relPath) {
  const segments = relPath.split('/');
  if (relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath) || segments.includes('..') || segments.includes('')) {
    throw new Error(`Invalid path in export file (traversal): ${relPath}`);
  }
  return segments.join(path.sep);
}

/**
 * Import memories from a .brain-export file into ~/.brain/.
 *
 * @param {string} inputPath - Path to the export file
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string|null} [passphrase] - Decryption passphrase (if the export is encrypted)
 * @param {Object} [options]
 * @param {string} [options.mode='overwrite'] - 'overwrite' replaces all files; 'merge' only imports newer files
 * @returns {{ fileCount: number, skipped: number }}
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

  for (const [relPath, content] of Object.entries(payload.files)) {
    // Convert forward-slash paths to OS-native, refusing traversal
    const nativePath = safeNativePath(relPath);
    if (neverImported(relPath)) {
      skipped++;
      continue;
    }
    const destPath = path.join(brainDir, nativePath);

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
    fs.writeFileSync(destPath, content, 'utf8');
    imported++;
  }

  return { fileCount: imported, skipped };
}

/**
 * Preview what an import would do without writing any files.
 *
 * @param {string} inputPath - Path to the export file
 * @param {string} brainDir - Absolute path to ~/.brain/
 * @param {string|null} [passphrase] - Decryption passphrase
 * @returns {{ totalFiles: number, newFiles: string[], existingFiles: string[], ignoredFiles: string[], exportedAt: string }}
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

  const files = Object.keys(payload.files);
  const newFiles = [];
  const existingFiles = [];
  const ignoredFiles = [];

  for (const relPath of files) {
    // Same traversal guard as importBrain — the preview is what the agent
    // shows the user, so a hostile export must fail here too, not look benign.
    const nativePath = safeNativePath(relPath);
    if (neverImported(relPath)) {
      ignoredFiles.push(relPath);
      continue;
    }
    const destPath = path.join(brainDir, nativePath);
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
  };
}

module.exports = {
  exportBrain,
  importBrain,
  previewImport,
};
