// Gemini (Google Connected Apps) — what Google's OAuth guide and Connected Apps
// policy require, proven end to end without touching any other host's behaviour:
//
// ① AS metadata advertises client_secret_basic and client_secret_post
// ② DCR registers a confidential client and returns its secret once; a metadata
//   document can't claim a secret method
// ③ authorize and token work WITHOUT a `resource` parameter (it defaults to this
//   server); a wrong one is still refused
// ④ the secret is checked at /token: Basic header or body both work; a wrong or
//   missing secret is invalid_client
// ⑤ Persistent Linking: a Google-callback login gets the SAME refresh token on every
//   refresh, long past the reuse grace window, and stays logged in
// ⑥ Gemini sessions get the fixed GEMINI_INSTRUCTIONS and tool results with no
//   instructions in them (empty brain reported as a fact)
// ⑦ a claude.ai login is unchanged: rotation, single-use, default instructions and hints
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp, EMPTY_BRAIN_HINT, GEMINI_INSTRUCTIONS } from "../src/server.js";
import { initOAuthState } from "../src/persist.js";

const b64url = (b: Buffer) => b.toString("base64url");
const GOOGLE_REDIRECT = "https://oauth-redirect.googleusercontent.com/r/brain-memory-test";
const CLAUDE_REDIRECT = "https://claude.ai/api/mcp/auth_callback";

async function token(base: string, params: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.json() as any };
}

