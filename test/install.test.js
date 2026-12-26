const { describe, it, beforeEach, afterEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  RUNTIMES,
  BRAIN_MARKER_START,
  BRAIN_MARKER_END,
  copyDir,
  installSkills,
  injectPrompt,
  installForRuntime,
  initializeBrain,
  detectInstallations,
  removePromptSection,
  removeCommands,
  uninstallForRuntime,
} = require('../src/installer');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-install-'));
}

function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function readJSON(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

// ===========================================================================
// installForRuntime / uninstallForRuntime — input validation
// ===========================================================================
// A local install writes the prompt file into the current folder. These tests
// send everything else to a temporary one, so they run from one as well: run from
// the checkout, they appended the Brain Memory section to its CLAUDE.md.
const startedIn = process.cwd();
const scratchCwd = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'brain-test-cwd-'));
before(() => process.chdir(scratchCwd));
after(() => { process.chdir(startedIn); require('fs').rmSync(scratchCwd, { recursive: true, force: true }); });

describe('installForRuntime — input validation', () => {
  it('throws on invalid runtime', () => {
    assert.throws(
      () => installForRuntime('invalid-runtime', 'global'),
      /Unknown runtime: invalid-runtime/
    );
  });

  it('throws on invalid scope', () => {
    assert.throws(
      () => installForRuntime('claude', 'invalid-scope'),
      /Invalid scope: invalid-scope/
    );
  });
});

describe('uninstallForRuntime — input validation', () => {
  it('throws on invalid runtime', () => {
    assert.throws(
      () => uninstallForRuntime('fake', 'global'),
      /Unknown runtime: fake/
    );
  });

  it('throws on invalid scope', () => {
    assert.throws(
      () => uninstallForRuntime('claude', 'both'),
      /Invalid scope: both/
    );
  });
});

// ===========================================================================
// copyDir
// ===========================================================================
describe('copyDir', () => {
  beforeEach(() => setup());
  afterEach(() => teardown());

  it('skips symlinks', () => {
    const src = path.join(tmpDir, 'src');
    const dest = path.join(tmpDir, 'dest');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'real.md'), 'real file');
    fs.symlinkSync(path.join(src, 'real.md'), path.join(src, 'link.md'));

    copyDir(src, dest);

    assert.ok(fs.existsSync(path.join(dest, 'real.md')));
    assert.ok(!fs.existsSync(path.join(dest, 'link.md')));
  });

  it('copies all files from source to destination', () => {
    const src = path.join(tmpDir, 'src');
    const dest = path.join(tmpDir, 'dest');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'a.md'), 'content a');
    fs.writeFileSync(path.join(src, 'b.md'), 'content b');

    copyDir(src, dest);

    assert.ok(fs.existsSync(path.join(dest, 'a.md')));
    assert.ok(fs.existsSync(path.join(dest, 'b.md')));
    assert.equal(fs.readFileSync(path.join(dest, 'a.md'), 'utf-8'), 'content a');
    assert.equal(fs.readFileSync(path.join(dest, 'b.md'), 'utf-8'), 'content b');
  });

  it('copies nested directories recursively', () => {
    const src = path.join(tmpDir, 'src');
    const dest = path.join(tmpDir, 'dest');
    fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(src, 'top.md'), 'top');
    fs.writeFileSync(path.join(src, 'sub', 'nested.md'), 'nested');

    copyDir(src, dest);

    assert.ok(fs.existsSync(path.join(dest, 'top.md')));
    assert.ok(fs.existsSync(path.join(dest, 'sub', 'nested.md')));
    assert.equal(fs.readFileSync(path.join(dest, 'sub', 'nested.md'), 'utf-8'), 'nested');
  });

  it('creates destination directory if it does not exist', () => {
    const src = path.join(tmpDir, 'src');
    const dest = path.join(tmpDir, 'deep', 'nested', 'dest');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'file.md'), 'hello');

    copyDir(src, dest);

    assert.ok(fs.existsSync(path.join(dest, 'file.md')));
  });
});

// ===========================================================================
// installSkills
// ===========================================================================
describe('installSkills', () => {
  beforeEach(() => setup());
  afterEach(() => teardown());

  it('creates skill directories with SKILL.md for each .md file', () => {
    const src = path.join(tmpDir, 'commands');
    const dest = path.join(tmpDir, 'skills');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'init.md'), '# Init command');
    fs.writeFileSync(path.join(src, 'memorize.md'), '# Memorize command');

    installSkills(src, dest);

    assert.ok(fs.existsSync(path.join(dest, 'brain-init', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(dest, 'brain-memorize', 'SKILL.md')));
    assert.equal(
      fs.readFileSync(path.join(dest, 'brain-init', 'SKILL.md'), 'utf-8'),
      '# Init command'
    );
  });

  it('ignores non-.md files', () => {
    const src = path.join(tmpDir, 'commands');
    const dest = path.join(tmpDir, 'skills');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'init.md'), '# Init');
    fs.writeFileSync(path.join(src, 'readme.txt'), 'ignore me');
    fs.writeFileSync(path.join(src, 'config.json'), '{}');

    installSkills(src, dest);

    assert.ok(fs.existsSync(path.join(dest, 'brain-init', 'SKILL.md')));
    assert.ok(!fs.existsSync(path.join(dest, 'brain-readme')));
    assert.ok(!fs.existsSync(path.join(dest, 'brain-config')));
  });
});

