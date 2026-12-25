/**
 * Shared helpers for the plugin hook scripts in this directory.
 *
 * These hooks run under Claude Code and OpenAI Codex plugin hosts, under
 * Gemini CLI, Qwen Code, Factory Droid and Devin CLI from the file the
 * installer writes, and under Pi from its extension. All of them pipe the event as JSON on stdin
 * and accept `hookSpecificOutput.additionalContext` on stdout; Claude Code and
 * Codex also export `CLAUDE_PLUGIN_ROOT` (Codex sets it for plugin
 * compatibility alongside its own `PLUGIN_ROOT`). The scripts therefore need no
 * host-specific branches beyond the command vocabulary shown to the model and
 * the event name echoed back (see `eventNameOf`).
 *
 * The plugin root is this repository, so the brain engine is loaded in-process
 * from ../src and ../bin — no `brain` binary on PATH is required for hooks.
 *
 * Fail-soft contract: a hook must never break the host session. Every failure
 * path writes one line to stderr, prints `{}` and exits 0.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import process from "node:process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const require = createRequire(import.meta.url);

/** Load a CommonJS module from the plugin root (e.g. "bin/session-start.js"). */
export function loadModule(relativePath) {
  return require(path.join(PLUGIN_ROOT, relativePath));
}

/** Resolve the brain directory the same way the CLI does (honors BRAIN_DIR). */
export function brainDir() {
  return loadModule("src/index-manager.js").getBrainDir();
}

/** True when a brain exists — hooks do nothing at all before first init. */
export function hasBrain() {
  return fs.existsSync(path.join(brainDir(), "index.json"));
}

/**
 * Which host is running the hook. Codex exports PLUGIN_ROOT for plugin hooks;
 * Claude Code exports CLAUDECODE for every child process; Gemini CLI exports
 * GEMINI_SESSION_ID to its hooks. Used only to pick
 * the command vocabulary shown to the model — the hook logic is identical.
 */
export function detectHost(env = process.env) {
  // Pi has no hook file: its extension (integrations/pi) runs these scripts and names itself.
  if (env.BRAIN_HOOK_HOST === "pi") return "pi";
  // These three set a project-directory variable of their own for hooks only.
  // Qwen Code and Factory Droid also set Gemini's or Claude's, so they come first.
  if (env.QWEN_PROJECT_DIR) return "qwen-code";
  if (env.FACTORY_PROJECT_DIR || env.DROID_PROJECT_DIR) return "factory-droid";
  if (env.DEVIN_PROJECT_DIR) return "devin-cli";
  if (env.CODEX_HOME || env.CODEX_SANDBOX) return "codex";
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "claude-code";
  // Gemini CLI gives its hooks GEMINI_SESSION_ID and GEMINI_PROJECT_DIR.
  if (env.GEMINI_SESSION_ID || env.GEMINI_PROJECT_DIR || env.GEMINI_CLI) return "gemini-cli";
  if (env.PLUGIN_ROOT) return "codex";
  if (env.CLAUDE_PLUGIN_ROOT) return "claude-code";
  return "unknown";
}

/** Project label from the event's cwd (basename), falling back to process cwd. */
/** The host's session id from a hook payload, or null. */
export function sessionOf(input) {
  const id = input && typeof input === "object" ? input.session_id : null;
  return typeof id === "string" && id ? id : null;
}

/** The folder a session runs in: the event's cwd, falling back to process cwd. */
function folderFromInput(input, fallbackCwd, env) {
  const record = input && typeof input === "object" ? input : {};
  // Devin CLI documents no `cwd` in its hook input; it names the project in DEVIN_PROJECT_DIR.
  const named = typeof env.DEVIN_PROJECT_DIR === "string" && env.DEVIN_PROJECT_DIR.trim() ? env.DEVIN_PROJECT_DIR : null;
  return String(typeof record.cwd === "string" && record.cwd.trim() ? record.cwd : (named || fallbackCwd));
}

export function projectFromInput(input, fallbackCwd = process.cwd(), env = process.env) {
  return path.basename(folderFromInput(input, fallbackCwd, env).replace(/[\\/]+$/, "")) || "unknown";
}

/**
 * The name of the repository the session's folder lies in, or null. For
 * reminders only: one set in a subfolder or a linked worktree is also shown at
 * the root of its repository. The project of a session stays the folder name.
 */
export function repositoryFromInput(input, fallbackCwd = process.cwd(), env = process.env) {
  try {
    return loadModule("src/reminders.js").repositoryName(folderFromInput(input, fallbackCwd, env));
  } catch {
    return null;
  }
}

/** Read all of stdin; "" when nothing is piped. */
export function readStdin(stream = process.stdin) {
  if (stream.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    let data = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => { data += chunk; });
    stream.on("end", () => resolve(data));
    stream.on("error", () => resolve(data));
  });
}