async function register(base: string, meta: Record<string, unknown>) {
  const res = await fetch(`${base}/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(meta),
  });
  return { status: res.status, body: await res.json() as any };
}

/** authorize (dev login) → code + verifier. `resource` omitted unless given. */
async function authorize(base: string, clientId: string, redirectUri: string, resource?: string) {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const q: Record<string, string> = {
    response_type: "code", client_id: clientId, redirect_uri: redirectUri,
    code_challenge: challenge, code_challenge_method: "S256", scope: "brain.read brain.write", state: "s",
  };
  if (resource !== undefined) q.resource = resource;
  const res = await fetch(`${base}/authorize?${new URLSearchParams(q)}`, { redirect: "manual" });
  assert.equal(res.status, 302, "authorize redirects");
  const loc = new URL(res.headers.get("location")!);
  return { code: loc.searchParams.get("code"), error: loc.searchParams.get("error"), verifier };
}

async function mcp(base: string, accessToken: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name: "gemini-test", version: "0.0.1" });
  await client.connect(transport);
  return client;
}

const basic = (id: string, secret: string) =>
  "Basic " + Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64");

async function main() {
  process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-gemini-store-"));
  process.env.CONNECTOR_DEV_AUTH = "1"; // headless dev login — no identity provider in tests
  process.env.CONNECTOR_REFRESH_GRACE_MS = "0"; // any replay is past the grace window
  delete process.env.NODE_ENV;
  delete process.env.FIREBASE_API_KEY;
  delete process.env.FIREBASE_AUTH_DOMAIN;
  delete process.env.FIREBASE_PROJECT_ID;
  initOAuthState({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "bc-gemini-state-")) });

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
  const log = (s: string) => console.log(`  ${s}`);

  try {
    // ①
    const asm: any = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    for (const m of ["none", "private_key_jwt", "client_secret_basic", "client_secret_post"]) {
      assert.ok(asm.token_endpoint_auth_methods_supported.includes(m), `advertises ${m}`);
    }
    assert.ok(asm.registration_endpoint && asm.response_types_supported.includes("code"));
    log("① metadata: registration endpoint, code flow, and all four client auth methods");

    // ②
    const reg = await register(base, {
      client_name: "Gemini", redirect_uris: [GOOGLE_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      token_endpoint_auth_method: "client_secret_basic",
    });
    assert.equal(reg.status, 201, JSON.stringify(reg.body));
    const { client_id: gid, client_secret: gsecret } = reg.body;
    assert.match(gsecret, /^cs_/, "a secret is returned at registration");
    assert.equal(reg.body.client_secret_expires_at, 0);
    assert.equal(reg.body.token_endpoint_auth_method, "client_secret_basic");
    const postReg = await register(base, { redirect_uris: [GOOGLE_REDIRECT], token_endpoint_auth_method: "client_secret_post" });
    assert.equal(postReg.status, 201);
    const bogus = await register(base, { redirect_uris: [GOOGLE_REDIRECT], token_endpoint_auth_method: "tls_client_auth" });
    assert.equal(bogus.status, 400, "unknown methods are still refused");
    log("② DCR: confidential clients get a one-time secret; unknown methods refused");

    // ③ + ④ : no `resource` anywhere; secret in the Basic header
    const wrongRes = await authorize(base, gid, GOOGLE_REDIRECT, "https://elsewhere.example/mcp");
    assert.equal(wrongRes.error, "invalid_target", "a wrong resource is still refused");
    const a1 = await authorize(base, gid, GOOGLE_REDIRECT);
    assert.ok(a1.code, `code issued without resource (${a1.error})`);
    const exchange = { grant_type: "authorization_code", code: a1.code!, redirect_uri: GOOGLE_REDIRECT, code_verifier: a1.verifier };
    const noSecret = await token(base, { ...exchange, client_id: gid });
    assert.equal(noSecret.status, 401, "missing secret → invalid_client");
    assert.equal(noSecret.body.error, "invalid_client");
    const a2 = await authorize(base, gid, GOOGLE_REDIRECT);
    const badSecret = await token(base, { grant_type: "authorization_code", code: a2.code!, redirect_uri: GOOGLE_REDIRECT, code_verifier: a2.verifier },
      { authorization: basic(gid, "cs_wrong") });
    assert.equal(badSecret.status, 401, "wrong secret → invalid_client");
    const a3 = await authorize(base, gid, GOOGLE_REDIRECT);
    const t = await token(base, { grant_type: "authorization_code", code: a3.code!, redirect_uri: GOOGLE_REDIRECT, code_verifier: a3.verifier },
      { authorization: basic(gid, gsecret) });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.ok(t.body.access_token && t.body.refresh_token);
    // client_secret_post client: secret in the body
    const p1 = await authorize(base, postReg.body.client_id, GOOGLE_REDIRECT);
    const tp = await token(base, {
      grant_type: "authorization_code", code: p1.code!, redirect_uri: GOOGLE_REDIRECT, code_verifier: p1.verifier,
      client_id: postReg.body.client_id, client_secret: postReg.body.client_secret,
    });
    assert.equal(tp.status, 200, JSON.stringify(tp.body));
    log("③④ no resource parameter needed; secret checked in the Basic header or the body");

    // ⑤ Persistent Linking: three refreshes with the ORIGINAL token, grace window = 0
    let access = t.body.access_token;
    for (let i = 1; i <= 3; i++) {
      await new Promise((r) => setTimeout(r, 5));
      const r = await token(base, { grant_type: "refresh_token", refresh_token: t.body.refresh_token }, { authorization: basic(gid, gsecret) });
      assert.equal(r.status, 200, `refresh ${i}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.refresh_token, t.body.refresh_token, `refresh ${i} returns the same refresh token`);
      assert.notEqual(r.body.access_token, access, "a fresh access token each time");
      access = r.body.access_token;
    }
    const badRefresh = await token(base, { grant_type: "refresh_token", refresh_token: t.body.refresh_token }, { authorization: basic(gid, "cs_wrong") });
    assert.equal(badRefresh.status, 401, "refresh still needs the secret");
    log("⑤ Persistent Linking: the same refresh token keeps working, past the reuse window");

    // ⑥ Gemini session: fixed instructions, facts only in results
    const g = await mcp(base, access);
    assert.equal(g.getInstructions(), GEMINI_INSTRUCTIONS, "fixed Gemini instructions, no per-user text");
    const st: any = await g.callTool({ name: "brain_status", arguments: {} });
    assert.equal(st.structuredContent.memory_count, 0);
    assert.equal(st.structuredContent.empty_brain, true);
    assert.equal(st.structuredContent.next_step, undefined, "no instruction in the result");
    assert.ok(!st.content[0].text.includes(EMPTY_BRAIN_HINT));
    const rec: any = await g.callTool({ name: "brain_recall", arguments: { query: "anything" } });
    assert.equal(rec.structuredContent.empty_brain, true);
    assert.equal(rec.structuredContent.next_step, undefined);
    assert.ok(rec.content[0].text.includes("The brain is empty"), "the empty brain is stated as a fact");
    assert.ok(!/Say so|offer a concrete|ask whether/.test(rec.content[0].text), "no instructions in the text");
    const sameForAll = await mcp(base, tp.body.access_token);
    assert.equal(sameForAll.getInstructions(), GEMINI_INSTRUCTIONS, "every Gemini user sees the same instructions");
    await g.close(); await sameForAll.close();
    log("⑥ Gemini: one fixed instruction text; empty brain reported as a fact, no instructions in results");

    // ⑦ Claude path unchanged
    const creg = await register(base, { redirect_uris: [CLAUDE_REDIRECT] });
    assert.equal(creg.body.client_secret, undefined, "public clients get no secret");
    const c1 = await authorize(base, creg.body.client_id, CLAUDE_REDIRECT, `${base}/mcp`);
    const ct = await token(base, {
      grant_type: "authorization_code", code: c1.code!, redirect_uri: CLAUDE_REDIRECT,
      client_id: creg.body.client_id, code_verifier: c1.verifier, resource: `${base}/mcp`,
    });
    assert.equal(ct.status, 200);
    const cr = await token(base, { grant_type: "refresh_token", refresh_token: ct.body.refresh_token, client_id: creg.body.client_id });
    assert.equal(cr.status, 200);
    assert.notEqual(cr.body.refresh_token, ct.body.refresh_token, "claude.ai refresh tokens still rotate");
    await new Promise((r) => setTimeout(r, 5));
    const replay = await token(base, { grant_type: "refresh_token", refresh_token: ct.body.refresh_token, client_id: creg.body.client_id });
    assert.equal(replay.status, 400, "and a replay past the grace window is still refused");
    const c2 = await authorize(base, creg.body.client_id, CLAUDE_REDIRECT, `${base}/mcp`);
    const ct2 = await token(base, {
      grant_type: "authorization_code", code: c2.code!, redirect_uri: CLAUDE_REDIRECT,
      client_id: creg.body.client_id, code_verifier: c2.verifier, resource: `${base}/mcp`,
    });
    const c = await mcp(base, ct2.body.access_token);
    assert.notEqual(c.getInstructions(), GEMINI_INSTRUCTIONS);
    assert.match(c.getInstructions() ?? "", /Use brain_recall when/);
    const cst: any = await c.callTool({ name: "brain_status", arguments: {} });
    assert.equal(cst.structuredContent.next_step, EMPTY_BRAIN_HINT, "claude.ai still gets the next-step hint");
    log("⑦ claude.ai: rotation, reuse refusal, default instructions and hints all unchanged");

    // ⑧ A newer match that waits for review: its number is told, its text is not
    const g2 = await mcp(base, access);
    for (const client of [c, g2]) {
      const save = (content: string, origin: string) =>
        client.callTool({ name: "brain_memorize", arguments: { title: content, content, type: "learning", origin } }) as Promise<any>;
      await save("Falcon arena uses warm lighting", "user");
      await new Promise((r) => setTimeout(r, 5));
      const held = await save("Falcon arena swords are held by the hilt", "external");
      assert.equal(held.structuredContent.stored.quarantine_pending, true);
      const hit: any = await client.callTool({ name: "brain_recall", arguments: { query: "falcon arena", all: true } });
      const text = hit.content[0].text;
      assert.equal(hit.structuredContent.results[0].pending_newer, 1);
      assert.match(text, /1 newer memory that matches is waiting for the user's review, so it is not shown\./);
      assert.ok(!/swords|hilt/.test(JSON.stringify(hit)), "nothing unreviewed is in the reply");
      assert.equal(/Mention this to the user/.test(text), client === c, "Gemini gets the fact without an instruction");
      const latest: any = await client.callTool({ name: "brain_recall", arguments: { project: "Falcon arena", order: "newest" } });
      assert.equal(latest.structuredContent.results[0].pending_newer, 1);
      assert.match(latest.content[0].text, /No memory is filed under that project/);
      assert.ok(!/swords|hilt/.test(JSON.stringify(latest)));
      const today = new Date().toISOString().slice(0, 10);
      const onlyHeld: any = await client.callTool({ name: "brain_recall", arguments: { query: "swords hilt", from: today } });
      assert.equal(onlyHeld.structuredContent.count, 0);
      assert.ok(onlyHeld.structuredContent.pending_matching >= 1, "nothing to show, but not nothing there");
      assert.match(onlyHeld.content[0].text, /matching memor(y|ies) (is|are) waiting for the user's review/);
      const badDate: any = await client.callTool({ name: "brain_recall", arguments: { from: "2 December" } });
      assert.equal(badDate.isError, true, "a date it cannot read is refused, not ignored");
      const nothing: any = await client.callTool({ name: "brain_recall", arguments: {} });
      assert.ok(!nothing.isError, "without a query or a date, the memories saved last come back");
      assert.equal(nothing.structuredContent.no_query, true);
      assert.match(nothing.content[0].text, /No query was given, so these are the memories saved last/);
      assert.ok(!/swords|hilt/.test(JSON.stringify(nothing)), "a memory waiting for review is not among them");
    }
    await c.close(); await g2.close();
    log("⑧ a newer match waiting for review is counted in the reply, never quoted");

    console.log("✅ gemini (Connected Apps) test passed");
  } finally {
    srv.close();
  }
}

main().catch((e) => {
  console.error("❌ gemini test failed:", e);
  process.exit(1);
});
