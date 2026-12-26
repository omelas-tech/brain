// The outcome line for each tool call: which app called, whether it worked, how long it took.
//
// The journal used to say only that a tool was called. A call that failed looked
// like one that worked, so the error rates the app directories report could not be
// explained. These lines carry no content: never a query, a memory or an error
// message (engine errors can quote their input), only a fixed set of words. A
// call the schema refused also names the argument at fault: the name is ours,
// from the tool's schema, and its value is never logged.

import { EngineBusyError, StoreUnavailableError, timedCall, type EngineTime } from "./limits.js";
import { kindAt, sizeAt } from "./lenient.js";

export type ClientApp = "chatgpt" | "codex" | "claude" | "claude-code" | "gemini" | "cursor" | "antigravity" | "pi" | "other";

/**
 * The calling app, from its User-Agent. Gemini is told apart at sign-in, and Pi
 * by the client it signs in as: its requests carry Node's own User-Agent.
 * Never echoes the header.
 */
export function clientApp(userAgent: string | undefined, profile?: string, clientId?: string): ClientApp {
  if (profile === "gemini") return "gemini";
  // Pi's Client ID Metadata Document, as its MCP docs give it.
  if (clientId === "https://pi.dev/oauth/client.json") return "pi";
  const ua = (userAgent ?? "").slice(0, 300).toLowerCase();
  if (ua.includes("codex")) return "codex"; // also "openai-mcp/1.0.0 (Codex)"
  if (ua.startsWith("openai-mcp")) return "chatgpt";
  if (ua.startsWith("claude-code")) return "claude-code";
  if (ua.startsWith("claude-user")) return "claude";
  if (ua.startsWith("cursor/")) return "cursor"; // Grok Build still calls itself Cursor
  if (ua.startsWith("antigravity-client/")) return "antigravity"; // app, IDE and CLI
  return "other";
}

/**
 * The name a client gave when it registered, cut down to letters, digits and
 * hyphens so it cannot break the line or read as anything else. A client known
 * by a web address and no name is its host. The name is the client's own claim.
 */
