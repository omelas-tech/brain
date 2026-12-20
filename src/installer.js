const fs = require('fs');
const path = require('path');
const os = require('os');

const { getBrainDir } = require('./index-manager');

const PACKAGE_ROOT = path.resolve(__dirname, '..');

// Local-first integration targets, current as of mid-2026. The hosted MCP
// connector (Brain Cloud) is the universal path for everything else (Claude.ai,
// ChatGPT, mobile, Antigravity/Gemini-Enterprise via remote MCP); these are the
// CLIs where a native install adds the ambient zero-config loop MCP can't.
//
// `skillsGlobalDir`/`skillsLocalDir` decouple where skills land from where the
// prompt lands (Codex prompts go to ~/.codex/AGENTS.md but skills go to the
// cross-tool ~/.agents/skills/). `skillName: true` injects the `name:`
// frontmatter that Codex/Antigravity require to match the skill folder.
//
// Gemini CLI: on 2026-06-18 Google moved free, Pro and Ultra users to
// Antigravity CLI, but Gemini CLI is still released for Gemini Enterprise and
// paid API keys. It shares ~/.gemini/GEMINI.md and ~/.gemini/skills/ with
// Antigravity and adds lifecycle hooks in its own settings.json.
const RUNTIMES = {
  claude: {
    name: 'Claude Code',
    globalDir: path.join(os.homedir(), '.claude'),
    localDir: '.claude',
    commandsSubdir: 'commands',
    promptFile: 'CLAUDE.md',
    promptSource: 'claude.md',
    commandStyle: 'flat',
  },
  openai: {
    name: 'OpenAI Codex CLI',
    globalDir: path.join(os.homedir(), '.codex'),
    localDir: '.codex',
    commandsSubdir: 'skills',
    // Codex reads skills from the cross-tool ~/.agents/skills/, NOT ~/.codex/skills/.
    skillsGlobalDir: path.join(os.homedir(), '.agents', 'skills'),
    skillsLocalDir: path.join('.agents', 'skills'),
    promptFile: 'AGENTS.md',
    promptSource: 'openai.md',
    commandStyle: 'skills',
    skillName: true,
    // Codex hooks engine (0.148+): SessionStart / UserPromptSubmit / Stop / SessionEnd
    // command hooks pointing at this package's hooks/*.mjs. Merged into the
    // host's hooks.json non-destructively; the user trusts them via /hooks.
    hooksFile: 'hooks.json',
  },
  antigravity: {
    name: 'Google Antigravity',
    // NB: Antigravity reuses ~/.gemini/ and reads GEMINI.md globally + Markdown
    // SKILL.md skills under ~/.gemini/skills/. These paths are community-sourced
    // (official docs are JS SPAs) — VERIFY against a live Antigravity install.
    globalDir: path.join(os.homedir(), '.gemini'),
    localDir: '.',
    commandsSubdir: 'skills',
    skillsGlobalDir: path.join(os.homedir(), '.gemini', 'skills'),
    skillsLocalDir: path.join('.agents', 'skills'),
    promptFile: 'GEMINI.md',
    promptSource: 'antigravity.md',
    commandStyle: 'skills',
    skillName: true,
  },
  gemini: {
    name: 'Gemini CLI',
    // The same GEMINI.md and ~/.gemini/skills/ the antigravity runtime writes
    // globally: the marker-delimited prompt section and the brain-* skills are
    // shared, so whichever was installed last wrote them (identical content).
    globalDir: path.join(os.homedir(), '.gemini'),
    localDir: '.gemini',
    commandsSubdir: 'skills',
    skillsGlobalDir: path.join(os.homedir(), '.gemini', 'skills'),
    skillsLocalDir: path.join('.gemini', 'skills'),
    promptFile: 'GEMINI.md',
    promptSource: 'antigravity.md',
    commandStyle: 'skills',
    skillName: true,
    // Hooks live under the `hooks` key of settings.json, beside the user's
    // other settings, with Gemini's own event names and millisecond timeouts.
    hooksFile: 'settings.json',
    hooksDialect: 'gemini',
    // The prompt and skills alone do not show a Gemini CLI install: the
    // antigravity runtime writes the same files. The hooks do.
    detectBy: 'hooks',
  },
  qwen: {
    name: 'Qwen Code',
    globalDir: path.join(os.homedir(), '.qwen'),
    localDir: '.qwen',
    commandsSubdir: 'skills',
    skillsGlobalDir: path.join(os.homedir(), '.qwen', 'skills'),
    skillsLocalDir: path.join('.qwen', 'skills'),
    promptFile: 'QWEN.md',
    promptSource: 'antigravity.md',
    commandStyle: 'skills',
    skillName: true,
    // Hooks under the `hooks` key of settings.json, with Claude Code's event
    // names and timeouts in seconds.
    hooksFile: 'settings.json',
    hooksDialect: 'plain',
  },
  droid: {
    name: 'Factory Droid',
    globalDir: path.join(os.homedir(), '.factory'),
    localDir: '.factory',
    commandsSubdir: 'skills',
    skillsGlobalDir: path.join(os.homedir(), '.factory', 'skills'),
    skillsLocalDir: path.join('.factory', 'skills'),
    // ~/.factory/AGENTS.md globally; the repository's root AGENTS.md locally
    // (the one the openai and opencode runtimes write).
    promptFile: 'AGENTS.md',
    promptSource: 'antigravity.md',
    commandStyle: 'skills',
    skillName: true,
    // hooks.json is keyed by event name directly, with no `hooks` wrapper.
    hooksFile: 'hooks.json',
    hooksDialect: 'bare',
  },
  devin: {
    name: 'Devin CLI',
    globalDir: path.join(os.homedir(), '.config', 'devin'),
    localDir: '.devin',
    commandsSubdir: 'skills',
    skillsGlobalDir: path.join(os.homedir(), '.config', 'devin', 'skills'),
    skillsLocalDir: path.join('.devin', 'skills'),
    promptFile: 'AGENTS.md',
    promptSource: 'antigravity.md',
    commandStyle: 'skills',
    skillName: true,
    // Hooks under the `hooks` key of config.json, beside the user's settings.
    hooksFile: 'config.json',
    hooksDialect: 'plain',
  },
  pi: {
    name: 'Pi',
    // Pi's agent folder; PI_CODING_AGENT_DIR moves it.
    globalDir: process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'),
    localDir: '.pi',
    commandsSubdir: 'skills',
    // ~/.pi/agent/AGENTS.md globally; the repository's root AGENTS.md locally.
    promptFile: 'AGENTS.md',
    promptSource: 'antigravity.md',
    commandStyle: 'skills',
    skillName: true,
    // Pi has no hook file. An extension (integrations/pi/extension) runs the
    // same four hook scripts; the installer copies it into extensions/.
    extensionDir: path.join('extensions', 'brain-memory'),
    extensionSource: path.join('integrations', 'pi', 'extension'),
  },
  opencode: {
    name: 'OpenCode',
    // Commands in a subfolder are invoked as /brain/remember here, not /brain:remember.
    commandSeparator: '/',
    globalDir: path.join(os.homedir(), '.config', 'opencode'),
    localDir: '.opencode',
    commandsSubdir: 'commands',
    promptFile: 'AGENTS.md',
    promptSource: 'opencode.md',
    commandStyle: 'flat',
  },
  copilot: {
    name: 'GitHub Copilot CLI',
    globalDir: path.join(os.homedir(), '.copilot'),
    localDir: '.copilot',
    commandsSubdir: 'skills',
    // Copilot reads the cross-tool ~/.agents/skills/ (same dir Codex uses) in
    // addition to its own ~/.copilot/skills/ — reuse the shared location.
    skillsGlobalDir: path.join(os.homedir(), '.agents', 'skills'),
    skillsLocalDir: path.join('.agents', 'skills'),
    // Copilot's GLOBAL instructions file is ~/.copilot/copilot-instructions.md
    // but its repo-local file is AGENTS.md — the same root AGENTS.md the openai
    // and opencode runtimes write locally. The marker-delimited section is
    // shared: whichever runtime installed last owns it (the prompt bodies are
    // near-identical, so this is by design, not a conflict).
    promptFile: 'copilot-instructions.md',
    localPromptFile: 'AGENTS.md',
    promptSource: 'copilot.md',
    commandStyle: 'skills',
    skillName: true,
  },
  kilo: {
    name: 'Kilo',
    // Commands in a subfolder are invoked as /brain/remember here, not /brain:remember.
    commandSeparator: '/',
    globalDir: path.join(os.homedir(), '.config', 'kilo'),
    localDir: '.kilo',
    commandsSubdir: 'commands',
    // Kilo v7 is OpenCode-based: repo-root AGENTS.md is read natively (shared
    // with the openai/opencode runtimes), but there is NO global markdown file
    // read directly — the global prompt must be written to a file AND
    // registered in the `instructions` array of ~/.config/kilo/kilo.jsonc
    // (see instructionsConfig + ensureInstructionsEntry).
    promptFile: path.join('rules', 'brain-memory.md'),
    localPromptFile: 'AGENTS.md',
    instructionsConfig: 'kilo.jsonc',
    promptSource: 'kilo.md',
    commandStyle: 'flat',
  },
};

