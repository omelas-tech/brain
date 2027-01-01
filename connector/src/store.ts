// Per-user brain store — resolves & populates a user's brain working copy.
//
// This is the real STUB:STORE. A hosted connector can't read the user's laptop,
// so it pulls their brain from their canonical store into `brainDir`, then the
// engine recalls over it. Providers (selected by CONNECTOR_STORE, else inferred):
//   • brain-cloud  — pull the user's {brainID}.tar.gz from a store that implements
//                    the Brain store contract (store/CONTRACT.md): the hosted Brain
//                    Cloud, or a self-hosted brain-store. The bearer is whatever the
//                    identity provider yields — a Firebase ID token, or a static
//                    store token.
//   • local        — DEV: symlink brainDir → $DEV_LOCAL_BRAIN (your live ~/.brain).
//   • none         — assume brainDir is already provisioned (tests).
// Whatever happens, we never leave an unreadable brain: empty-init as a fallback.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { ENGINE_TIMEOUT_MS, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_ENTRIES, MAX_EXTRACTED_BYTES, STORE_TIMEOUT_MS, StoreUnavailableError, uploadTimeoutMs } from "./limits.js";
import { fileURLToPath } from "node:url";
import * as tar from "tar";
import { brainSize, sizeLimitIn, type SizeLimit } from "./brain-size.js";
import { getBrainChoice } from "./persist.js";

const RECALL_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "recall.js");
const cloudApi = () => (process.env.BRAIN_CLOUD_API_URL || "https://api.brainmemory.ai").replace(/\/$/, "");

export interface EnsureOpts {
  userId: string;
  brainDir: string;
  idToken?: string; // the store bearer (Firebase ID token or static store token) — required for the brain-cloud provider
  refresh?: boolean; // force a fresh pull (e.g. at login) even if cached
  signupClient?: string; // at login only: the OAuth client's host, so the store can record where a new account came from
  requireBrain?: boolean; // tool calls: if the pull fails and there is no working copy, throw
                          // StoreUnavailableError rather than serve an empty brain as the user's
  ttlMs?: number; // if set, re-pull from brain-cloud when the cached copy is older
                  // than this — but only when the cloud checksum actually changed,
                  // and never over an unsynced local write (see pullState/dirty).
}

// Per-brainDir freshness state for the TTL re-pull (sync-back freshness).
// `checksum` is the canonical brain's brain-cloud checksum as of our last pull/push;
// `dirty` means a local write hasn't synced back yet, so a re-pull MUST NOT run or it
// would overwrite that write. This keeps the TTL feature "freshness, not correctness".
// `brainId` is the cloud brain this working copy was pulled from. Sync-back
// pushes there and nowhere else: after a switch, a session token may still name
// the previous brain, and pushing this copy into it would overwrite that brain.
interface PullState { at: number; checksum: string | null; dirty: boolean; brainId?: string | null }
const pullState = new Map<string, PullState>();
/**
 * Working copies that are an empty stand-in, created because the user's brain
 * could not be loaded (sign-in and token renewal go on without it). A stand-in is
 * never the user's brain: the next call pulls again, and a tool call is refused
 * while the pull still fails.
 */
const standIns = new Set<string>();

/** The pull now running for a working copy, if any (see ensureUserBrain). */
const pulls = new Map<string, Promise<unknown>>();

/** The cloud brain a working copy was pulled from, once it has been pulled. */
export function pulledBrainId(brainDir: string): string | null {
  return pullState.get(brainDir)?.brainId ?? null;
}

/** True while a write in this working copy has not reached the store. */
export function hasUnsyncedWrite(brainDir: string): boolean {
  return pullState.get(brainDir)?.dirty === true;
}

/** Mark a brain as having an unsynced local write (a failed sync-back). */
function markDirty(brainDir: string): void {
  const s = pullState.get(brainDir) ?? { at: 0, checksum: null, dirty: false };
  s.dirty = true;
  pullState.set(brainDir, s);
}

/**
 * Mark a write as not yet in the store because its upload was deferred (paced or
 * backing off), so a TTL re-pull can't overwrite it before the upload runs.
 */
export function markUnsynced(brainDir: string): void {
  markDirty(brainDir);
}

/**
 * Writes on their way, per working copy: from before the first file is written
 * until the upload has answered or was put off (then the copy is `dirty`).
 */
const writing = new Map<string, number>();

/** Note that a write to this working copy starts. Call the returned function once it is uploaded or waits marked unsynced. */
export function writeStarted(brainDir: string): () => void {
  writing.set(brainDir, (writing.get(brainDir) ?? 0) + 1);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const left = (writing.get(brainDir) ?? 1) - 1;
    if (left > 0) writing.set(brainDir, left); else writing.delete(brainDir);
  };
}

// ---- Upload pacing ----------------------------------------------------------
//
// Every sync-back uploads the WHOLE brain, and the store allows a user 5 uploads a
// minute. A model saving a list of facts calls brain_memorize every few seconds,
// so one upload per write runs into that limit within a minute. The server paces
// uploads per working copy with these two clocks: writes in between stay in the
// working copy (marked unsynced) and go up together in the next upload.
interface PushPace { lastAttemptAt: number; backoffUntil: number }
const pace = new Map<string, PushPace>();

/** Minimum gap between two uploads of one brain: 12s keeps us at the store's 5/min. */
export function minPushIntervalMs(): number {
  const v = Number(process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS ?? 12_000);
  return Number.isFinite(v) && v >= 0 ? v : 12_000;
}