export function clientLabel(name: string | undefined, clientId?: string): string {
  const slug = (name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  if (slug) return slug;
  try {
    const host = clientId?.startsWith("https://") ? new URL(clientId).hostname.toLowerCase() : "";
    if (/^[a-z0-9.-]{1,64}$/.test(host)) return host;
  } catch { /* not an address */ }
  return "unnamed";
}

export type EngineRefusal = "not-found" | "pending-verification" | "unbacked-permission" | "protected";

/**
 * The engine turning a memory id down, as one fixed word: no memory has the id,
 * the memory is still waiting for the user's review, it records a permission
 * the user did not state, or it is too important to archive without the user. Nothing is broken when this happens: the caller named a
 * memory the action does not apply to. Read from how the engine's message starts
 * (src/pinning.js, bin/forget.js), never from the id it ends with;
 * test/id-refusal.test.ts runs the real engine, so a reworded message fails there.
 */
export function engineRefusal(e: unknown): EngineRefusal | undefined {
  const msg = e instanceof Error ? e.message : "";
  if (msg.startsWith("Memory not found: ")) return "not-found";
  if (msg.startsWith("Memory is pending verification")) return "pending-verification";
  if (msg.startsWith("Memory grants the agent a permission")) return "unbacked-permission";
  if (msg.startsWith("Refusing to archive high-salience memory")) return "protected";
  return undefined;
}

/**
 * Whether the engine turned a save down on purpose, so no memory was stored:
 * content it never stores, a date it cannot read, an empty quote. The journal has
 * one word for all of them (`refused:not-accepted`). A word for each would stand
 * next to an account number and say something about what the person tried to keep.
 * The app gets the engine's reason. Read from how the message starts (bin/memorize.js,
 * src/temporal.js), never from the title or value it quotes; test/id-refusal.test.ts
 * runs the real engine, so a reworded message fails there.
 */
export function saveRefused(e: unknown): e is Error {
  return e instanceof Error && /^(Refused: content classified "blocked" \(|Invalid valid_(from|until): |valid_until \(|authorized_by[. ])/.test(e.message);
}

/**
 * Why a tool threw, as one fixed word. "engine" is what is left when nothing
 * else fits. `input.<argument>` is the engine turning the call down for a value
 * it was given (a date it cannot read): the caller's mistake, not a fault here.
 * It is read from the engine's own message, before the words below are looked
 * for, because that message quotes the value. A refusal of a memory id that no
 * tool answered itself (see engineRefusal) still gets its own word here.
 */
export function failureKind(e: unknown): string {
  if (e instanceof EngineBusyError) return "busy";
  if (e instanceof StoreUnavailableError) return e.timedOut ? "timeout" : "store";
  const stderr = (e as { stderr?: unknown } | null)?.stderr;
  const bound = typeof stderr === "string" ? /^\s*\{"error":"Invalid --(as-of|as-known-of|from|to) value/.exec(stderr) : null;
  if (bound) return `input.${bound[1].replace(/-/g, "_")}`;
  const msg = e instanceof Error ? e.message : "";
  const refusal = engineRefusal(e);
  if (refusal) return refusal;
  if (/timed out|timeout/i.test(msg)) return "timeout";
  if (/too large/i.test(msg)) return "too-large";
  if (/^(brains list|sync download) \d{3}$/.test(msg) || /fetch failed/i.test(msg)) return "store";
  return "engine";
}

/**
 * Why a call never reached its tool: an unknown tool name, or arguments the
 * schema refused. For arguments, up to four `name.problem` pairs, where the name
 * is a top-level argument of our own schema and the problem is the validator's
 * code (`too_big`, `invalid_type`, ...), with the sizes for a size problem
 * (`title.too_big(900>200)`) and, for a wrong type, the kind of thing that
 * arrived (`query.invalid_type(missing)`). Never a value, never the validator's
 * message, which can quote the input. "not-started" covers what is left: the
 * arguments pass, so the call was dropped before its tool for another reason.
 */
export function rejectionReason(schema: unknown, args: unknown): string {
  if (!schema) return "unknown-tool";
  const validate = (schema as { "~standard"?: { validate?: (v: unknown) => unknown } })["~standard"]?.validate;
  if (typeof validate !== "function") return "not-started";
  let result: unknown;
  try { result = validate(args ?? {}); } catch { return "not-started"; }
  const issues = (result as { issues?: unknown } | undefined)?.issues;
  if (!Array.isArray(issues) || issues.length === 0) return "not-started";
  const word = (v: unknown, fallback: string) => (typeof v === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(v) ? v : fallback);
  const pairs = new Set<string>();
  for (const issue of issues as { path?: unknown; code?: unknown; maximum?: unknown; minimum?: unknown }[]) {
    const first = Array.isArray(issue?.path) ? issue.path[0] : undefined;
    const key = first && typeof first === "object" ? (first as { key?: unknown }).key : first;
    // For a size problem, how far off it was: `title.too_big(900>200)`. Sizes, not values.
    const limit = issue?.code === "too_big" ? issue.maximum : issue?.code === "too_small" ? issue.minimum : undefined;
    const size = typeof limit === "number" && Number.isFinite(limit) ? sizeAt(args, issue.path) : undefined;
    // For a wrong type, what kind of thing arrived: `query.invalid_type(missing)`. A fixed word, not the value.
    const kind = issue?.code === "invalid_type" ? kindAt(args ?? {}, issue.path) : undefined;
    const how = size !== undefined ? `(${size}${issue.code === "too_big" ? ">" : "<"}${limit})` : kind ? `(${kind})` : "";
    pairs.add(`${key === undefined ? "arguments" : word(key, "argument")}.${word(issue?.code, "invalid")}${how}`);
  }
  return [...pairs].slice(0, 4).join(",");
}

export type ToolOutcome = "ok" | "refused" | `refused:${string}` | `rejected:${string}` | `error:${string}`;
export type OnToolDone = (tool: string, outcome: ToolOutcome, ms: number, parts?: EngineTime, said?: string) => void;

const refusals = new WeakMap<object, string>();
const answers = new WeakMap<object, string>();

/**
 * Mark a result that is a proper answer and says no: the id names no memory, the
 * brain asked for does not exist. Nothing failed and the caller did nothing
 * wrong that needs an error, so the result is not one and the call ends `ok`.
 * The fixed word still goes on the outcome line, as `said=no-such-brain`, so
 * the journal keeps what kind of answer it was.
 */
export function answeredNo<R extends object>(result: R, why: string): R {
  answers.set(result, why);
  return result;
}

/**
 * Mark a result the tool refuses with why, as fixed words of our own
 * (`empty-query`), for the outcome line: `refused:empty-query`. The result is
 * returned as it is and nothing is added to what the caller receives.
 */
export function refusedBecause<R extends object>(result: R, why: string): R {
  refusals.set(result, why);
  return result;
}

/** Wrap a tool handler so its outcome is reported. The result or error passes through unchanged. */
export function observed<A extends unknown[], R>(tool: string, handler: (...args: A) => R | Promise<R>, done: OnToolDone) {
  return (...args: A): Promise<R> => timedCall(async (parts) => {
    const start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    try {
      const result = await handler(...args);
      const refused = (result as { isError?: boolean } | undefined)?.isError;
      const why = refused ? refusals.get(result as object) : undefined;
      const said = refused || !result || typeof result !== "object" ? undefined : answers.get(result as object);
      done(tool, refused ? (why ? `refused:${why}` : "refused") : "ok", ms(), parts(), said);
      return result;
    } catch (e) {
      done(tool, `error:${failureKind(e)}`, ms(), parts());
      throw e;
    }
  });
}

/**
 * The parts of a call's time, for the end of its log line: waiting for an engine
 * slot, the engine itself, and the rest (the freshness check, reading the texts).
 * Nothing for a call that never used the engine. No name here may end in `ms=`:
 * readers of the journal take that as the total.
 */
export function timeParts(ms: number, parts: EngineTime | undefined): string {
  if (!parts) return "";
  const wait = Math.round(parts.wait), engine = Math.round(parts.engine);
  return ` wait=${wait} engine=${engine} rest=${Math.max(0, ms - wait - engine)}`;
}