/** Prompt filename for a runtime+scope (Copilot's differs between scopes). */
function promptFileFor(config, scope) {
  if (scope === 'local' && config.localPromptFile) return config.localPromptFile;
  return config.promptFile;
}

/** Where skills install for a runtime+scope (decoupled from the prompt target). */
function skillsDestFor(config, scope) {
  if (scope === 'global') {
    return config.skillsGlobalDir || path.join(config.globalDir, config.commandsSubdir);
  }
  return config.skillsLocalDir || path.join(config.localDir, config.commandsSubdir);
}

const BRAIN_MARKER_START = '<!-- BRAIN-MEMORY-START -->';
const BRAIN_MARKER_END = '<!-- BRAIN-MEMORY-END -->';

function copyDir(src, dest, _depth = 0) {
  if (_depth > 20) {
    throw new Error(`copyDir: max depth (20) exceeded at ${src}`);
  }
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath, _depth + 1);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function installSkills(commandsSrc, skillsDest, addName = false) {
  const entries = fs.readdirSync(commandsSrc).filter((f) => f.endsWith('.md'));
  for (const file of entries) {
    const name = file.replace('.md', '');
    const skillFolder = `brain-${name}`;
    const skillDir = path.join(skillsDest, skillFolder);
    fs.mkdirSync(skillDir, { recursive: true });
    let content = fs.readFileSync(path.join(commandsSrc, file), 'utf-8');
    if (addName) content = ensureSkillName(content, skillFolder);
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content);
  }
}

