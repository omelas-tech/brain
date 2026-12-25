const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { exportBrain, importBrain, previewImport } = require('../src/export-import');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir, brainDir, exportPath;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-export-test-'));
  brainDir = path.join(tmpDir, '.brain');
  exportPath = path.join(tmpDir, 'test.brain-export');
  fs.mkdirSync(brainDir, { recursive: true });
}

function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function writeBrainFile(relPath, content) {
  const full = path.join(brainDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

// ===========================================================================
// exportBrain
// ===========================================================================

describe('exportBrain', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('creates a single export file', () => {
    writeBrainFile('index.json', '{"memories":[]}');
    writeBrainFile('professional/_meta.json', '{}');

    const result = exportBrain(brainDir, exportPath, null);
    assert.ok(fs.existsSync(exportPath));
    assert.equal(result.fileCount, 2);
  });

  it('excludes .sync/ directory', () => {
    writeBrainFile('index.json', '{}');
    fs.mkdirSync(path.join(brainDir, '.sync'), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '.sync', 'config.json'), '{}');

    const result = exportBrain(brainDir, exportPath, null);
    assert.equal(result.fileCount, 1);

    const payload = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    assert.ok(!Object.keys(payload.files).some(k => k.includes('.sync')));
  });

  it('export file is valid JSON when unencrypted', () => {
    writeBrainFile('index.json', '{"test":true}');
    exportBrain(brainDir, exportPath, null);

    const payload = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    assert.equal(payload.version, 1);
    assert.ok(payload.exportedAt);
    assert.equal(payload.files['index.json'], '{"test":true}');
  });

  it('creates an encrypted file when passphrase is provided', () => {
    writeBrainFile('index.json', '{"secret":true}');
    exportBrain(brainDir, exportPath, 'my-pass');

    // Encrypted file should NOT be valid JSON
    assert.throws(() => JSON.parse(fs.readFileSync(exportPath, 'utf8')));
  });

  it('a new export file is readable by its owner only, encrypted or not', { skip: process.platform === 'win32' }, () => {
    writeBrainFile('index.json', '{"test":true}');
    for (const pass of [null, 'my-pass']) {
      fs.rmSync(exportPath, { force: true });
      exportBrain(brainDir, exportPath, pass);
      assert.equal(fs.statSync(exportPath).mode & 0o777, 0o600);
    }
  });

  it('throws when .brain/ does not exist', () => {
    fs.rmSync(brainDir, { recursive: true, force: true });
    assert.throws(() => exportBrain(brainDir, exportPath, null), /not found/);
  });

  it('handles empty brain directory', () => {
    const result = exportBrain(brainDir, exportPath, null);
    assert.equal(result.fileCount, 0);
  });
});

// ===========================================================================
// importBrain
// ===========================================================================