/** How long until this brain may be uploaded again: 0 means now. */
export function pushWaitMs(brainDir: string, opts: { ignoreInterval?: boolean; now?: number } = {}): number {
  const p = pace.get(brainDir);
  if (!p) return 0;
  const now = opts.now ?? Date.now();
  const interval = opts.ignoreInterval ? 0 : p.lastAttemptAt + minPushIntervalMs() - now;
  return Math.max(0, interval, p.backoffUntil - now);
}

/**
 * How hard an upload is compressed. Level 4 packs a brain in about 40% less time
 * than gzip's default (6), and the result is about 5% larger. A store counts the
 * compressed size against the account's limit, so a brain that fits only at the
 * default level must not be refused for this: when the store answers 413, the
 * brain is packed at the default and sent once more, and it stays at the default
 * for as long as the working copy is here.
 */
const LIGHT_GZIP = { level: 4 };
const packTight = new Set<string>();

/** Retry-After in ms (seconds form only), bounded to 1s..5min; 60s when absent. */
function retryAfterMs(res: Response): number {
  const raw = Number(res.headers?.get?.("Retry-After"));
  const sec = Number.isFinite(raw) && raw > 0 ? raw : 60;
  return Math.min(Math.max(sec, 1), 300) * 1000;
}

/** Mark a brain as in sync with the cloud at `checksum` (fresh pull or successful push). */
function markSynced(brainDir: string, checksum: string | null, now = Date.now(), brainId?: string | null): void {
  const prev = pullState.get(brainDir);
  pullState.set(brainDir, { at: now, checksum, dirty: false, brainId: brainId !== undefined ? brainId : prev?.brainId });
}

// ---- Working-copy lifecycle / idle purge ---------------------------------
//
// A hosted connector keeps each connected user's brain as a PLAINTEXT working copy
// on the host (re-pulled from brain-cloud). Left forever, a live-host compromise
// would expose the cleartext memories of every user who ever connected. We bound
// that exposure: track per-brainDir activity and reap copies that have been idle
// past a TTL (and on session end — see auth.sweepExpiredTokens + server.ts). A
// returning user is re-provisioned transparently by ensureUserBrain (a missing
// brain forces a fresh pull), so purging is safe — it only costs a re-pull.
const lastActivity = new Map<string, number>();

/** Record that a brain working copy was just used (recall/write/login). */
export function recordBrainActivity(brainDir: string, now = Date.now()): void {
  lastActivity.set(brainDir, now);
}

// ---- Room for new memories ------------------------------------------------

/** The size limit Brain Cloud named for this copy's account, if it named one. */
const sizeLimits = new Map<string, SizeLimit>();
/**
 * Copies whose last upload the store refused for its size (413). A memory saved
 * now would get no further than the copy, and would be gone with it, so nothing
 * new is taken until an upload goes through: after some were forgotten, or once
 * the store has more room.
 */
const refusedForSize = new Set<string>();

function setSizeLimit(brainDir: string, headers: Headers | undefined): void {
  const limit = sizeLimitIn(headers);
  if (limit) sizeLimits.set(brainDir, limit);
  else sizeLimits.delete(brainDir);
}

/** What a brain holds when it has no room for a new memory; `limit` when the store named one. */
export interface NoRoom { bytes: number; limit?: number }

/** Null while there is room, which for a brain without a limit is known without counting. */
export function noRoom(brainDir: string, now = Date.now()): NoRoom | null {
  const limit = sizeLimits.get(brainDir);
  const limited = limit !== undefined && now >= limit.from;
  const refused = refusedForSize.has(brainDir);
  if (!limited && !refused) return null;
  const bytes = brainSize(brainDir, notLocalState);
  if (limited && bytes >= limit.bytes) return { bytes, limit: limit.bytes };
  return refused ? { bytes } : null;
}

/** Drop all in-memory state we hold for a brainDir (freshness + activity). */
function clearBrainState(brainDir: string): void {
  pullState.delete(brainDir);
  packTight.delete(brainDir);
  sizeLimits.delete(brainDir);
  refusedForSize.delete(brainDir);
  standIns.delete(brainDir);
  lastActivity.delete(brainDir);
}

/**
 * Remove a user's plaintext working copy from the host and forget our state for it.
 * Symlink-safe: the `local` dev provider symlinks brainDir → the user's real
 * ~/.brain, so we unlink the LINK only and never touch its target. Best-effort:
 * never throws (a background reaper must not crash the server), but logs an
 * unexpected failure since a copy that won't delete is a security concern.
 */
export function purgeBrain(brainDir: string, opts: { replaying?: boolean } = {}): boolean {
  let removed = false;
  // The copy being removed is the only place an unsynced write exists. Purging
  // still wins (a plaintext copy must not outlive its session), but never quietly.
  // `replaying`: the caller holds those writes and applies them again to a fresh copy.
  if (hasUnsyncedWrite(brainDir) && !opts.replaying) {
    console.error(`[connector] purging a working copy with a write that never reached the store: ${path.basename(path.dirname(brainDir))}`);
  }
  try {
    const st = fs.lstatSync(brainDir);
    if (st.isSymbolicLink()) fs.unlinkSync(brainDir); // remove the dev link, not its target
    else fs.rmSync(brainDir, { recursive: true, force: true });
    removed = true;
  } catch (e: any) {
    if (e?.code !== "ENOENT") {
      console.error(`[connector] failed to purge working copy ${brainDir}: ${e?.message ?? e}`);
    }
  }
  clearBrainState(brainDir);
  // Drop the now-empty per-user parent (<base>/<userId>); harmless if non-empty/gone.
  try { fs.rmdirSync(path.dirname(brainDir)); } catch { /* non-empty or already gone */ }
  return removed;
}