/**
 * Codex and Antigravity require a `name:` frontmatter field that matches the
 * skill folder. The source command files only carry `description:`, so inject
 * `name:` as the first frontmatter field (idempotent — skips if already present).
 */
function ensureSkillName(content, name) {
  if (/^---\s*\n/.test(content)) {
    const end = content.indexOf('\n---', 3);
    const block = end !== -1 ? content.slice(0, end) : content;
    if (/^\s*name\s*:/m.test(block)) return content;
    return content.replace(/^---\s*\n/, `---\nname: ${name}\n`);
  }
  return `---\nname: ${name}\n---\n\n${content}`;
}

function injectPrompt(targetDir, promptFile, promptSource) {
  const promptContent = fs.readFileSync(
    path.join(PACKAGE_ROOT, 'prompts', promptSource),
    'utf-8'
  );
  const targetPath = path.join(targetDir, promptFile);
  // Ensure the prompt dir exists. Previously this was created as a side-effect
  // of installing commands/skills into the same dir; now that skills can land
  // elsewhere (e.g. Codex skills → ~/.agents/skills), the prompt dir (~/.codex)
  // must be created explicitly.
  fs.mkdirSync(targetDir, { recursive: true });

  // promptFile may contain a subdirectory (e.g. Kilo's rules/brain-memory.md).
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  const wrappedContent = `\n${BRAIN_MARKER_START}\n${promptContent}\n${BRAIN_MARKER_END}\n`;

  if (fs.existsSync(targetPath)) {
    let existing = fs.readFileSync(targetPath, 'utf-8');
    // Remove old brain section if present
    const startIdx = existing.indexOf(BRAIN_MARKER_START);
    const endIdx = existing.indexOf(BRAIN_MARKER_END);
    if (startIdx !== -1 && endIdx !== -1) {
      existing =
        existing.substring(0, startIdx) +
        existing.substring(endIdx + BRAIN_MARKER_END.length);
    }
    fs.writeFileSync(targetPath, existing.trimEnd() + '\n' + wrappedContent);
  } else {
    fs.writeFileSync(targetPath, wrappedContent.trim() + '\n');
  }
}

/**
 * Register a prompt file in a JSONC config's `instructions` array (Kilo reads
 * no global markdown file directly). Conservative by design: creates a minimal
 * config when none exists; edits only files that parse as strict JSON (JSONC
 * comments or trailing commas fail JSON.parse, so a hand-commented config is
 * never rewritten). When it can't edit safely it returns `manual: true` so the
 * caller can print the one-line manual step instead.
 */
function ensureInstructionsEntry(configPath, entry) {
  if (!fs.existsSync(configPath)) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ instructions: [entry] }, null, 2) + '\n');
    return { registered: true, created: true };
  }
  const raw = fs.readFileSync(configPath, 'utf-8');
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch {
    return { registered: false, manual: true, reason: 'not-strict-json' };
  }
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return { registered: false, manual: true, reason: 'unexpected-shape' };
  }
  if (cfg.instructions === undefined) cfg.instructions = [];
  if (!Array.isArray(cfg.instructions)) {
    return { registered: false, manual: true, reason: 'instructions-not-array' };
  }
  if (cfg.instructions.includes(entry)) return { registered: true, already: true };
  cfg.instructions.push(entry);
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n');
  return { registered: true };
}

function removeInstructionsEntry(configPath, entry) {
  if (!fs.existsSync(configPath)) return { removed: false, reason: 'file-not-found' };
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch {
    return { removed: false, manual: true, reason: 'not-strict-json' };
  }
  if (!cfg || !Array.isArray(cfg.instructions)) return { removed: false, reason: 'no-instructions' };
  const before = cfg.instructions.length;
  cfg.instructions = cfg.instructions.filter((e) => e !== entry);
  if (cfg.instructions.length === before) return { removed: false, reason: 'not-registered' };
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n');
  return { removed: true };
}

// ---------------------------------------------------------------------------
// Host hooks (Codex). The hook scripts in <package>/hooks/ run the engine
// in-process, so registering them is just writing their absolute paths into
// the host's hooks.json. hooks/hooks.json is the single source of truth (the
// plugin install uses the same file with ${CLAUDE_PLUGIN_ROOT} expanded by the
// host); here the placeholder is expanded to this package's root.
// ---------------------------------------------------------------------------

const HOOK_SCRIPT_RE = /[\\/]hooks[\\/](session-start|prompt-recall|citation-check|session-end)\.mjs"?$/;

