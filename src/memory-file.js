'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1024 * 1024;

/** An indexed memory must have exactly one top-level id in its frontmatter. */
function memoryBody(raw, id) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!header || typeof id !== 'string' || !id) return null;
  const fields = header[1].split(/\r?\n/).filter(line => line.startsWith('id:'));
  if (fields.length !== 1) return null;
  const value = fields[0].slice(3).trim();
  if (value !== id && value !== JSON.stringify(id) && value !== "'" + id + "'") return null;
  return raw.slice(header[0].length).trim();
}

function isMemoryPath(relativePath) {
  if (typeof relativePath !== 'string' || path.isAbsolute(relativePath) ||
      /^[A-Za-z]:|\\/.test(relativePath) || !relativePath.endsWith('.md')) return false;
  const parts = relativePath.split('/');
  return !parts.some(part => !part || part.startsWith('.')) && parts[0].toLowerCase() !== '_archived';
}

/** Read a bounded regular file inside the brain and bind its content to the index key. */
function readMemoryFile(brainDir, id, relativePath) {
  if (!isMemoryPath(relativePath)) return null;
  let fd;
  try {
    const root = fs.realpathSync(brainDir);
    const file = fs.realpathSync(path.join(root, relativePath));
    const relative = path.relative(root, file).split(path.sep).join('/');
    if (!isMemoryPath(relative)) return null;
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.size > MAX_BYTES) return null;

    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.size > MAX_BYTES || opened.ino !== before.ino ||
        opened.dev !== before.dev || fs.realpathSync(file) !== file) return null;

    // One extra byte detects growth without ever reading an unbounded stream.
    const buffer = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== opened.size) return null;
    const raw = buffer.toString('utf8', 0, length);
    const body = memoryBody(raw, id);
    return body === null ? null : { raw, body };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Read the file an index entry points at, whatever its frontmatter says: for
 * hashing, auditing and exporting, where a file without a matching id still
 * counts. An index can come from an import or an upload, so its paths are not
 * trusted: null for anything that is outside the brain once links are followed,
 * or is not a regular file (a pipe or a device could block or never end).
 *
 * @returns {{ raw: string, mtimeMs: number }|null}
 */
function readIndexedFile(brainDir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath) return null;
  let fd;
  try {
    const root = fs.realpathSync(brainDir);
    const file = fs.realpathSync(path.join(root, relativePath));
    const relative = path.relative(root, file);
    if (!relative || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) return null;
    if (!fs.lstatSync(file).isFile()) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(fd); // the file may have been replaced since
    if (!opened.isFile()) return null;
    return { raw: fs.readFileSync(fd, 'utf-8'), mtimeMs: opened.mtimeMs };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { readMemoryFile, readIndexedFile, memoryBody, isMemoryPath };