// ===========================================================================
// injectPrompt
// ===========================================================================
describe('injectPrompt', () => {
  beforeEach(() => setup());
  afterEach(() => teardown());

  it('creates prompt file when it does not exist', () => {
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(content.includes(BRAIN_MARKER_START));
    assert.ok(content.includes(BRAIN_MARKER_END));
    assert.ok(content.includes('# Brain Memory System'));
  });

  it('appends to existing file without markers', () => {
    fs.writeFileSync(path.join(tmpDir, 'CLAUDE.md'), '# My Project\n\nExisting content.\n');

    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(content.startsWith('# My Project'));
    assert.ok(content.includes('Existing content.'));
    assert.ok(content.includes(BRAIN_MARKER_START));
    assert.ok(content.includes('# Brain Memory System'));
  });

  it('replaces existing brain section on re-install (idempotent)', () => {
    // First install
    fs.writeFileSync(path.join(tmpDir, 'CLAUDE.md'), '# My Project\n');
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    // Second install — should replace, not duplicate
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    const startCount = content.split(BRAIN_MARKER_START).length - 1;
    const endCount = content.split(BRAIN_MARKER_END).length - 1;
    assert.equal(startCount, 1, 'Should have exactly one start marker');
    assert.equal(endCount, 1, 'Should have exactly one end marker');
  });

  it('preserves content before and after brain section on re-install', () => {
    const before = '# My Project\n\nSome instructions.\n';
    fs.writeFileSync(path.join(tmpDir, 'CLAUDE.md'), before);

    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(content.includes('# My Project'));
    assert.ok(content.includes('Some instructions.'));
  });

  it('injected content contains session lifecycle sections', () => {
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(content.includes('## Session Start Behavior'));
    assert.ok(content.includes('## Session End Behavior'));
  });

  it('works for antigravity prompt source', () => {
    injectPrompt(tmpDir, 'GEMINI.md', 'antigravity.md');

    const content = fs.readFileSync(path.join(tmpDir, 'GEMINI.md'), 'utf-8');
    assert.ok(content.includes(BRAIN_MARKER_START));
    assert.ok(content.includes('## Session Start Behavior'));
  });

  it('works for openai prompt source', () => {
    injectPrompt(tmpDir, 'AGENTS.md', 'openai.md');

    const content = fs.readFileSync(path.join(tmpDir, 'AGENTS.md'), 'utf-8');
    assert.ok(content.includes(BRAIN_MARKER_START));
    assert.ok(content.includes('## Session Start Behavior'));
    assert.ok(content.includes('$brain-memorize'));
  });
});

// ===========================================================================
// installForRuntime — local scope (uses tmpDir as cwd)
// ===========================================================================
describe('installForRuntime (local scope)', () => {
  let savedOpenaiSkills;
  beforeEach(() => {
    setup();
    // Override RUNTIMES dirs to point into tmpDir for isolation
    RUNTIMES.claude.localDir = path.join(tmpDir, '.claude');
    RUNTIMES.openai.localDir = path.join(tmpDir, '.codex');
    savedOpenaiSkills = RUNTIMES.openai.skillsLocalDir;
    RUNTIMES.openai.skillsLocalDir = path.join(tmpDir, '.agents', 'skills');
  });
  afterEach(() => {
    RUNTIMES.claude.localDir = '.claude';
    RUNTIMES.openai.localDir = '.codex';
    RUNTIMES.openai.skillsLocalDir = savedOpenaiSkills;
    teardown();
  });

  it('installs claude commands as flat files', () => {
    installForRuntime('claude', 'local');

    const commandsDir = path.join(tmpDir, '.claude', 'commands', 'brain');
    assert.ok(fs.existsSync(commandsDir));
    assert.ok(fs.existsSync(path.join(commandsDir, 'memorize.md')));
    assert.ok(fs.existsSync(path.join(commandsDir, 'remember.md')));
    assert.ok(fs.existsSync(path.join(commandsDir, 'sleep.md')));
  });

  it('installs openai (Codex) skills at ~/.agents/skills with name: frontmatter', () => {
    installForRuntime('openai', 'local');

    const skillsDir = path.join(tmpDir, '.agents', 'skills');
    const memPath = path.join(skillsDir, 'brain-memorize', 'SKILL.md');
    assert.ok(fs.existsSync(path.join(skillsDir, 'brain-remember', 'SKILL.md')));
    assert.ok(fs.existsSync(memPath));
    // Codex requires a name: frontmatter matching the skill folder.
    assert.match(fs.readFileSync(memPath, 'utf-8'), /^---\nname: brain-memorize\n/);
  });

  it('injects prompt into the correct file for each runtime', () => {
    // For local scope, injectPrompt targets cwd ('.')
    // We need to set cwd context — but since installForRuntime uses '.' for local,
    // we can't easily test this without changing cwd. Instead test the prompt file
    // exists in the expected location for global scope via a manual inject.
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');
    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(content.includes(BRAIN_MARKER_START));
  });
});

