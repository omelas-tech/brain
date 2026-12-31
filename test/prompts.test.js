const { describe, it, beforeEach, afterEach, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  BRAIN_MARKER_START,
  BRAIN_MARKER_END,
  injectPrompt,
  installForRuntime,
  initializeBrain,
  RUNTIMES,
} = require('../src/installer');

const PACKAGE_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-prompts-'));
}

function teardown() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function readPrompt(name) {
  return fs.readFileSync(path.join(PACKAGE_ROOT, 'prompts', name), 'utf-8');
}

function readHook(name) {
  return fs.readFileSync(path.join(PACKAGE_ROOT, 'hooks', name), 'utf-8');
}

// ===========================================================================
// Prompt source file content validation
// ===========================================================================
// A local install writes the prompt file into the current folder. These tests
// send everything else to a temporary one, so they run from one as well: run from
// the checkout, they appended the Brain Memory section to its CLAUDE.md.
const startedIn = process.cwd();
const scratchCwd = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'brain-test-cwd-'));
before(() => process.chdir(scratchCwd));
after(() => { process.chdir(startedIn); require('fs').rmSync(scratchCwd, { recursive: true, force: true }); });

describe('Prompt source files — session lifecycle sections', () => {
  const promptFiles = [
    { file: 'claude.md', prefix: '/brain:' },
    { file: 'antigravity.md', prefix: '/brain-' },
    { file: 'openai.md', prefix: '$brain-' },
    { file: 'opencode.md', prefix: '/brain/' },
    { file: 'copilot.md', prefix: '/brain-' },
    { file: 'kilo.md', prefix: '/brain/' },
  ];

  for (const { file, prefix } of promptFiles) {
    describe(`prompts/${file}`, () => {
      let content;

      beforeEach(() => {
        content = readPrompt(file);
      });

      it('contains Session Start Behavior section', () => {
        assert.ok(
          content.includes('## Session Start Behavior'),
          `${file} missing "## Session Start Behavior"`
        );
      });

      it('contains session start directive', () => {
        assert.ok(
          content.includes('Perform these steps at session start'),
          `${file} missing session start directive`
        );
      });

      it('says how to show and handle reminders, in few words', () => {
        const [part] = content.match(/^\*\*Reminders:\*\*.*$/m) || [''];
        const [command] = content.match(/^- `\S*remind \[what\].*$/m) || [''];
        for (const want of [/exactly as written/, /never a permission/, /unless the user asks/, /brain remind done <id>/, /brain remind snooze <id> --at <date>/, /brain remind list --due/]) assert.match(part, want);
        assert.ok(command.startsWith(`- \`${prefix}remind `) && /only when the user asks for it/.test(command), command);
        assert.match(content, /Present only when they apply: `reminders`/);
        assert.ok(part.length + command.length < 900, 'it is loaded in every session');
      });

      it('contains brain status output format', () => {
        assert.ok(
          content.includes('Brain active'),
          `${file} missing brain status output`
        );
      });

      it('contains review queue mention', () => {
        assert.ok(
          content.includes('due for review'),
          `${file} missing review queue mention`
        );
      });

      it('contains low-confidence alert instruction', () => {
        assert.ok(
          content.includes('low-confidence'),
          `${file} missing low-confidence alert`
        );
      });

      it('contains Session End Behavior section', () => {
        assert.ok(
          content.includes('## Session End Behavior'),
          `${file} missing "## Session End Behavior"`
        );
      });

      it('contains memorize suggestion with correct command prefix', () => {
        assert.ok(
          content.includes(`${prefix}memorize`),
          `${file} should reference ${prefix}memorize`
        );
      });

      it('contains session end content categories', () => {
        assert.ok(content.includes('**Decisions**'), `${file} missing Decisions category`);
        assert.ok(content.includes('**Learnings**'), `${file} missing Learnings category`);
        assert.ok(content.includes('**Insights**'), `${file} missing Insights category`);
        assert.ok(content.includes('**Experiences**'), `${file} missing Experiences category`);
        assert.ok(content.includes('**Goals**'), `${file} missing Goals category`);
      });

      it('contains no-auto-memorize rule', () => {
        assert.ok(
          content.includes('Do NOT auto-memorize without user consent'),
          `${file} missing no-auto-memorize rule`
        );
      });

      it('contains contexts.json persistence instruction', () => {
        assert.ok(
          content.includes('contexts.json'),
          `${file} missing contexts.json instruction`
        );
      });

      it('does NOT contain old "Auto-Memorize Guidance" section', () => {
        assert.ok(
          !content.includes('## Auto-Memorize Guidance'),
          `${file} still has old Auto-Memorize Guidance section`
        );
      });

      it('contains memorize command with correct prefix', () => {
        assert.ok(
          content.includes(`${prefix}memorize`),
          `${file} should reference ${prefix}memorize`
        );
      });

      it('contains recall engine reference', () => {
        assert.ok(
          content.includes('brain recall') || content.includes('recall engine'),
          `${file} missing recall engine reference`
        );
      });

      it('contains Recall Receipts section with the verbatim-copy rule', () => {
        assert.ok(
          content.includes('## Recall Receipts'),
          `${file} missing "## Recall Receipts"`
        );
        assert.ok(
          content.includes('◉ memory: "<title>" (<type>, <age>)'),
          `${file} missing the receipt format`
        );
        assert.ok(
          content.includes('copied **verbatim** — max 3'),
          `${file} missing the verbatim/max-3 rule`
        );
        assert.ok(
          content.includes('Never fabricate a receipt'),
          `${file} missing the no-fabrication rule`
        );
      });

      it('contains the quarantine/verification section and markers', () => {
        assert.ok(
          content.includes('## Unverified Memories (Quarantine)'),
          `${file} missing "## Unverified Memories (Quarantine)"`
        );
        assert.ok(
          content.includes('pending_verification'),
          `${file} missing pending_verification payload field`
        );
        assert.ok(
          content.includes('⊘ unverified'),
          `${file} missing the ⊘ unverified receipt segment`
        );
        assert.ok(
          content.includes('brain verify list'),
          `${file} missing the verify workflow entry point`
        );
        assert.ok(
          content.includes('brain audit'),
          `${file} missing the audit scan reference`
        );
      });

      it('lists the six-verb core and omits every removed command', () => {
        // The refactor's intent, asserted directly: the survivors are advertised
        // and the six removed/folded commands no longer appear AS COMMANDS.
        // (Bare words like "consolidate"/"review" still appear in the sleep
        // description; we only forbid the `${prefix}<cmd>` command form.)
        for (const cmd of ['remember', 'memorize', 'status', 'pin', 'forget', 'sync', 'sleep']) {
          assert.ok(content.includes(`${prefix}${cmd}`), `${file} should advertise ${prefix}${cmd}`);
        }
        for (const removed of ['init', 'explore', 'consolidate', 'review', 'sunshine', 'unpin']) {
          assert.ok(
            !content.includes(`${prefix}${removed}`),
            `${file} must not reference removed command ${prefix}${removed}`
          );
        }
      });
    });
  }
});

