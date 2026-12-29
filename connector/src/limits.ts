// Engine subprocess limits.
//
// Every tool call runs the brain engine as a Node subprocess. Without a bound, one
// authenticated request carrying a JSON-RPC batch could start hundreds of them at
// once on a host that also runs other services. Each call therefore waits for a
// slot: at most PER_USER engines per brain and GLOBAL across the process, with a
// short per-brain queue beyond which the call is refused, and a hard deadline
// after which the child is killed.

import { AsyncLocalStorage } from "node:async_hooks";

const int = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const ENGINE_PER_USER = int("CONNECTOR_ENGINE_PER_USER", 2);
export const ENGINE_GLOBAL = int("CONNECTOR_ENGINE_GLOBAL", 8);
export const ENGINE_QUEUE_PER_USER = int("CONNECTOR_ENGINE_QUEUE_PER_USER", 16);
export const ENGINE_TIMEOUT_MS = int("CONNECTOR_ENGINE_TIMEOUT_MS", 30_000);
/** Brain archive bounds for a pull: compressed download, inflated size, entry count. */
export const MAX_ARCHIVE_BYTES = int("CONNECTOR_MAX_ARCHIVE_BYTES", 64 * 1024 * 1024);
export const MAX_EXTRACTED_BYTES = int("CONNECTOR_MAX_EXTRACTED_BYTES", 512 * 1024 * 1024);
export const MAX_ARCHIVE_ENTRIES = int("CONNECTOR_MAX_ARCHIVE_ENTRIES", 200_000);
/**
 * /mcp request limits, per minute. Hosts such as Perplexity send every user's
 * traffic from a handful of egress IPs, so a per-IP limit alone would make all of
 * their users share one budget. Requests with a live token are therefore counted
 * per account, with a much higher per-IP ceiling kept as a backstop against one
 * address holding tokens for many accounts. Requests without a live token keep
 * the plain per-IP limit (they only ever get a 401).
 */
export const MCP_RATE_PER_USER = int("CONNECTOR_MCP_RATE_PER_USER", 300);
export const MCP_RATE_PER_IP_AUTHED = int("CONNECTOR_MCP_RATE_PER_IP_AUTHED", 3000);
export const MCP_RATE_PER_IP_ANON = int("CONNECTOR_MCP_RATE_PER_IP_ANON", 300);
/** Largest JSON-RPC batch /mcp accepts in one POST. */
export const MCP_MAX_BATCH = int("CONNECTOR_MCP_MAX_BATCH", 8);

/**
 * How long one request to the store (the brains list, or a brain download with
 * its body) may take. Without a deadline Node waits about five minutes for a
 * store that has stopped answering, and every later call for the same brain
 * waits behind it.
 */
export const STORE_TIMEOUT_MS = int("CONNECTOR_STORE_TIMEOUT_MS", 10_000);
/**
 * How long one upload of a brain may take: this, and 4 seconds for each MB of the
 * archive, so a store at the end of a slow line still gets it (2 Mbit a second is
 * enough). While an upload runs, the next one for the same brain waits behind it.
 */
export const UPLOAD_TIMEOUT_MS = int("CONNECTOR_UPLOAD_TIMEOUT_MS", 30_000);
export const uploadTimeoutMs = (bytes: number) => UPLOAD_TIMEOUT_MS + Math.ceil(bytes / 1e6 * 4000);

/**
 * The user's brain could not be loaded and there is no working copy to fall back
 * on. The message is what the calling model reads; it carries no detail of the
 * failure. `timedOut` is for the activity log.
 */
export class StoreUnavailableError extends Error {
  constructor(readonly timedOut: boolean) {
    super(
      "Brain Cloud did not answer, so the user's memories could not be loaded. Nothing is lost. " +
      "Try again in a moment; if this keeps happening, disconnect and reconnect Brain.",
    );
  }
}

export class EngineBusyError extends Error {
  constructor() { super("too many requests for this brain at once; retry shortly"); }
}

/** Where the time of one tool call went, in ms: waiting for a slot, and in the engine. */
export interface EngineTime { wait: number; engine: number }
const callTime = new AsyncLocalStorage<{ used?: EngineTime }>();

/**
 * Run one tool call and add up the time its engine jobs wait and run. `parts()`
 * gives the sums so far, or undefined while the call has not used the engine.
 */
export function timedCall<T>(call: (parts: () => EngineTime | undefined) => T): T {
  const time: { used?: EngineTime } = {};
  return callTime.run(time, () => call(() => time.used));
}

let active = 0;
const activeByKey = new Map<string, number>();
const waitingByKey = new Map<string, number>();
const queue: Array<{ key: string; start: () => void }> = [];

const bump = (m: Map<string, number>, key: string, d: number) => {
  const n = (m.get(key) ?? 0) + d;
  if (n > 0) m.set(key, n); else m.delete(key);
};
const hasRoom = (key: string) => active < ENGINE_GLOBAL && (activeByKey.get(key) ?? 0) < ENGINE_PER_USER;

function take(key: string) {
  active++;
  bump(activeByKey, key, 1);
}

function drain() {
  for (let i = 0; i < queue.length && active < ENGINE_GLOBAL; ) {
    const item = queue[i];
    if (hasRoom(item.key)) {
      queue.splice(i, 1);
      bump(waitingByKey, item.key, -1);
      take(item.key); // count the slot now, before the waiter resumes
      item.start();
    } else {
      i++;
    }
  }
}

/** Run `fn` once an engine slot for `key` (the brain directory) is free. */
export async function withEngineSlot<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const asked = performance.now();
  if (hasRoom(key)) {
    take(key);
  } else {
    if ((waitingByKey.get(key) ?? 0) >= ENGINE_QUEUE_PER_USER) throw new EngineBusyError();
    bump(waitingByKey, key, 1);
    await new Promise<void>((resolve) => queue.push({ key, start: resolve })); // slot taken by drain()
  }
  const began = performance.now();
  try {
    return await fn();
  } finally {
    const time = callTime.getStore(); // none outside a tool call, such as a background upload
    if (time) {
      time.used ??= { wait: 0, engine: 0 };
      time.used.wait += began - asked;
      time.used.engine += performance.now() - began;
    }
    active--;
    bump(activeByKey, key, -1);
    drain();
  }
}

/** For tests: current slot usage. */
export function engineUsage() {
  return { active, queued: queue.length };
}
