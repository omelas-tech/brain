// Engine bridge — runs the *real* brain-memory recall engine per user.
//
// Phase 1 reuses the deterministic engine verbatim instead of reimplementing
// scoring: we invoke the repo's `bin/recall.js` with BRAIN_DIR pointed at the
// user's brain working copy (the same BRAIN_DIR override the CLI honors). This
// guarantees the connector's recall is byte-for-byte identical to the CLI's.
//
// The scripts run unchanged inside pooled worker processes (engine-worker.cjs),
// which keeps that guarantee without starting Node for every call.

import { execFile, fork, type ChildProcess } from "node:child_process";
import { ENGINE_TIMEOUT_MS, withEngineSlot } from "./limits.js";
import { promisify } from "node:util";
import { readFileSync, existsSync, statSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", ".."); // brain/connector/src -> brain/
const BIN = path.join(REPO_ROOT, "bin");
const RECALL_BIN = path.join(BIN, "recall.js");
const REVIEW_BIN = path.join(BIN, "review.js");
/** The write commands a worker may also run (see write.ts). */
export const WRITE_SCRIPTS = ["memorize.js", "pin.js", "unpin.js", "forget.js", "verify.js", "remind.js"] as const;
const WORKER_SCRIPTS = [RECALL_BIN, REVIEW_BIN, ...WRITE_SCRIPTS.map((f) => path.join(BIN, f))];
const WORKER = path.join(HERE, "engine-worker.cjs");

const MAX_OUTPUT = 8 * 1024 * 1024;

// "pool" (default): engine scripts run in long-lived worker processes
// (engine-worker.cjs), so a tool call no longer pays for starting Node.
// "spawn": the original one-process-per-call path, kept as a switch-back.
export const ENGINE_MODE = process.env.CONNECTOR_ENGINE_MODE === "spawn" ? "spawn" : "pool";
/** A worker is replaced after this many jobs, bounding any slow leak. */
const WORKER_MAX_JOBS = 500;
/** An idle worker exits after this long, returning its memory. */
const WORKER_IDLE_MS = 5 * 60_000;

export class EngineError extends Error {
  /** `ran`: the command finished and reported failure itself (its exit code and
   * output are in `code`, `stdout`, `stderr`). Otherwise the job never completed:
   * a deadline, a dead worker, output over the limit. */
  constructor(message: string, readonly code: number | null, readonly stdout = "", readonly stderr = "", readonly ran = false) {
    super(message);
  }
}

interface Worker {
  child: ChildProcess;
  jobs: number;
  idleTimer?: NodeJS.Timeout;
}

const idle: Worker[] = [];
const running = new Set<ChildProcess>(); // every worker process, idle or busy
let nextJob = 1;

function startWorker(): Worker {
  const child = fork(WORKER, WORKER_SCRIPTS, {
    execArgv: [], // plain Node: the worker is CommonJS, no tsx loader needed
    env: { ...process.env },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    serialization: "json",
  });
  const w: Worker = { child, jobs: 0 };
  running.add(child);
  child.on("exit", () => { running.delete(child); dropIdle(w); });
  child.on("error", () => { if (child.pid === undefined) running.delete(child); dropIdle(w); child.kill("SIGKILL"); });
  return w;
}

// An idle worker must not keep the connector's event loop alive (clean shutdown,
// test runs); a busy one must, until its job answers.
function hold(w: Worker, on: boolean) {
  const ch = (w.child as any).channel;
  if (on) { w.child.ref(); ch?.ref?.(); } else { w.child.unref(); ch?.unref?.(); }
}

function dropIdle(w: Worker) {
  const i = idle.indexOf(w);
  if (i >= 0) idle.splice(i, 1);
  if (w.idleTimer) clearTimeout(w.idleTimer);
}

function checkout(): Worker {
  while (idle.length) {
    const w = idle.pop()!;
    if (w.idleTimer) clearTimeout(w.idleTimer);
    if (w.child.connected && w.child.exitCode === null) { hold(w, true); return w; }
  }
  return startWorker();
}

function checkin(w: Worker) {
  if (w.jobs >= WORKER_MAX_JOBS || !w.child.connected) {
    w.child.kill();
    return;
  }
  hold(w, false);
  idle.push(w);
  armIdleTimer(w);
}

// Idle workers exit to return their memory, except the last one: starting a
// worker costs more than a recall, so the first call after a quiet spell should
// not pay for it.
function armIdleTimer(w: Worker) {
  w.idleTimer = setTimeout(() => {
    if (idle.length <= 1 && idle[0] === w) { armIdleTimer(w); return; }
    dropIdle(w);
    w.child.kill();
  }, WORKER_IDLE_MS);
  w.idleTimer.unref();
}

/** Start one worker ahead of the first call (no-op in spawn mode or when one is idle). */
export function warmEngine(): void {
  if (ENGINE_MODE !== "pool" || idle.length > 0) return;
  checkin(startWorker());
}

/**
 * Stop every worker and wait until they have exited, `waitMs` at most. For
 * shutdown: a worker exits by itself once the connector is gone, but systemd looks
 * first, finds it still running and logs that it had to kill it.
 */
export async function stopEngine(waitMs = 1_000): Promise<void> {
  const exits = [...running].map((child) => new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill();
  }));
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(exits), new Promise((r) => { timer = setTimeout(r, waitMs); })]);
  clearTimeout(timer);
}