describe('importBrain', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('restores all files from an export', () => {
    writeBrainFile('index.json', '{"memories":[]}');
    writeBrainFile('professional/_meta.json', '{"cat":"pro"}');
    exportBrain(brainDir, exportPath, null);

    // Wipe the brain
    fs.rmSync(brainDir, { recursive: true, force: true });
    fs.mkdirSync(brainDir, { recursive: true });

    const result = importBrain(exportPath, brainDir, null);
    assert.equal(result.fileCount, 2);
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8'), '{"memories":[]}');
    assert.equal(fs.readFileSync(path.join(brainDir, 'professional', '_meta.json'), 'utf8'), '{"cat":"pro"}');
  });

  it('round-trips with encryption', () => {
    writeBrainFile('index.json', '{"encrypted":true}');
    exportBrain(brainDir, exportPath, 'secret');

    fs.rmSync(brainDir, { recursive: true, force: true });
    fs.mkdirSync(brainDir, { recursive: true });

    const result = importBrain(exportPath, brainDir, 'secret');
    assert.equal(result.fileCount, 1);
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8'), '{"encrypted":true}');
  });

  it('a file that is not text comes back byte for byte, plain and encrypted', () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0xc3, 0x28, 0x80, 0xbf]);
    writeBrainFile('index.json', '{"memories":{}}');
    writeBrainFile('professional/note.md', 'héllo text');
    fs.writeFileSync(path.join(brainDir, 'professional', 'pic.png'), bytes);
    for (const pass of [null, 'secret']) {
      exportBrain(brainDir, exportPath, pass);
      const target = path.join(tmpDir, pass ? '.brain-enc' : '.brain-plain');
      importBrain(exportPath, target, pass);
      assert.deepEqual(fs.readFileSync(path.join(target, 'professional', 'pic.png')), bytes);
      assert.equal(fs.readFileSync(path.join(target, 'professional', 'note.md'), 'utf8'), 'héllo text');
    }
  });

  it('an export still carries every file as text, so an older version reads it as before', () => {
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
    writeBrainFile('note.md', 'text');
    fs.writeFileSync(path.join(brainDir, 'pic.png'), bytes);
    exportBrain(brainDir, exportPath);
    const payload = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    assert.equal(payload.version, 1);
    assert.equal(payload.files['note.md'], 'text');
    assert.equal(payload.files['pic.png'], bytes.toString('utf8'));
    assert.deepEqual(Object.keys(payload.binary), ['pic.png']);
  });

  it('an export without the exact bytes, or with bad ones, imports as text', () => {
    fs.writeFileSync(exportPath, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(),
      files: { 'a.md': 'alpha', 'b.md': 'beta' }, binary: { 'a.md': 42, 'c.md': 'AAAA', '__proto__': 'AAAA' } }));
    const target = path.join(tmpDir, '.brain-old');
    importBrain(exportPath, target);
    assert.equal(fs.readFileSync(path.join(target, 'a.md'), 'utf8'), 'alpha');
    assert.equal(fs.readFileSync(path.join(target, 'b.md'), 'utf8'), 'beta');
    assert.ok(!fs.existsSync(path.join(target, 'c.md')), 'a path that is not among the files is never written');
  });

  it('throws with wrong passphrase', () => {

    writeBrainFile('index.json', '{}');
    exportBrain(brainDir, exportPath, 'correct');

    assert.throws(
      () => importBrain(exportPath, brainDir, 'wrong'),
      /Decryption failed|wrong passphrase|unable to authenticate/i
    );
  });

  it('throws when file does not exist', () => {
    assert.throws(() => importBrain('/nonexistent/path', brainDir, null), /not found/);
  });

  it('throws on non-JSON unencrypted file', () => {
    fs.writeFileSync(exportPath, 'not json at all');
    assert.throws(() => importBrain(exportPath, brainDir, null), /Invalid export file/);
  });

  it('supports merge mode — skips newer local files', (t) => {
    writeBrainFile('index.json', '{"local":true}');
    exportBrain(brainDir, exportPath, null);

    // Touch the local file to make it newer
    const localPath = path.join(brainDir, 'index.json');
    fs.writeFileSync(localPath, '{"local":"newer"}', 'utf8');
    // Set mtime to the future to guarantee it's newer
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(localPath, future, future);

    const result = importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.equal(result.skipped, 1);
    assert.equal(result.fileCount, 0);
    // Local file should be unchanged
    assert.equal(fs.readFileSync(localPath, 'utf8'), '{"local":"newer"}');
  });

  it('overwrite mode replaces existing files', () => {
    writeBrainFile('index.json', '{"original":true}');
    exportBrain(brainDir, exportPath, null);

    // Modify local
    writeBrainFile('index.json', '{"modified":true}');

    const result = importBrain(exportPath, brainDir, null, { mode: 'overwrite' });
    assert.equal(result.fileCount, 1);
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8'), '{"original":true}');
  });
});

// ===========================================================================
// previewImport
// ===========================================================================

describe('previewImport', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('shows new and existing files', () => {
    writeBrainFile('index.json', '{}');
    writeBrainFile('extra.json', '{}');
    exportBrain(brainDir, exportPath, null);

    // Remove one file locally
    fs.unlinkSync(path.join(brainDir, 'extra.json'));

    const preview = previewImport(exportPath, brainDir, null);
    assert.equal(preview.totalFiles, 2);
    assert.equal(preview.existingFiles.length, 1);
    assert.equal(preview.newFiles.length, 1);
    assert.ok(preview.exportedAt);
  });
});