function isBrainHook(hook) {
  return Boolean(hook) && typeof hook.command === 'string' && HOOK_SCRIPT_RE.test(hook.command);
}

// Gemini CLI runs the same four scripts under its own event names.
const GEMINI_EVENTS = {
  SessionStart: 'SessionStart',
  UserPromptSubmit: 'BeforeAgent',
  Stop: 'AfterAgent',
  SessionEnd: 'SessionEnd',
};

/**
 * hooks/hooks.json with ${CLAUDE_PLUGIN_ROOT} resolved to `root`. With the
 * `gemini` dialect the events are renamed, timeouts become milliseconds and
 * each hook gets the `name` Gemini CLI shows in its hooks list. The `plain`
 * and `bare` dialects keep only the fields every host documents (type,
 * command, timeout in seconds); `bare` differs in the file it is written to
 * (see `wrapHooksFile`).
 */
function renderHooksConfig(root = PACKAGE_ROOT, dialect) {
  const raw = fs.readFileSync(path.join(PACKAGE_ROOT, 'hooks', 'hooks.json'), 'utf-8');
  const config = JSON.parse(raw.split('${CLAUDE_PLUGIN_ROOT}').join(root.replace(/\\/g, '/')));
  if (dialect === 'plain' || dialect === 'bare') {
    const plain = {};
    for (const [event, groups] of Object.entries(config.hooks)) {
      plain[event] = groups.map((group) => ({
        hooks: group.hooks.map((hook) => ({ type: hook.type, command: hook.command, timeout: hook.timeout })),
      }));
    }
    return { hooks: plain };
  }
  if (dialect !== 'gemini') return config;
  const hooks = {};
  for (const [event, groups] of Object.entries(config.hooks)) {
    if (!GEMINI_EVENTS[event]) continue;
    hooks[GEMINI_EVENTS[event]] = groups.map((group) => ({
      hooks: group.hooks.map((hook) => ({
        type: hook.type,
        name: `brain-${(HOOK_SCRIPT_RE.exec(hook.command) || [])[1] || 'memory'}`,
        command: hook.command,
        timeout: hook.timeout * 1000,
      })),
    }));
  }
  return { hooks };
}

/**
 * Merge brain's hook groups into an existing hooks config, replacing any
 * earlier brain groups and leaving everything else untouched.
 */
function mergeHooksConfig(existing, ours) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...existing } : {};
  const hooks = base.hooks && typeof base.hooks === 'object' && !Array.isArray(base.hooks) ? { ...base.hooks } : {};
  for (const [event, groups] of Object.entries(ours.hooks)) {
    const kept = (Array.isArray(hooks[event]) ? hooks[event] : [])
      .filter((group) => !(group && Array.isArray(group.hooks) && group.hooks.some(isBrainHook)));
    hooks[event] = kept.concat(groups);
  }
  base.hooks = hooks;
  return base;
}

/** Remove brain's hook groups; returns the config and how many were removed. */
function stripHooksConfig(existing) {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return { config: existing, removed: 0 };
  const hooks = existing.hooks && typeof existing.hooks === 'object' ? existing.hooks : {};
  let removed = 0;
  const next = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) { next[event] = groups; continue; }
    const kept = groups.filter((group) => {
      const mine = group && Array.isArray(group.hooks) && group.hooks.some(isBrainHook);
      if (mine) removed++;
      return !mine;
    });
    if (kept.length > 0) next[event] = kept;
  }
  return { config: { ...existing, hooks: next }, removed };
}

function readJsonFile(file) {
  if (!fs.existsSync(file)) return { exists: false, data: null };
  try {
    return { exists: true, data: JSON.parse(fs.readFileSync(file, 'utf-8')) };
  } catch {
    return { exists: true, data: null, corrupt: true };
  }
}

/**
 * A `bare` hooks file (Factory Droid's hooks.json) holds the events at the
 * top level, beside settings such as `hooksDisabled`. These two turn it into
 * the `{ hooks: {...} }` shape the merge and strip functions work on, and back.
 */
function wrapHooksFile(data, dialect) {
  if (dialect !== 'bare' || !data || typeof data !== 'object' || Array.isArray(data)) return data;
  const wrapped = { hooks: {} };
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) wrapped.hooks[key] = value;
    else wrapped[key] = value;
  }
  return wrapped;
}

function unwrapHooksFile(config, dialect) {
  if (dialect !== 'bare') return config;
  const { hooks, ...rest } = config;
  return { ...rest, ...(hooks || {}) };
}

/**
 * Register brain's hooks in a host hooks.json. A file we cannot parse is
 * never rewritten — the caller prints the one manual step instead.
 */
function installHooks(hooksFile, root = PACKAGE_ROOT, dialect) {
  const { exists, data, corrupt } = readJsonFile(hooksFile);
  if (corrupt) return { registered: false, manual: true, reason: 'not-json', path: hooksFile };
  fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
  const merged = mergeHooksConfig(exists ? wrapHooksFile(data, dialect) : null, renderHooksConfig(root, dialect));
  fs.writeFileSync(hooksFile, JSON.stringify(unwrapHooksFile(merged, dialect), null, 2) + '\n');
  return { registered: true, created: !exists, path: hooksFile };
}

