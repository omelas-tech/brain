// Tells the store when an app signs in, and when the identity provider ends a
// sign-in, so the store can show a person that an app is no longer connected.
// Off unless CONNECTOR_EVENTS_SECRET is set (32 characters or more, the same
// value at the store).
//
// A report holds the opaque user id, the app's host, times and the provider's
// code: no token, no address. It waits in the OAuth state file until the store
// has confirmed it, so neither an outage nor a restart loses one. The store can
// get a report twice; its id says that it is the same one.

import crypto from "node:crypto";
import type { Express, Request, Response } from "express";

import {
  addSignInEvent, dropSignInEvents, getClient, liveGrantsOf, newestLiveSignIns, pendingSignInEvents,
  type RefreshGrant,
} from "./persist.js";
import { signupClientOf } from "./store.js";

const BATCH = 100;
const RETRY_MS = 60_000;
const MAX_USERS = 1000; // in one question

function secret(): string | null {
  const s = process.env.CONNECTOR_EVENTS_SECRET ?? "";
  return s.length >= 32 ? s : null;
}
const url = () => (process.env.BRAIN_CLOUD_API_URL || "https://api.brainmemory.ai").replace(/\/$/, "") + "/internal/sign-ins";

/** The host that names the app a sign-in belongs to ("" when it has none). */
export function appOf(grant: Pick<RefreshGrant, "clientId">): string {
  const client = getClient(grant.clientId);
  return signupClientOf(client?.redirectUris[0] ?? grant.clientId, client?.name);
}

/**
 * The app as a report names it: its host, except where two apps of one company
 * share a host and a person signs in to each of them on its own.
 */
export function reportedApp(grant: Pick<RefreshGrant, "clientId">): string {
  const host = appOf(grant);
  const name = getClient(grant.clientId)?.name ?? "";
  if (host === "chatgpt.com" && grant.clientId.startsWith("https://chatgpt.com/oauth/codex/")) return "codex";
  if (host === "claude.ai" && (grant.clientId.startsWith("https://claude.ai/oauth/claude-code") || name.startsWith("Claude Code"))) return "claude-code";
  return host;
}

const addSignIn = (grant: RefreshGrant) =>
  addSignInEvent({ id: `in:${grant.familyId}`, kind: "signed-in", user: grant.userId, app: reportedApp(grant), at: grant.createdAt });

/** An app has just signed in. */
export function reportSignIn(grant: RefreshGrant): void {
  if (!secret()) return;
  addSignIn(grant);
  void deliverSignInEvents();
}

/** The identity provider has ended a sign-in. */
export function reportEnded(grant: RefreshGrant, code: string): void {
  if (!secret()) return;
  // The person's other sign-ins first: the store may not know those from before
  // reports were on, and would call an app gone that works on a second device.
  for (const g of liveGrantsOf(grant.userId)) if (g.familyId !== grant.familyId) addSignIn(g);
  addSignInEvent({ id: `ended:${grant.familyId}`, kind: "ended", user: grant.userId, app: reportedApp(grant), at: Date.now(), since: grant.createdAt, code });
  void deliverSignInEvents();
}

let running: Promise<void> | null = null;
let failing = false;

/** Send what waits. Never throws; what the store did not confirm stays for the next try. */
export function deliverSignInEvents(): Promise<void> {
  return (running ??= deliver().finally(() => { running = null; }));
}

async function deliver(): Promise<void> {
  const key = secret();
  if (!key) return;
  for (;;) {
    const events = pendingSignInEvents().slice(0, BATCH);
    if (!events.length) return;
    let problem = "";
    try {
      const res = await fetch(url(), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(15_000),
      });
      await res.body?.cancel();
      if (!res.ok) problem = `status ${res.status}`;
    } catch (e) {
      problem = (e as Error).message;
    }
    if (problem) {
      if (!failing) console.error(`[connector] sign-in reports wait, the store did not take them: ${problem}`);
      failing = true;
      return;
    }
    if (failing) console.log("[connector] sign-in reports reach the store again");
    failing = false;
    dropSignInEvents(events.map((e) => e.id));
  }
}

/** Try again every minute for as long as something waits. */
export function startSignInReports(): boolean {
  if (!secret()) {
    if (process.env.CONNECTOR_EVENTS_SECRET) console.error("[connector] CONNECTOR_EVENTS_SECRET needs 32 characters or more: sign-in reports stay off");
    return false;
  }
  void deliverSignInEvents();
  setInterval(() => void deliverSignInEvents(), RETRY_MS).unref();
  return true;
}

const digest = (s: string) => crypto.createHash("sha256").update(s).digest();

/**
 * The store asks when each of these users last signed in, counting only
 * sign-ins that still work. `waiting` is how many reports it does not have yet.
 */
export function registerSignInRoutes(app: Express): void {
  app.post("/internal/live-sign-ins", (req: Request, res: Response) => {
    const key = secret();
    if (!key) { res.status(404).json({ error: "not_found" }); return; }
    if (!crypto.timingSafeEqual(digest(req.headers.authorization ?? ""), digest(`Bearer ${key}`))) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const users = req.body?.users;
    if (!Array.isArray(users) || users.length > MAX_USERS || !users.every((u) => typeof u === "string")) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    res.json({ newest: newestLiveSignIns(users), waiting: pendingSignInEvents().length });
  });
}
