// Engine bridge — runs the *real* brain-memory recall engine per user.
//
// Phase 1 reuses the deterministic engine verbatim instead of reimplementing
// scoring: we invoke the repo's `bin/recall.js` with BRAIN_DIR pointed at the
// user's brain working copy (the same BRAIN_DIR override the CLI honors). This
// guarantees the connector's recall is byte-for-byte identical to the CLI's.
//
// (A later optimization can import scorer.js in-process; the subprocess keeps
// Phase 1 honest and trivially correct.)

import { execFile } from "node:child_process";
import { ENGINE_TIMEOUT_MS, withEngineSlot } from "./limits.js";
import { promisify } from "node:util";
import { readFileSync, existsSync, statSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

/** Run an engine CLI under the per-brain and global slot limits, with a hard deadline. */
function runEngine(args: string[], brainDir: string): Promise<{ stdout: string }> {
  return withEngineSlot(brainDir, () => execFileAsync(process.execPath, args, {
    env: { ...process.env, BRAIN_DIR: brainDir },
    maxBuffer: 8 * 1024 * 1024,
    timeout: ENGINE_TIMEOUT_MS,
    killSignal: "SIGKILL",
  }));
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", ".."); // brain/connector/src -> brain/
const RECALL_BIN = path.join(REPO_ROOT, "bin", "recall.js");

export interface RecallHit {
  id: string;
  title?: string;
  path?: string;
  score?: number;
  [k: string]: unknown;
}

/** Per-memory and per-reply caps on the memory text recall returns (characters). */
const CONTENT_MAX_PER_HIT = 1600;
const CONTENT_MAX_TOTAL = 12000;

/**
 * Attach each hit's stored text as `content`.
 *
 * The engine's recall returns metadata only, because a CLI agent opens the file
 * next. A chat host cannot open files, so without this it sees titles and never
 * the reasons behind them. The text is read only from the file the index names,
 * only when that file sits inside the brain and its frontmatter carries the
 * hit's own id (an index entry pointing at another memory's file gets nothing,
 * rather than someone else's text). Long bodies are cut at a cap and marked
 * `content_truncated`; hits past the reply budget keep their title alone.
 */
export function attachContent(brainDir: string, hits: RecallHit[]): RecallHit[] {
  let root: string;
  try { root = realpathSync(brainDir); } catch { return hits; }
  let budget = CONTENT_MAX_TOTAL;
  return hits.map((hit) => {
    if (budget <= 0 || typeof hit.path !== "string" || !hit.path) return hit;
    try {
      const file = realpathSync(path.resolve(root, hit.path));
      if (file !== root && !file.startsWith(root + path.sep)) return hit;
      if (!statSync(file).isFile()) return hit;
      const raw = readFileSync(file, "utf-8");
      const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
      if (!fm) return hit;
      const id = /^id:\s*["']?([^"'\s]+)["']?\s*$/m.exec(fm[1])?.[1];
      if (id !== hit.id) return hit;
      const body = raw.slice(fm[0].length).trim();
      if (!body) return hit;
      const cap = Math.min(CONTENT_MAX_PER_HIT, budget);
      const cut = body.length > cap;
      const content = cut ? body.slice(0, cap).trimEnd() + " …" : body;
      budget -= content.length;
      return { ...hit, content, ...(cut ? { content_truncated: true } : {}) };
    } catch {
      return hit;
    }
  });
}

/** Run deterministic recall over a user's brain directory. */
export async function recall(
  brainDir: string,
  query: string,
  opts: { project?: string; task?: string; top?: number; asOf?: string; asKnownOf?: string } = {},
): Promise<RecallHit[]> {
  const args = [RECALL_BIN, query, "--top", String(opts.top ?? 10)];
  if (opts.project) args.push("--project", opts.project);
  if (opts.task) args.push("--task", opts.task);
  // Bitemporal travel: --as-of filters on valid time (the fact was true then),
  // --as-known-of on record time (the brain had it by then). The engine rejects
  // an unparseable bound rather than ignoring it, and that error surfaces here
  // as a thrown Error — a point-in-time question must never be answered with
  // present-day memories.
  if (opts.asOf) args.push("--as-of", opts.asOf);
  if (opts.asKnownOf) args.push("--as-known-of", opts.asKnownOf);

  const { stdout } = await runEngine(args, brainDir);
  const parsed = JSON.parse(stdout || "[]");
  if (parsed && parsed.error) throw new Error(parsed.error);
  return Array.isArray(parsed) ? parsed : (parsed.results ?? []);
}

/** Lightweight brain health summary read straight from index.json. */
export function status(brainDir: string): {
  initialized: boolean;
  memory_count: number;
  last_updated?: string;
  version?: number;
} {
  const indexPath = path.join(brainDir, "index.json");
  if (!existsSync(indexPath)) return { initialized: false, memory_count: 0 };
  const idx = JSON.parse(readFileSync(indexPath, "utf-8"));
  return {
    initialized: true,
    memory_count: idx.memory_count ?? Object.keys(idx.memories ?? {}).length,
    last_updated: idx.last_updated,
    version: idx.version,
  };
}

const REVIEW_BIN = path.join(REPO_ROOT, "bin", "review.js");

/** Deterministic maintenance proposals for a user's brain (bin/review.js). Read-only. */
export async function review(brainDir: string): Promise<Record<string, unknown>> {
  const { stdout } = await runEngine([REVIEW_BIN], brainDir);
  return JSON.parse(stdout || "{}");
}