// ===========================================================================
// initializeBrain
// ===========================================================================
describe('initializeBrain', () => {
  beforeEach(() => setup());
  afterEach(() => teardown());

  it('creates .brain directory structure', () => {
    const result = initializeBrain(tmpDir);

    assert.equal(result.alreadyExists, false);
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain')));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'professional')));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'personal')));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'social')));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'family')));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', '_consolidated')));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', '_archived')));
  });

  it('creates index.json with correct structure', () => {
    initializeBrain(tmpDir);

    const index = readJSON(path.join(tmpDir, '.brain', 'index.json'));
    assert.equal(index.version, 2);
    assert.equal(index.memory_count, 0);
    assert.deepEqual(index.memories, {});
    assert.ok(index.created);
    assert.ok(index.last_updated);
    assert.ok(index.config);
    assert.equal(index.config.max_depth, 6);
    assert.equal(index.config.consolidation_threshold, 0.3);
    assert.ok(index.config.association_config);
  });

  it('creates associations.json', () => {
    initializeBrain(tmpDir);

    const assoc = readJSON(path.join(tmpDir, '.brain', 'associations.json'));
    assert.equal(assoc.version, 1);
    assert.deepEqual(assoc.edges, {});
  });

  it('creates contexts.json', () => {
    initializeBrain(tmpDir);

    const ctx = readJSON(path.join(tmpDir, '.brain', 'contexts.json'));
    assert.equal(ctx.version, 1);
    assert.deepEqual(ctx.sessions, []);
  });

  it('creates review-queue.json', () => {
    initializeBrain(tmpDir);

    const queue = readJSON(path.join(tmpDir, '.brain', 'review-queue.json'));
    assert.equal(queue.version, 1);
    assert.deepEqual(queue.items, []);
  });

  it('creates _archived/index.json', () => {
    initializeBrain(tmpDir);

    const archive = readJSON(path.join(tmpDir, '.brain', '_archived', 'index.json'));
    assert.equal(archive.version, 1);
    assert.equal(archive.archived_count, 0);
    assert.deepEqual(archive.memories, {});
  });

  it('creates _meta.json for each category with template descriptions', () => {
    initializeBrain(tmpDir);

    const profMeta = readJSON(path.join(tmpDir, '.brain', 'professional', '_meta.json'));
    assert.equal(profMeta.category, 'professional');
    assert.ok(profMeta.description.includes('Work'));
    assert.equal(profMeta.memory_count, 0);
    assert.deepEqual(profMeta.subcategories, []);

    const personalMeta = readJSON(path.join(tmpDir, '.brain', 'personal', '_meta.json'));
    assert.equal(personalMeta.category, 'personal');
    assert.ok(personalMeta.description.includes('Education'));
  });

  it('creates _meta.json for special directories', () => {
    initializeBrain(tmpDir);

    const consolidated = readJSON(path.join(tmpDir, '.brain', '_consolidated', '_meta.json'));
    assert.equal(consolidated.category, '_consolidated');
    assert.ok(consolidated.description.includes('consolidation'));

    const archived = readJSON(path.join(tmpDir, '.brain', '_archived', '_meta.json'));
    assert.equal(archived.category, '_archived');
    assert.ok(archived.description.includes('recovery'));
  });

  it('leaves a complete brain alone', () => {
    const { brainDir } = initializeBrain(tmpDir);
    const index = path.join(brainDir, 'index.json');
    fs.writeFileSync(index, '{"version":2,"memories":{"m":{}}}');

    assert.equal(initializeBrain(tmpDir).alreadyExists, true);
    assert.equal(fs.readFileSync(index, 'utf8'), '{"version":2,"memories":{"m":{}}}');
  });

  it('completes a half-made brain without overwriting what is there', () => {
    // What a session-end hook leaves behind when it runs before any install.
    const brainDir = path.join(tmpDir, '.brain');
    fs.mkdirSync(brainDir, { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'contexts.json'), '[{"session_id":"s"}]');

    assert.equal(initializeBrain(tmpDir).alreadyExists, false);
    assert.ok(fs.existsSync(path.join(brainDir, 'index.json')));
    assert.equal(fs.readFileSync(path.join(brainDir, 'contexts.json'), 'utf8'), '[{"session_id":"s"}]');
  });

  it('never puts an empty index over existing memories or a sync connection', () => {
    for (const entry of ['personal/tea.md', '.cloud/config.json', '.sync/config.json']) {
      const base = fs.mkdtempSync(path.join(tmpDir, 'case-'));
      const file = path.join(base, '.brain', entry);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'x');

      assert.equal(initializeBrain(base).needsRecovery, true, entry);
      assert.ok(!fs.existsSync(path.join(base, '.brain', 'index.json')), entry);
    }
  });

  it('brain init creates a brain that can store, and is harmless to repeat', () => {
    const brainDir = path.join(tmpDir, 'fresh');
    const { spawnSync } = require('child_process');
    const run = (args, input = '') => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'brain.js'), ...args],
      { encoding: 'utf8', input, env: { ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, BRAIN_DIR: brainDir } });

    const first = run(['init']);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Created your brain at/);
    const saved = run(['memorize'], JSON.stringify({ memories: [{ title: 'Tea', type: 'preference', path: 'personal/tea.md', content: 'Green tea.' }] }));
    assert.equal(saved.status, 0, saved.stderr);
    const again = run(['init']);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /already exists/);
    assert.match(run(['recall', 'tea']).stdout, /"Tea"/);

    fs.rmSync(path.join(brainDir, 'index.json'));
    const broken = run(['init']);
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /nothing was changed/);
    assert.equal(run(['init', '--claude']).status, 1);
  });
});

// ===========================================================================
// detectInstallations
// ===========================================================================
describe('detectInstallations', () => {
  let savedDirs;

  // Redirect EVERY runtime's paths into tmpDir, generically. A hand-maintained
  // list drifts: antigravity was added to RUNTIMES but never to the redirect
  // list, so its detection read the real ~/.gemini/skills and the repo-cwd
  // .agents/skills — the suite then failed on any machine with a live install.
  const PATH_FIELDS = ['localDir', 'globalDir', 'skillsLocalDir', 'skillsGlobalDir'];

  beforeEach(() => {
    setup();
    savedDirs = {};
    for (const [runtime, config] of Object.entries(RUNTIMES)) {
      savedDirs[runtime] = {};
      for (const field of PATH_FIELDS) {
        if (config[field] == null) continue;
        savedDirs[runtime][field] = config[field];
        // Local paths are cwd-relative ('.claude', '.agents/skills', '.') —
        // re-root them at tmpDir. Global paths are homedir-based — re-root
        // them at tmpDir/global, preserving the path under home.
        config[field] = field.startsWith('local') || field === 'skillsLocalDir'
          ? path.join(tmpDir, config[field])
          : path.join(tmpDir, 'global', path.relative(os.homedir(), config[field]));
      }
    }
  });
  afterEach(() => {
    for (const [runtime, fields] of Object.entries(savedDirs)) {
      for (const [field, value] of Object.entries(fields)) {
        RUNTIMES[runtime][field] = value;
      }
    }
    teardown();
  });

  it('detects claude local installation', () => {
    installForRuntime('claude', 'local');
    const results = detectInstallations();
    const claude = results.find((r) => r.runtime === 'claude' && r.scope === 'local');
    assert.ok(claude, 'Should detect claude local installation');
    assert.ok(claude.commandsFound);
  });

  it('detects openai local installation (skills style)', () => {
    installForRuntime('openai', 'local');
    const results = detectInstallations();
    const openai = results.find((r) => r.runtime === 'openai' && r.scope === 'local');
    assert.ok(openai, 'Should detect openai local installation');
    assert.ok(openai.commandsFound);
  });

  it('detects a skills install without depending on any specific command (no brain-init)', () => {
    // Regression guard: detection once keyed off `brain-init/SKILL.md`, which
    // silently broke when `init` was removed in the six-verb refactor. Detection
    // must match ANY brain-* skill. Build a skills dir with no brain-init.
    const skillsDir = path.join(tmpDir, '.agents', 'skills');
    fs.mkdirSync(path.join(skillsDir, 'brain-memorize'), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, 'brain-memorize', 'SKILL.md'), '# Memorize');
    fs.mkdirSync(path.join(skillsDir, 'brain-status'), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, 'brain-status', 'SKILL.md'), '# Status');

    const openai = detectInstallations().find((r) => r.runtime === 'openai' && r.scope === 'local');
    assert.ok(openai, 'Should detect openai skills install with no brain-init present');
    assert.ok(openai.commandsFound, 'commandsFound must not require a specific command');
  });

  it('detects partial installation (commands only, no prompt in global)', () => {
    // Create commands in global dir but no prompt file
    const commandsDir = path.join(tmpDir, 'global', '.claude', 'commands', 'brain');
    fs.mkdirSync(commandsDir, { recursive: true });
    fs.writeFileSync(path.join(commandsDir, 'init.md'), '# Init');

    const results = detectInstallations();
    const claude = results.find((r) => r.runtime === 'claude' && r.scope === 'global');
    assert.ok(claude);
    assert.ok(claude.commandsFound);
    assert.equal(claude.promptFound, false);
  });

  it('detects multiple runtimes', () => {
    installForRuntime('claude', 'local');
    installForRuntime('opencode', 'local');
    const results = detectInstallations();
    const runtimes = results.filter((r) => r.scope === 'local').map((r) => r.runtime);
    assert.ok(runtimes.includes('claude'));
    assert.ok(runtimes.includes('opencode'));
  });

  it('returns empty array when nothing installed (ignoring cwd prompt files)', () => {
    const results = detectInstallations();
    // Only check for commandsFound — local prompt detection may pick up cwd files
    const withCommands = results.filter((r) => r.commandsFound);
    assert.equal(withCommands.length, 0);
  });
});

