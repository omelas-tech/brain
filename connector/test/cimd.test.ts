// Client ID Metadata Documents + private_key_jwt — the way ChatGPT's app review
// connects. Kairobot's ChatGPT submission was rejected three times for lacking
// exactly this, so it is proven end-to-end here:
//
// ① AS metadata advertises CIMD and private_key_jwt (RS256/ES256)
// ② a metadata-document client (client_id = https URL) completes authorize → token,
//   authenticating with a signed client assertion, and the token works on /mcp
// ③ the refresh grant authenticates the same way (client_id taken from the assertion)
// ④ a replayed assertion, a wrong key, a wrong audience, a missing assertion and a
//   public client sending one are all refused with invalid_client
// ⑤ a document whose client_id is not its URL, or whose jwks_uri is on another
//   host, is refused before any redirect
// ⑥ DCR still registers public clients, accepts private_key_jwt with an https
//   jwks_uri, and refuses unsupported auth methods and javascript: redirects
//   (client secrets are DCR-only: gemini.test.ts covers them; a metadata document
//   claiming one is refused here)
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { initOAuthState } from "../src/persist.js";
import { setJsonFetcher, CLIENT_ASSERTION_TYPE } from "../src/clients.js";

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const CLIENT_ID = "https://chatgpt.example/oauth/brain/client.json";
const JWKS_URI = "https://chatgpt.example/oauth/jwks.json";
const REDIRECT = "https://chatgpt.example/connector_platform_oauth_redirect";
const NATIVE_ID = "https://native.example/oauth/client-metadata";

const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = (k: crypto.KeyObject, kid: string) => ({ ...k.export({ format: "jwk" }), kid, use: "sig" });

const docs: Record<string, unknown> = {
  [CLIENT_ID]: {
    client_id: CLIENT_ID, client_name: "ChatGPT", redirect_uris: [REDIRECT],
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    token_endpoint_auth_method: "private_key_jwt", jwks_uri: JWKS_URI,
  },
  [JWKS_URI]: { keys: [jwk(rsa.publicKey, "rsa-1"), jwk(ec.publicKey, "ec-1")] },
  "https://evil.example/client.json": {
    client_id: "https://someone-else.example/client.json", redirect_uris: [REDIRECT],
  },
  "https://secret.example/client.json": {
    client_id: "https://secret.example/client.json", redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "client_secret_basic",
  },
  "https://split.example/client.json": {
    client_id: "https://split.example/client.json", redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "private_key_jwt", jwks_uri: "https://other-host.example/jwks.json",
  },
  "https://public.example/client.json": {
    client_id: "https://public.example/client.json", redirect_uris: [REDIRECT],
  },
  // A native app: it listens on a port it only learns when it starts.
  [NATIVE_ID]: {
    client_id: NATIVE_ID, client_name: "A command-line app",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
    application_type: "native", token_endpoint_auth_method: "none",
  },
};

function assertion(opts: { aud: string; key?: crypto.KeyObject; kid?: string; alg?: "RS256" | "ES256"; iss?: string; ttl?: number; jti?: string }): string {
  const alg = opts.alg ?? "RS256";
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg, typ: "JWT", kid: opts.kid ?? (alg === "ES256" ? "ec-1" : "rsa-1") }));
  const body = b64url(JSON.stringify({
    iss: opts.iss ?? CLIENT_ID, sub: opts.iss ?? CLIENT_ID, aud: opts.aud,
    iat: now, exp: now + (opts.ttl ?? 300), jti: opts.jti ?? crypto.randomUUID(),
  }));
  const key = opts.key ?? (alg === "ES256" ? ec.privateKey : rsa.privateKey);
  const sig = alg === "ES256"
    ? crypto.sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" })
    : crypto.sign("sha256", Buffer.from(`${head}.${body}`), key);
  return `${head}.${body}.${b64url(sig)}`;
}

async function token(base: string, params: Record<string, string>) {
  const res = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.json() as any };
}

async function authorize(base: string, clientId: string, redirectUri = REDIRECT) {
  const verifier = b64url(crypto.randomBytes(32));
  const u = new URL(`${base}/authorize`);
  u.search = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri,
    code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256", resource: `${base}/mcp`, scope: "offline_access", state: "st",
  }).toString();
  const res = await fetch(u, { redirect: "manual" });
  return { res, verifier };
}

