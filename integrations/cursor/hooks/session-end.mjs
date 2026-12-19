#!/usr/bin/env node
/**
 * sessionEnd hook for Grok Build (formerly Cursor).
 *
 * Grok Build runs this when a conversation ends (`session_id`, `reason`,
 * `duration_ms`) and ignores the reply. The hook appends a session entry to
 * `~/.brain/contexts.json` (newest 100 kept), which later sessions use to
 * rank memories by context. It never creates `~/.brain`, always prints `{}`
 * and exits 0.
 */

import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { appendContextEntryToFile, buildContextEntry, resolveBrainDir } from "./lib/contexts.mjs";
import { parseHookInput, projectFromInput, readStdin } from "./session-start.mjs";

/**
 * @param {unknown} input
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   homedir?: string,
 *   fsImpl?: any,
 *   now?: Date,
 *   warn?: (message: string) => void,
 * }} [options]
 * @returns {{}}
 */
export function handleSessionEnd(input, options = {}) {
  const env = options.env || process.env;
  const homedir = options.homedir || os.homedir();
  const warn = options.warn || ((message) => console.error(message));

  try {
    const record = typeof input === "object" && input !== null ? /** @type {any} */ (input) : {};
    const now = options.now instanceof Date ? options.now : new Date();
    const duration = Number(record.duration_ms);
    const started = Number.isFinite(duration) && duration > 0
      ? new Date(now.getTime() - duration).toISOString()
      : undefined;
    const sessionKey = [record.session_id, record.conversation_id].find((value) => typeof value === "string" && value);

    const entry = buildContextEntry({ sessionKey, started, project: projectFromInput(input, env), now });
    const result = appendContextEntryToFile(entry, {
      brainDir: resolveBrainDir(env, homedir),
      fsImpl: options.fsImpl,
    });
    if (!result.ok && !result.skipped) {
      warn(`brain-memory: session-end context save failed: ${result.error}`);
    }
  } catch (err) {
    warn(`brain-memory: session-end hook error: ${String(err).slice(0, 300)}`);
  }
  return {};
}

async function main() {
  process.stdout.write(JSON.stringify(handleSessionEnd(parseHookInput(await readStdin()))));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    process.stdout.write("{}");
    process.exitCode = 0;
  });
}
