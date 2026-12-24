#!/usr/bin/env node

/**
 * brain — unified CLI dispatcher for the Brain Memory system.
 *
 * Routes subcommands to their implementations, replacing the former per-binary
 * surface (brain-recall, brain-reinforce, brain-memorize, brain-cloud). Each
 * delegate module still runs on load and remains invokable as `node bin/<file>`,
 * so direct invocation and the existing test suite are unaffected.
 *
 * Usage:
 *   brain                            Interactive installer (also: brain install)
 *   brain init                       Create an empty brain, without setting up an agent
 *   brain install|update|uninstall [flags]
 *   brain --claude --global          Installer flags alone also install (non-interactive)
 *   brain recall "<query>" [--project P] [--task T] [--top N] [--context] [--reindex]
 *   brain memorize [--sync]          Store memories from a JSON payload on stdin
 *   brain reinforce <id> [<id>...]   Spaced reinforcement + Hebbian co-retrieval
 *   brain cloud <login|logout|sync|auto|push|pull|status|brains|use>
 *   brain --help | brain --version
 */

const path = require('path');

const VERSION = require('../package.json').version;

// Subcommands whose modules read process.argv.slice(2) directly. We strip the
// leading subcommand token, then require the module (which executes on load).
const DELEGATED = {
  init: 'init.js',
  recall: 'recall.js',
  'read-memory': 'read-memory.js',
  reinforce: 'reinforce.js',
  supersede: 'supersede.js',
  memorize: 'memorize.js',
  cloud: 'cloud-sync.js',
  'session-start': 'session-start.js',
  pin: 'pin.js',
  unpin: 'unpin.js',
  forget: 'forget.js',
  skill: 'skill.js',
  import: 'import.js',
  restore: 'restore.js',
  verify: 'verify.js',
  audit: 'audit.js',
  port: 'port.js',
  keys: 'keys.js',
  episodes: 'episodes.js',
  review: 'review.js',
  sleep: 'sleep.js',
  remind: 'remind.js',
};

// install.js finds its positional subcommand from process.argv itself, so it is
// required without stripping anything. Bare `brain` also routes here, preserving
// `npx brain-memory` via npm's single-bin fallback.
const INSTALLER = new Set(['install', 'update', 'uninstall']);

// The documented non-interactive form has no subcommand at all —
// `brain --claude --global` — a holdover from the old `brain-memory` binary that
// install.js's own arg parser still accepts. An explicit list rather than "any
// --flag", so a typo like `--verison` still gets the unknown-command help.
const INSTALLER_FLAGS = new Set([
  '--claude', '--codex', '--openai', '--opencode', '--antigravity', '--gemini', '--qwen', '--droid', '--devin', '--pi', '--copilot', '--kilo', '--all',
  '--global', '--local', '--update', '--uninstall', '--yes', '--y',
]);

