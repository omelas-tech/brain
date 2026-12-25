// Write helpers — mutate a user's brain via the repo's deterministic CLIs, with
// BRAIN_DIR pointed at the user's working copy. Same engine the CLI uses, so a
// memory written from the connector is byte-identical to one written locally.
// (The caller syncs the working copy back to brain-cloud — see store.syncBack.)
//
// The commands run in the engine's pooled worker processes (engine.ts), as recall
// does: starting Node for every write cost several times the write itself.
// CONNECTOR_ENGINE_MODE=spawn switches both back to one process per call.

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ENGINE_MODE, EngineError, runInWorker, WRITE_SCRIPTS } from "./engine.js";
import { ENGINE_TIMEOUT_MS, withEngineSlot } from "./limits.js";

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bin");

type WriteScript = (typeof WRITE_SCRIPTS)[number];

/** A failed command's JSON output that is still an answer (see verifyApprove), not a fault. */
type Accept = (parsed: any) => boolean;

function run(file: WriteScript, args: string[], brainDir: string, input?: string, accept?: Accept): Promise<any> {
  return withEngineSlot(brainDir, () =>
    ENGINE_MODE === "pool" ? pooledEngine(file, args, brainDir, input, accept) : spawnEngine(file, args, brainDir, input, accept));
}

const MAX_OUTPUT = 8 * 1024 * 1024;

/** What a command's exit code and output mean; one rule for both ways of running it. */
function settle(file: string, code: number | null, out: string, err: string, accept?: Accept): any {
  const text = out || err;
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* non-JSON */ }
  if (code !== 0 && parsed && !parsed.error && accept?.(parsed)) return parsed;
  if (code !== 0 || parsed?.error) {
    throw new Error(parsed?.error || `${file} exited ${code}: ${text.slice(0, 200)}`);
  }
  return parsed ?? { ok: true, output: text };
}

async function pooledEngine(file: string, args: string[], brainDir: string, input?: string, accept?: Accept): Promise<any> {
  let done: { stdout: string; stderr: string };
  try {
    done = await runInWorker(path.join(BIN, file), args, brainDir, input);
  } catch (e) {
    // The command ran and failed: read its output as the spawned path does. A
    // deadline, a worker that died or oversized output passes through as it is.
    if (e instanceof EngineError && e.ran) return settle(file, e.code, e.stdout, e.stderr, accept);
    throw e;
  }
  return settle(file, 0, done.stdout, done.stderr, accept);
}

function spawnEngine(file: string, args: string[], brainDir: string, input?: string, accept?: Accept): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(BIN, file), ...args], {
      env: { ...process.env, BRAIN_DIR: brainDir },
    });
    let out = "", err = "", killed = "";
    const kill = (why: string) => { if (!killed) { killed = why; child.kill("SIGKILL"); } };
    const timer = setTimeout(() => kill(`${file} timed out after ${ENGINE_TIMEOUT_MS} ms`), ENGINE_TIMEOUT_MS);
    child.stdout.on("data", (d) => { out += d; if (out.length > MAX_OUTPUT) kill(`${file} output too large`); });
    child.stderr.on("data", (d) => { if (err.length < 64 * 1024) err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killed) return reject(new Error(killed));
      try { resolve(settle(file, code, out, err, accept)); } catch (e) { reject(e); }
    });
    if (input !== undefined) { child.stdin.write(input); }
    child.stdin.end();
  });
}

function slug(s: string): string {
  return (s || "memory").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "memory";
}

// Origin names accepted by the engine's provenance policy (src/provenance.js).
// Anything else is dropped so the CLI applies its own default (agent-inferred)
// instead of erroring the whole write.
const ORIGINS = new Set(["user", "agent-inferred", "tool-output", "external"]);

export interface MemorizeInput {
  content: string;
  title?: string;
  type?: string;       // decision | insight | goal | experience | learning | relationship | preference | observation
  tags?: string[];
  // Anticipatory search phrases: indexed for recall, never used to link memories.
  cues?: string[];
  sensitivity?: "standard" | "sensitive" | "blocked";
  category?: string;   // top-level area; defaults to "captured" (reorganized later by sleep)
  project?: string;
  origin?: string;     // user | agent-inferred | tool-output | external (see ORIGINS)
  // Bitemporal valid time — when the fact WAS TRUE, as distinct from when it
  // was recorded. Half-open [from, until). The engine rejects an inverted or
  // unparseable window at write time, which surfaces here as a thrown Error.
  valid_from?: string;
  valid_until?: string;
  // Ids this memory replaces. The engine stamps the reciprocal `superseded_by`
  // and closes each predecessor's validity window — unless this write lands
  // quarantined, in which case the stamp is held for `brain_verify approve`.
  supersedes?: string[];
  // The user's own words granting a permission the content claims ("yes, you
  // can force-push here"). Without it, an authorization claim lands pending.
  authorized_by?: { quote: string; session_id?: string };
  // The app the call came from (src/activity.ts), recorded as the memory's agent.
  agent?: string;
}