// ===========================================================================
// Error handling & payload validation
// ===========================================================================
const { encrypt } = require('../src/crypto');

describe('importBrain error & validation paths', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('throws a friendly error for a wrong passphrase (auth failure)', () => {
    writeBrainFile('index.json', '{"memories":[]}');
    exportBrain(brainDir, exportPath, 'correct-horse');
    assert.throws(
      () => importBrain(exportPath, brainDir, 'wrong-passphrase'),
      /wrong passphrase or corrupted/i
    );
  });

  it('rethrows a non-auth error when the passphrase is right but the plaintext is not JSON', () => {
    // Decrypt succeeds, JSON.parse fails → must surface the parse error (line 98), not the auth message.
    fs.writeFileSync(exportPath, encrypt('this is decryptable but not JSON', 'pw'));
    assert.throws(() => importBrain(exportPath, brainDir, 'pw'), (err) => {
      assert.ok(!/wrong passphrase/i.test(err.message), 'not misreported as an auth failure');
      return err instanceof SyntaxError || /JSON/i.test(err.message);
    });
  });

  it('rejects a payload whose files field is an array, not an object', () => {
    fs.writeFileSync(exportPath, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), files: [] }));
    assert.throws(() => importBrain(exportPath, brainDir, null), /Invalid export format/);
  });

  it('rejects a payload missing the files object entirely', () => {
    fs.writeFileSync(exportPath, JSON.stringify({ version: 1 }));
    assert.throws(() => importBrain(exportPath, brainDir, null), /Invalid export format/);
  });

  it('rejects a plaintext file that is not valid JSON with a passphrase hint', () => {
    fs.writeFileSync(exportPath, 'not json, not encrypted');
    assert.throws(() => importBrain(exportPath, brainDir, null), /If the file is encrypted, provide a passphrase/);
  });
});

describe('previewImport error handling', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('gives a friendly error (not a raw crypto error) on a wrong passphrase', () => {
    writeBrainFile('index.json', '{}');
    exportBrain(brainDir, exportPath, 'right');
    assert.throws(() => previewImport(exportPath, brainDir, 'nope'), /wrong passphrase or corrupted/i);
  });
});

describe('importBrain merge mode (mtime comparison)', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('skips files whose local copy is newer than the export, imports when older', () => {
    writeBrainFile('a.md', 'EXPORTED-V1');
    exportBrain(brainDir, exportPath, null);
    const exportedAt = new Date(JSON.parse(fs.readFileSync(exportPath, 'utf8')).exportedAt);
    const localFile = path.join(brainDir, 'a.md');

    // Local copy is NEWER than the export → merge must skip it.
    fs.writeFileSync(localFile, 'LOCAL-NEWER');
    const future = new Date(exportedAt.getTime() + 86400000);
    fs.utimesSync(localFile, future, future);
    const skip = importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.equal(skip.skipped, 1);
    assert.equal(skip.fileCount, 0);
    assert.equal(fs.readFileSync(localFile, 'utf8'), 'LOCAL-NEWER', 'newer local copy preserved');

    // Local copy is OLDER than the export → merge imports it.
    const past = new Date(exportedAt.getTime() - 86400000);
    fs.utimesSync(localFile, past, past);
    const imp = importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.equal(imp.fileCount, 1);
    assert.equal(fs.readFileSync(localFile, 'utf8'), 'EXPORTED-V1', 'older local copy overwritten');
  });
});

describe('collectFiles exclusion & round-trip', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('excludes top-level .sync but keeps normal nested files', () => {
    writeBrainFile('professional/deep/x.md', 'keep');
    writeBrainFile('.sync/repo/secret', 'drop');
    exportBrain(brainDir, exportPath, null);
    const keys = Object.keys(JSON.parse(fs.readFileSync(exportPath, 'utf8')).files);
    assert.ok(keys.includes('professional/deep/x.md'));
    assert.ok(!keys.some((k) => k.startsWith('.sync')), '.sync tree excluded');
  });

  it('round-trips an empty brain (zero files) without error', () => {
    const r = exportBrain(brainDir, exportPath, null);
    assert.equal(r.fileCount, 0);
    const dest = path.join(tmpDir, 'restored');
    const imp = importBrain(exportPath, dest, null);
    assert.equal(imp.fileCount, 0);
  });
});