/** Run one engine script in a pooled worker. Same contract as execFile: resolves
 * with stdout (and stderr) on exit code 0, rejects otherwise; a job past the
 * deadline kills its worker. `input` is what the script would read from stdin.
 * The caller holds the engine slot. */
export function runInWorker(script: string, args: string[], brainDir: string, input?: string): Promise<{ stdout: string; stderr: string }> {
  const w = checkout();
  const id = nextJob++;
  w.jobs++;
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (err: Error | null, stdout = "", stderr = "") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      w.child.off("message", onMessage);
      w.child.off("exit", onExit);
      if (err) reject(err); else resolve({ stdout, stderr });
    };
    const onMessage = (m: any) => {
      if (!m || m.id !== id) return;
      const stdout = String(m.stdout ?? ""), stderr = String(m.stderr ?? "");
      checkin(w);
      if (stdout.length > MAX_OUTPUT) return finish(new EngineError("engine output too large", m.code));
      if (m.code !== 0) {
        return finish(new EngineError(`Command failed: ${path.basename(script)}\n${stderr}`, m.code, stdout, stderr, true));
      }
      finish(null, stdout, stderr);
    };
    const onExit = (code: number | null) => finish(new EngineError(`engine worker exited (${code})`, code));
    const timer = setTimeout(() => {
      w.child.kill("SIGKILL"); // a hung job takes its worker with it
      finish(new EngineError("engine timed out", null));
    }, ENGINE_TIMEOUT_MS);
    w.child.on("message", onMessage);
    w.child.once("exit", onExit);
    w.child.send({ id, script, args, brainDir, ...(input === undefined ? {} : { input }) }, (e) => { if (e) { w.child.kill("SIGKILL"); finish(e); } });
  });
}

/** Run an engine CLI under the per-brain and global slot limits, with a hard deadline. */
function runEngine(args: string[], brainDir: string): Promise<{ stdout: string; stderr: string }> {
  if (ENGINE_MODE === "pool") {
    const [script, ...rest] = args;
    return withEngineSlot(brainDir, () => runInWorker(script, rest, brainDir));
  }
  return withEngineSlot(brainDir, () => execFileAsync(process.execPath, args, {
    env: { ...process.env, BRAIN_DIR: brainDir },
    maxBuffer: MAX_OUTPUT,
    timeout: ENGINE_TIMEOUT_MS,
    killSignal: "SIGKILL",
  }));
}

/** For tests: how many workers are idle in the pool. */
export function enginePoolSize(): number {
  return idle.length;
}

export interface RecallHit {
  id: string;
  title?: string;
  path?: string;
  score?: number;
  [k: string]: unknown;
}