// ===========================================================================
// removePromptSection
// ===========================================================================
describe('removePromptSection', () => {
  beforeEach(() => setup());
  afterEach(() => teardown());

  it('removes brain markers and content between them', () => {
    const filePath = path.join(tmpDir, 'CLAUDE.md');
    const content = '# My Project\n\n' +
      BRAIN_MARKER_START + '\nBrain content here\n' + BRAIN_MARKER_END + '\n\n# Footer\n';
    fs.writeFileSync(filePath, content);

    const result = removePromptSection(filePath);

    assert.ok(result.removed);
    assert.equal(result.fileDeleted, false);
    const remaining = fs.readFileSync(filePath, 'utf-8');
    assert.ok(!remaining.includes(BRAIN_MARKER_START));
    assert.ok(!remaining.includes('Brain content here'));
    assert.ok(remaining.includes('# My Project'));
    assert.ok(remaining.includes('# Footer'));
  });

  it('deletes file if only brain section existed', () => {
    const filePath = path.join(tmpDir, 'CLAUDE.md');
    fs.writeFileSync(filePath,
      BRAIN_MARKER_START + '\nBrain content\n' + BRAIN_MARKER_END + '\n');

    const result = removePromptSection(filePath);

    assert.ok(result.removed);
    assert.ok(result.fileDeleted);
    assert.ok(!fs.existsSync(filePath));
  });

  it('returns no-markers when file has no brain section', () => {
    const filePath = path.join(tmpDir, 'CLAUDE.md');
    fs.writeFileSync(filePath, '# My Project\nSome content\n');

    const result = removePromptSection(filePath);

    assert.equal(result.removed, false);
    assert.equal(result.reason, 'no-markers');
  });

  it('returns file-not-found when file does not exist', () => {
    const result = removePromptSection(path.join(tmpDir, 'NONEXISTENT.md'));

    assert.equal(result.removed, false);
    assert.equal(result.reason, 'file-not-found');
  });

  it('preserves surrounding content correctly', () => {
    const filePath = path.join(tmpDir, 'CLAUDE.md');
    fs.writeFileSync(filePath,
      'Before content\n\n' +
      BRAIN_MARKER_START + '\nBrain\n' + BRAIN_MARKER_END + '\n\n' +
      'After content\n');

    removePromptSection(filePath);

    const remaining = fs.readFileSync(filePath, 'utf-8');
    assert.ok(remaining.includes('Before content'));
    assert.ok(remaining.includes('After content'));
  });
});

// ===========================================================================
// removeCommands
// ===========================================================================
describe('removeCommands', () => {
  beforeEach(() => setup());
  afterEach(() => teardown());

  it('removes flat-style commands/brain/ directory', () => {
    const targetDir = path.join(tmpDir, '.claude');
    const commandsDir = path.join(targetDir, 'commands', 'brain');
    fs.mkdirSync(commandsDir, { recursive: true });
    fs.writeFileSync(path.join(commandsDir, 'init.md'), '# Init');
    fs.writeFileSync(path.join(commandsDir, 'memorize.md'), '# Memorize');

    const removed = removeCommands(targetDir, RUNTIMES.claude);

    assert.equal(removed.length, 1);
    assert.ok(!fs.existsSync(commandsDir));
    // Parent commands/ dir should still exist
    assert.ok(fs.existsSync(path.join(targetDir, 'commands')));
  });

  it('removes skills-style brain-* directories', () => {
    const targetDir = path.join(tmpDir, '.codex');
    const skillsDir = path.join(targetDir, 'skills');
    fs.mkdirSync(path.join(skillsDir, 'brain-init'), { recursive: true });
    fs.mkdirSync(path.join(skillsDir, 'brain-memorize'), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, 'brain-init', 'SKILL.md'), '# Init');
    fs.writeFileSync(path.join(skillsDir, 'brain-memorize', 'SKILL.md'), '# Memorize');
    // Add a non-brain skill that should be preserved
    fs.mkdirSync(path.join(skillsDir, 'other-skill'), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, 'other-skill', 'SKILL.md'), '# Other');

    // Use a config whose skills resolve to targetDir/skills (no skillsDir override).
    const cfg = { ...RUNTIMES.openai, skillsGlobalDir: undefined, skillsLocalDir: undefined };
    const removed = removeCommands(targetDir, cfg);

    assert.equal(removed.length, 2);
    assert.ok(!fs.existsSync(path.join(skillsDir, 'brain-init')));
    assert.ok(!fs.existsSync(path.join(skillsDir, 'brain-memorize')));
    // Non-brain skill should be preserved
    assert.ok(fs.existsSync(path.join(skillsDir, 'other-skill', 'SKILL.md')));
  });

  it('returns empty array when no commands exist', () => {
    const targetDir = path.join(tmpDir, '.claude');
    fs.mkdirSync(targetDir, { recursive: true });

    const removed = removeCommands(targetDir, RUNTIMES.claude);

    assert.deepEqual(removed, []);
  });
});