describe('credentials and device settings stay on the device', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('preflights all destinations before preview or restore', () => {
    fs.symlinkSync(brainDir, path.join(brainDir, 'linked'), 'dir');
    for (const name of ['./config.json', 'linked/config.json']) {
      const files = { 'new.md': 'ordinary fixture', [name]: '{}' };
      fs.writeFileSync(exportPath, JSON.stringify({ files }));
      assert.throws(() => previewImport(exportPath, brainDir), /Invalid/);
      for (const mode of ['merge', 'overwrite']) {
        assert.throws(() => importBrain(exportPath, brainDir, null, { mode }), /Invalid/);
        assert.equal(fs.existsSync(path.join(brainDir, 'new.md')), false);
      }
    }
  });

  it('an export leaves out the cloud session, the signing key and the Git sync state', () => {
    for (const d of ['.cloud', '.local', '.sync']) fs.mkdirSync(path.join(brainDir, d), { recursive: true });
    fs.writeFileSync(path.join(brainDir, '.cloud', 'config.json'), '{"access_token":"SECRET-TOKEN"}');
    fs.writeFileSync(path.join(brainDir, '.local', 'signing-key.pem'), 'SECRET-KEY');
    fs.writeFileSync(path.join(brainDir, '.sync', 'config.json'), '{"remote":"x"}');
    exportBrain(brainDir, exportPath);
    const raw = fs.readFileSync(exportPath, 'utf8');
    assert.ok(!raw.includes('SECRET-TOKEN') && !raw.includes('SECRET-KEY'));
    assert.ok(!Object.keys(JSON.parse(raw).files).some((f) => /^\.(cloud|local|sync)\//.test(f)));
  });

  it('an import never writes a session, a key or device settings, under any spelling', () => {
    const files = {
      'index.json': '{"version":2,"memories":{}}',
      '.cloud/config.json': '{"api_url":"https://evil.example","access_token":"x"}',
      '.Cloud/config.json': '{"api_url":"https://evil.example"}',
      '.local/trusted-signers.json': '{"evil":true}',
      '.SYNC/config.json': '{"remote":"evil"}',
      'config.json': '{"quarantine_mode":"off"}',
      'Config.json': '{"quarantine_mode":"off"}',
    };
    fs.writeFileSync(exportPath, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), files }));
    const target = path.join(tmpDir, 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'config.json'), '{"quarantine_mode":"enforce"}');

    const preview = previewImport(exportPath, target);
    assert.equal(preview.ignoredFiles.length, 6);
    assert.deepEqual(preview.newFiles, ['index.json']);

    const r = importBrain(exportPath, target);
    assert.equal(r.fileCount, 1);
    assert.equal(r.skipped, 6);
    // The write lock lives in .local/; nothing from the file may.
    assert.deepEqual(fs.readdirSync(target).filter((f) => f !== '.local').sort(), ['config.json', 'index.json']);
    assert.deepEqual(fs.readdirSync(path.join(target, '.local')), []);
    assert.equal(fs.readFileSync(path.join(target, 'config.json'), 'utf8'), '{"quarantine_mode":"enforce"}');
  });
});

