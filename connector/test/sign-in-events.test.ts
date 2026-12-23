// Reports about app sign-ins to the store (src/sign-in-events.ts). What must hold:
//   ① without a secret nothing is kept, nothing is sent and the question route does not exist;
//   ② a sign-in is reported once, with the app's host, and never a token or an address;
//   ③ a sign-in the provider ended is reported once, also when two renewals meet the refusal;
//   ④ a refusal that did not end the sign-in is not reported;
//   ⑤ a store that is down costs nothing: the report waits, survives a restart and arrives later;
//   ⑥ only the store, with the secret, may ask who is signed in, and a sign-in that ended does not count;
//   ⑦ what waits is bounded.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { addSignInEvent, createRefreshGrant, initOAuthState, pendingSignInEvents, putClient } from "../src/persist.js";
import { deliverSignInEvents, reportedApp } from "../src/sign-in-events.js";

const SECRET = "s".repeat(40);
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const b64url = (b: Buffer) => b.toString("base64url");
const log = (s: string) => console.log(`  ${s}`);
const later = () => new Promise((r) => setTimeout(r, 60));

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-events-"));
  for (const k of ["NODE_ENV", "FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "CONNECTOR_EVENTS_SECRET"]) delete process.env[k];
  process.env.CONNECTOR_BRAIN_BASE = path.join(work, "copies");
  process.env.CONNECTOR_DEV_AUTH = "1";
  const state = { dir: path.join(work, "state"), key: crypto.randomBytes(32).toString("hex") };
  initOAuthState(state);

  // The store: remembers what it was told, answers what the test wants.
  const got: { auth?: string; events: any[] }[] = [];
  let storeStatus = 200;
  const store = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      if (req.url === "/internal/sign-ins") {
        got.push({ auth: req.headers.authorization, events: JSON.parse(body).events });
        res.writeHead(storeStatus).end("{}");
      } else res.writeHead(404).end("{}");
    });
  }).listen(0);
  await new Promise((r) => store.once("listening", r));
  process.env.BRAIN_CLOUD_API_URL = `http://localhost:${(store.address() as import("node:net").AddressInfo).port}`;

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
  const realFetch = globalThis.fetch;

  const token = async (params: Record<string, string>) => {
    const res = await realFetch(`${base}/token`, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString(),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const reg: any = await (await realFetch(`${base}/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "Claude" }),
  })).json();
  const signIn = async () => {
    const verifier = b64url(crypto.randomBytes(32));
    const url = new URL(`${base}/authorize`);
    url.search = new URLSearchParams({
      response_type: "code", client_id: reg.client_id, redirect_uri: redirectUri, state: "s", resource: `${base}/mcp`, scope: "brain.read",
      code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    }).toString();
    const code = new URL((await realFetch(url, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
    const r = await token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: reg.client_id, code_verifier: verifier, resource: `${base}/mcp` });
    assert.equal(r.status, 200);
    return r.body;
  };
  const since = Date.now() - 3 * 24 * 3600_000;
  const grantOf = (userId: string, familyId = "fam_" + crypto.randomUUID()) => createRefreshGrant({
    familyId, clientId: reg.client_id, userId, scope: "brain.read", aud: `${base}/mcp`, fbRefreshToken: "fb-secret",
    exp: Date.now() + 60_000, createdAt: since, lastUsedAt: Date.now(),
  });
  /** Renewals, at the same moment, while Google answers like this. */
  const renew = async (tokens: string[], message: string) => {
    Object.assign(process.env, { FIREBASE_API_KEY: "k", FIREBASE_AUTH_DOMAIN: "x.test", FIREBASE_PROJECT_ID: "x" });
    globalThis.fetch = (async (url: any, init?: any) => String(url).startsWith("https://securetoken.googleapis.com/")
      ? new Response(JSON.stringify({ error: { message } }), { status: 400 }) : realFetch(url, init)) as typeof fetch;
    try {
      return await Promise.all(tokens.map((t) => token({ grant_type: "refresh_token", refresh_token: t, client_id: reg.client_id })));
    } finally {
      globalThis.fetch = realFetch;
      for (const k of ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID"]) delete process.env[k];
    }
  };
  const ask = (secret: string | null, body: unknown) => realFetch(`${base}/internal/live-sign-ins`, {
    method: "POST", headers: { "content-type": "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify(body),
  });

  try {
    // ① off
    await signIn();
    await renew([grantOf("brain_off")], "TOKEN_EXPIRED");
    await later();
    assert.deepEqual(pendingSignInEvents(), []);
    assert.equal(got.length, 0);
    assert.equal((await ask(SECRET, { users: [] })).status, 404);
    process.env.CONNECTOR_EVENTS_SECRET = "too short";
    assert.equal((await ask("too short", { users: [] })).status, 404, "a short secret is no secret");
    await signIn();
    assert.deepEqual(pendingSignInEvents(), []);
    log("① no secret: nothing kept, nothing sent, no route");

    // ② a sign-in
    process.env.CONNECTOR_EVENTS_SECRET = SECRET;
    const before = Date.now();
    const tokens = await signIn();
    await later();
    assert.equal(got.length, 1);
    assert.equal(got[0].auth, `Bearer ${SECRET}`);
    const [ev] = got[0].events;
    assert.deepEqual(Object.keys(ev).sort(), ["app", "at", "id", "kind", "user"]);
    assert.equal(ev.kind, "signed-in");
    assert.equal(ev.app, "claude.ai");
    assert.match(ev.user, /^brain_/);
    assert.ok(ev.at >= before && ev.at <= Date.now());
    for (const secret of [tokens.access_token, tokens.refresh_token]) assert.ok(!JSON.stringify(got).includes(secret));
    assert.deepEqual(pendingSignInEvents(), [], "taken off the list once the store has it");
    const renewed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: reg.client_id });
    assert.equal(renewed.status, 200);
    await later();
    assert.equal(got.length, 1, "a renewal is not a sign-in");
    log("② a sign-in is reported once, without anything secret");

    // ③ an ending, met by two renewals at once
    const twice = grantOf("brain_ended");
    const answers = await renew([twice, twice], "TOKEN_EXPIRED");
    assert.deepEqual(answers.map((a) => a.status), [400, 400]);
    await later();
    const ended = got.slice(1).flatMap((g) => g.events);
    assert.ok(ended.length >= 1);
    assert.equal(new Set(ended.map((e) => e.id)).size, 1, "one id, so the store keeps one");
    assert.deepEqual(Object.keys(ended[0]).sort(), ["app", "at", "code", "id", "kind", "since", "user"]);
    assert.deepEqual([ended[0].kind, ended[0].app, ended[0].code, ended[0].user, ended[0].since], ["ended", "claude.ai", "TOKEN_EXPIRED", "brain_ended", since]);
    // The person has the same app on a second device, signed in before anything was reported:
    // the store hears of that sign-in too, or it would call the app disconnected.
    got.length = 0;
    const old = grantOf("brain_two");
    createRefreshGrant({
      familyId: "fam_second", clientId: reg.client_id, userId: "brain_two", scope: "brain.read", aud: `${base}/mcp`, fbRefreshToken: "fb-secret",
      exp: Date.now() + 60_000, createdAt: since + 5000, lastUsedAt: Date.now(),
    });
    await renew([old], "TOKEN_EXPIRED");
    await later();
    assert.deepEqual(got.flatMap((g) => g.events).map((e) => [e.id.startsWith("ended:") ? "ended" : e.id, e.kind, e.at === since + 5000]),
      [["in:fam_second", "signed-in", true], ["ended", "ended", false]]);
    log("③ an ended sign-in is reported under one id");

    // ④ a fault of ours is no ending
    const n = got.length;
    const [kept] = await renew([grantOf("brain_kept")], "API key not valid. Please pass a valid API key.");
    assert.equal(kept.status, 503);
    await later();
    assert.equal(got.length, n);
    log("④ a refusal that ended nothing is not reported");

    // ⑤ the store is down, and the connector restarts meanwhile
    storeStatus = 503;
    await renew([grantOf("brain_waits")], "USER_DISABLED");
    await later();
    assert.equal(pendingSignInEvents().length, 1);
    initOAuthState(state); // a restart
    assert.equal(pendingSignInEvents().length, 1, "the report survives a restart");
    storeStatus = 200;
    got.length = 0;
    await deliverSignInEvents();
    assert.deepEqual(got.flatMap((g) => g.events).map((e) => [e.user, e.code]), [["brain_waits", "USER_DISABLED"]]);
    assert.deepEqual(pendingSignInEvents(), []);
    log("⑤ a report waits for the store, across a restart");

    // ⑥ who is signed in
    grantOf("brain_live");
    for (const wrong of [null, "x".repeat(40), SECRET + "x"]) assert.equal((await ask(wrong, { users: ["brain_live"] })).status, 401);
    const live = await ask(SECRET, { users: ["brain_live", "brain_ended", "brain_nobody"] });
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { newest: { brain_live: since }, waiting: 0 });
    for (const bad of [{}, { users: "brain_live" }, { users: [1] }, { users: Array(1001).fill("brain_x") }]) assert.equal((await ask(SECRET, bad)).status, 400);
    createRefreshGrant({
      familyId: "fam_over", clientId: reg.client_id, userId: "brain_over", scope: "brain.read", aud: `${base}/mcp`, fbRefreshToken: "fb-secret",
      exp: Date.now() - 1000, createdAt: since, lastUsedAt: since,
    });
    // A report on its own is on disk at once, and the store is told that it does not have it yet.
    storeStatus = 503;
    addSignInEvent({ id: "in:fam_alone", kind: "signed-in", user: "brain_alone", app: "claude.ai", at: since });
    initOAuthState(state);
    assert.deepEqual(await (await ask(SECRET, { users: ["brain_over"] })).json(), { newest: {}, waiting: 1 }, "an expired sign-in does not count");
    log("⑥ the store can ask who is signed in; nobody else can");

    // Two apps of one company share a host, but are two sign-ins to a person.
    const named = (name: string, redirect: string) => { const id = crypto.randomUUID(); putClient(id, { redirectUris: [redirect], name }); return id; };
    for (const [clientId, app] of [
      ["https://chatgpt.com/oauth/client.json", "chatgpt.com"],
      ["https://chatgpt.com/oauth/codex/client.json", "codex"],
      ["https://claude.ai/oauth/mcp-oauth-client-metadata", "claude.ai"],
      ["https://claude.ai/oauth/claude-code-client-metadata", "claude-code"],
      ["https://example.com/oauth/codex/client.json", "example.com"],
      [named("Claude Code (brain)", "https://claude.ai/api/mcp/auth_callback"), "claude-code"],
      [named("Claude", "https://claude.ai/api/mcp/auth_callback"), "claude.ai"],
      [named("Claude Code", "https://example.com/back"), "example.com"],
      [named("Codex", "http://127.0.0.1:1455/back"), "codex.localhost"],
      [named("Cursor", "https://www.cursor.com/back"), "www.cursor.com"],
    ]) assert.equal(reportedApp({ clientId }), app, clientId);
    log("⑥ Codex and Claude Code are told apart from ChatGPT and Claude");

    // ⑦ a store that never answers does not fill the disk: the newest 5000 are kept
    const quiet = console.error;
    console.error = () => {};
    fs.writeFileSync(path.join(work, "file"), "");
    assert.equal(initOAuthState({ ...state, dir: path.join(work, "file", "no") }).persistent, false); // in memory: 5000 writes take too long here
    console.error = quiet;
    for (let i = 0; i <= 5000; i++) addSignInEvent({ id: `in:${i}`, kind: "signed-in", user: "brain_x", app: "", at: since });
    assert.deepEqual([pendingSignInEvents().length, pendingSignInEvents()[0].id, pendingSignInEvents().at(-1)!.id], [5000, "in:1", "in:5000"]);
    log("⑦ at most 5000 reports wait, the newest ones");

    console.log("\n✅ SIGN-IN EVENTS: reported once, never lost, off by default.");
  } finally {
    globalThis.fetch = realFetch;
    srv.close(); store.close();
    initOAuthState({ dir: null });
  }
}

main().catch((e) => { console.error("\n❌ sign-in events test failed:", e); process.exit(1); });