// ===========================================================================
// uninstallForRuntime — round-trip test
// ===========================================================================
describe('uninstallForRuntime', () => {
  let savedDirs;

  beforeEach(() => {
    setup();
    savedDirs = {
      claude: { local: RUNTIMES.claude.localDir, global: RUNTIMES.claude.globalDir },
      openai: { local: RUNTIMES.openai.localDir, global: RUNTIMES.openai.globalDir, skillsGlobal: RUNTIMES.openai.skillsGlobalDir },
    };
    RUNTIMES.claude.localDir = path.join(tmpDir, '.claude');
    RUNTIMES.openai.localDir = path.join(tmpDir, '.codex');
    RUNTIMES.claude.globalDir = path.join(tmpDir, 'global', '.claude');
    RUNTIMES.openai.globalDir = path.join(tmpDir, 'global', '.codex');
    RUNTIMES.openai.skillsGlobalDir = path.join(tmpDir, 'global', '.agents', 'skills');
  });
  afterEach(() => {
    RUNTIMES.claude.localDir = savedDirs.claude.local;
    RUNTIMES.openai.localDir = savedDirs.openai.local;
    RUNTIMES.claude.globalDir = savedDirs.claude.global;
    RUNTIMES.openai.globalDir = savedDirs.openai.global;
    RUNTIMES.openai.skillsGlobalDir = savedDirs.openai.skillsGlobal;
    teardown();
  });

  // NOTE: All uninstallForRuntime tests use GLOBAL scope because local scope
  // writes prompts to './CLAUDE.md' (cwd), which would modify the real project
  // file during testing. Global scope paths are fully overridden to tmpDir.

  it('install then uninstall leaves no brain commands (claude flat, global)', () => {
    installForRuntime('claude', 'global');
    const commandsDir = path.join(tmpDir, 'global', '.claude', 'commands', 'brain');
    assert.ok(fs.existsSync(commandsDir), 'Commands should exist after install');

    uninstallForRuntime('claude', 'global');

    assert.ok(!fs.existsSync(commandsDir), 'Commands should be gone after uninstall');
  });

  it('install then uninstall leaves no brain commands (openai skills, global)', () => {
    installForRuntime('openai', 'global');
    const skillsDir = path.join(tmpDir, 'global', '.agents', 'skills');
    assert.ok(fs.existsSync(path.join(skillsDir, 'brain-memorize', 'SKILL.md')));

    uninstallForRuntime('openai', 'global');

    const remaining = fs.existsSync(skillsDir)
      ? fs.readdirSync(skillsDir).filter((d) => d.startsWith('brain-'))
      : [];
    assert.equal(remaining.length, 0);
  });

  it('keeps the skills Copilot shares with Codex until both are removed', () => {
    const saved = { dir: RUNTIMES.copilot.globalDir, skills: RUNTIMES.copilot.skillsGlobalDir };
    RUNTIMES.copilot.globalDir = path.join(tmpDir, 'global', '.copilot');
    RUNTIMES.copilot.skillsGlobalDir = RUNTIMES.openai.skillsGlobalDir;
    try {
      installForRuntime('openai', 'global');
      installForRuntime('copilot', 'global');
      const skill = path.join(tmpDir, 'global', '.agents', 'skills', 'brain-memorize', 'SKILL.md');

      const first = uninstallForRuntime('openai', 'global');
      assert.deepEqual(first.skillsSharedWith, ['copilot']);
      assert.ok(fs.existsSync(skill), 'Copilot still needs the shared skills');

      const second = uninstallForRuntime('copilot', 'global');
      assert.deepEqual(second.skillsSharedWith, []);
      assert.ok(!fs.existsSync(skill), 'nobody is left to use them');
    } finally {
      RUNTIMES.copilot.globalDir = saved.dir;
      RUNTIMES.copilot.skillsGlobalDir = saved.skills;
    }
  });

  it('install then uninstall removes prompt markers (global)', () => {
    installForRuntime('claude', 'global');
    const promptPath = path.join(tmpDir, 'global', '.claude', 'CLAUDE.md');
    assert.ok(fs.readFileSync(promptPath, 'utf-8').includes(BRAIN_MARKER_START));

    uninstallForRuntime('claude', 'global');

    // File was only the brain section — removePromptSection deletes empty files
    assert.ok(!fs.existsSync(promptPath), 'Prompt file should be deleted when only brain section existed');
  });

  it('full round-trip: install → detect → uninstall → verify clean (global)', () => {
    installForRuntime('claude', 'global');

    // Detect should find it
    let detections = detectInstallations();
    let claude = detections.find((r) => r.runtime === 'claude' && r.scope === 'global');
    assert.ok(claude);
    assert.ok(claude.commandsFound);

    // Uninstall
    const result = uninstallForRuntime('claude', 'global');
    assert.ok(result.removedCommands.length > 0);

    // Commands should be gone
    const commandsDir = path.join(tmpDir, 'global', '.claude', 'commands', 'brain');
    assert.ok(!fs.existsSync(commandsDir));

    // Prompt file should be gone (it was only the brain section)
    const promptPath = path.join(tmpDir, 'global', '.claude', 'CLAUDE.md');
    assert.ok(!fs.existsSync(promptPath) ||
      !fs.readFileSync(promptPath, 'utf-8').includes(BRAIN_MARKER_START));
  });
});

// ===========================================================================
// Host hooks (Codex): registration merges into hooks.json non-destructively
// ===========================================================================
const {
  renderHooksConfig,
  mergeHooksConfig,
  stripHooksConfig,
  installHooks,
  uninstallHooks,
  hooksInstalled,
  PACKAGE_ROOT,
} = require('../src/installer');

