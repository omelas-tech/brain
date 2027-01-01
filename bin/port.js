#!/usr/bin/env node

/**
 * brain port — move memories between brain and other memory systems.
 *
 * Usage:
 *   brain port export --format <claude-memory|markdown|agentcore|agent-memory> [--out PATH]
 *   brain port import --from <claude-memory|markdown|agentcore|agent-memory> <PATH> [--trust] [--dry-run]
 *   brain port discover
 *
 * `discover` lists the agent memory stores on this machine that brain can read:
 * every Claude Code auto-memory directory (`~/.claude/projects/<repo>/memory/`,
 * which Claude Code keeps on one machine only), with the import command for
 * each. Importing them is how a Claude Code memory reaches your other machines.
 * Codex's `memories_v2` is reported but not importable: OpenAI documents it as
 * generated state with no stable format.
 *
 * Export writes only what recall could show: memories pending verification,
 * consent-hidden sensitive memories and expired ones are left out, and counted.
 * `claude-memory` and `agent-memory` need --out (a directory); the others
 * print to stdout unless --out names a file.
 *
 * Import sends every memory through `brain memorize`, so the origin policy,
 * lint and quarantine apply. Imported memories are `external` — pending
 * verification until approved — unless --trust marks them as the user's own
 * (`origin: user`), which is right only for an export of the user's own memory.
 * --dry-run prints the memorize payload instead of writing it.
 *
 * Output: JSON. Honors BRAIN_DIR.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { getBrainDir, readIndex, readConfig } = require('../src/index-manager');
const { ADAPTERS, FIDELITY } = require('../src/adapters');
const { isSensitiveHidden } = require('../src/sensitivity');
const { readIndexedFile } = require('../src/memory-file');
const { temporalState } = require('../src/temporal');
const { isReminder, readStateFiles, stateOf, forRecall } = require('../src/reminders');

function fail(message) {
  console.error(JSON.stringify({ error: message }));
  process.exit(1);
}

function parseArgs(argv) {
  const args = { action: argv[0], format: null, from: null, out: null, path: null, trust: false, dryRun: false };
  for (let i = 1; i < argv.length; i++) {
    switch (argv[i]) {
      case '--format': args.format = argv[++i]; break;
      case '--from': args.from = argv[++i]; break;
      case '--out': args.out = argv[++i]; break;
      case '--trust': args.trust = true; break;
      case '--dry-run': args.dryRun = true; break;
      default: if (!argv[i].startsWith('--')) args.path = argv[i];
    }
  }
  return args;
}

function stripFrontmatter(text) {
  return String(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
}

/** Memories recall could show, plus counts of what was left out and why. */
function loadExportable(brainDir) {
  const index = readIndex();
  if (!index) fail('Brain not initialized.');
  const config = readConfig();
  const now = Date.now();
  const memories = [];
  const skipped = { pending_verification: 0, sensitive_hidden: 0, expired: 0, unreadable: 0 };
  let reminderFiles; // read once, and only when there is a reminder
  for (const [id, stored] of Object.entries(index.memories || {})) {
    // A reminder that was finished or cancelled is expired, as recall sees it.
    const entry = isReminder(stored)
      ? forRecall(stored, stateOf(stored, (reminderFiles = reminderFiles || readStateFiles(brainDir, config).byId).get(id) || []))
      : stored;
    if (entry.quarantined) { skipped.pending_verification++; continue; }
    if (isSensitiveHidden(entry, config)) { skipped.sensitive_hidden++; continue; }
    if (temporalState(entry, now) === 'expired') { skipped.expired++; continue; }
    const file = readIndexedFile(brainDir, entry.path);
    if (!file) { skipped.unreadable++; continue; }
    const content = stripFrontmatter(file.raw);
    memories.push({
      id, title: entry.title, type: entry.type, content, tags: Array.isArray(entry.tags) ? entry.tags : [], created: entry.created, origin: entry.origin,
      supersedes: entry.supersedes, valid_from: entry.valid_from, valid_until: entry.valid_until,
    });
  }
  return { memories, skipped };
}

function doExport(args, brainDir) {
  const adapter = ADAPTERS[args.format];
  if (!adapter) fail(`--format must be one of: ${Object.keys(ADAPTERS).join(', ')}`);
  const { memories, skipped } = loadExportable(brainDir);
  const result = adapter.exportTo(memories);
  const summary = { format: args.format, exported: memories.length, skipped, fidelity: FIDELITY[args.format] };

  if (result.files) {
    if (!args.out) fail(`--out <directory> is required for ${args.format}`);
    fs.mkdirSync(args.out, { recursive: true });
    for (const [rel, text] of Object.entries(result.files)) fs.writeFileSync(path.join(args.out, rel), text);
    console.log(JSON.stringify({ ...summary, out: args.out, files: Object.keys(result.files).length }, null, 2));
    return;
  }
  const body = result.text != null ? result.text : JSON.stringify({ batches: result.batches }, null, 2) + '\n';
  if (result.truncated) summary.truncated = result.truncated;
  if (args.out) {
    fs.writeFileSync(args.out, body);
    console.log(JSON.stringify({ ...summary, out: args.out }, null, 2));
  } else {
    process.stdout.write(body);
    console.error(JSON.stringify(summary));
  }
}