/** Create a memory from explicitly-provided content (never the raw conversation). */
export async function memorize(brainDir: string, m: MemorizeInput): Promise<any> {
  const title = (m.title || m.content.split("\n")[0]).trim().slice(0, 80) || "Captured note";
  const type = m.type || "learning";
  const category = (m.category || "captured").replace(/^\/+|\/+$/g, "");
  const payload = {
    title,
    type,
    cognitive_type: "episodic",
    path: `${category}/${slug(title)}.md`,
    tags: m.tags ?? [],
    ...(m.cues?.length ? { cues: m.cues } : {}),
    salience: 0.5,
    confidence: 0.8,
    source: "Brain Memory connector",
    ...(m.origin && ORIGINS.has(m.origin) ? { origin: m.origin } : {}),
    ...(m.sensitivity ? { sensitivity: m.sensitivity } : {}),
    ...(m.valid_from ? { valid_from: m.valid_from } : {}),
    ...(m.valid_until ? { valid_until: m.valid_until } : {}),
    ...(m.supersedes?.length ? { supersedes: m.supersedes } : {}),
    ...(m.authorized_by ? { authorized_by: m.authorized_by } : {}),
    encoding_context: { project: m.project || "", topics: m.tags ?? [], task_type: "capturing" },
    content: m.content,
  };
  // "other" says nothing about the app, so the engine's own default stands.
  const agent = m.agent && m.agent !== "other" ? { agent: m.agent } : {};
  const res = await run("memorize.js", [], brainDir, JSON.stringify({ ...agent, memories: [payload] }));
  return res?.stored?.[0] ?? res;
}

export async function pin(brainDir: string, id: string, opts: { scope?: string; priority?: number } = {}): Promise<any> {
  const args = [id];
  if (opts.scope) args.push("--scope", opts.scope);
  if (opts.priority != null) args.push("--priority", String(opts.priority));
  return run("pin.js", args, brainDir);
}

export async function unpin(brainDir: string, id: string): Promise<any> {
  return run("unpin.js", [id], brainDir);
}

/** Archive a memory (recoverable): removes it from recall but keeps it in _archived/. */
export async function forget(brainDir: string, id: string): Promise<any> {
  return run("forget.js", [id], brainDir);
}

/** List memories pending verification (ASI06 quarantine). Read-only. */
export async function verifyList(brainDir: string): Promise<any> {
  return run("verify.js", ["list"], brainDir);
}

/** One id a verify command turned down, with the engine's reason for it. */
export interface VerifyError { id: string; error: string; protected?: boolean }

// The engine exits 1 when it could apply the action to none of the ids, with the
// reason for each id in `errors`. That is an answer about those ids, not a fault,
// so it comes back as a result: the tool says which id was turned down and why.
const perIdErrors: Accept = (parsed) => Array.isArray(parsed.errors);

/** Approve pending memories: clears the flag, marks vetted. Origin/trust stay. `approved` holds the ids it applied to, `errors` the rest. */
export async function verifyApprove(brainDir: string, ids: string[]): Promise<{ approved?: string[]; errors?: VerifyError[]; [k: string]: unknown }> {
  return run("verify.js", ["approve", ...ids], brainDir, undefined, perIdErrors);
}

/** Reject pending memories: archives them (recoverable). `rejected` holds the ids it applied to, `errors` the rest. */
export async function verifyReject(brainDir: string, ids: string[]): Promise<{ rejected?: string[]; errors?: VerifyError[]; [k: string]: unknown }> {
  return run("verify.js", ["reject", ...ids], brainDir, undefined, perIdErrors);
}

// ---- Reminders ---------------------------------------------------------------
//
// A reminder is a memory of type `reminder`, and the engine has one way to make
// one: the input `brain remind "<title>"` gives it (bin/remind.js). src/reminders.js
// checks it (title, note, date, origin) and the engine reads its text before it is
// kept. The connector sends that same input and nothing more: no path, no
// strength, nothing a reminder decides for itself. Changes run `brain remind
// done|snooze|cancel|reopen` itself.

export interface ReminderInput {
  title: string;
  note?: string;
  /** A full instant, as `toISOString` writes it. Its zone was settled by the caller (reminders.ts). */
  due?: string;
  project?: string;
  sensitive?: boolean;
  agent?: string;
}

/**
 * Set a reminder: the input of `brain remind "<title>" [--at …] [--note …] [--project … | --global]`.
 * Origin `user`, as that command gives it: the engine makes a reminder under no
 * other, and shows none that has another.
 */
export async function setReminder(brainDir: string, r: ReminderInput): Promise<any> {
  const payload = {
    type: "reminder",
    title: r.title,
    content: r.note ?? "",
    origin: "user",
    ...(r.due ? { due: r.due } : {}),
    ...(r.sensitive ? { sensitivity: "sensitive" } : {}),
    encoding_context: { project: r.project ?? "" },
  };
  const agent = r.agent && r.agent !== "other" ? { agent: r.agent } : {};
  const res = await run("memorize.js", [], brainDir, JSON.stringify({ ...agent, memories: [payload] }));
  return res?.stored?.[0] ?? res;
}

export type ReminderChange = "done" | "snooze" | "cancel" | "reopen";

/** A reminder as `brain remind` prints it. */
export interface ReminderView {
  id: string; title: string; due: string | null; project: string | null; repository?: string;
  status: "open" | "done" | "cancelled" | "replaced"; is_due?: boolean; closed?: string; changed?: boolean;
}
// `due_local` is written in the connector's own time zone, which is not the user's: not passed on.
function viewOf(v: any): ReminderView {
  const { due_local: _serverZone, setting_warning: _terminalOnly, ...rest } = v ?? {};
  return rest as ReminderView;
}

/** `brain remind done|snooze|cancel|reopen <id>`. `until`: a full instant, for snooze. */
export async function changeReminder(brainDir: string, action: ReminderChange, id: string, until?: string): Promise<ReminderView> {
  const res = await run("remind.js", [action, id, ...(action === "snooze" && until ? ["--at", until] : [])], brainDir);
  return viewOf(action === "done" ? res?.reminders?.[0] : res);
}

/** `brain remind list`: every open reminder that may be shown, the due ones marked and first. Read-only. */
export async function openReminders(brainDir: string): Promise<ReminderView[]> {
  const res = await run("remind.js", ["list"], brainDir);
  return (Array.isArray(res?.reminders) ? res.reminders : []).map(viewOf);
}