function uninstallHooks(hooksFile, dialect) {
  const { exists, data, corrupt } = readJsonFile(hooksFile);
  if (!exists) return { removed: 0, reason: 'file-not-found' };
  if (corrupt) return { removed: 0, manual: true, reason: 'not-json', path: hooksFile };
  const { config, removed } = stripHooksConfig(wrapHooksFile(data, dialect));
  if (removed === 0) return { removed: 0, reason: 'not-registered' };
  const onlyHooks = Object.keys(config).every((k) => k === 'hooks');
  if (onlyHooks && Object.keys(config.hooks).length === 0) {
    fs.unlinkSync(hooksFile);
    return { removed, fileDeleted: true };
  }
  // In a settings file that holds more than hooks, leave no empty `hooks` behind.
  if (!onlyHooks && Object.keys(config.hooks).length === 0) delete config.hooks;
  fs.writeFileSync(hooksFile, JSON.stringify(unwrapHooksFile(config, dialect), null, 2) + '\n');
  return { removed, fileDeleted: false };
}

function hooksFileFor(config, scope) {
  if (!config.hooksFile) return null;
  return path.join(scope === 'global' ? config.globalDir : config.localDir, config.hooksFile);
}

/** Where a runtime's extension folder goes, or null when it has none. */
function extensionDirFor(config, scope) {
  if (!config.extensionDir) return null;
  return path.join(scope === 'global' ? config.globalDir : config.localDir, config.extensionDir);
}

/** File beside a copied extension that names the installed brain-memory package. */
const EXTENSION_ROOT_FILE = 'brain-root.json';

function extensionInstalled(dir) {
  return fs.existsSync(path.join(dir, EXTENSION_ROOT_FILE));
}

/** Copy a runtime's extension folder and tell it where this package lives. */
function installExtension(config, scope, packageRoot) {
  const dest = extensionDirFor(config, scope);
  // A folder of this name that the installer did not write is someone else's.
  if (fs.existsSync(dest) && !extensionInstalled(dest) && fs.readdirSync(dest).length > 0) {
    return { path: dest, skipped: true };
  }
  // Wipe first, so a file dropped from a later version does not linger.
  fs.rmSync(dest, { recursive: true, force: true });
  copyDir(path.join(packageRoot, config.extensionSource), dest);
  fs.writeFileSync(path.join(dest, EXTENSION_ROOT_FILE), JSON.stringify({ root: packageRoot }, null, 2) + '\n');
  return { path: dest };
}

/** Remove a copied extension. A folder the installer did not write is left alone. */
function uninstallExtension(config, scope) {
  const dest = extensionDirFor(config, scope);
  if (!extensionInstalled(dest)) return { removed: false };
  fs.rmSync(dest, { recursive: true, force: true });
  return { removed: true };
}

function hooksInstalled(hooksFile, dialect) {
  const data = wrapHooksFile(readJsonFile(hooksFile).data, dialect);
  if (!data || !data.hooks || typeof data.hooks !== 'object') return false;
  return Object.values(data.hooks).some(
    (groups) => Array.isArray(groups) && groups.some((g) => g && Array.isArray(g.hooks) && g.hooks.some(isBrainHook))
  );
}

function detectInstallations() {
  const results = [];
  for (const [runtime, config] of Object.entries(RUNTIMES)) {
    for (const scope of ['global', 'local']) {
      const targetDir = scope === 'global' ? config.globalDir : config.localDir;
      const promptTarget = scope === 'global' ? config.globalDir : '.';
      const promptPath = path.join(promptTarget, promptFileFor(config, scope));

      // Check for command files/dirs
      let commandsFound = false;
      if (config.commandStyle === 'skills') {
        const skillsDir = skillsDestFor(config, scope);
        commandsFound = fs.existsSync(skillsDir) &&
          fs.readdirSync(skillsDir).some(
            (d) => d.startsWith('brain-') &&
              fs.existsSync(path.join(skillsDir, d, 'SKILL.md'))
          );
      } else {
        const commandsDir = path.join(targetDir, config.commandsSubdir, 'brain');
        commandsFound = fs.existsSync(commandsDir) &&
          fs.readdirSync(commandsDir).some((f) => f.endsWith('.md'));
      }

      // Check for prompt markers
      let promptFound = false;
      if (fs.existsSync(promptPath)) {
        const content = fs.readFileSync(promptPath, 'utf-8');
        promptFound = content.includes(BRAIN_MARKER_START) && content.includes(BRAIN_MARKER_END);
      }

      const hooksFile = hooksFileFor(config, scope);
      const extensionDir = extensionDirFor(config, scope);
      // An extension does the hooks' work, so it is reported as them.
      const hooksFound = (Boolean(hooksFile) && hooksInstalled(hooksFile, config.hooksDialect)) ||
        (Boolean(extensionDir) && extensionInstalled(extensionDir));

      if (config.detectBy === 'hooks' ? hooksFound : (commandsFound || promptFound || hooksFound)) {
        results.push({
          runtime,
          scope,
          runtimeName: config.name,
          commandsFound,
          promptFound,
          hooksFound,
          targetDir,
          promptPath,
        });
      }
    }
  }
  return results;
}