/**
 * Purge every working copy idle longer than `idleMs`. `keepAlive(brainDir)` may
 * veto a purge (e.g. a still-live session). Returns the dirs actually removed.
 */
export function purgeIdleBrains(opts: {
  idleMs: number;
  now?: number;
  keepAlive?: (brainDir: string) => boolean;
}): string[] {
  const now = opts.now ?? Date.now();
  const purged: string[] = [];
  // Snapshot first — purgeBrain mutates lastActivity as we go.
  for (const [brainDir, at] of [...lastActivity]) {
    if (now - at < opts.idleMs) continue;
    if (opts.keepAlive?.(brainDir)) continue;
    if (purgeBrain(brainDir)) purged.push(brainDir);
  }
  return purged;
}

/**
 * Start the background idle reaper. Returns the timer (unref'd, so it never holds
 * the process open) or null when disabled (idleMs <= 0).
 */
export function startBrainReaper(opts: {
  idleMs: number;
  intervalMs?: number;
  keepAlive?: (brainDir: string) => boolean;
}): ReturnType<typeof setInterval> | null {
  if (!opts.idleMs || opts.idleMs <= 0) return null;
  const intervalMs = opts.intervalMs && opts.intervalMs > 0 ? opts.intervalMs : 60_000;
  const timer = setInterval(() => {
    try {
      const purged = purgeIdleBrains({ idleMs: opts.idleMs, keepAlive: opts.keepAlive });
      if (purged.length) {
        console.log(`[connector] reaped ${purged.length} idle brain working ${purged.length === 1 ? "copy" : "copies"}`);
      }
    } catch (e) {
      console.error("[connector] brain reaper error:", (e as Error).message);
    }
  }, intervalMs);
  timer.unref();
  return timer;
}

// One brain ↔ one Google account. The connector serves the brain of whichever
// Firebase (Google) identity signs in, so a hygiene signal tells the user when the
// signed-in account doesn't map to the brain they expect:
//   • no-cloud-brain  — this account has no brain in Brain Cloud (a brand-new user,
//                       OR — more importantly — they signed in with the WRONG Google
//                       account and would otherwise silently start a phantom brain).
//   • multiple-brains — the account holds several brains; we serve the one the
//                       user chose with brain_use, or the oldest.
//   • ok              — exactly one brain; unambiguous.
export type IdentityStatus = "ok" | "no-cloud-brain" | "multiple-brains";
export interface IdentityInfo {
  status: IdentityStatus;
  brainCount: number;
  note?: string; // user-facing one-liner, surfaced by the connector's tools
}

/** Shape of a brain as listed by brain-cloud's `GET /api/brains`. */
export interface CloudBrain {
  id: string;
  name?: string;
  created_at?: string;
  checksum?: string | null;
  last_synced_at?: string | null;
  file_count?: number;
}

/** A brain as the tools show it: which one is served, and what else exists. */
export interface BrainSummary { id: string; name: string; active: boolean; last_synced_at: string | null }

/**
 * The canonical brain for an account = the OLDEST. brain-cloud already lists
 * `ORDER BY created_at`, but we sort defensively so a given account always maps to
 * the SAME brain regardless of API ordering (id breaks ties).
 */
function canonicalBrain(brains: CloudBrain[]): CloudBrain {
  return [...brains].sort((a, b) =>
    (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id),
  )[0];
}

/**
 * The brain to serve: the user's choice while it still exists, else the oldest.
 * A choice whose brain was deleted falls back quietly rather than failing login.
 */
export function servedBrain(brains: CloudBrain[], choice?: string): CloudBrain {
  return (choice && brains.find((b) => b.id === choice)) || canonicalBrain(brains);
}

/**
 * Find a brain by ID, or by name ignoring case. Returns null when nothing
 * matches; throws when a name matches several (the caller asks for the ID).
 */
export function matchBrain(brains: CloudBrain[], selector: string): CloudBrain | null {
  const sel = selector.trim();
  if (!sel) return null;
  const byId = brains.find((b) => b.id === sel);
  if (byId) return byId;
  const key = sel.toLocaleLowerCase();
  const named = brains.filter((b) => (b.name ?? "").trim().toLocaleLowerCase() === key);
  if (named.length > 1) {
    throw new Error(`${named.length} brains are named "${sel}" — choose one by id: ${named.map((b) => b.id).join(", ")}`);
  }
  return named[0] ?? null;
}

export function summarizeBrains(brains: CloudBrain[], activeId: string | null): BrainSummary[] {
  return brains.map((b) => ({ id: b.id, name: b.name ?? "default", active: b.id === activeId, last_synced_at: b.last_synced_at ?? null }));
}

/**
 * The label brain-cloud stores on an account this login creates: the host of the
 * OAuth client's redirect URI ("claude.ai", "chatgpt.com"). Empty when the URI
 * has no usable host.
 *
 * An app on the user's own machine returns to a loopback address, which says
 * nothing about the app. For those the label is the name the client registered
 * with, as "<name>.localhost" ("cursor.localhost", "codex.localhost"), or plain
 * "localhost" when it gave none. The name is self-reported and reduced to
 * letters, digits and hyphens, so it can never read as a web host.
 */
export function signupClientOf(redirectUri: string, clientName?: string): string {
  try {
    const host = new URL(redirectUri).hostname.toLowerCase();
    if (host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host)) {
      const name = (clientName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
      return name ? `${name}.localhost` : "localhost";
    }
    return /^[a-z0-9.-]{1,64}$/.test(host) ? host : "";
  } catch {
    return "";
  }
}

/** Thrown when a store request passes its time limit. */
const STORE_TIMED_OUT = "store timed out";