function readInput(adapter, p) {
  if (adapter.input === 'dir') {
    if (!fs.statSync(p).isDirectory()) fail(`${p} is not a directory`);
    const files = {};
    for (const name of fs.readdirSync(p)) {
      const full = path.join(p, name);
      if (name.endsWith('.md') && fs.statSync(full).isFile()) files[name] = fs.readFileSync(full, 'utf-8');
    }
    return files;
  }
  const text = fs.readFileSync(p, 'utf-8');
  return adapter.input === 'json' ? JSON.parse(text) : text;
}

function doImport(args, brainDir) {
  const adapter = ADAPTERS[args.from];
  if (!adapter) fail(`--from must be one of: ${Object.keys(ADAPTERS).join(', ')}`);
  if (!args.path || !fs.existsSync(args.path)) fail('Usage: brain port import --from <format> <path>');

  const origin = args.trust ? 'user' : 'external';
  const seen = new Set();
  const memories = adapter.importFrom(readInput(adapter, args.path)).map((m) => {
    let base = `imported/${args.from}/${m.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'memory'}`;
    let p = `${base}.md`;
    for (let i = 2; seen.has(p); i++) p = `${base}-${i}.md`;
    seen.add(p);
    const { saved, author, ...mem } = m;
    return {
      ...mem,
      cognitive_type: 'semantic',
      path: p,
      origin,
      source: `brain port import --from ${args.from}${saved ? ` (saved ${saved})` : ''}${author ? ` (written by ${author})` : ''}`,
      encoding_context: { project: '', topics: [], task_type: 'importing' },
    };
  });

  if (args.dryRun || memories.length === 0) {
    console.log(JSON.stringify({ from: args.from, origin, would_import: memories.length, memories }, null, 2));
    return;
  }
  const out = execFileSync(process.execPath, [path.join(__dirname, 'memorize.js')], {
    input: JSON.stringify({ memories }),
    env: { ...process.env, BRAIN_DIR: brainDir },
    encoding: 'utf-8',
  });
  const stored = (JSON.parse(out).stored || []);
  console.log(JSON.stringify({
    from: args.from,
    origin,
    imported: stored.length,
    pending_verification: stored.filter((s) => s.quarantine_pending).length,
    ids: stored.map((s) => s.id),
    ...(origin === 'external' ? { next: 'review with `brain verify list`, then approve the ones you want' } : {}),
  }, null, 2));
}

/** Agent memory stores on this machine (see header). */
function discover(home = os.homedir()) {
  const claude = [];
  const root = path.join(home, '.claude', 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (_) { dirs = []; }
  for (const d of dirs) {
    const memDir = path.join(root, d.name, 'memory');
    let files = [];
    try { files = fs.readdirSync(memDir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md'); } catch (_) { continue; }
    if (!files.length) continue;
    const newest = Math.max(...files.map((f) => { try { return fs.statSync(path.join(memDir, f)).mtimeMs; } catch (_) { return 0; } }));
    claude.push({
      project_slug: d.name,
      path: memDir,
      memories: files.length,
      last_modified: new Date(newest).toISOString(),
      import: `brain port import --from claude-memory ${JSON.stringify(memDir)} --trust --dry-run`,
    });
  }
  claude.sort((a, b) => b.last_modified.localeCompare(a.last_modified));
  const codexDir = path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'memories_v2');
  return {
    claude_code: claude,
    codex: { path: codexDir, present: fs.existsSync(codexDir), importable: false,
      note: 'Codex memories are generated state with no documented format; brain does not import them.' },
    note: '--trust marks imports as your own (origin user). Drop it to have them wait in `brain verify list`. Remove --dry-run to write.',
  };
}

function main(argv) {
  const args = parseArgs(argv || process.argv.slice(2));
  if (args.action === 'discover') return console.log(JSON.stringify(discover(), null, 2));
  const brainDir = getBrainDir();
  if (!fs.existsSync(path.join(brainDir, 'index.json'))) fail('Brain not initialized.');
  if (args.action === 'export') return doExport(args, brainDir);
  if (args.action === 'import') return doImport(args, brainDir);
  fail('Usage: brain port export --format <f> [--out P] | brain port import --from <f> <path> [--trust] [--dry-run] | brain port discover');
}

if (require.main === module) main();

module.exports = { main, parseArgs, loadExportable, discover };
