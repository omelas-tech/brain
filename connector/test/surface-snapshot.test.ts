// The MCP surface the Claude and ChatGPT directories reviewed must not change by
// accident. This test drives the connector over raw JSON-RPC (no SDK client, so
// it is independent of the SDK version under test) with the production flags,
// and compares what a client sees against test/fixtures/mcp-surface.json:
//   - the initialize result (protocol version, capabilities, instructions)
//   - tools/list (names, descriptions, input schemas, annotations, _meta)
//   - resources/list and resources/templates/list
//
// A deliberate change: run with UPDATE_SNAPSHOT=1, review the fixture diff, and
// decide whether the listings need a new review before deploying.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "fixtures", "mcp-surface.json");
const b64url = (b: Buffer) => b.toString("base64url");

// Production flags (deploy/brain-connector.service): inspector UI on, skills off.
process.env.CONNECTOR_ENABLE_UI = "1";
delete process.env.CONNECTOR_ENABLE_SKILLS;
process.env.CONNECTOR_DEV_AUTH = "1";
process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-surface-"));

const { createApp } = await import("../src/server.js");

async function getToken(base: string): Promise<string> {
  const prm: any = await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json();
  const asm: any = await (await fetch(`${prm.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";
  const reg: any = await (await fetch(asm.registration_endpoint, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
  })).json();
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  const authUrl = new URL(asm.authorization_endpoint);
  authUrl.search = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: redirectUri,
    code_challenge: challenge, code_challenge_method: "S256", resource: prm.resource,
    scope: "brain.read brain.write", state: "x",
  }).toString();
  const code = new URL((await fetch(authUrl, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
  const tok: any = await (await fetch(asm.token_endpoint, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code, redirect_uri: redirectUri,
      client_id: reg.client_id, code_verifier: verifier, resource: prm.resource,
    }).toString(),
  })).json();
  return tok.access_token;
}

/** One JSON-RPC call over streamable HTTP; accepts a JSON or SSE response. */
async function rpc(base: string, token: string, method: string, params: object, protocolVersion?: string) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (protocolVersion) headers["mcp-protocol-version"] = protocolVersion;
  const res = await fetch(`${base}/mcp`, {
    method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `${method} → HTTP ${res.status}: ${text}`);
  const json = text.startsWith("{")
    ? JSON.parse(text)
    : JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join(""));
  assert.ok(!json.error, `${method} → ${JSON.stringify(json.error)}`);
  return json.result;
}

/** Stable key order so the fixture diff shows content changes only. */
function sortKeys(v: any): any {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  }
  return v;
}

const srv = createApp().listen(0);
await new Promise((r) => srv.once("listening", r));
const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;

try {
  const token = await getToken(base);
  // The handshake Claude and ChatGPT use today.
  const LEGACY = "2025-06-18";
  const init = await rpc(base, token, "initialize", {
    protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: "surface-snapshot", version: "1" },
  });
  delete init.serverInfo?.version; // the package version is not part of the reviewed surface
  const surface = sortKeys({
    initialize: init,
    tools: (await rpc(base, token, "tools/list", {}, LEGACY)).tools,
    resources: (await rpc(base, token, "resources/list", {}, LEGACY)).resources,
    resourceTemplates: (await rpc(base, token, "resources/templates/list", {}, LEGACY)).resourceTemplates,
  });

  if (process.env.UPDATE_SNAPSHOT === "1" || !fs.existsSync(FIXTURE)) {
    fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
    fs.writeFileSync(FIXTURE, JSON.stringify(surface, null, 2) + "\n");
    console.log(`  ✓ wrote ${path.relative(process.cwd(), FIXTURE)} (${surface.tools.length} tools)`);
  } else {
    const expected = JSON.parse(fs.readFileSync(FIXTURE, "utf-8"));
    assert.deepEqual(surface, expected,
      "The MCP surface changed. If intended, run UPDATE_SNAPSHOT=1, review the diff, and check whether the directory listings need re-review.");
    console.log(`  ✓ MCP surface matches the reviewed snapshot (${surface.tools.length} tools)`);
  }
} finally {
  srv.close();
}