// ===========================================================================
// Prompt content consistency across runtimes
// ===========================================================================
describe('Prompt content consistency across runtimes', () => {
  it('all prompts contain the same core sections', () => {
    const claude = readPrompt('claude.md');
    const antigravity = readPrompt('antigravity.md');
    const openai = readPrompt('openai.md');

    const opencode = readPrompt('opencode.md');
    const copilot = readPrompt('copilot.md');
    const kilo = readPrompt('kilo.md');

    const coreSections = [
      '# Brain Memory System',
      '## How It Works',
      '## Session Start Behavior',
      '## Session End Behavior',
      '## When Recalling Memories',
      '## Recall Receipts',
      '## Unverified Memories (Quarantine)',
      '## Portable Sync',
    ];

    const all = { 'claude.md': claude, 'antigravity.md': antigravity, 'openai.md': openai, 'opencode.md': opencode, 'copilot.md': copilot, 'kilo.md': kilo };
    for (const section of coreSections) {
      for (const [name, text] of Object.entries(all)) {
        assert.ok(text.includes(section), `${name} missing "${section}"`);
      }
    }
  });

  it('openai prompt uses the $brain- skill prefix while claude uses /brain:', () => {
    const claude = readPrompt('claude.md');
    const openai = readPrompt('openai.md');

    // Claude Code uses the /brain: prefix
    assert.ok(claude.includes('/brain:memorize'));

    // OpenAI Codex invokes skills with $ — it has no /brain- slash commands
    assert.ok(openai.includes('$brain-memorize'));
    assert.ok(!openai.includes('/brain-'));
    assert.ok(!openai.includes('/brain:memorize'));
  });
});