function removePromptSection(promptPath) {
  if (!fs.existsSync(promptPath)) {
    return { removed: false, reason: 'file-not-found' };
  }

  const content = fs.readFileSync(promptPath, 'utf-8');
  const startIdx = content.indexOf(BRAIN_MARKER_START);
  const endIdx = content.indexOf(BRAIN_MARKER_END);

  if (startIdx === -1 || endIdx === -1) {
    return { removed: false, reason: 'no-markers' };
  }

  const before = content.substring(0, startIdx);
  const after = content.substring(endIdx + BRAIN_MARKER_END.length);
  const remaining = (before + after).trim();

  if (remaining.length === 0) {
    fs.unlinkSync(promptPath);
    return { removed: true, fileDeleted: true };
  }

  fs.writeFileSync(promptPath, remaining + '\n');
  return { removed: true, fileDeleted: false };
}

function removeCommands(targetDir, config, scope = 'global') {
  const removed = [];

  if (config.commandStyle === 'skills') {
    // Honor an explicit skills override; otherwise resolve relative to the
    // passed targetDir (so callers that pass a custom targetDir still work).
    const override = scope === 'global' ? config.skillsGlobalDir : config.skillsLocalDir;
    const skillsDir = override || path.join(targetDir, config.commandsSubdir);
    if (fs.existsSync(skillsDir)) {
      const entries = fs.readdirSync(skillsDir).filter((d) => d.startsWith('brain-'));
      for (const entry of entries) {
        const fullPath = path.join(skillsDir, entry);
        fs.rmSync(fullPath, { recursive: true, force: true });
        removed.push(fullPath);
      }
    }
  } else {
    const commandsDir = path.join(targetDir, config.commandsSubdir, 'brain');
    if (fs.existsSync(commandsDir)) {
      removed.push(commandsDir);
      fs.rmSync(commandsDir, { recursive: true, force: true });
    }
  }

  return removed;
}

/**
 * Other runtimes that are still installed in this scope and read the same
 * skills folder. A runtime counts as installed by its own prompt section or
 * hooks, because the shared skills alone do not say whose they are.
 */
function runtimesSharingSkills(runtime, scope) {
  const dest = path.resolve(skillsDestFor(RUNTIMES[runtime], scope));
  return Object.entries(RUNTIMES)
    .filter(([name, other]) => name !== runtime && other.commandStyle === 'skills' &&
      path.resolve(skillsDestFor(other, scope)) === dest)
    .filter(([, other]) => {
      const promptPath = path.join(scope === 'global' ? other.globalDir : '.', promptFileFor(other, scope));
      const sameFile = path.resolve(promptPath) ===
        path.resolve(path.join(scope === 'global' ? RUNTIMES[runtime].globalDir : '.', promptFileFor(RUNTIMES[runtime], scope)));
      let promptFound = false;
      // A prompt file both runtimes write (the project's AGENTS.md) is about to be cleared with this one.
      if (!sameFile && fs.existsSync(promptPath)) {
        const content = fs.readFileSync(promptPath, 'utf-8');
        promptFound = content.includes(BRAIN_MARKER_START) && content.includes(BRAIN_MARKER_END);
      }
      const hooksFile = hooksFileFor(other, scope);
      return promptFound || (Boolean(hooksFile) && hooksInstalled(hooksFile, other.hooksDialect));
    })
    .map(([name]) => name);
}

function uninstallForRuntime(runtime, scope) {
  if (!Object.keys(RUNTIMES).includes(runtime)) {
    throw new Error(`Unknown runtime: ${runtime}. Valid: ${Object.keys(RUNTIMES).join(', ')}`);
  }
  if (scope !== 'global' && scope !== 'local') {
    throw new Error(`Invalid scope: ${scope}. Must be 'global' or 'local'.`);
  }
  const config = RUNTIMES[runtime];
  const targetDir = scope === 'global' ? config.globalDir : config.localDir;
  const promptTarget = scope === 'global' ? config.globalDir : '.';
  const promptPath = path.join(promptTarget, promptFileFor(config, scope));

  // Codex and Copilot read the same skills folder. While the other one is
  // still set up, the skills stay: removing them here would break it.
  const skillsSharedWith = config.commandStyle === 'skills' ? runtimesSharingSkills(runtime, scope) : [];
  const removedCommands = skillsSharedWith.length ? [] : removeCommands(targetDir, config, scope);
  const promptResult = removePromptSection(promptPath);
  const hooksFile = hooksFileFor(config, scope);
  const hooksResult = hooksFile ? uninstallHooks(hooksFile, config.hooksDialect) : undefined;
  const extensionResult = config.extensionDir ? uninstallExtension(config, scope) : undefined;

  let promptRegistration;
  if (scope === 'global' && config.instructionsConfig) {
    promptRegistration = removeInstructionsEntry(
      path.join(config.globalDir, config.instructionsConfig),
      promptPath
    );
  }

  return { removedCommands, promptResult, promptRegistration, hooksResult, extensionResult, skillsSharedWith };
}

