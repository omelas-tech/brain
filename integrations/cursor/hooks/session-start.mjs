#!/usr/bin/env node
/**
 * sessionStart hook for Grok Build (formerly Cursor), Agents Window and editor.
 *
 * Grok Build runs this when a conversation is created, piping the event as
 * JSON on stdin (`session_id`, `workspace_roots`, `is_background_agent`,
 * `composer_mode`), and adds the `additional_context` string in the reply to
 * the conversation's initial context. Plugin hooks run from the plugin's
 * install directory, so hooks.json names this script by a relative path.
 *
 * The hook reads the brain on this machine: it runs the budget-bounded
 * `brain session-start` and injects pinned memories, the skills list and the
 * memories relevant to the project. It does not call the hosted connector, so
 * it does nothing for someone whose memories live only in Brain Cloud.
 *
 * Fail-soft contract: every failure path (no ~/.brain, missing brain binary,
 * timeout, bad JSON) prints `{}` and exits 0. The session never waits on or
 * fails because of brain-memory.
 *
 * `lib/` is a copy of the Copilot plugin's `hooks/lib/`; a test keeps the two
 * identical.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { DEFAULT_TIMEOUT_MS, runSessionStart, shouldWarnUnavailable } from "./lib/brain-exec.mjs";
import { resolveBrainDir } from "./lib/contexts.mjs";
import { formatSessionStartBlock } from "./lib/session-format.mjs";

/** Label recorded on memories written from this host, unless BRAIN_AGENT is set. */
export const AGENT_LABEL = "grok-build";

/** The env handed to the brain CLI: the caller's, plus this host's label. */
export function brainEnv(env = process.env) {
  return env.BRAIN_AGENT ? env : { ...env, BRAIN_AGENT: AGENT_LABEL };
}

/**
 * Project label: the basename of the first workspace root, then of
 * CURSOR_PROJECT_DIR, then of the process cwd.
 *
 * @param {unknown} input
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [fallbackCwd]
 * @returns {string}
 */
export function projectFromInput(input, env = process.env, fallbackCwd = process.cwd()) {
  const record = typeof input === "object" && input !== null ? /** @type {any} */ (input) : {};
  const roots = Array.isArray(record.workspace_roots) ? record.workspace_roots : [];
  const root = roots.find((value) => typeof value === "string" && value.trim());
  const dir = root || (env.CURSOR_PROJECT_DIR && env.CURSOR_PROJECT_DIR.trim()) || fallbackCwd;
  return path.basename(String(dir).replace(/[\\/]+$/, "")) || "unknown";
}

/**
 * Core hook logic, injectable for tests. Never throws.
 *
 * @param {unknown} input
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   homedir?: string,
 *   fsImpl?: typeof fs,
 *   execFileImpl?: any,
 *   timeoutMs?: number,
 *   warn?: (message: string) => void,
 * }} [options]
 * @returns {Promise<{additional_context?: string}>}
 */
export async function handleSessionStart(input, options = {}) {
  const env = options.env || process.env;
  const homedir = options.homedir || os.homedir();
  const fsImpl = options.fsImpl || fs;
  const warn = options.warn || ((message) => console.error(message));

  try {
    const brainDir = resolveBrainDir(env, homedir);
    if (!fsImpl.existsSync(path.join(brainDir, "index.json"))) return {};

    const project = projectFromInput(input, env);
    const bin = env.BRAIN_BIN || "brain";
    const result = await runSessionStart({
      project,
      bin,
      env: brainEnv(env),
      execFileImpl: options.execFileImpl,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });

    if (!result.ok) {
      if (result.code === "unavailable") {
        if (shouldWarnUnavailable(bin)) warn(`brain-memory: ${result.error}`);
      } else {
        warn(`brain-memory: session-start skipped (${result.code}): ${result.error}`);
      }
      return {};
    }

    const block = formatSessionStartBlock(result.value, { project });
    return block ? { additional_context: block } : {};
  } catch (err) {
    warn(`brain-memory: session-start hook error: ${String(err).slice(0, 300)}`);
    return {};
  }
}

/** Read all of stdin; "" when nothing is piped. */
export function readStdin(stream = process.stdin) {
  if (stream.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    let data = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      data += chunk;
    });
    stream.on("end", () => resolve(data));
    stream.on("error", () => resolve(data));
  });
}

/** @param {string} raw */
export function parseHookInput(raw) {
  try {
    return raw && raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** True when this file was started itself, also through a linked folder. */
export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  const [started, self] = [path.resolve(process.argv[1]), fileURLToPath(metaUrl)];
  try {
    return started === self || fs.realpathSync(started) === fs.realpathSync(self);
  } catch {
    return false;
  }
}

async function main() {
  const input = parseHookInput(await readStdin());
  process.stdout.write(JSON.stringify(await handleSessionStart(input)));
}

if (isMain(import.meta.url)) {
  main().catch(() => {
    process.stdout.write("{}");
    process.exitCode = 0;
  });
}