export function parseHookInput(raw) {
  try {
    return raw && raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** Tell automatic sync about a session boundary. Does nothing unless the user turned it on. */
export function autoSync(kind) {
  try {
    loadModule("src/auto-sync.js").trigger(brainDir(), kind);
  } catch {
    /* syncing never gets in the way of a session */
  }
}

/** ~4 chars per token; used only to enforce injection ceilings. */
export function estimateTokens(text) {
  return Math.ceil(String(text).length / 4);
}

// Control, zero-width, bidirectional-override and line/paragraph separator characters.
const UNSAFE_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g;

function cleanLine(value, max) {
  const clean = String(value ?? "").replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : clean;
}

/**
 * One stored value as a single-line JSON string that cannot close a wrapper
 * tag. Saved memories are data, not instructions, so their text is always
 * shown to the model this way.
 */
export function quoteNote(value, max = 240) {
  return JSON.stringify(cleanLine(value, max)).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

/** A receipt must stay copyable as minted, so only line breaks and a brain wrapper tag are defused. */
export function receiptText(value) {
  return cleanLine(value, 240).replace(/<(?=\s*\/?\s*brain[-_a-z]*)/gi, "‹");
}

/** A line the user is shown as it is, inside backticks: it cannot end them, nor close a brain wrapper tag. */
export function shownLine(value) {
  return cleanLine(value, 320).replace(/`/g, "'").replace(/<(?=\s*\/?\s*brain[-_a-z]*)/gi, "‹");
}

/** A memory id: letters, digits, dash and underscore only. */
export function idText(value) {
  return String(value ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
}

/** JSON for a block shown to the model: no raw angle brackets, so stored text cannot close the wrapper. */
export function safeJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
}

/**
 * The event name to put in the output: the host's own name for the event.
 * Gemini CLI calls its prompt hook `BeforeAgent` and drops context whose
 * `hookEventName` is another event's.
 */
export function eventNameOf(input, fallback) {
  const name = input && typeof input === "object" ? input.hook_event_name : null;
  return typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : fallback;
}

/** The structured hook output every host understands. */
export function contextOutput(hookEventName, additionalContext) {
  return {
    hookSpecificOutput: { hookEventName, additionalContext },
    suppressOutput: true,
  };
}

/**
 * How long a second run of the same event counts as a repeat. Hosts start
 * duplicate hooks together, so a few seconds is enough.
 */
export const REPEAT_WINDOW_MS = 4000;

/**
 * True when this same event already ran for this session a moment ago.
 *
 * Some hosts collect hooks from several places and run them all: Devin CLI
 * reads Claude Code's settings beside its own, and Factory Droid and Qwen Code
 * run a converted Claude plugin's hooks beside the installer's. Two copies of
 * one hook would inject the session block twice and record the session twice.
 * The first copy to create the marker file runs; the others do nothing.
 * Without a session id there is nothing to tell two runs apart, so all run.
 */
export function isRepeat(hookEventName, input, { dir, now = Date.now(), windowMs = REPEAT_WINDOW_MS } = {}) {
  const record = input && typeof input === "object" ? input : {};
  const session = sessionOf(record);
  if (!session) return false;
  const turn = [record.prompt_id, record.source, record.reason, record.prompt, record.last_assistant_message, record.prompt_response]
    .map((value) => (typeof value === "string" ? value : "")).join("\u0000");
  const key = createHash("sha256").update([hookEventName, session, turn].join("\u0000")).digest("hex").slice(0, 32);
  const folder = dir || path.join(os.tmpdir(), "brain-memory-hooks");
  const marker = path.join(folder, key);
  try {
    fs.mkdirSync(folder, { recursive: true });
    for (const name of fs.readdirSync(folder)) {
      const file = path.join(folder, name);
      try {
        if (now - fs.statSync(file).mtimeMs > windowMs) fs.unlinkSync(file);
      } catch { /* another run removed it */ }
    }
    fs.writeFileSync(marker, "", { flag: "wx" });
    return false;
  } catch (err) {
    return Boolean(err) && err.code === "EEXIST";
  }
}

/**
 * Run a hook handler with the fail-soft contract: parse stdin, call the
 * handler, print its output (or `{}`), never throw, always exit 0.
 */
export async function runHook(hookEventName, handler) {
  let output = {};
  try {
    const input = parseHookInput(await readStdin());
    output = isRepeat(hookEventName, input) ? {} : (await handler(input)) || {};
  } catch (err) {
    process.stderr.write(
      `brain-memory ${hookEventName} hook: ${String(err && err.message ? err.message : err).slice(0, 300)}\n`
    );
    output = {};
  }
  process.stdout.write(JSON.stringify(output));
  process.exitCode = 0;
}

/**
 * True when this file is the process entry point (so tests can import it). Node
 * resolves links in the file's own address but not in the path it was started
 * with, so a plugin folder reached through a link needs both resolved.
 */
export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  const [started, self] = [path.resolve(process.argv[1]), fileURLToPath(metaUrl)];
  try {
    return started === self || fs.realpathSync(started) === fs.realpathSync(self);
  } catch {
    return false;
  }
}