/** Rewrite `/brain:name` in copied command files to the form this host invokes, e.g. `/brain/name`. */
function renameCommandReferences(dir, separator) {
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.md')) continue;
    const full = path.join(dir, file);
    const text = fs.readFileSync(full, 'utf-8');
    const next = text.replace(/\/brain:(?=[a-z])/g, `/brain${separator}`);
    if (next !== text) fs.writeFileSync(full, next);
  }
}

function installForRuntime(runtime, scope) {
  if (!Object.keys(RUNTIMES).includes(runtime)) {
    throw new Error(`Unknown runtime: ${runtime}. Valid: ${Object.keys(RUNTIMES).join(', ')}`);
  }
  if (scope !== 'global' && scope !== 'local') {
    throw new Error(`Invalid scope: ${scope}. Must be 'global' or 'local'.`);
  }
  const config = RUNTIMES[runtime];
  const targetDir = scope === 'global' ? config.globalDir : config.localDir;
  const commandsSrc = path.join(PACKAGE_ROOT, 'commands', 'brain');

  if (config.commandStyle === 'skills') {
    const skillsDest = skillsDestFor(config, scope);
    // Clear stale brain-* skill dirs first so renamed/removed commands don't
    // linger across upgrades (e.g. brain-skill → brain-skills).
    if (fs.existsSync(skillsDest)) {
      for (const entry of fs.readdirSync(skillsDest)) {
        if (entry.startsWith('brain-')) {
          fs.rmSync(path.join(skillsDest, entry), { recursive: true, force: true });
        }
      }
    }
    installSkills(commandsSrc, skillsDest, config.skillName);
  } else {
    const commandsDest = path.join(targetDir, config.commandsSubdir, 'brain');
    // Wipe the brain command dir before copying so renamed/removed commands
    // don't linger across upgrades. This is critical on case-insensitive
    // filesystems: a leftover skill.md (== SKILL.md) makes Claude Code treat
    // the whole dir as one skill and hides every /brain:* command.
    fs.rmSync(commandsDest, { recursive: true, force: true });
    copyDir(commandsSrc, commandsDest);
    if (config.commandSeparator) renameCommandReferences(commandsDest, config.commandSeparator);
  }

  const promptTarget = scope === 'global' ? config.globalDir : '.';
  const promptFile = promptFileFor(config, scope);
  injectPrompt(promptTarget, promptFile, config.promptSource);

  let promptRegistration;
  if (scope === 'global' && config.instructionsConfig) {
    promptRegistration = ensureInstructionsEntry(
      path.join(config.globalDir, config.instructionsConfig),
      path.join(promptTarget, promptFile)
    );
  }

  const hooksFile = hooksFileFor(config, scope);
  const hooks = hooksFile ? installHooks(hooksFile, PACKAGE_ROOT, config.hooksDialect) : undefined;
  const extension = config.extensionDir ? installExtension(config, scope, PACKAGE_ROOT) : undefined;

  return { promptRegistration, hooks, extension };
}

/** True when the folder has memories or a sync connection. */
function holdsBrainData(brainDir) {
  if (!fs.existsSync(brainDir)) return false;
  if (['.cloud', '.sync', '.git'].some((name) => fs.existsSync(path.join(brainDir, name)))) return true;
  // By hand: readdir's `recursive` option is newer than the oldest Node we support.
  const hasMemory = (dir) => fs.readdirSync(dir, { withFileTypes: true }).some((entry) =>
    entry.isDirectory() ? hasMemory(path.join(dir, entry.name)) : /\.md(\.icloud)?$/.test(entry.name));
  return hasMemory(brainDir);
}