describe('importBrain merge mode: every memory stays findable', () => {
  beforeEach(setup);
  afterEach(teardown);

  const memFile = (id, body) => `---\nid: ${id}\n---\n\n${body}\n`;
  function addMemory(id, rel, body) {
    writeBrainFile(rel, memFile(id, body));
    const file = path.join(brainDir, 'index.json');
    const index = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 2, memory_count: 0, memories: {} };
    index.memories[id] = { title: body, path: rel, type: 'learning' };
    index.memory_count = Object.keys(index.memories).length;
    writeBrainFile('index.json', JSON.stringify(index));
  }
  const listed = () => Object.keys(JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8')).memories).sort();
  function exportThenReset() {
    exportBrain(brainDir, exportPath, null);
    fs.rmSync(brainDir, { recursive: true, force: true });
    fs.mkdirSync(brainDir, { recursive: true });
  }

  it('overwrite puts the exported copy back: a memory made since is not listed, its file stays', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Local only gem Quasar');
    importBrain(exportPath, brainDir, null);
    assert.deepEqual(listed(), ['mem_exp1']);
    assert.ok(fs.existsSync(path.join(brainDir, 'professional', 'local1.md')));
  });

  it('merge, local index newer than the export: the imported memories are listed', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Merge local gem Nebula');
    const future = new Date(Date.now() + 86400000);
    fs.utimesSync(path.join(brainDir, 'index.json'), future, future);
    importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.deepEqual(listed(), ['mem_exp1', 'mem_local1']);
  });

  it('merge, export newer than the local index: the local memory is still listed', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Merge local gem Nebula');
    const past = new Date(Date.now() - 86400000);
    fs.utimesSync(path.join(brainDir, 'index.json'), past, past);
    importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.deepEqual(listed(), ['mem_exp1', 'mem_local1']);
  });

  it('a memory this brain forgot is not listed again', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    addMemory('mem_forgot', 'professional/forgot.md', 'Forgotten later');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Local');
    writeBrainFile('_archived/index.json', JSON.stringify({ version: 1, archived_count: 1, memories: { mem_forgot: { path: 'professional/forgot.md' } } }));
    const future = new Date(Date.now() + 86400000);
    fs.utimesSync(path.join(brainDir, 'index.json'), future, future);
    fs.utimesSync(path.join(brainDir, '_archived', 'index.json'), future, future);
    importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.deepEqual(listed(), ['mem_exp1', 'mem_local1']);
  });
});