/** Hits, and when there are none, how many matching memories wait for review. */
/** Why a memory named by its id is not shown: the engine's word (bin/recall.js, whyNotShown). */
export type IdNotShown = "not-found" | "pending" | "not-shown";
export type RecallHits = RecallHit[] & { pendingMatching?: number; idNotShown?: IdNotShown };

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
export function attachContent(brainDir: string, hits: RecallHit[], read?: { offset: number }): RecallHit[] {
  let root: string;
  try { root = realpathSync(brainDir); } catch { return hits; }
  let budget = CONTENT_MAX_TOTAL;
  // Reading one memory on (`read`): a page of its text from `offset`, as long as
  // a whole reply may be, with where it started and where the next page starts.
  const from = read ? Math.max(0, Math.trunc(read.offset) || 0) : 0;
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
      if (read) {
        const page = body.slice(from, from + CONTENT_MAX_TOTAL);
        const more = from + page.length < body.length;
        budget = 0;
        return {
          ...hit, content: page, content_offset: from,
          ...(more ? { content_truncated: true, content_next_offset: from + page.length } : {}),
        };
      }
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
  opts: {
    project?: string; task?: string; top?: number; asOf?: string; asKnownOf?: string;
    also?: string[]; all?: boolean;
    order?: "newest" | "oldest"; from?: string; to?: string;
    /** Only the memory with this id, whatever the query, and only if recall may show it. */
    id?: string;
  } = {},
): Promise<RecallHits> {
  const args = [RECALL_BIN, "--top", String(opts.top ?? 10)];
  if (opts.id) args.push("--id", opts.id);
  // Other phrasings of the same question, merged by the engine (best score per
  // memory), and --all: every match above the relevance floor, not a top-N.
  for (const alt of opts.also ?? []) args.push("--also", alt);
  if (opts.all) args.push("--all");
  // By save date instead of score; the query may then be empty.
  if (opts.order) args.push(`--${opts.order}`);
  if (opts.from) args.push("--from", opts.from);
  if (opts.to) args.push("--to", opts.to);
  if (opts.project) args.push("--project", opts.project);
  if (opts.task) args.push("--task", opts.task);
  // Bitemporal travel: --as-of filters on valid time (the fact was true then),
  // --as-known-of on record time (the brain had it by then). The engine rejects
  // an unparseable bound rather than ignoring it, and that error surfaces here
  // as a thrown Error — a point-in-time question must never be answered with
  // present-day memories.
  if (opts.asOf) args.push("--as-of", opts.asOf);
  if (opts.asKnownOf) args.push("--as-known-of", opts.asKnownOf);
  // The query is the caller's text. After "--" the engine reads it as the query
  // whatever it starts with: without it, "--reindex" ran a reindex and any other
  // "--word" was dropped, leaving no query at all.
  args.push("--", query);

  const { stdout, stderr } = await runEngine(args, brainDir);
  const parsed = JSON.parse(stdout || "[]");
  if (parsed && parsed.error) throw new Error(parsed.error);
  const hits: RecallHits = Array.isArray(parsed) ? parsed : (parsed.results ?? []);
  if (hits.length === 0) {
    const n = Number(/"pending_matching":\s*(\d+)/.exec(stderr)?.[1]);
    if (n > 0) hits.pendingMatching = n;
    const why = /"id_not_shown":\s*"(not-found|pending|not-shown)"/.exec(stderr)?.[1];
    if (why) hits.idNotShown = why as IdNotShown;
  }
  return hits;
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

/**
 * Whether the brain holds a memory of type `reminder` at all, read from
 * index.json. Says nothing about which of them may be shown: that is the engine's
 * (src/reminders.js), asked only when this is true.
 */
export function hasReminder(brainDir: string): boolean {
  try {
    const idx = JSON.parse(readFileSync(path.join(brainDir, "index.json"), "utf-8"));
    return Object.values(idx?.memories ?? {}).some((m: any) => m?.type === "reminder");
  } catch { return false; }
}

/** Deterministic maintenance proposals for a user's brain (bin/review.js). Read-only. */
export async function review(brainDir: string): Promise<Record<string, unknown>> {
  const { stdout } = await runEngine([REVIEW_BIN], brainDir);
  return JSON.parse(stdout || "{}");
}
