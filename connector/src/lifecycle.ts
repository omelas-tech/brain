// Restarts without refused connections.
//
// Two halves, both needed for a deploy that no client notices:
//
//   • Socket activation. Under systemd the listening socket belongs to
//     brain-connector.socket, not to this process, so it stays open while the
//     service restarts. A request that arrives in that window waits in the
//     socket's queue for the new process instead of being refused (which nginx
//     answers with 502).
//   • Draining. On SIGTERM the process stops taking new connections and lets the
//     requests it already has finish, within a bound, before it exits. A request
//     that still arrives on a connection it already had is answered 503.

import type { Server, ServerResponse } from "node:http";
import type { RequestHandler } from "express";

const SD_LISTEN_FDS_START = 3;

/**
 * The listening socket systemd passed to this process, or null when it was not
 * started by a socket unit. systemd names the receiving process in LISTEN_PID, so
 * a value inherited by some other process is ignored. The variables are removed
 * either way: the engine workers inherit this environment and must not act on it.
 */
export function inheritedListener(env: NodeJS.ProcessEnv = process.env, pid = process.pid): { fd: number } | null {
  const fds = Number(env.LISTEN_FDS);
  const mine = Number(env.LISTEN_PID) === pid;
  delete env.LISTEN_FDS;
  delete env.LISTEN_PID;
  delete env.LISTEN_FDNAMES;
  if (!mine || !Number.isInteger(fds) || fds < 1) return null;
  if (fds > 1) throw new Error(`expected one listening socket from systemd, got ${fds}`);
  return { fd: SD_LISTEN_FDS_START };
}

// Requests being served now, by start time. A request older than `streamAfterMs`
// is a long-lived stream (a client holding a subscription open), not work that a
// restart should wait for.
const inflight = new Map<object, number>();

// True from the stop signal on: this process serves nothing new.
let stopping = false;

/**
 * Express middleware, before every other: once the process was told to stop, a
 * request that still reaches it (on a connection opened before the signal) is
 * answered 503 with Retry-After, and the connection is closed, so the caller's
 * next try goes to the next process. It is not started: a write accepted now
 * could miss the upload of waiting writes that shutdown runs once.
 */
export const refuseWhileStopping: RequestHandler = (_req, res, next) => {
  if (!stopping) return next();
  res.set("Retry-After", "2").set("Connection", "close").status(503).json({ error: "restarting" });
};

/** Express middleware: track each request from arrival until its response closes. */
export const trackInflight: RequestHandler = (_req, res, next) => {
  inflight.set(res, Date.now());
  res.once("close", () => inflight.delete(res));
  next();
};

/**
 * Mark a response as a long-lived stream (a client's open subscription): it ends
 * only when the client leaves, so a restart does not wait for it.
 */
export function notWaitedFor(res: object): void {
  inflight.delete(res);
}

/**
 * Keep a held event stream alive through a proxy that ends quiet responses.
 *
 * An open subscription carries nothing most of the time, and a proxy in front of
 * the connector ends a response that sends no bytes for a while (Cloudflare: about
 * two minutes). So write a comment line, which a client ignores, every `everyMs`.
 * Only once the headers are out and only on an event stream: a comment line in a
 * JSON body would break it. 0 turns it off.
 */
export function keepStreamAlive(
  res: Pick<ServerResponse, "headersSent" | "writableEnded" | "destroyed" | "getHeader" | "write" | "once">,
  everyMs = Number(process.env.CONNECTOR_STREAM_KEEPALIVE_MS ?? 30_000),
): void {
  if (!(everyMs > 0)) return;
  const timer = setInterval(() => {
    if (res.writableEnded || res.destroyed) { clearInterval(timer); return; }
    if (!res.headersSent || !String(res.getHeader("content-type") ?? "").includes("text/event-stream")) return;
    res.write(": keepalive\n\n");
  }, everyMs);
  timer.unref();
  res.once("close", () => clearInterval(timer));
}

/** Requests still worth waiting for: in flight and younger than `streamAfterMs`. */
export function pendingRequests(streamAfterMs: number, now = Date.now()): number {
  let n = 0;
  for (const startedAt of inflight.values()) if (now - startedAt < streamAfterMs) n++;
  return n;
}

export interface DrainOpts {
  /** Longest the drain may take before open connections are cut. */
  graceMs?: number;
  /** A request in flight for longer than this is treated as a stream and not waited for. */
  streamAfterMs?: number;
  /** Runs after the requests are done and before the connections are closed (e.g. upload waiting writes). */
  beforeExit?: () => Promise<unknown>;
  /**
   * Longest `beforeExit` may take, counted from when the requests are done. Without
   * it, `beforeExit` gets what is left of `graceMs` (1s at least).
   */
  exitMs?: number;
  /** Runs when a second signal ends the drain at once, just before the exit. Must not wait. */
  onCutShort?: () => void;
  log?: (line: string) => void;
}

/**
 * Stop accepting, wait for the requests in flight, run `beforeExit`, then close
 * every connection. Resolves when done; never rejects. With socket activation,
 * closing this process's handle leaves systemd's open, so connections keep
 * queueing for the next process.
 */
export async function drain(server: Server, opts: DrainOpts = {}): Promise<void> {
  const graceMs = opts.graceMs ?? 10_000;
  const streamAfterMs = opts.streamAfterMs ?? 35_000;
  const deadline = Date.now() + graceMs;
  stopping = true;
  server.close(() => undefined);
  server.closeIdleConnections();
  while (pendingRequests(streamAfterMs) > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
    server.closeIdleConnections(); // keep-alive connections whose request just finished
  }
  const left = pendingRequests(streamAfterMs);
  if (left > 0) opts.log?.(`[connector] shutdown: ${left} request(s) still running after ${graceMs}ms, closing them`);
  if (opts.beforeExit) {
    const remaining = opts.exitMs ?? Math.max(1_000, deadline - Date.now());
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      opts.beforeExit().catch((e) => opts.log?.(`[connector] shutdown: ${(e as Error).message}`)),
      new Promise((r) => { timer = setTimeout(r, remaining); }),
    ]);
    clearTimeout(timer);
  }
  server.closeAllConnections();
}

/** Drain on SIGTERM / SIGINT, then exit. A second signal exits at once. */
export function drainOnSignal(server: Server, opts: DrainOpts = {}): void {
  let draining = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (draining) {
      opts.log?.(`[connector] ${signal} again: exiting now`);
      try { opts.onCutShort?.(); } catch { /* the exit must not wait on it */ }
      process.exit(1);
    }
    draining = true;
    opts.log?.(`[connector] ${signal}: draining`);
    void drain(server, opts).then(() => process.exit(0));
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}
