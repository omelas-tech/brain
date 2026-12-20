/**
 * Brain Memory extension for Pi (the terminal coding agent, 1.x).
 *
 * Pi has no hook file, so this extension runs the same four hook scripts the
 * other hosts run (../../../hooks in the brain-memory package), each as a
 * child process with the event as JSON on stdin:
 *
 *   - `before_agent_start` — on the first prompt of a session, the
 *     SessionStart hook (pinned memories, memories for the project, the
 *     ambient rules); on every prompt, the UserPromptSubmit hook (memories
 *     that match the prompt, none for an unrelated one). What they return is
 *     added to the run as one hidden message, which Pi stores in the session.
 *   - `agent_end`          — the Stop hook, when the reply carries a receipt:
 *     it checks the receipts against what brain showed this session and
 *     reinforces the memories that were used.
 *   - `session_shutdown`   — the SessionEnd hook: one boundary record in
 *     ~/.brain/contexts.json.
 *
 * Two ways in. `brain --pi` copies this folder to
 * ~/.pi/agent/extensions/brain-memory/ and writes brain-root.json beside it,
 * naming the installed brain-memory package. `pi install npm:brain-memory`
 * loads this file from inside the package (the `pi` entry of its
 * package.json). With both, the hook runner lets one copy of each event run.
 *
 * Design constraints:
 *   - Dependency-free, node: builtins only. No import from Pi itself, so the
 *     file loads the same under every Pi version and under plain Node.
 *   - Fail-soft everywhere: a missing package, a missing `node`, a timeout or
 *     bad output adds nothing and logs one line. Brain never breaks a session.
 *   - The second argument is the test seam (spawnImpl, env, hooksDir, warn,
 *     timeouts); Pi calls the function with one argument.
 */

import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NOTE_TYPE = "brain-memory";
const SESSION_BLOCK_TAG = "<brain-session-context>";
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const TIMEOUTS_MS = { "session-start": 20_000, "prompt-recall": 10_000, "citation-check": 10_000, "session-end": 5_000 };

function moduleDir() {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch {
    return typeof __dirname === "string" ? __dirname : process.cwd();
  }
}

/**
 * The hooks folder of the brain-memory package. A copy made by `brain --pi`
 * is told where the package is (brain-root.json); inside the package itself
 * (`pi install npm:brain-memory`, or this repository) it is three folders up.
 */
function resolveHooksDir(options, env) {
  const here = moduleDir();
  const candidates = [options.hooksDir, env.BRAIN_HOOKS_DIR];
  try {
    const config = JSON.parse(fs.readFileSync(path.join(here, "brain-root.json"), "utf8"));
    if (config && typeof config.root === "string") candidates.push(path.join(config.root, "hooks"));
  } catch {
    /* not an installed copy */
  }
  candidates.push(path.resolve(here, "..", "..", "..", "hooks"));
  for (const dir of candidates) {
    if (typeof dir === "string" && dir && fs.existsSync(path.join(dir, "session-start.mjs"))) return dir;
  }
  return null;
}

/** True when a `brain` command is somewhere on the PATH. */
function brainOnPath(env) {
  const names = process.platform === "win32" ? ["brain.cmd", "brain.exe", "brain.ps1", "brain"] : ["brain"];
  return String(env.PATH || env.Path || "").split(path.delimiter).some((dir) =>
    dir && names.some((name) => {
      try { return fs.statSync(path.join(dir, name)).isFile(); } catch { return false; }
    }));
}

/**
 * The skills call the `brain` command. `pi install npm:brain-memory` puts the
 * package in Pi's own folder, where no shell finds it, so the package's bin/
 * folder goes at the end of the PATH Pi gives the commands its agent runs.
 * A `brain` that is already installed is found first and stays the one in use.
 * (bin/brain is a shell script, so this does nothing for Windows shells.)
 */
function offerBrainCommand(hooksDir, env) {
  try {
    if (!hooksDir || brainOnPath(env)) return false;
    const bin = path.join(path.dirname(hooksDir), "bin");
    if (!fs.existsSync(path.join(bin, "brain"))) return false;
    const key = env.PATH === undefined && env.Path !== undefined ? "Path" : "PATH";
    env[key] = [env[key], bin].filter(Boolean).join(path.delimiter);
    return true;
  } catch {
    return false;
  }
}

function sessionOf(ctx) {
  const manager = ctx && ctx.sessionManager;
  if (!manager) return null;
  try {
    const id = typeof manager.getSessionId === "function" ? manager.getSessionId() : null;
    if (typeof id === "string" && id) return id;
    const file = typeof manager.getSessionFile === "function" ? manager.getSessionFile() : null;
    return typeof file === "string" && file ? path.basename(file).replace(/\.jsonl?$/i, "") : null;
  } catch {
    return null;
  }
}

function cwdOf(ctx) {
  return ctx && typeof ctx.cwd === "string" && ctx.cwd ? ctx.cwd : process.cwd();
}

/** True when this branch of the session already holds the session-start block (a resumed or forked session). */
function hasSessionBlock(ctx) {
  try {
    const manager = ctx && ctx.sessionManager;
    const entries = manager && typeof manager.getBranch === "function" ? manager.getBranch() : [];
    return Array.isArray(entries) && entries.some((entry) =>
      entry && entry.type === "custom_message" && entry.customType === NOTE_TYPE &&
      ((entry.details && entry.details.sessionStart === true) ||
        (typeof entry.content === "string" && entry.content.includes(SESSION_BLOCK_TAG))));
  } catch {
    return false;
  }
}