async function main() {
  process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-cimd-store-"));
  process.env.CONNECTOR_DEV_AUTH = "1";
  delete process.env.NODE_ENV;
  delete process.env.FIREBASE_API_KEY;
  delete process.env.FIREBASE_AUTH_DOMAIN;
  delete process.env.FIREBASE_PROJECT_ID;
  initOAuthState({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "bc-cimd-state-")) });
  setJsonFetcher(async (url) => {
    if (!(url in docs)) throw new Error("HTTP 404");
    return structuredClone(docs[url]);
  });

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
  const log = (s: string) => console.log(`  ${s}`);

  try {
    // ①
    const asm: any = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.equal(asm.client_id_metadata_document_supported, true);
    assert.deepEqual(asm.token_endpoint_auth_methods_supported, ["none", "private_key_jwt", "client_secret_basic", "client_secret_post"]);
    assert.deepEqual(asm.token_endpoint_auth_signing_alg_values_supported, ["RS256", "ES256"]);
    log("① AS metadata: CIMD + private_key_jwt (RS256, ES256) advertised");

    // ②
    const { res, verifier } = await authorize(base, CLIENT_ID);
    assert.equal(res.status, 302, "metadata-document client is redirected back");
    const back = new URL(res.headers.get("location")!);
    assert.equal(back.origin + back.pathname, REDIRECT);
    const code = back.searchParams.get("code")!;
    assert.ok(code, "code issued to the metadata-document client");

    const noAssertion = await token(base, {
      grant_type: "authorization_code", code: "unused", redirect_uri: REDIRECT, client_id: CLIENT_ID,
      code_verifier: verifier, resource: `${base}/mcp`,
    });
    assert.equal(noAssertion.status, 401);
    assert.equal(noAssertion.body.error, "invalid_client", "private_key_jwt client must send an assertion");

    const exchanged = await token(base, {
      grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: CLIENT_ID,
      code_verifier: verifier, resource: `${base}/mcp`,
      client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: assertion({ aud: `${base}/token` }),
    });
    assert.equal(exchanged.status, 200, JSON.stringify(exchanged.body));
    assert.equal(exchanged.body.scope, "brain.read brain.write", "offline_access alone → full brain scopes");
    const mcp = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        authorization: `Bearer ${exchanged.body.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "chatgpt", version: "0" } },
      }),
    });
    mcp.body?.cancel().catch(() => {});
    assert.equal(mcp.status, 200, "the token works on /mcp");
    log("② CIMD client: authorize → private_key_jwt token exchange (RS256) → MCP 200");

    // ③ refresh, ES256, client_id only inside the assertion, audience = issuer
    const refreshed = await token(base, {
      grant_type: "refresh_token", refresh_token: exchanged.body.refresh_token,
      client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: assertion({ aud: base, alg: "ES256" }),
    });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.ok(refreshed.body.refresh_token && refreshed.body.refresh_token !== exchanged.body.refresh_token, "rotated");
    log("③ refresh grant with an ES256 assertion; client_id read from the assertion");

    // ④ refusals
    const used = assertion({ aud: `${base}/token`, jti: "fixed-jti" });
    const refreshReq = (a: string) => token(base, {
      grant_type: "refresh_token", refresh_token: refreshed.body.refresh_token, client_id: CLIENT_ID,
      client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: a,
    });
    const cases: [string, string][] = [
      ["wrong key", assertion({ aud: `${base}/token`, key: stranger.privateKey })],
      ["wrong audience", assertion({ aud: "https://elsewhere.example/token" })],
      ["too long-lived", assertion({ aud: `${base}/token`, ttl: 3600 })],
      ["expired", assertion({ aud: `${base}/token`, ttl: -120 })],
      ["issuer is not the client", assertion({ aud: `${base}/token`, iss: "https://public.example/client.json" })],
    ];
    for (const [name, a] of cases) {
      const r = await refreshReq(a);
      assert.equal(r.body.error, "invalid_client", `${name} → invalid_client`);
    }
    // a valid assertion works once; its replay is refused
    const first = await refreshReq(used);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const replay = await token(base, {
      grant_type: "refresh_token", refresh_token: first.body.refresh_token, client_id: CLIENT_ID,
      client_assertion_type: CLIENT_ASSERTION_TYPE, client_assertion: used,
    });
    assert.equal(replay.body.error, "invalid_client", "replayed jti → invalid_client");
    const publicWithAssertion = await token(base, {
      grant_type: "refresh_token", refresh_token: "x", client_id: "https://public.example/client.json",
      client_assertion_type: CLIENT_ASSERTION_TYPE,
      client_assertion: assertion({ aud: `${base}/token`, iss: "https://public.example/client.json" }),
    });
    assert.equal(publicWithAssertion.body.error, "invalid_client", "public client must not send an assertion");
    log("④ wrong key / audience / lifetime / issuer, replayed jti, assertion from a public client → invalid_client");

    // ⑤ bad documents are refused before any redirect
    for (const bad of ["https://evil.example/client.json", "https://split.example/client.json", "https://secret.example/client.json", "https://missing.example/client.json"]) {
      const { res: r } = await authorize(base, bad);
      assert.equal(r.status, 400, `${bad} refused`);
      assert.equal(r.headers.get("location"), null, "no redirect to an unvalidated URI");
    }
    const pub = await authorize(base, "https://public.example/client.json");
    assert.equal(pub.res.status, 302, "a public metadata-document client (claude.ai style) works too");
    log("⑤ mismatched client_id, cross-host jwks_uri, unreachable document → 400, no redirect");

    // ⑤b a native app on this machine: any port, nothing else
    for (const uri of ["http://localhost:41060/callback", "http://127.0.0.1:53127/callback", "http://localhost/callback"]) {
      const a = await authorize(base, NATIVE_ID, uri);
      assert.equal(a.res.status, 302, `${uri} is accepted`);
      const to = new URL(a.res.headers.get("location")!);
      assert.equal(to.origin + to.pathname, uri, "sent back to exactly the address it asked for");
      const wrongPort = await token(base, {
        grant_type: "authorization_code", code: to.searchParams.get("code")!, redirect_uri: "http://localhost:1/callback",
        client_id: NATIVE_ID, code_verifier: a.verifier, resource: `${base}/mcp`,
      });
      if (uri !== "http://localhost:1/callback") assert.equal(wrongPort.status, 400, "the code is bound to the address used at sign-in");
    }
    const native = await authorize(base, NATIVE_ID, "http://localhost:41060/callback");
    const nativeToken = await token(base, {
      grant_type: "authorization_code", code: new URL(native.res.headers.get("location")!).searchParams.get("code")!,
      redirect_uri: "http://localhost:41060/callback", client_id: NATIVE_ID, code_verifier: native.verifier, resource: `${base}/mcp`,
    });
    assert.equal(nativeToken.status, 200, JSON.stringify(nativeToken.body));
    for (const uri of [
      "http://localhost:41060/other", "http://localhost:41060/callback/x", "http://localhost:41060/callback?next=1",
      "https://localhost:41060/callback", "http://[::1]:41060/callback", "http://localhost.example.com:41060/callback",
      "http://user@localhost:41060/callback", "http://192.168.1.5:41060/callback", "http://example.com/callback",
    ]) {
      const a = await authorize(base, NATIVE_ID, uri);
      assert.equal(a.res.status, 400, `${uri} is refused`);
      assert.equal(a.res.headers.get("location"), null, `no redirect to ${uri}`);
    }
    // A client that registered a port keeps exactly that port.
    const fixed = await (await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://localhost:3334/cb"] }),
    })).json() as { client_id: string };
    assert.equal((await authorize(base, fixed.client_id, "http://localhost:3334/cb")).res.status, 302);
    assert.equal((await authorize(base, fixed.client_id, "http://localhost:3335/cb")).res.status, 400, "a registered port is exact");
    log("⑤b native app (http on this machine, no port registered): any port works, any other difference is refused");

    // ⑥ DCR
    const reg = async (body: unknown) => {
      const r = await fetch(`${base}/register`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: r.status, body: await r.json() as any };
    };
    const publicReg = await reg({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] });
    assert.equal(publicReg.status, 201);
    assert.equal(publicReg.body.token_endpoint_auth_method, "none");
    const appScheme = await reg({ redirect_uris: ["cursor://anysphere.cursor-retrieval/oauth/callback", "http://localhost:3334/cb"] });
    assert.equal(appScheme.status, 201, "app schemes and loopback http still register");
    const pkjwt = await reg({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "private_key_jwt", jwks_uri: JWKS_URI });
    assert.equal(pkjwt.status, 201);
    assert.equal(pkjwt.body.token_endpoint_auth_method, "private_key_jwt");
    assert.equal(pkjwt.body.jwks_uri, JWKS_URI);
    assert.equal((await reg({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "tls_client_auth" })).status, 400);
    assert.equal((await reg({ redirect_uris: ["javascript:alert(1)"] })).status, 400);
    assert.equal((await reg({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "private_key_jwt" })).status, 400, "jwks_uri required");
    log("⑥ DCR: public + app-scheme + private_key_jwt registered; unknown methods, javascript: and missing jwks_uri refused");

    console.log("\n✅ CIMD + PRIVATE_KEY_JWT: ChatGPT-style clients connect end-to-end; forged, replayed and malformed clients are refused.");
  } finally {
    setJsonFetcher(null);
    srv.close();
  }
}

main().catch((e) => {
  console.error("❌ CIMD test failed:", e);
  process.exit(1);
});