describe('hooks registration helpers', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('renders hooks/hooks.json with the package root in place of ${CLAUDE_PLUGIN_ROOT}', () => {
    const cfg = renderHooksConfig('/opt/brain');
    assert.deepEqual(Object.keys(cfg.hooks), ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
    assert.equal(cfg.hooks.SessionStart[0].hooks[0].command, 'node "/opt/brain/hooks/session-start.mjs"');
    assert.equal(cfg.hooks.UserPromptSubmit[0].hooks[0].command, 'node "/opt/brain/hooks/prompt-recall.mjs"');
    assert.ok(!JSON.stringify(cfg).includes('${CLAUDE_PLUGIN_ROOT}'));
    // Default root is this package, and the scripts exist there.
    for (const groups of Object.values(renderHooksConfig().hooks)) {
      const file = groups[0].hooks[0].command.match(/^node "(.+)"$/)[1];
      assert.ok(fs.existsSync(file), `${file} missing`);
    }
  });

  it('merges into an existing config, replacing stale brain groups and keeping foreign ones', () => {
    const foreign = { hooks: [{ type: 'command', command: 'node /elsewhere/lint.mjs' }] };
    const stale = { hooks: [{ type: 'command', command: 'node "/old/brain/hooks/session-start.mjs"' }] };
    const existing = { hooks: { SessionStart: [foreign, stale], PreToolUse: [foreign] }, other: 1 };
    const merged = mergeHooksConfig(existing, renderHooksConfig('/new'));
    assert.equal(merged.other, 1);
    assert.deepEqual(merged.hooks.PreToolUse, [foreign]);
    assert.equal(merged.hooks.SessionStart.length, 2);
    assert.deepEqual(merged.hooks.SessionStart[0], foreign);
    assert.equal(merged.hooks.SessionStart[1].hooks[0].command, 'node "/new/hooks/session-start.mjs"');
    assert.equal(merged.hooks.SessionEnd.length, 1);
    // Garbage in → still a valid config out.
    assert.equal(mergeHooksConfig('nope', renderHooksConfig('/x')).hooks.SessionStart.length, 1);
    assert.equal(mergeHooksConfig({ hooks: [] }, renderHooksConfig('/x')).hooks.SessionEnd.length, 1);
  });

  it('strips only brain groups and drops events left empty', () => {
    const foreign = { hooks: [{ type: 'command', command: 'echo hi' }] };
    const merged = mergeHooksConfig({ hooks: { Stop: [foreign] } }, renderHooksConfig('/x'));
    const { config, removed } = stripHooksConfig(merged);
    assert.equal(removed, 4);
    assert.deepEqual(config.hooks, { Stop: [foreign] });
    assert.deepEqual(stripHooksConfig({ hooks: { Stop: [foreign] } }).removed, 0);
    assert.deepEqual(stripHooksConfig(null), { config: null, removed: 0 });
  });

  it('installs into a fresh file, is idempotent, and uninstalls back to nothing', () => {
    const file = path.join(tmpDir, '.codex', 'hooks.json');
    const first = installHooks(file, '/pkg');
    assert.deepEqual(first, { registered: true, created: true, path: file });
    assert.ok(hooksInstalled(file));
    installHooks(file, '/pkg');
    const cfg = readJSON(file);
    assert.equal(cfg.hooks.SessionStart.length, 1, 'no duplicate groups on re-install');
    const removed = uninstallHooks(file);
    assert.deepEqual(removed, { removed: 4, fileDeleted: true });
    assert.ok(!fs.existsSync(file));
    assert.deepEqual(uninstallHooks(file), { removed: 0, reason: 'file-not-found' });
  });

  it('keeps foreign hooks when uninstalling and never rewrites unparseable files', () => {
    const file = path.join(tmpDir, 'hooks.json');
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo' }] }] } }));
    installHooks(file, '/pkg');
    const result = uninstallHooks(file);
    assert.equal(result.removed, 4);
    assert.equal(result.fileDeleted, false);
    assert.deepEqual(Object.keys(readJSON(file).hooks), ['Stop']);
    assert.ok(!hooksInstalled(file));

    fs.writeFileSync(file, '{ not json');
    assert.equal(installHooks(file, '/pkg').manual, true);
    assert.equal(uninstallHooks(file).manual, true);
    assert.equal(fs.readFileSync(file, 'utf-8'), '{ not json');
    assert.equal(hooksInstalled(file), false);
  });
});

