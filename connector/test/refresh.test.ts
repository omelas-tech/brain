// Refresh-token grant: the fix for "claude.ai makes me log in every hour".
//
// Proves ① the token response carries a refresh_token and the metadata advertises
// the grant, ② a refresh silently mints a working access token and ROTATES the
// refresh token, ③ an in-grace replay (burst race) gets the SAME successor back,
// ④ a post-grace replay is treated as theft — the whole family dies, ⑤ refresh
// tokens are client-bound, ⑥ grants + the DCR client registry survive a process
// restart (deploys no longer log users out), ⑧ when Google refuses a renewal the
// journal names Google's code, and nothing else of its answer, ⑨ only Google's own
// word that a sign-in is over ends it: a wrong key of ours, an unknown refusal or
// an unreadable answer keeps it, and the next renewal works.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import { createApp } from "../src/server.js";
import { createRefreshGrant, initOAuthState } from "../src/persist.js";

const b64url = (b: Buffer) => b.toString("base64url");
const redirectUri = "https://claude.ai/api/mcp/auth_callback";

async function tokenRequest(base: string, params: Record<string, string>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.json() };
}

/** Full headless auth-code dance (dev stub) → token response body. */
async function login(base: string, clientId: string): Promise<any> {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const authUrl = new URL(`${base}/authorize`);
  authUrl.search = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri,
    code_challenge: challenge, code_challenge_method: "S256",
    resource: `${base}/mcp`, scope: "brain.read brain.write", state: "s",
  }).toString();
  const authRes = await fetch(authUrl, { redirect: "manual" });
  assert.equal(authRes.status, 302, "authorize redirects");
  const code = new URL(authRes.headers.get("location")!).searchParams.get("code")!;
  assert.ok(code, "auth code issued");
  const { status, body } = await tokenRequest(base, {
    grant_type: "authorization_code", code, redirect_uri: redirectUri,
    client_id: clientId, code_verifier: verifier, resource: `${base}/mcp`,
  });
  assert.equal(status, 200, "token exchange succeeds");
  return body;
}

async function mcpStatus(base: string, accessToken: string): Promise<number> {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } },
    }),
  });
  res.body?.cancel().catch(() => {});
  return res.status;
}

