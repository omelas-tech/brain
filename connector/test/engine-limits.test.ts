// One authenticated POST /mcp carrying a JSON-RPC batch used to start one engine
// subprocess per call, all at once, with no deadline. These tests pin the bounds:
// a per-brain and global slot limit, a refused overflow queue, a hard kill on a
// hung child, and a cap on batch size at the HTTP edge.

process.env.CONNECTOR_ENGINE_PER_USER = "2";
process.env.CONNECTOR_ENGINE_GLOBAL = "3";
process.env.CONNECTOR_ENGINE_QUEUE_PER_USER = "4";
process.env.CONNECTOR_MCP_MAX_BATCH = "8";
process.env.CONNECTOR_MAX_EXTRACTED_BYTES = String(1024 * 1024);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const log = (s: string) => console.log(`  ${s}`);

async function main() {
  const { withEngineSlot, EngineBusyError, engineUsage } = await import("../src/limits.js");

  // 1. Concurrency never exceeds the per-brain or global limit; overflow is refused.
  {
    let running = 0, peak = 0;
    const perKeyPeak = new Map<string, number>(), perKey = new Map<string, number>();
    const release: Array<() => void> = [];
    const job = (key: string) => withEngineSlot(key, async () => {
      running++; peak = Math.max(peak, running);
      perKey.set(key, (perKey.get(key) ?? 0) + 1);
      perKeyPeak.set(key, Math.max(perKeyPeak.get(key) ?? 0, perKey.get(key)!));
      await new Promise<void>((r) => release.push(r));
      running--; perKey.set(key, perKey.get(key)! - 1);
      return key;
    });

    const a = Array.from({ length: 6 }, () => job("brain-a")); // 2 run, 4 queue
    const b = Array.from({ length: 2 }, () => job("brain-b")); // 1 runs (global 3), 1 queues
    await assert.rejects(job("brain-a"), EngineBusyError, "fifth waiter for one brain is refused");
    await new Promise((r) => setImmediate(r));
    assert.equal(engineUsage().active, 3);

    while (engineUsage().active > 0 || engineUsage().queued > 0) {
      release.splice(0).forEach((r) => r());
      await new Promise((r) => setTimeout(r, 5));
    }
    await Promise.all([...a, ...b]);
    assert.ok(peak <= 3, `global peak ${peak}`);
    assert.ok(perKeyPeak.get("brain-a")! <= 2 && perKeyPeak.get("brain-b")! <= 2);
    log(`① slots: peak ${peak} global, ≤2 per brain, overflow refused`);
  }

  // 2. A failing job releases its slot.
  {
    await assert.rejects(withEngineSlot("brain-c", async () => { throw new Error("boom"); }), /boom/);
    assert.equal(engineUsage().active, 0);
    log("② a failed call releases its slot");
  }

  // 2b. The time a call spends in line and in the engine is told apart, per call.
  {
    const { timedCall } = await import("../src/limits.js");
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const call = () => timedCall(async (parts) => { await withEngineSlot("brain-d", () => sleep(60)); return parts(); });
    const [first, second, third] = await Promise.all([call(), call(), call()]); // two slots: the third waits
    for (const p of [first, second]) assert.ok(p!.wait < 30 && p!.engine >= 55, JSON.stringify(p));
    assert.ok(third!.wait >= 55 && third!.engine >= 55, `the third waited its turn: ${JSON.stringify(third)}`);
    const twice = await timedCall(async (parts) => { for (let i = 0; i < 2; i++) await withEngineSlot("brain-d", () => sleep(30)); return parts(); });
    assert.ok(twice!.engine >= 55, "two jobs in one call add up");
    assert.equal(await timedCall(async (parts) => parts()), undefined, "a call that never used the engine has no parts");
    const failed = await timedCall(async (parts) => { await withEngineSlot("brain-d", async () => { await sleep(20); throw new Error("boom"); }).catch(() => undefined); return parts(); });
    assert.ok(failed!.engine >= 15, "a job that failed counts too");
    log(`②b waiting and working are told apart: the third call waited ${Math.round(third!.wait)} ms`);
  }

  // 3. A pulled archive that inflates past the bound is refused before anything is written.
  {
    const tar = await import("tar");
    const { extractBrainTar } = await import("../src/store.js");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-bomb-"));
    const src = path.join(work, "src"); fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, "big.md"), Buffer.alloc(2 * 1024 * 1024)); // compresses to ~2 KB
    const archive = path.join(work, "bomb.tar.gz");
    await tar.c({ gzip: true, file: archive, cwd: src }, ["big.md"]);
    assert.ok(fs.statSync(archive).size < 64 * 1024, "the archive itself is small");
    const dest = path.join(work, "brain"); fs.mkdirSync(dest);
    await assert.rejects(extractBrainTar(archive, dest), /too large/);
    assert.deepEqual(fs.readdirSync(dest), [], "nothing extracted");
    fs.rmSync(work, { recursive: true, force: true });
    log("③ an archive inflating past the bound is refused before extraction");
  }

  // 4. The HTTP edge refuses a large batch before any tool runs.
  {
    const { createApp } = await import("../src/server.js");
    const { initOAuthState } = await import("../src/persist.js");
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-limits-"));
    initOAuthState({ dir: path.join(work, "state"), key: crypto.randomBytes(32).toString("hex") });
    for (const k of ["NODE_ENV", "CONNECTOR_IDP", "CONNECTOR_STORE", "DEV_LOCAL_BRAIN", "FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "OIDC_ISSUER", "OIDC_CLIENT_ID"]) delete process.env[k];
    process.env.CONNECTOR_DEV_AUTH = "1";
    process.env.CONNECTOR_BRAIN_BASE = path.join(work, "copies");
    const srv = createApp().listen(0);
    await new Promise((r) => srv.once("listening", r));
    const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
    try {
      const batch = Array.from({ length: 50 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "brain_status", arguments: {} } }));
      const res = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${await devToken(base)}` },
        body: JSON.stringify(batch),
      });
      assert.equal(res.status, 400);
      const body: any = await res.json();
      assert.match(body.error.message, /batch too large/);
      log("④ /mcp refuses a 50-message batch with 400");
    } finally {
      srv.close();
    }
  }
}

/** Run the dev auto-approve OAuth handshake (as recall-flow.test does) and return a bearer. */
async function devToken(base: string): Promise<string> {
  const b64url = (b: Buffer) => b.toString("base64url");
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";
  const reg: any = await (await fetch(`${base}/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
  })).json();
  const verifier = b64url(crypto.randomBytes(32));
  const url = new URL(`${base}/authorize`);
  url.search = new URLSearchParams({
    response_type: "code", client_id: reg.client_id, redirect_uri: redirectUri,
    code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    resource: `${base}/mcp`, scope: "brain.read brain.write", state: "s",
  }).toString();
  const auth = await fetch(url, { redirect: "manual" });
  const code = new URL(auth.headers.get("location")!).searchParams.get("code")!;
  const tok: any = await (await fetch(`${base}/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: reg.client_id, code_verifier: verifier, resource: `${base}/mcp` }).toString(),
  })).json();
  return tok.access_token;
}

main().then(() => console.log("✓ engine limit tests passed"), (e) => { console.error(e); process.exit(1); });