describe('Gemini CLI runtime (local scope)', () => {
  let saved;
  const FIELDS = ['localDir', 'globalDir', 'skillsLocalDir', 'skillsGlobalDir'];
  let cwd;
  beforeEach(() => {
    setup();
    saved = {};
    for (const runtime of ['gemini', 'antigravity']) {
      saved[runtime] = {};
      for (const field of FIELDS) {
        saved[runtime][field] = RUNTIMES[runtime][field];
        RUNTIMES[runtime][field] = field.startsWith('local') || field === 'skillsLocalDir'
          ? path.join(tmpDir, RUNTIMES[runtime][field])
          : path.join(tmpDir, 'global', path.relative(os.homedir(), RUNTIMES[runtime][field]));
      }
    }
    cwd = process.cwd();
    process.chdir(tmpDir);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const [runtime, fields] of Object.entries(saved)) Object.assign(RUNTIMES[runtime], fields);
    teardown();
  });

  it('renders the four hooks under Gemini\'s event names, with names and millisecond timeouts', () => {
    const cfg = renderHooksConfig('/opt/brain', 'gemini');
    assert.deepEqual(Object.keys(cfg.hooks), ['SessionStart', 'BeforeAgent', 'AfterAgent', 'SessionEnd']);
    assert.deepEqual(cfg.hooks.BeforeAgent[0].hooks[0], {
      type: 'command',
      name: 'brain-prompt-recall',
      command: 'node "/opt/brain/hooks/prompt-recall.mjs"',
      timeout: 10000,
    });
    assert.equal(cfg.hooks.SessionStart[0].hooks[0].timeout, 20000);
    assert.equal(cfg.hooks.AfterAgent[0].hooks[0].name, 'brain-citation-check');
    // The default dialect is unchanged.
    assert.deepEqual(Object.keys(renderHooksConfig('/opt/brain').hooks), ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
  });

  it('adds hooks to settings.json beside the user\'s settings and takes only its own back out', () => {
    const file = path.join(tmpDir, '.gemini', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const foreign = { hooks: [{ type: 'command', command: 'echo mine' }] };
    fs.writeFileSync(file, JSON.stringify({ ui: { theme: 'dark' }, mcpServers: { x: { httpUrl: 'https://x' } }, hooks: { BeforeAgent: [foreign] } }));

    const result = installForRuntime('gemini', 'local');
    assert.equal(result.hooks.registered, true);
    assert.equal(result.hooks.path, file);
    let cfg = readJSON(file);
    assert.deepEqual(cfg.ui, { theme: 'dark' });
    assert.deepEqual(cfg.mcpServers, { x: { httpUrl: 'https://x' } });
    assert.equal(cfg.hooks.BeforeAgent.length, 2);
    assert.equal(cfg.hooks.UserPromptSubmit, undefined);
    assert.ok(fs.existsSync(path.join(tmpDir, '.gemini', 'skills', 'brain-remember', 'SKILL.md')));
    assert.match(fs.readFileSync(path.join(tmpDir, 'GEMINI.md'), 'utf-8'), /BRAIN-MEMORY-START/);

    installForRuntime('gemini', 'local');
    assert.equal(readJSON(file).hooks.BeforeAgent.length, 2, 'no duplicate groups on re-install');

    const un = uninstallForRuntime('gemini', 'local');
    assert.equal(un.hooksResult.removed, 4);
    cfg = readJSON(file);
    assert.deepEqual(cfg.hooks, { BeforeAgent: [foreign] });
    assert.deepEqual(cfg.ui, { theme: 'dark' });
  });

  it('leaves no empty hooks key in a settings file it did not create', () => {
    const file = path.join(tmpDir, '.gemini', 'settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ui: { theme: 'dark' } }));
    installForRuntime('gemini', 'local');
    uninstallForRuntime('gemini', 'local');
    assert.deepEqual(readJSON(file), { ui: { theme: 'dark' } });
  });

  it('Qwen Code and Devin CLI: plain hooks under the hooks key, with timeouts in seconds', () => {
    const cfg = renderHooksConfig('/opt/brain', 'plain');
    assert.deepEqual(Object.keys(cfg.hooks), ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
    assert.deepEqual(cfg.hooks.SessionStart[0], {
      hooks: [{ type: 'command', command: 'node "/opt/brain/hooks/session-start.mjs"', timeout: 20 }],
    });

    for (const [runtime, file, prompt] of [
      ['qwen', path.join('.qwen', 'settings.json'), 'QWEN.md'],
      ['devin', path.join('.devin', 'config.json'), 'AGENTS.md'],
    ]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ model: 'x', read_config_from: { claude: true } }));
      const result = installForRuntime(runtime, 'local');
      assert.equal(result.hooks.registered, true);
      const written = readJSON(file);
      assert.equal(written.model, 'x');
      assert.equal(written.hooks.UserPromptSubmit[0].hooks[0].timeout, 10);
      assert.ok(fs.existsSync(path.join(path.dirname(file), 'skills', 'brain-remember', 'SKILL.md')));
      assert.match(fs.readFileSync(prompt, 'utf-8'), /BRAIN-MEMORY-START/);
      assert.ok(detectInstallations().some((r) => r.runtime === runtime && r.scope === 'local' && r.hooksFound));
      assert.equal(uninstallForRuntime(runtime, 'local').hooksResult.removed, 4);
      assert.deepEqual(readJSON(file), { model: 'x', read_config_from: { claude: true } });
    }
  });

  it('Pi: skills, the instructions section and an extension that knows where this package is', () => {
    const ext = path.join('.pi', 'extensions', 'brain-memory');
    const result = installForRuntime('pi', 'local');
    assert.equal(result.hooks, undefined, 'Pi has no hook file');
    assert.equal(result.extension.path, ext);
    assert.deepEqual(fs.readdirSync(ext).sort(), ['brain-root.json', 'index.js', 'package.json']);
    assert.deepEqual(readJSON(path.join(ext, 'brain-root.json')), { root: path.resolve(__dirname, '..') });
    assert.deepEqual(readJSON(path.join(ext, 'package.json')).pi, { extensions: ['./index.js'] });
    assert.match(fs.readFileSync(path.join('.pi', 'skills', 'brain-remember', 'SKILL.md'), 'utf-8'), /^---\nname: brain-remember\n/);
    assert.match(fs.readFileSync('AGENTS.md', 'utf-8'), /BRAIN-MEMORY-START/);
    assert.ok(detectInstallations().some((r) => r.runtime === 'pi' && r.scope === 'local' && r.hooksFound && r.commandsFound));

    // An update replaces the folder: a file from an older version does not stay.
    fs.writeFileSync(path.join(ext, 'old.js'), '');
    installForRuntime('pi', 'local');
    assert.ok(!fs.existsSync(path.join(ext, 'old.js')));

    // Another extension of the user's is not touched, in install or uninstall.
    const mine = path.join('.pi', 'extensions', 'mine.ts');
    fs.writeFileSync(mine, 'export default function () {}');
    assert.deepEqual(uninstallForRuntime('pi', 'local').extensionResult, { removed: true });
    assert.ok(!fs.existsSync(ext));
    assert.ok(fs.existsSync(mine));
    assert.ok(!detectInstallations().some((r) => r.runtime === 'pi' && r.scope === 'local'));

    // A folder of that name the installer did not write stays.
    fs.mkdirSync(ext, { recursive: true });
    fs.writeFileSync(path.join(ext, 'index.ts'), '');
    assert.deepEqual(uninstallForRuntime('pi', 'local').extensionResult, { removed: false });
    assert.equal(installForRuntime('pi', 'local').extension.skipped, true);
    assert.deepEqual(fs.readdirSync(ext), ['index.ts']);
  });

  it('Factory Droid: events at the top level of hooks.json, beside its own settings and hooks', () => {
    const file = path.join('.factory', 'hooks.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const foreign = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo mine', timeout: 5 }] };
    fs.writeFileSync(file, JSON.stringify({ hooksDisabled: false, SessionStart: [foreign] }));

    const result = installForRuntime('droid', 'local');
    assert.equal(result.hooks.registered, true);
    let cfg = readJSON(file);
    assert.equal(cfg.hooks, undefined, 'no wrapper key');
    assert.equal(cfg.hooksDisabled, false);
    assert.equal(cfg.SessionStart.length, 2);
    assert.deepEqual(cfg.SessionStart[0], foreign);
    assert.deepEqual(Object.keys(cfg.Stop[0].hooks[0]), ['type', 'command', 'timeout']);
    assert.ok(fs.existsSync(path.join('.factory', 'skills', 'brain-remember', 'SKILL.md')));

    installForRuntime('droid', 'local');
    assert.equal(readJSON(file).SessionStart.length, 2, 'no duplicate groups on re-install');
    assert.ok(detectInstallations().some((r) => r.runtime === 'droid' && r.scope === 'local' && r.hooksFound));

    assert.equal(uninstallForRuntime('droid', 'local').hooksResult.removed, 4);
    assert.deepEqual(readJSON(file), { hooksDisabled: false, SessionStart: [foreign] });

    // A file the installer created holds nothing else, so it goes away again.
    fs.rmSync(file);
    installForRuntime('droid', 'local');
    assert.deepEqual(Object.keys(readJSON(file)), ['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd']);
    uninstallForRuntime('droid', 'local');
    assert.ok(!fs.existsSync(file));
  });

  it('is detected by its hooks, not by the prompt and skills it shares with Antigravity', () => {
    installForRuntime('antigravity', 'global');
    let found = detectInstallations().filter((r) => r.scope === 'global').map((r) => r.runtime);
    assert.ok(found.includes('antigravity'));
    assert.ok(!found.includes('gemini'), 'an Antigravity install is not a Gemini CLI install');

    installForRuntime('gemini', 'global');
    found = detectInstallations().filter((r) => r.scope === 'global').map((r) => r.runtime);
    assert.ok(found.includes('gemini'));
  });
});