/**
 * Run one store request under a deadline that also covers reading its body.
 * `work` gets the signal to pass to fetch; a body read that outlives the
 * deadline is aborted with it.
 */
async function withStoreDeadline<T>(work: (signal: AbortSignal) => Promise<T>, ms = STORE_TIMEOUT_MS): Promise<T> {
  const signal = AbortSignal.timeout(ms);
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error(STORE_TIMED_OUT));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([work(signal), deadline]);
  } catch (e) {
    if (signal.aborted) throw new Error(STORE_TIMED_OUT);
    throw e;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * The account's brains, straight from brain-cloud. At login this is the call
 * that creates the account on first sight, so it carries `signupClient` then.
 */
export async function listCloudBrains(idToken: string, signupClient?: string): Promise<CloudBrain[]> {
  return (await askForBrains(idToken, signupClient)).brains;
}

async function askForBrains(idToken: string, signupClient?: string): Promise<{ brains: CloudBrain[]; headers: Headers }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${idToken}` };
  if (signupClient) headers["X-Brain-Signup-Client"] = signupClient;
  return withStoreDeadline(async (signal) => {
    const res = await fetch(`${cloudApi()}/api/brains`, { headers, signal });
    if (!res.ok) throw new Error(`brains list ${res.status}`);
    const raw = await res.json();
    return { brains: (Array.isArray(raw) ? raw : []) as CloudBrain[], headers: res.headers };
  });
}

/**
 * A self-hosted connector (people sign in with a store token or their own OpenID
 * provider): there is no Google account and no Brain Cloud app to send them to.
 */
const selfHosted = () => ["static", "oidc"].includes((process.env.CONNECTOR_IDP || "").toLowerCase());
const SELF_HOSTED_FIRST_BRAIN = "run `brain cloud push` with the brain CLI on a machine that has your memories, then reconnect";

/** Map a cloud brain count to the user-facing identity-hygiene signal. */
export function describeIdentity(brainCount: number, served?: CloudBrain): IdentityInfo {
  if (brainCount === 0) {
    return {
      status: "no-cloud-brain",
      brainCount,
      note: selfHosted()
        ? `This account has no brain in the store yet. The first brain comes from the brain CLI: ${SELF_HOSTED_FIRST_BRAIN}.`
        :
        "Your Brain account has no brain in Brain Cloud yet. If your memories live " +
        "under a different account, disconnect and reconnect with that one — " +
        "otherwise new memories will start a fresh brain under this account.",
    };
  }
  if (brainCount > 1) {
    return {
      status: "multiple-brains",
      brainCount,
      note:
        `This account has ${brainCount} brains in Brain Cloud; the connector is using ` +
        `"${served?.name ?? "default"}". brain_status lists them, and brain_use switches ` +
        "when the user asks.",
    };
  }
  return { status: "ok", brainCount };
}

function provider(opts: EnsureOpts): "brain-cloud" | "local" | "none" {
  if (process.env.CONNECTOR_STORE) return process.env.CONNECTOR_STORE as any;
  if (process.env.DEV_LOCAL_BRAIN) return "local";
  if (opts.idToken) return "brain-cloud";
  return "none";
}

export async function ensureUserBrain(opts: EnsureOpts): Promise<{ source: string; memoryCount: number; brainId?: string; identity?: IdentityInfo; brains?: CloudBrain[] }> {
  const { brainDir } = opts;
  recordBrainActivity(brainDir); // touch so the idle reaper keeps an in-use copy
  const kind = provider(opts);
  const hasBrain = () => fs.existsSync(path.join(brainDir, "index.json"));
  let source: string = kind;
  let brainId: string | undefined;
  let identity: IdentityInfo | undefined;
  // The account's brains, when this call asked the store for them (a pull or a
  // freshness check): the caller can use the list instead of asking again.
  let brains: CloudBrain[] | undefined;

  try {
    if (kind === "local") {
      ensureLocalLink(brainDir, process.env.DEV_LOCAL_BRAIN!);
    } else if (kind === "brain-cloud" && opts.idToken) {
      // One pull per working copy at a time. A call that arrives while another is
      // pulling waits for it, then decides again below: two pulls unpacking into
      // one directory do the work twice and can leave a mixed copy, and a call
      // that did not wait could read a brain that is only half unpacked.
      // If that pull failed, its caller falls back to an empty brain; this call
      // must not take that for the user's brain, so it pulls for itself.
      let waitedOnFailure = false;
      for (let running = pulls.get(brainDir); running; running = pulls.get(brainDir)) {
        waitedOnFailure = await running.then(() => false, () => true);
      }
      const st = pullState.get(brainDir);
      // A copy on disk that this process never pulled was left by the previous one,
      // on a host that does not clear the directory between runs (the systemd unit
      // does). Which brain it holds and how old it is are unknown here: served as
      // it is, it was shown under the sign-in's brain name, never refreshed, and
      // the next write uploaded it into that brain, another brain's memories
      // included. So it is not served: removed, and the brain is pulled again.
      if (!st && hasBrain() && !standIns.has(brainDir)) {
        console.log(`[connector] working copy of ${path.basename(path.dirname(brainDir))} was left by an earlier run: loading the brain again`);
        purgeBrain(brainDir);
        recordBrainActivity(brainDir);
      }
      const have = hasBrain();
      const forced = opts.refresh || !have || waitedOnFailure || standIns.has(brainDir); // login, no brain yet (or only a stand-in), or the pull we waited on failed → must pull
      const stale = !forced && opts.ttlMs != null && st != null && Date.now() - st.at > opts.ttlMs;
      // Correctness guard: a TTL re-pull must never overwrite an unsynced local write.
      // If the last sync-back failed (dirty), keep serving the local copy and skip the
      // re-pull. A forced pull (login / missing brain) is exempt — there's nothing to lose.
      const blockedByDirty = stale && st?.dirty === true;
      if ((forced || stale) && !blockedByDirty) {
        // On a stale re-pull, pass the last-known checksum so the pull skips the
        // download when the cloud brain is unchanged (cheap: just the list call).
        const skipIfChecksum = stale ? st?.checksum ?? null : undefined;
        // Registered before the first await, and marked synced before it is
        // released, so a waiting call sees the finished state.
        const pull = pullFromBrainCloud(brainDir, opts.idToken, skipIfChecksum, getBrainChoice(opts.userId), opts.signupClient)
          .then((p) => { markSynced(brainDir, p.checksum, Date.now(), p.brainId); standIns.delete(brainDir); return p; })
          .finally(() => { if (pulls.get(brainDir) === pull) pulls.delete(brainDir); });
        pulls.set(brainDir, pull);
        const pulled = await pull;
        brainId = pulled.brainId ?? undefined;
        brains = pulled.brains;
        identity = describeIdentity(pulled.brainCount, pulled.served ?? undefined);
      }
    }
  } catch (e) {
    const message = (e as Error).message;
    // A tool call with no working copy to fall back on must not go on to an empty
    // brain: the user would be told they have no memories. Nothing is created
    // here, so the next call pulls again. With a real working copy, the call is
    // served from it.
    const noBrain = !hasBrain() || standIns.has(brainDir);
    if (opts.requireBrain && noBrain) {
      console.error(`[connector] brain not loaded for ${path.basename(path.dirname(brainDir))}: ${message}`);
      throw new StoreUnavailableError(message === STORE_TIMED_OUT);
    }
    if (noBrain) standIns.add(brainDir); // the empty brain created below is a stand-in
    source = `${kind} (failed: ${message})`;
  }

  if (!hasBrain()) {
    initEmptyBrain(brainDir);
    if (source === "none" || source === "brain-cloud") source += " → empty-init";
  }
  return { source, memoryCount: readMemoryCount(brainDir), brainId, identity, brains };
}

/**
 * Sync a user's brain back to brain-cloud after a write (Phase 2). Repacks the
 * working copy and PUTs it to `/api/brains/{brainId}/sync` with the user's
 * Firebase token — mirrors the CLI's `brain cloud push`. No-op (returns pushed:
 * false) for the local/none providers or when we lack a brainId/token; the local
 * write already persisted in those cases.
 */
export async function syncBack(opts: { brainDir: string; brainId?: string; idToken?: string }): Promise<{ pushed: boolean; error?: string; conflict?: boolean; retryInMs?: number }> {
  recordBrainActivity(opts.brainDir); // a write is activity — keep the copy alive
  // The brain this copy came from wins over the session's: see PullState.
  const brainId = pullState.get(opts.brainDir)?.brainId ?? opts.brainId;
  if (!opts.idToken) return { pushed: false }; // local / none provider: nothing to push to
  // Logs name the working copy's owner only: never a token, never content.
  const who = path.basename(path.dirname(opts.brainDir));
  if (!brainId) {
    // Signed in, but the account has no brain in the store (its only brain was
    // deleted). The write cannot go anywhere, and saying nothing would lose it.
    console.error(`[connector] sync-back skipped for ${who}: the account has no brain in the store`);
    return {
      pushed: false,
      error: selfHosted()
        ? `this account has no brain in the store — ${SELF_HOSTED_FIRST_BRAIN}`
        : "this account has no brain in Brain Cloud — create one in the Brain Cloud app, then reconnect",
    };
  }
  // Pack into a private random temp dir (not a predictable /tmp name — defeats a
  // pre-planted-symlink swap on a shared host).
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "brain-push-"));
  const tmp = path.join(work, "brain.tar.gz");
  try {
    let p!: PushPace;
    // Answers with the body read, which the time limit covers too. When it runs out
    // the store may have taken the upload all the same: the next one is then a
    // conflict, and applying the writes again to a brain that has them changes nothing.
    const upload = async (gzip: true | { level: number }): Promise<{ res: Response; checksum: string | null; full?: string }> => {
      // Pack the brain (exclude any local-only sync/cloud state, like the CLI does).
      await tar.c(
        { gzip, file: tmp, cwd: opts.brainDir, portable: true, filter: notLocalState },
        ["."],
      );
      const archive = new Blob([fs.readFileSync(tmp)], { type: "application/gzip" });
      const form = new FormData();
      form.append("brain", archive, "brain.tar.gz");
      // Conditional upload (store contract 1.1): only replace the archive this
      // working copy was pulled from. If another device pushed in the meantime the
      // store answers 412 and nothing is overwritten. A store that predates 1.1
      // ignores these headers and behaves as before.
      const base = pullState.get(opts.brainDir)?.checksum ?? null;
      const precondition: Record<string, string> = base ? { "If-Match": `"${base}"` } : { "If-None-Match": "*" };
      // Looked up after packing: another upload of this copy may have started meanwhile.
      p = pace.get(opts.brainDir) ?? { lastAttemptAt: 0, backoffUntil: 0 };
      p.lastAttemptAt = Date.now();
      pace.set(opts.brainDir, p);
      return withStoreDeadline(async (signal) => {
        const res = await fetch(`${cloudApi()}/api/brains/${brainId}/sync`, {
          method: "PUT",
          headers: { Authorization: `Bearer ${opts.idToken}`, ...precondition },
          body: form,
          signal,
        });
        let said: { checksum?: string; code?: string; error?: string } = {};
        try { said = ((await res.json()) ?? {}) as typeof said; } catch (e) {
          if (signal.aborted) throw e; // else: the body is optional
        }
        // `full`: too large unpacked, whatever it is packed to.
        return { res, checksum: said.checksum ?? null, ...(said.code === "brain_full" ? { full: "this brain is full" } : {}) };
      }, uploadTimeoutMs(archive.size));
    };
    const light = !packTight.has(opts.brainDir);
    let { res, checksum, full } = await upload(light ? LIGHT_GZIP : true);
    if (res.status === 413 && light && !full) {
      packTight.add(opts.brainDir);
      ({ res, checksum, full } = await upload(true));
    }
    if (res.status === 412) {
      // The write is NOT marked dirty: the caller discards this working copy,
      // starts again from the store's current brain, and re-applies the write.
      return { pushed: false, conflict: true, error: "the store changed since this copy was pulled" };
    }
    if (res.status === 429) {
      // Rate-limited: wait as long as the store asks before uploading again, instead
      // of retrying on every call (each retry is another upload the limit counts).
      const wait = retryAfterMs(res);
      p.backoffUntil = Date.now() + wait;
      markDirty(opts.brainDir);
      console.error(`[connector] sync-back rate-limited for ${who}: upload answered 429, next upload in ${Math.round(wait / 1000)}s`);
      return { pushed: false, error: "sync upload 429", retryInMs: wait };
    }
    if (!res.ok) {
      // The write is in the local working copy but not the cloud — mark dirty so a
      // TTL re-pull won't clobber it before the next successful push / login.
      markDirty(opts.brainDir);
      if (res.status === 413) refusedForSize.add(opts.brainDir);
      console.error(`[connector] sync-back failed for ${who}: upload answered ${res.status}`);
      return { pushed: false, error: full ?? `sync upload ${res.status}` };
    }
    // The working copy now matches the cloud; record the new checksum so a TTL
    // re-pull right after a write sees "unchanged" and skips the download.
    markSynced(opts.brainDir, checksum);
    refusedForSize.delete(opts.brainDir);
    setSizeLimit(opts.brainDir, res.headers);
    return { pushed: true };
  } catch (e) {
    markDirty(opts.brainDir);
    console.error(`[connector] sync-back failed for ${who}: ${(e as Error).message}`);
    return { pushed: false, error: (e as Error).message };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** tar create filter: drop local-only sync/cloud state from the pushed bundle. */
function notLocalState(p: string): boolean {
  const top = p.replace(/^\.\//, "").split("/")[0];
  return top !== ".sync" && top !== ".cloud" && top !== ".local";
}

/**
 * Extract a brain bundle SAFELY. The bundle is user-supplied — it round-trips
 * through brain-cloud as an opaque blob — so a malicious archive could try to
 * escape `dest` via absolute paths, `..` traversal, or symlink members whose
 * target points outside the tree (the connector runs co-located with brain-cloud,
 * so an escape = cross-user tampering or reading the cloud's secrets). Defense in
 * depth:
 *   • paths are confined to `dest` (leading "/" stripped, ".." entries skipped)
 *     and nothing is written THROUGH a symlink (see writeEntries);
 *   • we DROP every entry that isn't a plain file or directory —
 *     a brain is only Markdown + JSON, so symlinks/hardlinks/devices are never
 *     legitimate and dropping them removes the symlink-traversal class entirely;
 *   • archived mode bits are ignored, so no setuid/setgid is ever restored.
 */
/** Where an unpack's time went: the size-check pass, then the write pass split into file-system calls and the rest (reading and parsing the archive). */
export interface UnpackStats {
  entries: number; files: number; checkMs: number; fsMs: number; parseMs: number;
  /** The files written, relative to the destination, folded (see foldPath). */
  written: Set<string>;
}

/** One name for every spelling a file system may take for the same file. */
const foldPath = (rel: string) => rel.normalize("NFC").toLowerCase();

/**
 * The files of a working copy that are not in the archive just unpacked over it.
 * The store's brain no longer has them: a memory that was forgotten, moved, or
 * erased for good somewhere else. State that belongs to this copy is left out.
 */
function leftoverFiles(brainDir: string, written: Set<string>): string[] {
  const out: string[] = [];
  if (fs.lstatSync(brainDir).isSymbolicLink()) return out; // a developer's own brain (ensureLocalLink): never touched
  const visit = (rel: string) => {
    for (const e of fs.readdirSync(path.join(brainDir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (!notLocalState(child)) continue;
      if (e.isDirectory()) visit(child);
      else if (!written.has(foldPath(child))) out.push(path.join(brainDir, child));
    }
  };
  visit("");
  return out;
}

export async function extractBrainTar(file: string, dest: string): Promise<UnpackStats> {
  const started = performance.now();
  // Bound what an archive may inflate to before writing any of it: working copies
  // live on a RAM-backed tmpfs shared by every user of this process.
  let bytes = 0, entries = 0;
  await tar.t({
    file,
    onReadEntry: (entry) => {
      entries++;
      bytes += entry.size || 0;
      // The body is not read: tar skips an unread body before the next entry.
    },
  });
  if (entries > MAX_ARCHIVE_ENTRIES || bytes > MAX_EXTRACTED_BYTES) {
    throw new Error(`brain archive too large (${entries} entries, ${bytes} bytes)`);
  }
  const checkMs = performance.now() - started;
  const wrote = await writeEntries(file, dest);
  const writeMs = performance.now() - started - checkMs;
  return { entries, files: wrote.files, checkMs, fsMs: wrote.fsMs, parseMs: writeMs - wrote.fsMs, written: wrote.written };
}

/**
 * Second pass of extractBrainTar: write the archive's plain files and directories
 * under `dest`.
 *
 * node-tar's own extractor spends about a millisecond a file on this host (a brain
 * of 2,000 files took 3 s to unpack, against under 0.2 s for the writes
 * themselves), so the archive is still parsed by node-tar but written here. What
 * this keeps from the extractor it replaces:
 *   - only File and Directory entries are written; links and devices are dropped;
 *   - a path is taken relative to `dest` (leading "/" stripped) and an entry with
 *     a ".." segment is skipped, so no entry names a path outside `dest`;
 *   - nothing is written through a symlink: every directory on the way is checked
 *     to be a real directory (a link or file in its place is removed first), and
 *     files are opened with O_NOFOLLOW;
 *   - archived permission bits are ignored; archived modification times are kept.
 * Bodies are streamed to disk as they are parsed, never held whole in memory.
 */
async function writeEntries(file: string, dest: string): Promise<{ files: number; fsMs: number; written: Set<string> }> {
  // Time spent inside file-system calls, for the pull timing line.
  let fsMs = 0, files = 0;
  const timed = <T>(f: () => T): T => { const t = performance.now(); try { return f(); } finally { fsMs += performance.now() - t; } };
  const root = fs.realpathSync(dest);
  const written = new Set<string>();
  const realDirs = new Set<string>([root]);
  const ensureDir = (dir: string): void => {
    if (realDirs.has(dir)) return;
    ensureDir(path.dirname(dir));
    const st = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) fs.unlinkSync(dir); // a file or link where a directory belongs
    if (!st || !st.isDirectory()) fs.mkdirSync(dir, { mode: 0o777 });
    realDirs.add(dir);
  };
  /** The entry's place under root, or null when its path must not be written. */
  const target = (entryPath: string): string | null => {
    if (entryPath.includes("\0")) return null;
    const segs = entryPath.split("/").filter((seg) => seg !== "" && seg !== ".");
    if (segs.length === 0 || segs.includes("..")) return null;
    return path.join(root, ...segs);
  };
  const openFile = (to: string): number => {
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW;
    try {
      return fs.openSync(to, flags, 0o666);
    } catch (e: any) {
      if (e?.code !== "ELOOP" && e?.code !== "EMLINK") throw e;
      fs.unlinkSync(to); // a link where the file belongs: replace it, never follow it
      return fs.openSync(to, flags, 0o666);
    }
  };

  // Read from disk in small chunks: decompression stays streaming, and each read
  // gives the event loop a turn, so other users' calls are served meanwhile.
  const input = fs.createReadStream(file, { highWaterMark: 256 * 1024 });
  try {
    for await (const entry of tar.entries(input as AsyncIterable<Uint8Array>)) {
      if (entry.type !== "File" && entry.type !== "Directory") continue; // the body is skipped unread
      const to = target(String(entry.path));
      if (!to) continue;
      if (entry.type === "Directory") { timed(() => ensureDir(to)); continue; }
      const fd = timed(() => { ensureDir(path.dirname(to)); return openFile(to); });
      files++;
      written.add(foldPath(path.relative(root, to).split(path.sep).join("/")));
      try {
        for await (const chunk of entry.body) timed(() => fs.writeSync(fd, chunk));
        if (entry.mtime) { const mtime = entry.mtime; timed(() => fs.futimesSync(fd, mtime, mtime)); }
      } finally {
        timed(() => fs.closeSync(fd));
      }
    }
  } finally {
    input.destroy();
  }
  return { files, fsMs, written };
}

/** Read a response body, refusing it once it passes `max` bytes (declared or actual). */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers?.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) throw new Error(`brain archive too large (${declared} bytes)`);
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > max) throw new Error(`brain archive too large (${buf.byteLength} bytes)`);
    return buf;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength;
    if (total > max) throw new Error(`brain archive too large (over ${max} bytes)`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function ensureLocalLink(brainDir: string, src: string) {
  if (fs.existsSync(path.join(brainDir, "index.json"))) return; // already present/linked
  fs.mkdirSync(path.dirname(brainDir), { recursive: true });
  if (fs.existsSync(brainDir)) fs.rmSync(brainDir, { recursive: true, force: true });
  fs.symlinkSync(path.resolve(src.replace(/^~(?=\/|$)/, os.homedir())), brainDir);
}

/**
 * Pull the account's served brain (the user's choice, else the oldest) into
 * `brainDir`. Returns the brain id plus
 * the total brain count and the served brain's checksum (the count drives the
 * identity-hygiene signal; the checksum drives cheap freshness checks). An account
 * with NO brain is a normal state (new user, or wrong account signed in) — we
 * return `{ brainId: null, brainCount: 0 }` rather than throwing, so the caller can
 * empty-init and tell the user, instead of treating it as a hard failure.
 *
 * If `skipIfChecksum` is provided and matches the canonical brain's current cloud
 * checksum, the (potentially large) download is skipped — the local copy is already
 * up to date. This is what makes the TTL re-pull cheap: the common case is one list
 * call and no download.
 */
async function pullFromBrainCloud(
  brainDir: string,
  idToken: string,
  skipIfChecksum?: string | null,
  choice?: string,
  signupClient?: string,
): Promise<{ brainId: string | null; brainCount: number; checksum: string | null; downloaded: boolean; served: CloudBrain | null; brains: CloudBrain[] }> {
  const headers = { Authorization: `Bearer ${idToken}` };
  const t0 = performance.now();
  const { brains, headers: answered } = await askForBrains(idToken, signupClient);
  const listMs = performance.now() - t0;
  setSizeLimit(brainDir, answered);
  if (brains.length === 0) return { brainId: null, brainCount: 0, checksum: null, downloaded: false, served: null, brains };
  const served = servedBrain(brains, choice);
  const brainId = served.id;
  const checksum = served.checksum ?? null;

  // The working copy belongs to another brain (the user switched): drop it, so
  // nothing of that brain is shown here or pushed into this one.
  const previous = pullState.get(brainDir)?.brainId;
  if (previous && previous !== brainId) {
    fs.rmSync(brainDir, { recursive: true, force: true });
    pullState.delete(brainDir);
    refusedForSize.delete(brainDir);
  }

  // Unchanged since our last pull/push → nothing to download (cheap freshness check).
  // Only when this copy came from the same brain: a checksum match across brains
  // would be a coincidence of identical archives, but never skip on it.
  const sameBrain = pullState.get(brainDir)?.brainId === brainId;
  if (sameBrain && skipIfChecksum != null && checksum != null && skipIfChecksum === checksum) {
    return { brainId, brainCount: brains.length, checksum, downloaded: false, served, brains };
  }

  // The deadline covers the answer and its body: a download that stalls halfway
  // is given up on like one that never starts. Nothing is unpacked until the
  // whole archive is here, so giving up leaves the working copy as it was.
  const archive = await withStoreDeadline(async (signal) => {
    const dl = await fetch(`${cloudApi()}/api/brains/${brainId}/sync`, { headers, signal });
    // A brain that exists but has never been pushed to has no archive yet. That is
    // a new user, not an outage: there is simply nothing to download.
    if (dl.status === 404 && checksum == null) return null;
    if (!dl.ok) throw new Error(`sync download ${dl.status}`);
    return readCapped(dl, MAX_ARCHIVE_BYTES);
  });
  if (!archive) return { brainId, brainCount: brains.length, checksum: null, downloaded: false, served, brains };
  // Stage the download in a private random temp dir, then extract through the
  // hardened extractor (see extractBrainTar) into the user's brain dir.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "brain-pull-"));
  const tmp = path.join(work, "brain.tar.gz");
  try {
    const downloadMs = performance.now() - t0 - listMs;
    fs.writeFileSync(tmp, archive);
    fs.mkdirSync(brainDir, { recursive: true });
    const unpack = await extractBrainTar(tmp, brainDir);
    // Where a cold pull's time went. Names the working copy's owner and sizes only:
    // never a token, never content.
    const ms = (n: number) => Math.round(n);
    console.log(
      `[connector] pull ${path.basename(path.dirname(brainDir))} list=${ms(listMs)}ms download=${ms(downloadMs)}ms ` +
      `unpack=${ms(performance.now() - t0 - listMs - downloadMs)}ms (check=${ms(unpack.checkMs)}ms parse=${ms(unpack.parseMs)}ms fs=${ms(unpack.fsMs)}ms) ` +
      `total=${ms(performance.now() - t0)}ms bytes=${archive.byteLength} entries=${unpack.entries} files=${unpack.files}`,
    );
    // What the brain no longer has leaves the copy too: the next write uploads
    // the whole copy, and would put an erased memory's text back into the store.
    // A write on its way has files the store's brain does not have yet. Then
    // nothing is removed, and no checksum is kept: the copy counts as outdated,
    // so its upload is refused, and the write is applied again to a fresh copy.
    const left = leftoverFiles(brainDir, unpack.written);
    if (left.length > 0 && (writing.has(brainDir) || hasUnsyncedWrite(brainDir))) {
      return { brainId, brainCount: brains.length, checksum: null, downloaded: true, served, brains };
    }
    for (const f of left) fs.rmSync(f, { force: true });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return { brainId, brainCount: brains.length, checksum, downloaded: true, served, brains };
}

function initEmptyBrain(brainDir: string) {
  const now = new Date().toISOString();
  fs.mkdirSync(brainDir, { recursive: true });
  for (const c of ["professional", "personal", "social", "family", "_consolidated"]) {
    fs.mkdirSync(path.join(brainDir, c), { recursive: true });
    fs.writeFileSync(path.join(brainDir, c, "_meta.json"), JSON.stringify({ category: c, created: now, memory_count: 0, subcategories: [] }));
  }
  fs.mkdirSync(path.join(brainDir, "_archived"), { recursive: true });
  fs.writeFileSync(path.join(brainDir, "index.json"), JSON.stringify({
    version: 2, created: now, last_updated: now, memory_count: 0, memories: {},
    config: { max_depth: 6, consolidation_threshold: 0.3, association_config: { spreading_activation_depth: 2, spreading_activation_decay: 0.5 } },
  }));
  fs.writeFileSync(path.join(brainDir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(brainDir, "contexts.json"), '{"version":1,"sessions":[]}');
  fs.writeFileSync(path.join(brainDir, "review-queue.json"), '{"version":1,"items":[]}');
  fs.writeFileSync(path.join(brainDir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
  // Build a valid (empty) search index via the real engine so recall never errors.
  try { execFileSync(process.execPath, [RECALL_BIN, "--reindex"], { env: { ...process.env, BRAIN_DIR: brainDir }, timeout: ENGINE_TIMEOUT_MS, killSignal: "SIGKILL" }); } catch { /* best-effort */ }
}

function readMemoryCount(brainDir: string): number {
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(brainDir, "index.json"), "utf-8"));
    return idx.memory_count ?? Object.keys(idx.memories ?? {}).length;
  } catch { return 0; }
}