const HELP = `◉ brain — Brain Memory CLI

Usage: brain <command> [options]

Memory
  recall "<query>" [--project P] [--task T] [--top N] [--excerpts]
                              Deterministic recall (TF-IDF + decay + spreading)
  recall --context            Session-start recall from project context
  recall --reindex            Rebuild the search index
  read-memory --id <id> [from] [lines]
                              Read a visible memory from the catalogue
  memorize [--sync]           Store memories from a JSON payload on stdin
  reinforce <id> [<id>...]    Spaced reinforcement + Hebbian co-retrieval
  supersede <old> [<old>...] --by <new> [--valid-until ISO] [--dry-run]
                              Mark existing memories as ended by a newer one
  pin <id> [--scope global|project:<name>] [--priority N]
                              Pin a memory into the always-present tier
  unpin <id>                  Remove a memory from the always-present tier
  forget <id> [--force]       Archive a memory (recoverable; --force for salience >= 0.7)
  skill <list|served|show|use|add|remove|export>
                              Manage procedural skills (progressive disclosure)
  session-start [--project P] [--task T] [--top N] [--model ID]
                              Budget-bounded startup payload (agent-invoked)

Reminders
  remind "<title>" [--at <date> | --in <30m|4h|3d|2w>] [--note <text>|-] [--project P | --global] [--sensitive]
                              Shown when a session starts, from that date or from the next
                              session in the project, until it is handled
  remind list [--due] [--all] [--project P]
                              Open reminders; --all adds the finished ones
  remind show <id>            One reminder with its note and changes
  remind done <id> [<id>...]  Finish; also: cancel <id>, reopen <id>
  remind snooze <id> --at <date> | --in <duration>
                              Move it to another time

Trust
  verify <list|show|approve|reject|requeue>
                              Quarantine workflow for unverified writes
  audit [--window 24h|7d] [--apply]
                              Anomalous-write scan over audit.log
  audit --erase <id>          Strip an erased memory from audit.log (deep forget)
  review                      Maintenance proposals: duplicates, likely supersessions,
                              faded memories, signature problems (changes nothing)
  sleep <begin|end|undo|status>
                              The record around a sleep cycle: a backup before it, a log
                              entry and audit event after it, and \`undo\` to put the backup back
  keys <show|list|trust|untrust|status|sign-existing>
                              Signed provenance: this writer's key, trusted signers

Episodes (raw history, stays on this machine)
  episodes ingest [--source claude-code|codex] [--since ISO] [--project P]
                              Render agent transcripts into line-numbered episodes
  episodes search "<terms>" [--regex P] [--project P] [--limit N]
                              Grep episodes; every hit carries a line citation
  episodes read <id> [--from L] [--to L]
                              Read a range of one episode

Cold start
  import [--source S] [--project P] [--since 30d] [--limit N] [--all]
                              Digest past agent transcripts into import candidates
  import --sources            List detected agent history stores
  import --mark <id> [<id>...]
                              Record sessions as imported (incremental cursor)

Portability
  port export --format <claude-memory|markdown|agentcore|agent-memory> [--out PATH]
                              Export what recall could show, for another memory system
  port import --from <claude-memory|markdown|agentcore|agent-memory> <PATH> [--trust] [--dry-run]
                              Import through memorize (external → pending review)
  port discover               Agent memory stores on this machine (Claude Code
                              memory dirs) with the command to import each

Sync
  cloud <login|logout|sync|auto|push|pull|status|brains|use>
                              Brain Cloud or a self-hosted store; sync merges both ways,
                              \`cloud auto on\` keeps it in sync by itself
  restore --list [--from git|cloud]
                              List restore points (Git history or Cloud snapshots)
  restore --to <point> [--from git|cloud]
                              Roll the whole brain back to a restore point

Setup
  init                        Create an empty brain only, for OpenClaw, Hermes and other
                              hosts with their own plugin
  install                     Interactive installer (default when no command)
  install --claude --global [--yes]
                              Non-interactive: name the runtime(s) and scope
                              (--codex --opencode --copilot --kilo --antigravity --gemini --qwen --droid
                              --devin --pi --all;
                              \`install\` may be omitted)
  update                      Update an existing installation
  uninstall [--delete-data]   Remove the installation

Other
  --help, -h                  Show this help
  --version, -v               Show version
`;

/**
 * With automatic sync on, let it know once the command is done (src/auto-sync.js).
 * On exit, because several commands end with process.exit(). A failed command
 * changed nothing worth syncing.
 */
function syncAfter(command, args) {
  const auto = require('../src/auto-sync');
  const kind = auto.kindOf(command, args);
  if (!kind) return;
  const brainDir = require('../src/index-manager').getBrainDir();
  if (auto.mode(brainDir) !== 'on') return;
  process.on('exit', (code) => { if (code === 0) auto.trigger(brainDir, kind); });
}

function main() {
  const sub = process.argv[2];

  if (sub === '--version' || sub === '-v') {
    console.log(VERSION);
    return;
  }

  if (sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(HELP);
    return;
  }

  // Asking for help never runs the command: `brain uninstall --help` must not
  // uninstall. `cloud` has a help text of its own.
  if (process.argv.slice(3).some((a) => a === '--help' || a === '-h')) {
    if (sub === 'cloud') {
      process.argv.splice(2, process.argv.length, '--help');
      require(path.join(__dirname, DELEGATED.cloud));
    } else {
      console.log(HELP);
    }
    return;
  }

  // Bare `brain`, an installer subcommand, or installer flags alone → run the installer.
  if (sub === undefined || INSTALLER.has(sub) || INSTALLER_FLAGS.has(sub)) {
    require(path.join(__dirname, 'install.js'));
    return;
  }

  const file = DELEGATED[sub];
  if (file) {
    process.argv.splice(2, 1); // drop the subcommand token
    syncAfter(sub, process.argv.slice(2));
    const mod = require(path.join(__dirname, file));
    // Modules guarded with `require.main === module` (e.g. session-start) export
    // a main() that we must invoke; legacy modules already ran on require.
    if (mod && typeof mod.main === 'function') {
      mod.main(process.argv.slice(2));
    }
    return;
  }

  console.error(`Unknown command: ${sub}\n`);
  console.error(HELP);
  process.exit(1);
}

main();