async function main() {
  process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-refresh-store-"));
  process.env.CONNECTOR_DEV_AUTH = "1"; // headless dev login — no Firebase in tests
  delete process.env.NODE_ENV;
  delete process.env.FIREBASE_API_KEY;
  delete process.env.FIREBASE_AUTH_DOMAIN;
  delete process.env.FIREBASE_PROJECT_ID;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-oauth-state-"));
  initOAuthState({ dir: stateDir });

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const base = `http://localhost:${port}`;
  const log = (s: string) => console.log(`  ${s}`);

  try {
    // ① metadata advertises the refresh grant; login returns a refresh token
    const asm: any = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.ok(asm.grant_types_supported.includes("refresh_token"), "AS metadata advertises refresh_token");
    const reg: any = await (await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri] }),
    })).json();
    const tok1 = await login(base, reg.client_id);
    assert.ok(tok1.access_token && tok1.refresh_token, "token response has access + refresh");
    assert.equal(tok1.expires_in, 3600);
    log(`① login → access + refresh token (expires_in ${tok1.expires_in})`);

    // ② silent renewal: refresh → NEW access token that works, NEW refresh token
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (...x: unknown[]) => { lines.push(x.join(" ")); realLog(...x); };
    const r1 = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: tok1.refresh_token, client_id: reg.client_id,
    });
    console.log = realLog;
    assert.equal(lines.filter((l) => /^\[connector\] renewed \S+ client=[a-z0-9.-]+$/.test(l)).length, 1, "one line per renewal, naming the app's host");
    assert.equal(r1.status, 200, `refresh succeeds (got ${r1.status}: ${JSON.stringify(r1.body)})`);
    assert.ok(r1.body.access_token && r1.body.access_token !== tok1.access_token, "fresh access token");
    assert.ok(r1.body.refresh_token && r1.body.refresh_token !== tok1.refresh_token, "refresh token rotated");
    assert.notEqual(await mcpStatus(base, r1.body.access_token), 401, "refreshed access token accepted by /mcp");
    log(`② refresh → new working access token, rotated refresh token`);

    // ③ replaying the rotated token WITHIN the grace window is a benign burst
    // race (concurrent refresh / lost response) → SAME successor, no punishment
    const graceReplay = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: tok1.refresh_token, client_id: reg.client_id,
    });
    assert.equal(graceReplay.status, 200, "in-grace replay succeeds");
    assert.equal(graceReplay.body.refresh_token, r1.body.refresh_token, "in-grace replay returns the SAME successor");
    assert.notEqual(await mcpStatus(base, graceReplay.body.access_token), 401, "in-grace replay access token works");
    log(`③ in-grace replay → same successor token, family intact`);

    // ④ PAST the grace window a replay is the OAuth 2.1 theft signal → family kill
    process.env.CONNECTOR_REFRESH_GRACE_MS = "1";
    await new Promise((r) => setTimeout(r, 25));
    const replay = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: tok1.refresh_token, client_id: reg.client_id,
    });
    assert.equal(replay.status, 400);
    assert.equal(replay.body.error, "invalid_grant", "post-grace replay rejected");
    assert.match(replay.body.error_description, /Existing access tokens remain valid until they expire \(up to one hour\)/);
    assert.notEqual(await mcpStatus(base, r1.body.access_token), 401, "existing access is valid for its remaining lifetime");
    const afterReplay = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: r1.body.refresh_token, client_id: reg.client_id,
    });
    assert.equal(afterReplay.body.error, "invalid_grant", "successor token revoked with its family");
    delete process.env.CONNECTOR_REFRESH_GRACE_MS;
    log(`④ post-grace replay → invalid_grant + family revoked`);

    // wrong client can't use a refresh token it didn't get
    const tok2 = await login(base, reg.client_id);
    const other: any = await (await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri] }),
    })).json();
    const cross = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: tok2.refresh_token, client_id: other.client_id,
    });
    assert.equal(cross.body.error, "invalid_grant", "refresh token is client-bound");
    const unknown = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: tok2.refresh_token, client_id: "client_someone-else",
    });
    assert.equal(unknown.status, 401, "an unregistered client is refused at the token endpoint");
    assert.equal(unknown.body.error, "invalid_client");
    log(`⑤ client binding enforced on refresh`);

    // ⑥ restart simulation: reload state from disk → client registry AND grants live on
    assert.ok(fs.existsSync(path.join(stateDir, "oauth-state.json")), "state persisted to disk");
    initOAuthState({ dir: stateDir }); // wipes in-memory maps, reloads the file
    const tok3 = await login(base, reg.client_id); // same client_id — registry survived
    const r3 = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: tok3.refresh_token, client_id: reg.client_id,
    });
    assert.equal(r3.status, 200, "grant minted before 'restart' still refreshes after reload");
    initOAuthState({ dir: stateDir }); // restart again — the ROTATED grant also survived
    const r4 = await tokenRequest(base, {
      grant_type: "refresh_token", refresh_token: r3.body.refresh_token, client_id: reg.client_id,
    });
    assert.equal(r4.status, 200, "rotated grant survives a second restart");
    log(`⑥ restart → client registration + refresh grants survive (no forced re-login)`);

    // ⑦ an access token issued before a restart still works after it (ChatGPT does
    // not refresh on a 401, so a lost token meant a "reconnect" prompt on every
    // deploy), and neither the token nor the identity token is on disk in the clear
    const access = r4.body.access_token;
    initOAuthState({ dir: stateDir });
    assert.notEqual(await mcpStatus(base, access), 401, "access token survives a restart");
    assert.equal(await mcpStatus(base, "at_not-a-real-token"), 401, "an unknown token is still refused");
    const onDisk = fs.readFileSync(path.join(stateDir, "oauth-state.json"), "utf-8");
    assert.ok(!onDisk.includes(access), "access token is stored hashed, not in the clear");
    assert.ok(!/"idToken"\s*:/.test(onDisk), "identity token is never written unencrypted");
    const state = JSON.parse(onDisk);
    for (const h of Object.keys(state.sessions)) state.sessions[h].exp = Date.now() - 1000;
    fs.writeFileSync(path.join(stateDir, "oauth-state.json"), JSON.stringify(state));
    initOAuthState({ dir: stateDir });
    assert.equal(await mcpStatus(base, access), 401, "a token that expired while the server was down is not restored");
    log(`⑦ restart → live access tokens survive (stored hashed), expired ones do not`);

    // ⑧ Google refuses the credential: the login ends, and the journal line carries
    // Google's code. Text that is not a code is never copied, whatever it holds.
    Object.assign(process.env, { FIREBASE_API_KEY: "k", FIREBASE_AUTH_DOMAIN: "x.test", FIREBASE_PROJECT_ID: "x" });
    const realFetch = globalThis.fetch;
    const USER = "brain_refusedrenew";
    const newGrant = (secret: string) => createRefreshGrant({
      familyId: crypto.randomUUID(), clientId: reg.client_id, userId: USER, scope: "brain.read",
      aud: `${base}/mcp`, fbRefreshToken: secret, exp: Date.now() + 60_000, createdAt: Date.now(), lastUsedAt: Date.now(),
    });
    /** One renewal while Google answers like this. */
    const renewWith = async (token: string, secret: string, status: number, answer: string) => {
      globalThis.fetch = (async (url: any, init?: any) =>
        String(url).startsWith("https://securetoken.googleapis.com/") ? new Response(answer, { status }) : realFetch(url, init)) as typeof fetch;
      const seen: string[] = [];
      const keep = { log: console.log, error: console.error };
      console.log = console.error = (...x: unknown[]) => { seen.push(x.join(" ")); };
      try {
        const res = await tokenRequest(base, { grant_type: "refresh_token", refresh_token: token, client_id: reg.client_id });
        assert.ok(!seen.join("\n").includes(secret), "the credential is not in the journal");
        return { ...res, seen: seen.filter((l) => l.includes(USER) && l.includes("identity provider")) };
      } finally {
        Object.assign(console, keep);
        globalThis.fetch = realFetch;
      }
    };
    const google = (message: unknown) => JSON.stringify({ error: { code: 400, message, status: "INVALID_ARGUMENT" } });
    const ended = `[connector] refresh for ${USER} refused by identity provider — family revoked reason=`;
    for (const [message, reason] of [
      ["TOKEN_EXPIRED", "TOKEN_EXPIRED"],
      ["USER_DISABLED", "USER_DISABLED"],
      ["USER_NOT_FOUND", "USER_NOT_FOUND"],
      ["INVALID_REFRESH_TOKEN : for someone@example.com", "INVALID_REFRESH_TOKEN"],
    ] as const) {
      const secret = `fb-secret-${crypto.randomUUID()}`;
      const token = newGrant(secret);
      const r = await renewWith(token, secret, 400, google(message));
      assert.equal(r.status, 400);
      assert.equal(r.body.error, "invalid_grant");
      const gone = reason === "USER_DISABLED" || reason === "USER_NOT_FOUND";
      const told = gone ? "Your sign-in ended. Reconnect Brain Memory." : "Your sign-in ended. Reconnect Brain Memory. Your memories are safe.";
      assert.equal(r.body.error_description, told, "the app's answer says what to do, and does not carry the code");
      assert.deepEqual(r.seen, [ended + reason]);
      const again = await renewWith(token, secret, 200, JSON.stringify({ id_token: "t", refresh_token: "r" }));
      assert.equal(again.body.error, "invalid_grant", `${reason}: the login stays ended`);
      assert.equal(again.body.error_description, told, `${reason}: an app that asks again gets the same answer`);
    }
    log(`⑧ refused renewal → the login ends, Google's code in the journal, nothing else of its answer`);

    // ⑨ Anything else is a fault of ours or of Google's, and costs nobody the login.
    const kept = `[connector] refresh for ${USER} failed at the identity provider, login kept: status=`;
    for (const [status, answer, line] of [
      // What Google really answers to a wrong key (tried 23 December 2026): a 400, like an ended sign-in.
      [400, google("API key not valid. Please pass a valid API key."), "400 reason=other"],
      [400, google("PROJECT_NUMBER_MISMATCH"), "400 reason=PROJECT_NUMBER_MISMATCH"],
      [400, google("No account for someone@example.com"), "400 reason=other"],
      [400, google("TOKEN_EXPIRED\n[connector] forged line"), "400 reason=other"],
      [400, google({ email: "someone@example.com" }), "400 reason=other"],
      [400, "<html>not json</html>", "400 reason=other"],
      [403, google("TOKEN_EXPIRED"), "403 reason=TOKEN_EXPIRED"], // the code counts only in the answer it belongs to
      [429, google("RESOURCE_EXHAUSTED"), "429 reason=RESOURCE_EXHAUSTED"],
      [503, google("UNAVAILABLE"), "503 reason=UNAVAILABLE"],
      [200, '{"id_token":"cut o', "200 reason=other"],
      [200, "null", "200 reason=other"],
      [200, "{}", "200 reason=other"],
    ] as const) {
      const secret = `fb-secret-${crypto.randomUUID()}`;
      const token = newGrant(secret);
      const r = await renewWith(token, secret, status, answer);
      assert.equal(r.status, 503, `${status} ${answer}: the app is asked to try again later`);
      assert.equal(r.body.error, "temporarily_unavailable");
      assert.deepEqual(r.seen, [kept + line]);
      const after = await renewWith(token, secret, 400, google("TOKEN_EXPIRED"));
      assert.deepEqual(after.seen, [ended + "TOKEN_EXPIRED"], `${status} ${answer}: the login was still there to renew`);
    }
    log(`⑨ a wrong key, an unknown refusal or an unreadable answer ends nobody's login`);

    console.log(`\n✅ REFRESH GRANT: silent renewal, rotation + theft detection, restart-proof logins.`);
  } finally {
    for (const k of ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID"]) delete process.env[k];
    srv.close();
    initOAuthState({ dir: null }); // detach tests from the temp dir
  }
}

main().catch((e) => {
  console.error("\n❌ refresh grant test failed:", e);
  process.exit(1);
});