describe('installForRuntime registers Codex hooks (local scope)', () => {
  let saved;
  beforeEach(() => {
    setup();
    saved = { localDir: RUNTIMES.openai.localDir, skills: RUNTIMES.openai.skillsLocalDir };
    RUNTIMES.openai.localDir = path.join(tmpDir, '.codex');
    RUNTIMES.openai.skillsLocalDir = path.join(tmpDir, '.agents', 'skills');
  });
  afterEach(() => {
    RUNTIMES.openai.localDir = saved.localDir;
    RUNTIMES.openai.skillsLocalDir = saved.skills;
    teardown();
  });

  it('writes .codex/hooks.json pointing at this package and removes it on uninstall', () => {
    const result = installForRuntime('openai', 'local');
    const file = path.join(tmpDir, '.codex', 'hooks.json');
    assert.equal(result.hooks.registered, true);
    assert.equal(result.hooks.path, file);
    const cfg = readJSON(file);
    assert.equal(
      cfg.hooks.SessionStart[0].hooks[0].command,
      `node "${PACKAGE_ROOT.replace(/\\/g, '/')}/hooks/session-start.mjs"`,
    );
    const un = uninstallForRuntime('openai', 'local');
    assert.equal(un.hooksResult.removed, 4);
    assert.ok(!fs.existsSync(file));
  });

  it('claude runtime registers no hooks (the plugin is Claude Code\'s hook path)', () => {
    RUNTIMES.claude.localDir = path.join(tmpDir, '.claude');
    try {
      assert.equal(installForRuntime('claude', 'local').hooks, undefined);
    } finally {
      RUNTIMES.claude.localDir = '.claude';
    }
  });
});

// ===========================================================================
// detectVersionManager — fragile global installs
// ===========================================================================

describe('detectVersionManager', () => {
  const { detectVersionManager } = require('../src/installer');

  it('names the manager and Node version a global install is tied to', () => {
    const cases = [
      ['/Users/u/.nvm/versions/node/v22.16.0/lib/node_modules/brain-memory', 'nvm', 'v22.16.0'],
      ['/home/u/.local/share/fnm/node-versions/v20.11.0/installation/lib/node_modules/brain-memory', 'fnm', 'v20.11.0'],
      ['/home/u/.asdf/installs/nodejs/20.11.0/lib/node_modules/brain-memory', 'asdf', '20.11.0'],
      ['/home/u/.local/share/mise/installs/node/22.1.0/lib/node_modules/brain-memory', 'mise', '22.1.0'],
      ['/home/u/.nodenv/versions/18.19.0/lib/node_modules/brain-memory', 'nodenv', '18.19.0'],
      ['C:\\Users\\u\\AppData\\Roaming\\nvm\\v22.16.0\\node_modules\\brain-memory', 'nvm', 'v22.16.0'],
    ];
    for (const [root, manager, version] of cases) {
      assert.deepEqual(detectVersionManager(root), { manager, version }, root);
    }
  });

  it('returns null for version-independent installs', () => {
    for (const root of [
      '/opt/homebrew/lib/node_modules/brain-memory',
      '/usr/local/lib/node_modules/brain-memory',
      '/usr/lib/node_modules/brain-memory',
      '/Users/u/.volta/tools/image/packages/brain-memory/lib/node_modules/brain-memory',
      '/Users/u/.claude/plugins/cache/brain-memory/brain/0.3.0',
      '/Users/u/code/brain',
    ]) {
      assert.equal(detectVersionManager(root), null, root);
    }
  });
});

// ===========================================================================
// Installer CLI without a terminal — how agents and CI actually run it
// ===========================================================================

describe('installer CLI without a terminal', () => {
  const { spawnSync } = require('child_process');
  const BRAIN = path.join(__dirname, '..', 'bin', 'brain.js');

  beforeEach(setup);
  afterEach(teardown);

  // input: '' is a stdin that is already at EOF.
  function run(args, input = '') {
    return spawnSync('node', [BRAIN, ...args], {
      cwd: tmpDir,
      input,
      encoding: 'utf-8',
      env: { ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, BRAIN_DIR: '' },
    });
  }

  const commandsDir = () => path.join(tmpDir, '.claude', 'commands', 'brain');

  it('installs when runtime and scope are flagged (was a silent exit-0 no-op)', () => {
    const res = run(['install', '--claude', '--global']);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(path.join(commandsDir(), 'remember.md')));
    // The unanswered init prompt takes its own default: yes.
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'index.json')));
  });

  it('fails loudly, writing nothing, when no runtime is named', () => {
    const res = run(['install']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /--claude/);
    assert.deepEqual(fs.readdirSync(tmpDir), []);
  });

  it('still honours a piped answer', () => {
    const res = run(['install', '--claude', '--global'], 'n\n');
    assert.equal(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(commandsDir()));
    assert.ok(!fs.existsSync(path.join(tmpDir, '.brain')));
  });

  it('--yes skips the init prompt entirely', () => {
    const res = run(['install', '--claude', '--global', '--yes']);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!res.stdout.includes('Initialize ~/.brain/'));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'index.json')));
  });

  it('uninstall treats no answer as no — removal is never defaulted into', () => {
    run(['install', '--claude', '--global', '--yes']);
    const res = run(['uninstall']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Cancelled/);
    assert.ok(fs.existsSync(commandsDir()));
    assert.ok(fs.existsSync(path.join(tmpDir, '.brain', 'index.json')));
  });

  it('installer flags alone install — the documented `brain --claude --global` form', () => {
    const res = run(['--claude', '--global']);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(path.join(commandsDir(), 'remember.md')));
  });

  it('an unknown flag is still an unknown command, not an install', () => {
    const res = run(['--verison']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /Unknown command: --verison/);
    assert.deepEqual(fs.readdirSync(tmpDir), []);
  });

  it('update with nothing installed points at the real install command', () => {
    const res = run(['update']);
    assert.match(res.stdout, /npm install -g brain-memory && brain install/);
  });
});