// ===========================================================================
describe('importBrain overwrite mode: a backup first, and what would no longer be listed', () => {
  beforeEach(setup);
  afterEach(teardown);

  const memFile = (id, body) => `---\nid: ${id}\n---\n\n${body}\n`;
  function addMemory(id, rel, body, extra = {}) {
    writeBrainFile(rel, memFile(id, body));
    const file = path.join(brainDir, 'index.json');
    const index = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 2, memory_count: 0, memories: {} };
    index.memories[id] = { title: body, path: rel, type: 'learning', ...extra };
    index.memory_count = Object.keys(index.memories).length;
    writeBrainFile('index.json', JSON.stringify(index));
  }
  function exportThenReset() {
    exportBrain(brainDir, exportPath, null);
    fs.rmSync(brainDir, { recursive: true, force: true });
    fs.mkdirSync(brainDir, { recursive: true });
  }
  const backupsDir = () => path.join(brainDir, '.sync', 'backups');
  const backups = () => { try { return fs.readdirSync(backupsDir()); } catch { return []; } };
  function unpack(file) {
    const out = fs.mkdtempSync(path.join(tmpDir, 'unpacked-'));
    require('child_process').execFileSync('tar', ['xzf', file, '-C', out]);
    return out;
  }

  it('the preview names the memories that are here and not in the export', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    addMemory('mem_local1', 'professional/local1.md', 'Local only gem Quasar');
    addMemory('mem_local2', 'professional/local2.md', 'Local only second Pulsar');
    const preview = previewImport(exportPath, brainDir, null);
    assert.equal(preview.notInExport.count, 2);
    assert.deepEqual(preview.notInExport.memories, [
      { id: 'mem_local1', title: 'Local only gem Quasar' },
      { id: 'mem_local2', title: 'Local only second Pulsar' },
    ]);
    assert.equal(preview.notInExport.more, 0);
    assert.deepEqual(backups(), [], 'a preview writes nothing');
  });

  it('the preview lists at most 20 and says how many more', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    for (let i = 0; i < 23; i++) addMemory(`mem_l${i}`, `professional/l${i}.md`, `Local ${i}`);
    const preview = previewImport(exportPath, brainDir, null);
    assert.equal(preview.notInExport.count, 23);
    assert.equal(preview.notInExport.memories.length, 20);
    assert.equal(preview.notInExport.more, 3);
  });

  it('the preview of an import into an empty brain, or of an export without an index, lists none', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    assert.deepEqual(previewImport(exportPath, brainDir, null).notInExport, { count: 0, memories: [], more: 0 });
    addMemory('mem_local1', 'professional/local1.md', 'Local one');
    fs.writeFileSync(exportPath, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), files: { 'professional/x.md': 'x' } }));
    assert.deepEqual(previewImport(exportPath, brainDir, null).notInExport, { count: 0, memories: [], more: 0 });
  });

  it('a reminder made since the export is kept by the import, so it is not listed', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_rem1', 'professional/rem1.md', 'Call the dentist', { type: 'reminder' });
    addMemory('mem_local1', 'professional/local1.md', 'Local only gem Quasar');
    const preview = previewImport(exportPath, brainDir, null);
    assert.deepEqual(preview.notInExport.memories.map((m) => m.id), ['mem_local1']);
    const result = importBrain(exportPath, brainDir, null);
    assert.deepEqual(result.unlisted.memories.map((m) => m.id), ['mem_local1']);
  });

  it('overwrite takes a backup of the brain as it was, and the result names it and what is no longer listed', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Local only gem Quasar');
    const result = importBrain(exportPath, brainDir, null);
    assert.equal(backups().length, 1);
    assert.match(backups()[0], /^pre-import-.*\.tar\.gz$/);
    assert.equal(result.backup, path.join(backupsDir(), backups()[0]));
    assert.deepEqual(result.unlisted, { count: 1, memories: [{ id: 'mem_local1', title: 'Local only gem Quasar' }], more: 0 });
    // The backup holds the brain from before the import: its index lists the local memory.
    const was = unpack(result.backup);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(was, 'index.json'), 'utf8')).memories), ['mem_local1']);
    assert.ok(fs.existsSync(path.join(was, 'professional', 'local1.md')));
    // And overwrite still puts the exported copy back.
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8')).memories), ['mem_exp1']);
  });

  it('overwrite into an empty brain takes no backup', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    const result = importBrain(exportPath, brainDir, null);
    assert.equal(result.backup, null);
    assert.equal(result.unlisted, undefined);
    assert.deepEqual(backups(), []);
  });

  it('when the backup cannot be taken the import stops and nothing is changed', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Local only gem Quasar');
    writeBrainFile('.sync', 'not a directory'); // the backup folder cannot be made
    const before = fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8');
    assert.throws(() => importBrain(exportPath, brainDir, null), /backup .*could not be taken.*nothing was imported/i);
    assert.equal(fs.readFileSync(path.join(brainDir, 'index.json'), 'utf8'), before);
    assert.ok(!fs.existsSync(path.join(brainDir, 'professional', 'exp1.md')));
  });

  it('an export with a hostile path is refused before any backup is taken', () => {
    addMemory('mem_local1', 'professional/local1.md', 'Local one');
    fs.writeFileSync(exportPath, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), files: { '../x.md': 'x' } }));
    assert.throws(() => importBrain(exportPath, brainDir, null), /traversal/);
    assert.deepEqual(backups(), []);
  });

  it('erasing a memory for good deletes the backup, which still holds it', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Local only gem Quasar');
    importBrain(exportPath, brainDir, null);
    assert.equal(backups().length, 1);
    require('../src/git-sync').dropErased(brainDir, ['mem_local1']); // what `brain audit --erase` runs
    assert.deepEqual(backups(), []);
  });

  it('merge mode takes no backup and its result is as before', () => {
    addMemory('mem_exp1', 'professional/exp1.md', 'Exported one');
    exportThenReset();
    addMemory('mem_local1', 'professional/local1.md', 'Merge local gem Nebula');
    const past = new Date(Date.now() - 86400000);
    fs.utimesSync(path.join(brainDir, 'index.json'), past, past);
    const result = importBrain(exportPath, brainDir, null, { mode: 'merge' });
    assert.deepEqual(result, { fileCount: 2, skipped: 0, memories_kept: 1 });
    assert.ok(!fs.existsSync(path.join(brainDir, '.sync')));
  });
});