function initializeBrain(overrideBase) {
  // Honors $BRAIN_DIR (via getBrainDir) so a fresh brain is created wherever the
  // user points it — e.g. inside a Google Drive / Dropbox / iCloud synced folder.
  const brainDir = overrideBase ? path.join(overrideBase, '.brain') : getBrainDir();

  if (fs.existsSync(path.join(brainDir, 'index.json'))) {
    return { alreadyExists: true, brainDir };
  }

  // A folder without an index is either half-made (a hook wrote contexts.json
  // first) or a brain whose index is missing, e.g. still downloading from a
  // synced folder. Finish the first; an empty index would orphan the second.
  if (holdsBrainData(brainDir)) {
    return { alreadyExists: true, needsRecovery: true, brainDir };
  }

  const writeNew = (file, content) => {
    try {
      fs.writeFileSync(file, content, { flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  };

  const now = new Date().toISOString();

  // Create directories
  const categories = ['professional', 'personal', 'social', 'family', '_consolidated', '_archived'];
  for (const cat of categories) {
    fs.mkdirSync(path.join(brainDir, cat), { recursive: true });
  }

  const index = {
    version: 2,
    created: now,
    last_updated: now,
    memory_count: 0,
    memories: {},
    config: {
      max_depth: 6,
      consolidation_threshold: 0.3,
      decay_check_interval_days: 7,
      strength_boost_on_recall: 0.05,
      auto_consolidate: true,
      propagation_window_days: 7,
      association_config: {
        co_retrieval_boost: 0.10,
        link_decay_rate: 0.998,
        link_prune_threshold: 0.05,
        spreading_activation_depth: 2,
        spreading_activation_decay: 0.5,
      },
    },
  };

  // Create associations.json
  writeNew(
    path.join(brainDir, 'associations.json'),
    JSON.stringify({ version: 1, edges: {} }, null, 2) + '\n'
  );

  // Create contexts.json
  writeNew(
    path.join(brainDir, 'contexts.json'),
    JSON.stringify({ version: 1, sessions: [] }, null, 2) + '\n'
  );

  // Create review-queue.json
  writeNew(
    path.join(brainDir, 'review-queue.json'),
    JSON.stringify({ version: 1, items: [] }, null, 2) + '\n'
  );

  // Create _archived/index.json
  writeNew(
    path.join(brainDir, '_archived', 'index.json'),
    JSON.stringify({ version: 1, archived_count: 0, memories: {} }, null, 2) + '\n'
  );

  // Create search-index.json (TF-IDF)
  writeNew(
    path.join(brainDir, 'search-index.json'),
    JSON.stringify({ version: 1, doc_count: 0, documents: {}, df: {} }, null, 2) + '\n'
  );

  // Load category descriptions from template
  const templatePath = path.join(PACKAGE_ROOT, 'templates', 'default-categories.json');
  let template = { top_categories: [] };
  if (fs.existsSync(templatePath)) {
    template = JSON.parse(fs.readFileSync(templatePath, 'utf-8'));
  }

  // Create _meta.json for each category
  const mainCategories = ['professional', 'personal', 'social', 'family'];
  for (const cat of mainCategories) {
    const templateCat = template.top_categories.find((c) => c.name === cat) || {};
    const meta = {
      category: cat,
      description: templateCat.description || cat,
      created: now,
      memory_count: 0,
      subcategories: [],
    };
    writeNew(
      path.join(brainDir, cat, '_meta.json'),
      JSON.stringify(meta, null, 2) + '\n'
    );
  }

  // Create _meta.json for special directories
  for (const special of ['_consolidated', '_archived']) {
    const meta = {
      category: special,
      description:
        special === '_consolidated'
          ? 'Merged memories from consolidation operations'
          : 'Archived memories preserved for recovery',
      created: now,
      memory_count: 0,
      subcategories: [],
    };
    writeNew(
      path.join(brainDir, special, '_meta.json'),
      JSON.stringify(meta, null, 2) + '\n'
    );
  }

  // Last, because this file marks a complete brain.
  writeNew(
    path.join(brainDir, 'index.json'),
    JSON.stringify(index, null, 2) + '\n'
  );

  return { alreadyExists: false, brainDir };
}

// ---------------------------------------------------------------------------
// Fragile-install detection. A global install made under a per-version Node
// manager puts `brain` in that ONE version's bin dir. The command then
// vanishes whenever the default version moves (a `22` alias drifting to a
// newer 22.x is enough), and it is invisible to any shell that does not load
// the manager — agent hooks, GUI-launched agents, non-interactive shells. The
// failure is silent and intermittent: agents just fall back to hand-editing
// memory files. Volta and `n` are absent on purpose — Volta shims global
// packages across versions and `n` installs into a fixed /usr/local prefix.
// ---------------------------------------------------------------------------
const VERSION_MANAGERS = [
  { manager: 'nvm', re: /\/\.?nvm\/versions\/node\/([^/]+)\// },
  // nvm-windows: %APPDATA%\nvm\v22.16.0\node_modules\…
  { manager: 'nvm', re: /\/nvm\/(v\d+\.\d+\.\d+)\/node_modules\// },
  { manager: 'fnm', re: /\/\.?fnm\/node-versions\/([^/]+)\// },
  { manager: 'asdf', re: /\/\.asdf\/installs\/nodejs\/([^/]+)\// },
  { manager: 'mise', re: /\/mise\/installs\/node\/([^/]+)\// },
  { manager: 'nodenv', re: /\/\.nodenv\/versions\/([^/]+)\// },
];

/**
 * @param {string} [packageRoot] - Where this package is installed
 * @returns {{ manager: string, version: string } | null}
 */
function detectVersionManager(packageRoot = PACKAGE_ROOT) {
  const p = `${String(packageRoot).replace(/\\/g, '/')}/`;
  for (const { manager, re } of VERSION_MANAGERS) {
    const m = p.match(re);
    if (m) return { manager, version: m[1] };
  }
  return null;
}

module.exports = {
  RUNTIMES,
  BRAIN_MARKER_START,
  BRAIN_MARKER_END,
  PACKAGE_ROOT,
  copyDir,
  installSkills,
  injectPrompt,
  ensureInstructionsEntry,
  removeInstructionsEntry,
  installForRuntime,
  initializeBrain,
  detectInstallations,
  removePromptSection,
  removeCommands,
  uninstallForRuntime,
  renderHooksConfig,
  mergeHooksConfig,
  stripHooksConfig,
  installHooks,
  uninstallHooks,
  hooksInstalled,
  detectVersionManager,
};