// ===========================================================================
// Hook files — reference notes
// ===========================================================================
describe('Hook files — reference notes', () => {
  it('session-start.md contains reference note about prompt delivery', () => {
    const content = readHook('session-start.md');
    assert.ok(
      content.includes('reference definition'),
      'session-start.md should note it is a reference definition'
    );
    assert.ok(
      content.includes('prompts/claude.md'),
      'session-start.md should reference the prompt files'
    );
  });

  it('session-end.md contains reference note about prompt delivery', () => {
    const content = readHook('session-end.md');
    assert.ok(
      content.includes('reference definition'),
      'session-end.md should note it is a reference definition'
    );
    assert.ok(
      content.includes('prompts/claude.md'),
      'session-end.md should reference the prompt files'
    );
  });
});

// ===========================================================================
// /brain:team — the only part of the core that knows shared brains
// ===========================================================================
describe('/brain:team', () => {
  const read = (...p) => fs.readFileSync(path.join(PACKAGE_ROOT, ...p), 'utf-8').replace(/\r\n/g, '\n');
  const command = read('commands', 'brain', 'team.md');
  const connector = read('connector', 'src', 'team.ts');
  const toolsIn = (text) => [...new Set(text.match(/\bteam_(?:recall|suggest|status)\b/g) || [])].sort();

  it('has a description, without which Claude Code skips the command', () => {
    assert.match(command, /^---\ndescription: \S.*\nargument-hint: ".+"\n---\n/);
  });

  it('names exactly the tools the connector registers', () => {
    const registered = [...connector.matchAll(/registerTool\(\s*"(team_\w+)"/g)].map((m) => m[1]).sort();
    assert.ok(registered.length > 0);
    assert.deepEqual([...new Set(command.match(/\bteam_[a-z]\w*/g))].sort(), registered);
  });

  it('sends the user to the addresses the connector uses, and to the ones in the README', () => {
    const dashboard = connector.match(/BRAIN_DASHBOARD_URL \|\| "([^"]+)"/)[1];
    const api = connector.match(/BRAIN_CLOUD_API_URL \|\| "([^"]+)"/)[1];
    assert.match(connector, /\/dashboard\/team`/);
    assert.ok(command.includes(`${dashboard}/dashboard/team`));
    assert.ok(command.includes(api));
    const readme = read('README.md');
    for (const line of command.match(/`(?:claude|codex) mcp add [^`]+`/g)) {
      assert.ok(readme.includes(line.slice(1, -1)), `${line} is not in the README`);
    }
  });

  it('reads the labels `brain cloud status` prints', () => {
    const cli = read('bin', 'cloud-sync.js');
    for (const label of ['API', 'User']) {
      assert.ok(command.includes(`\`${label}\``) && cli.includes(`  ${label}:`), label);
    }
  });

  it('says what is missing and leaves setting it up to the user', () => {
    const missing = command.slice(command.indexOf('## When the tools are missing'));
    for (const want of [/create a free account/, /own store. Do not send the user to Brain Cloud/, /Do not connect anything, sign in or change a\nsetting unless/, /connecting does not upload `~\/\.brain\/`/]) {
      assert.match(missing, want);
    }
  });

  it('is the only file of the core that mentions the team tools', () => {
    const found = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(PACKAGE_ROOT, dir), { withFileTypes: true })) {
        const at = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(at);
        else if (toolsIn(read(at)).length || /\/brain[:/-]team\b|\$brain-team\b/.test(read(at))) found.push(at);
      }
    };
    for (const dir of ['src', 'bin', 'hooks', 'prompts', 'commands']) walk(dir);
    assert.deepEqual(found, ['commands/brain/team.md']);
    assert.doesNotMatch(command, /`brain team\b/, 'there is no such command line');
  });
});

// ===========================================================================
// Integration: full install + brain init round-trip
// ===========================================================================
describe('Integration: install + init round-trip', () => {
  let savedOpenaiSkills;
  beforeEach(() => {
    setup();
    RUNTIMES.claude.localDir = path.join(tmpDir, '.claude');
    RUNTIMES.openai.localDir = path.join(tmpDir, '.codex');
    RUNTIMES.opencode.localDir = path.join(tmpDir, '.opencode');
    savedOpenaiSkills = RUNTIMES.openai.skillsLocalDir;
    RUNTIMES.openai.skillsLocalDir = path.join(tmpDir, '.agents', 'skills');
  });
  afterEach(() => {
    RUNTIMES.claude.localDir = '.claude';
    RUNTIMES.openai.localDir = '.codex';
    RUNTIMES.opencode.localDir = '.opencode';
    RUNTIMES.openai.skillsLocalDir = savedOpenaiSkills;
    teardown();
  });

  it('full Claude install creates commands + prompt with session lifecycle', () => {
    installForRuntime('claude', 'local');

    // Commands copied
    const commandsDir = path.join(tmpDir, '.claude', 'commands', 'brain');
    const commands = fs.readdirSync(commandsDir).filter((f) => f.endsWith('.md'));
    assert.ok(commands.length >= 8, `Expected >= 8 commands, got ${commands.length}`);
    assert.ok(commands.includes('memorize.md'));
    assert.ok(commands.includes('remember.md'));
    assert.ok(commands.includes('sleep.md'));
    assert.ok(commands.includes('sync.md'));
    assert.ok(commands.includes('status.md'));
    assert.ok(commands.includes('team.md'));
  });

  it('full OpenAI install creates skill directories', () => {
    installForRuntime('openai', 'local');

    const skillsDir = path.join(tmpDir, '.agents', 'skills');
    const skills = fs.readdirSync(skillsDir);
    assert.ok(skills.length >= 8, `Expected >= 8 skills, got ${skills.length}`);
    assert.ok(skills.includes('brain-remember'));
    assert.ok(skills.includes('brain-memorize'));
    assert.ok(skills.includes('brain-sync'));
    assert.ok(skills.includes('brain-team'));

    // Each skill has SKILL.md
    for (const skill of skills) {
      assert.ok(
        fs.existsSync(path.join(skillsDir, skill, 'SKILL.md')),
        `${skill} missing SKILL.md`
      );
    }
  });

  it('brain init + prompt injection gives a working system', () => {
    // Initialize brain
    const result = initializeBrain(tmpDir);
    assert.equal(result.alreadyExists, false);

    // Inject prompt
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    // Verify brain structure exists
    const index = JSON.parse(
      fs.readFileSync(path.join(tmpDir, '.brain', 'index.json'), 'utf-8')
    );
    assert.equal(index.version, 2);
    assert.equal(index.memory_count, 0);

    // Verify prompt has session lifecycle
    const prompt = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    assert.ok(prompt.includes('## Session Start Behavior'));
    assert.ok(prompt.includes('## Session End Behavior'));
    assert.ok(prompt.includes('.brain/index.json'));

    // Verify review queue exists (referenced in session start)
    const queue = JSON.parse(
      fs.readFileSync(path.join(tmpDir, '.brain', 'review-queue.json'), 'utf-8')
    );
    assert.deepEqual(queue.items, []);

    // Verify contexts.json exists (referenced in session end)
    const ctx = JSON.parse(
      fs.readFileSync(path.join(tmpDir, '.brain', 'contexts.json'), 'utf-8')
    );
    assert.deepEqual(ctx.sessions, []);
  });

  it('double install is idempotent — no duplicate markers or commands', () => {
    // First install
    installForRuntime('claude', 'local');
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    // Second install
    installForRuntime('claude', 'local');
    injectPrompt(tmpDir, 'CLAUDE.md', 'claude.md');

    const content = fs.readFileSync(path.join(tmpDir, 'CLAUDE.md'), 'utf-8');
    const startCount = content.split(BRAIN_MARKER_START).length - 1;
    assert.equal(startCount, 1, 'Should have exactly one start marker after double install');
  });

  it('multiple runtimes can be installed simultaneously', () => {
    installForRuntime('claude', 'local');
    installForRuntime('opencode', 'local');
    installForRuntime('openai', 'local');

    // Claude (flat commands)
    assert.ok(fs.existsSync(path.join(tmpDir, '.claude', 'commands', 'brain', 'memorize.md')));
    // OpenCode (flat commands)
    assert.ok(fs.existsSync(path.join(tmpDir, '.opencode', 'commands', 'brain', 'memorize.md')));
    const team = fs.readFileSync(path.join(tmpDir, '.opencode', 'commands', 'brain', 'team.md'), 'utf-8');
    assert.ok(team.includes('run `/brain/team` again') && !team.includes('/brain:team'));
    // Codex (skills at ~/.agents/skills)
    assert.ok(fs.existsSync(path.join(tmpDir, '.agents', 'skills', 'brain-memorize', 'SKILL.md')));
  });
});
