// Open client registration stays bounded:
//   ① one registration stores a small record: a redirect URI over 2,000
//     characters, or more than 4,000 characters of them together, is refused;
//     what apps register today is accepted as before;
//   ② a full registry makes room by removing the longest-registered client that
//     no sign-in uses, so a new app can still connect;
//   ③ a client with a sign-in is never removed: when every client is in use the
//     answer is 503, as before.
// Synthetic data only.
//
// Run: npx tsx test/registration-bounds.test.ts   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.CONNECTOR_DEV_AUTH = "1";
process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-regbounds-"));
process.env.CONNECTOR_MAX_CLIENTS = "3";

const { createApp } = await import("../src/server.js");
const b64url = (b: Buffer) => b.toString("base64url");
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const log = (s: string) => console.log(`  ${s}`);

const srv = createApp().listen(0);
await new Promise((r) => srv.once("listening", r));
const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
const register = async (redirect_uris: string[]) => {
  const res = await fetch(`${base}/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris, token_endpoint_auth_method: "none" }),
  });
  return { status: res.status, body: (await res.json()) as any };
};
/** Where /authorize sends a client: a code for a known one, 400 for an unknown one. */
const authorize = async (clientId: string, verifier = b64url(crypto.randomBytes(32))) => {
  const u = new URL(`${base}/authorize`);
  u.search = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: CLAUDE,
    code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    resource: `${base}/mcp`, scope: "brain.read brain.write", state: "x",
  }).toString();
  const res = await fetch(u, { redirect: "manual" });
  const loc = res.headers.get("location");
  return { status: res.status, code: loc ? new URL(loc).searchParams.get("code") : null, verifier };
};
const signIn = async (clientId: string) => {
  const a = await authorize(clientId);
  assert.ok(a.code, "the client got a code");
  const res = await fetch(`${base}/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code: a.code!, redirect_uri: CLAUDE,
      client_id: clientId, code_verifier: a.verifier, resource: `${base}/mcp`,
    }).toString(),
  });
  assert.equal(res.status, 200, "the code was exchanged for tokens");
};

try {
  // ① size
  const long = await register([`https://app.example/cb?${"a".repeat(2000)}`]);
  assert.equal(long.status, 400);
  assert.equal(long.body.error, "invalid_redirect_uri");
  const many = await register(Array.from({ length: 10 }, (_, i) => `https://app.example/cb${i}?${"a".repeat(900)}`));
  assert.equal(many.status, 400, "ten long redirect URIs together are refused");
  assert.equal(many.body.error, "invalid_redirect_uri");
  const used = await register([CLAUDE]);
  assert.equal(used.status, 201, "an ordinary registration is accepted");
  assert.deepEqual(used.body.redirect_uris, [CLAUDE]);
  log("① a registration stores a small record; ordinary ones are accepted as before");

  // ② a full registry makes room
  await signIn(used.body.client_id);
  const idle1 = await register([CLAUDE, "cursor://anysphere.cursor-mcp/oauth/callback", "http://localhost/callback"]);
  const idle2 = await register([CLAUDE]);
  assert.equal(idle1.status, 201);
  assert.equal(idle2.status, 201); // the registry now holds 3: full
  const next = await register([CLAUDE]);
  assert.equal(next.status, 201, "a new app can still register when the registry is full");
  assert.equal((await authorize(idle1.body.client_id)).status, 400, "the longest-registered client without a sign-in made room");
  assert.ok((await authorize(idle2.body.client_id)).code, "a later one is kept");
  assert.ok((await authorize(used.body.client_id)).code, "the client with a sign-in is kept, although it is the oldest");
  log("② a full registry removes the longest-registered client no sign-in uses");

  // ③ every client in use: nothing is removed
  await signIn(idle2.body.client_id);
  await signIn(next.body.client_id);
  const full = await register([CLAUDE]);
  assert.equal(full.status, 503, "no client with a sign-in is removed to make room");
  for (const c of [used, idle2, next]) assert.ok((await authorize(c.body.client_id)).code);
  log("③ a client with a sign-in is never removed");
  console.log("\u2705 REGISTRATION BOUNDS: small records, room made from unused clients, signed-in clients kept");
} finally {
  srv.close();
  fs.rmSync(process.env.CONNECTOR_BRAIN_BASE!, { recursive: true, force: true });
}