/** Text of one message's content (a string, or content blocks). */
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

/** The assistant's text since the last user message of a run. */
function replyOf(messages) {
  const parts = [];
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i];
    if (!message || message.role === "user") break;
    if (message.role === "assistant") parts.unshift(textOf(message.content));
  }
  return parts.filter(Boolean).join("\n");
}

export default function brainMemory(pi, options = {}) {
  if (!pi || typeof pi.on !== "function") return;
  const env = options.env || process.env;
  const spawnImpl = options.spawnImpl || nodeSpawn;
  const warn = options.warn || ((message) => console.error(message));
  const timeouts = { ...TIMEOUTS_MS, ...(options.timeouts || {}) };
  const hooksDir = resolveHooksDir(options, env);
  offerBrainCommand(hooksDir, env);
  /** Sessions whose session-start block this process has already dealt with. */
  const started = new Set();
  let warnedMissing = false;

  /** Run one hook script with the event on stdin. Resolves to its JSON output, or {}. Never rejects. */
  const runHook = (name, input) => new Promise((resolve) => {
    if (!hooksDir) {
      if (!warnedMissing) {
        warnedMissing = true;
        warn("brain-memory: the brain-memory package was not found. Install it with `npm install -g brain-memory`, then run `brain --pi`.");
      }
      resolve({});
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    try {
      const child = spawnImpl(options.node || env.BRAIN_NODE || "node", [path.join(hooksDir, `${name}.mjs`)], {
        env: { ...env, BRAIN_HOOK_HOST: "pi", BRAIN_AGENT: env.BRAIN_AGENT || "pi" },
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      const chunks = [];
      let size = 0;
      timer = setTimeout(() => {
        warn(`brain-memory: ${name} skipped (timed out after ${timeouts[name]}ms)`);
        try { child.kill(); } catch { /* already gone */ }
        finish({});
      }, timeouts[name] || 10_000);
      child.stdout.on("data", (chunk) => {
        size += chunk.length;
        if (size <= MAX_OUTPUT_BYTES) chunks.push(chunk);
      });
      child.on("error", (err) => {
        warn(`brain-memory: ${name} skipped (${String(err && err.message ? err.message : err).slice(0, 200)})`);
        finish({});
      });
      child.on("close", () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          finish(parsed && typeof parsed === "object" ? parsed : {});
        } catch {
          finish({});
        }
      });
      child.stdin.on("error", () => { /* the hook exited before reading */ });
      child.stdin.end(JSON.stringify(input));
    } catch (err) {
      warn(`brain-memory: ${name} skipped (${String(err && err.message ? err.message : err).slice(0, 200)})`);
      finish({});
    }
  });

  const contextOf = (output) => {
    const specific = output && output.hookSpecificOutput;
    const text = specific && typeof specific.additionalContext === "string" ? specific.additionalContext.trim() : "";
    return text || null;
  };

  /** One handler failing must not take the session, or the other handlers, with it. */
  const on = (name, handler) => {
    try {
      pi.on(name, async (event, ctx) => {
        try {
          return await handler(event || {}, ctx || {});
        } catch (err) {
          warn(`brain-memory: ${name} failed: ${String(err && err.message ? err.message : err).slice(0, 300)}`);
          return undefined;
        }
      });
    } catch (err) {
      warn(`brain-memory: ${name} not registered: ${String(err && err.message ? err.message : err).slice(0, 300)}`);
    }
  };

  /** First prompt of a session → the session-start block. Every prompt → the memories that match it. */
  on("before_agent_start", async (event, ctx) => {
    // A run started by another extension's message carries no prompt of the user's.
    if (event.messageType && event.messageType !== "user") return undefined;
    const session = sessionOf(ctx);
    const cwd = cwdOf(ctx);
    const notes = [];
    let sessionStart = false;

    const key = session || "ephemeral";
    if (!started.has(key)) {
      started.add(key);
      if (!hasSessionBlock(ctx)) {
        const block = contextOf(await runHook("session-start", {
          hook_event_name: "SessionStart", session_id: session, cwd, source: "startup",
        }));
        if (block) {
          notes.push(block);
          sessionStart = true;
        }
      }
    }

    if (typeof event.prompt === "string" && event.prompt.trim()) {
      const recalled = contextOf(await runHook("prompt-recall", {
        hook_event_name: "UserPromptSubmit", session_id: session, cwd, prompt: event.prompt,
      }));
      if (recalled) notes.push(recalled);
    }

    if (notes.length === 0) return undefined;
    return {
      message: { customType: NOTE_TYPE, content: notes.join("\n\n"), display: false, details: { sessionStart } },
    };
  });

  /** A reply that cites memories → check the receipts and reinforce the memories that were used. */
  on("agent_end", async (event, ctx) => {
    const reply = replyOf(event.messages);
    if (!reply.includes("◉ memory:")) return;
    await runHook("citation-check", {
      hook_event_name: "Stop", session_id: sessionOf(ctx), cwd: cwdOf(ctx), last_assistant_message: reply,
    });
  });

  /** The session ends (quit, /new, /resume, /fork) → one boundary record. A reload keeps the session. */
  on("session_shutdown", async (event, ctx) => {
    if (event.reason === "reload") return;
    const session = sessionOf(ctx);
    // Nothing was said in this session, so there is nothing to record.
    if (!started.has(session || "ephemeral")) return;
    await runHook("session-end", {
      hook_event_name: "SessionEnd", session_id: session, cwd: cwdOf(ctx), reason: event.reason || "quit",
    });
  });
}
