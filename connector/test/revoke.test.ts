// Token revocation (RFC 7009).
//
// ① advertised in the metadata, ② a refresh token ends the whole login: its
// siblings and every access token, but no other login, ③ an access token ends only
// itself, ④ only the client it was issued to can revoke a token, and a confidential
// client needs its secret, ⑤ unknown tokens succeed, a missing one is an error,
// ⑥ revocation survives a restart, ⑦ the working copy is released for purge, but
// not before a paced upload had time to run.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { initOAuthState } from "../src/persist.js";
import { authenticate, sweepExpiredTokens } from "../src/auth.js";

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const GOOGLE = "https://oauth-redirect.googleusercontent.com/r/test-project";

async function main() {
  process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-revoke-store-"));
  process.env.CONNECTOR_DEV_AUTH = "1";
  for (const k of ["NODE_ENV", "FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID"]) delete process.env[k];
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-revoke-state-"));
  initOAuthState({ dir: stateDir });

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
  const log = (s: string) => console.log(`  ${s}`);

  const post = async (route: string, params: Record<string, string>) => {
    const res = await fetch(base + route, { method: "POST", body: new URLSearchParams(params) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const register = async (meta: object): Promise<any> => (await fetch(`${base}/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(meta),
  })).json();
  const login = async (client: Record<string, string>, redirect_uri = CLAUDE): Promise<any> => {
    const code_verifier = crypto.randomBytes(32).toString("base64url");
    const u = new URL(`${base}/authorize`);
    u.search = new URLSearchParams({
      response_type: "code", client_id: client.client_id, redirect_uri, code_challenge_method: "S256",
      code_challenge: crypto.createHash("sha256").update(code_verifier).digest("base64url"),
      resource: `${base}/mcp`, state: "s",
    }).toString();
    const r = await fetch(u, { redirect: "manual" });
    const code = new URL(r.headers.get("location")!).searchParams.get("code")!;
    const t = await post("/token", { grant_type: "authorization_code", code, redirect_uri, code_verifier, ...client });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    return t.body;
  };
  const refresh = (client: Record<string, string>, refresh_token: string) => post("/token", { grant_type: "refresh_token", refresh_token, ...client });
  const live = (t: string) => authenticate(`Bearer ${t}`) !== null;

  try {
    const asm: any = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(asm.revocation_endpoint, `${base}/revoke`);
    log("① metadata advertises the revocation endpoint");

    const claude = { client_id: (await register({ redirect_uris: [CLAUDE] })).client_id };
    const a = await login(claude);
    const a2 = (await refresh(claude, a.refresh_token)).body;
    const b = await login(claude);
    assert.ok(live(a.access_token) && live(a2.access_token));
    assert.equal((await post("/revoke", { token: a2.refresh_token, ...claude })).status, 200);
    assert.ok(!live(a.access_token) && !live(a2.access_token), "every access token of the login is refused");
    const mcp = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${a2.access_token}`, "content-type": "application/json" }, body: "{}" });
    assert.equal(mcp.status, 401, "/mcp refuses a revoked token");
    assert.equal((await refresh(claude, a2.refresh_token)).body.error, "invalid_grant");
    assert.equal((await refresh(claude, a.refresh_token)).body.error, "invalid_grant", "nor does the rotated-out token");
    assert.ok(live(b.access_token), "another login of the same user is untouched");
    log("② refresh token → the whole login ends at once, other logins do not");

    assert.equal((await post("/revoke", { token: b.access_token, token_type_hint: "refresh_token", ...claude })).status, 200, "a wrong hint is harmless");
    assert.ok(!live(b.access_token));
    const b2 = (await refresh(claude, b.refresh_token)).body;
    assert.ok(live(b2.access_token), "the login itself goes on");
    log("③ access token → only that token ends");

    const other = { client_id: (await register({ redirect_uris: [CLAUDE] })).client_id };
    for (const token of [b2.refresh_token, b2.access_token]) {
      assert.equal((await post("/revoke", { token, ...other })).body.error, "invalid_grant");
    }
    assert.equal((await post("/revoke", { token: b2.refresh_token })).status, 401, "client_id is required");
    assert.ok(live(b2.access_token));
    const g = await register({ redirect_uris: [GOOGLE], token_endpoint_auth_method: "client_secret_post" });
    const gemini = { client_id: g.client_id, client_secret: g.client_secret };
    const gt = await login(gemini, GOOGLE);
    assert.equal((await post("/revoke", { token: gt.refresh_token, client_id: g.client_id, client_secret: "cs_wrong" })).status, 401);
    assert.ok(live(gt.access_token));
    assert.equal((await post("/revoke", { token: gt.refresh_token, ...gemini })).status, 200);
    assert.ok(!live(gt.access_token));
    assert.equal((await refresh(gemini, gt.refresh_token)).body.error, "invalid_grant", "a non-rotating Gemini token can be ended");
    log("④ client-bound; confidential clients need their secret; Gemini logins can be ended");

    assert.equal((await post("/revoke", { token: "rt_unknown", ...claude })).status, 200);
    assert.equal((await post("/revoke", { token: a2.refresh_token, ...claude })).status, 200, "revoking twice is fine");
    assert.equal((await post("/revoke", { ...claude })).body.error, "invalid_request");
    log("⑤ unknown or already revoked → 200; no token → invalid_request");

    initOAuthState({ dir: stateDir });
    assert.ok(!live(a2.access_token) && !live(gt.access_token), "still refused after a restart");
    assert.equal((await refresh(claude, a2.refresh_token)).body.error, "invalid_grant");
    assert.ok(live(b2.access_token), "live tokens came back, so state was really reloaded");
    log("⑥ revocation survives a restart");

    assert.equal((await post("/revoke", { token: b2.refresh_token, ...claude })).status, 200);
    assert.deepEqual(sweepExpiredTokens(Date.now() + 15_000), [], "not while a paced upload may still be waiting");
    assert.equal(sweepExpiredTokens(Date.now() + 61_000).length, 1, "then the working copy is released for purge");
    log("⑦ working copy released for purge about a minute after the login ends");
    console.log("\n✅ Revocation: clients can end a login, completely and only their own.");
  } finally {
    srv.close();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
