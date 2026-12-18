// The outcome line for each tool call: which app called, whether it worked, how long it took.
//
// The journal used to say only that a tool was called. A call that failed looked
// like one that worked, so the error rates the app directories report could not be
// explained. These lines carry no content: never a query, a memory or an error
// message (engine errors can quote their input), only a fixed set of words.

import { EngineBusyError, StoreUnavailableError } from "./limits.js";

export type ClientApp = "chatgpt" | "codex" | "claude" | "claude-code" | "gemini" | "cursor" | "antigravity" | "other";

/** The calling app, from its User-Agent (Gemini is told apart at sign-in). Never echoes the header. */
export function clientApp(userAgent: string | undefined, profile?: string): ClientApp {
  if (profile === "gemini") return "gemini";
  const ua = (userAgent ?? "").slice(0, 300).toLowerCase();
  if (ua.includes("codex")) return "codex"; // also "openai-mcp/1.0.0 (Codex)"
  if (ua.startsWith("openai-mcp")) return "chatgpt";
  if (ua.startsWith("claude-code")) return "claude-code";
  if (ua.startsWith("claude-user")) return "claude";
  if (ua.startsWith("cursor/")) return "cursor"; // Grok Build still calls itself Cursor
  if (ua.startsWith("antigravity-client/")) return "antigravity"; // app, IDE and CLI
  return "other";
}

/** Why a tool threw, as one fixed word. */
export function failureKind(e: unknown): string {
  if (e instanceof EngineBusyError) return "busy";
  if (e instanceof StoreUnavailableError) return e.timedOut ? "timeout" : "store";
  const msg = e instanceof Error ? e.message : "";
  if (/timed out|timeout/i.test(msg)) return "timeout";
  if (/too large/i.test(msg)) return "too-large";
  if (/^(brains list|sync download) \d{3}$/.test(msg) || /fetch failed/i.test(msg)) return "store";
  return "engine";
}

export type ToolOutcome = "ok" | "refused" | `error:${string}`;
export type OnToolDone = (tool: string, outcome: ToolOutcome, ms: number) => void;

/** Wrap a tool handler so its outcome is reported. The result or error passes through unchanged. */
export function observed<A extends unknown[], R>(tool: string, handler: (...args: A) => R | Promise<R>, done: OnToolDone) {
  return async (...args: A): Promise<R> => {
    const start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    try {
      const result = await handler(...args);
      done(tool, (result as { isError?: boolean } | undefined)?.isError ? "refused" : "ok", ms());
      return result;
    } catch (e) {
      done(tool, `error:${failureKind(e)}`, ms());
      throw e;
    }
  };
}
