// A sign-in whose page is open when the connector restarts still finishes.
//
// The page stays open for up to half an hour (creating an account, finding the
// confirmation email). Before, the sign-ins in progress lived in memory only, so
// a deploy in that time made the page answer "expired" and sent the person back
// to their app (22 Dec 2026: two people, five failed submissions).
//
// The real server (src/server.ts) runs as a process and is stopped the way
// systemd stops it. Pinned:
//   ① a page opened before the restart finishes its sign-in after it, and the
//      code it gets is exchanged for tokens;
//   ② a failed try before the restart does not cost the sign-in: the same page
//      succeeds after it;
//   ③ a sign-in stays single-use: once finished it is refused, also after
//      another restart;
//   ④ a page that expired while the connector was down is refused;
//   ⑤ what a redirect-style provider keeps server-side is encrypted in the state
//      file, comes back intact, and is dropped when the key no longer fits.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { initOAuthState, putPendingLogin, saveOAuthState, takePendingLogin } from "../src/persist.js";

const require = createRequire(import.meta.url);
const { startReferenceStore } = require("../../store/conformance/helpers.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-restart-login-"));
const stateDir = path.join(work, "state");
const stateFile = path.join(stateDir, "oauth-state.json");
const KEY = "c".repeat(64);
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const b64url = (b: Buffer) => b.toString("base64url");
const log = (s: string) => console.log(`  ${s}`);

let port = 0;
let base = "";
let storeUrl = "";

interface Proc { child: ChildProcess; exited: Promise<number | null> }
async function start(): Promise<Proc> {
  const out: string[] = [];
  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: path.resolve(HERE, ".."),
    env: {
      ...process.env, PORT: String(port), NODE_ENV: "test",
      CONNECTOR_IDP: "static", BRAIN_CLOUD_API_URL: storeUrl,
      CONNECTOR_STATE_DIR: stateDir, CONNECTOR_STATE_KEY: KEY,
      CONNECTOR_BRAIN_BASE: path.join(work, "copies"),
      CONNECTOR_DEV_AUTH: "", CONNECTOR_STORE: "", DEV_LOCAL_BRAIN: "",
      FIREBASE_API_KEY: "", FIREBASE_AUTH_DOMAIN: "", FIREBASE_PROJECT_ID: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  const listening = new Promise<void>((resolve) => {
    child.stdout!.on("data", (d) => { out.push(String(d)); if (String(d).includes("MCP:")) resolve(); });
    child.stderr!.on("data", (d) => out.push(String(d)));
  });
  await Promise.race([listening, exited.then((c) => { throw new Error(`the connector exited ${c} before listening:\n${out.join("")}`); })]);
  return { child, exited };
}
/** Stop it the way systemd does. */
async function stop(p: Proc): Promise<void> {
  p.child.kill("SIGTERM");
  assert.equal(await p.exited, 0, "the connector exits cleanly");
}

interface Page { loginId: string; verifier: string; clientId: string }
async function openPage(clientId: string): Promise<Page> {
  const verifier = b64url(crypto.randomBytes(32));
  const url = new URL(`${base}/authorize`);
  url.search = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri,
    code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    resource: `${base}/mcp`, scope: "brain.read brain.write", state: "s",
  }).toString();
  const res = await fetch(url, { redirect: "manual" });
  assert.equal(res.status, 200, "authorize renders the sign-in page");
  const loginId = /login_id: "(login_[^"]+)"/.exec(await res.text())?.[1];
  assert.ok(loginId, "the page carries its sign-in id");
  return { loginId: loginId!, verifier, clientId };
}
async function submit(p: Page, storeToken: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/authorize/complete`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ login_id: p.loginId, store_token: storeToken }),
  });
  return { status: res.status, body: await res.json() };
}
async function exchange(p: Page, redirect: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code: new URL(redirect).searchParams.get("code")!, redirect_uri: redirectUri,
      client_id: p.clientId, code_verifier: p.verifier, resource: `${base}/mcp`,
    }).toString(),
  });
  return { status: res.status, body: await res.json() };
}
const savedLogins = (): Record<string, any> => JSON.parse(fs.readFileSync(stateFile, "utf8")).pendingLogins ?? {};

async function main() {
  const ref = await startReferenceStore();
  storeUrl = ref.url;
  const probe = net.createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  port = (probe.address() as net.AddressInfo).port;
  await new Promise((r) => probe.close(r));
  base = `http://localhost:${port}`;

  let proc: Proc | null = null;
  try {
    proc = await start();
    const reg: any = await (await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri], client_name: "Restart test" }),
    })).json();
    assert.ok(reg.client_id, "registration accepted");

    // Two pages open; the second has one failed try behind it.
    const first = await openPage(reg.client_id);
    const second = await openPage(reg.client_id);
    const wrong = await submit(second, "not-the-token");
    assert.equal(wrong.status, 401, "a wrong token is refused, and the page may try again");

    await stop(proc);
    assert.deepEqual(Object.keys(savedLogins()).sort(), [first.loginId, second.loginId].sort(), "both sign-ins are in the state file at shutdown");
    assert.equal(savedLogins()[second.loginId].attempts, 1, "with the failed try counted");
    proc = await start();

    const done = await submit(first, ref.token);
    assert.equal(done.status, 200, `a page opened before the restart finishes after it (got ${done.status}: ${JSON.stringify(done.body)})`);
    const tokens = await exchange(first, done.body.redirect);
    assert.equal(tokens.status, 200, "and its code is exchanged for tokens");
    assert.ok(tokens.body.access_token && tokens.body.refresh_token);
    log("① a sign-in page opened before a restart finishes after it");

    const retried = await submit(second, ref.token);
    assert.equal(retried.status, 200, "the page with a failed try behind it succeeds after the restart");
    log("② a failed try before the restart does not cost the sign-in");

    const again = await submit(first, ref.token);
    assert.equal(again.status, 400, "a finished sign-in is refused");
    assert.equal(again.body.error_description, "unknown or expired login");
    await stop(proc);
    assert.deepEqual(savedLogins(), {}, "nothing finished is kept");
    proc = await start();
    assert.equal((await submit(first, ref.token)).status, 400, "also after another restart");
    log("③ a sign-in stays single-use across restarts");

    // A page that expires while the connector is down.
    const late = await openPage(reg.client_id);
    await stop(proc);
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.ok(state.pendingLogins[late.loginId], "kept at shutdown");
    state.pendingLogins[late.loginId].exp = Date.now() - 1;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    proc = await start();
    const expired = await submit(late, ref.token);
    assert.equal(expired.status, 400, "a page that expired while the connector was down is refused");
    assert.equal(expired.body.error_description, "unknown or expired login");
    log("④ a page that expired during the restart is refused");
    await stop(proc);
    proc = null;

    // ⑤ in this process: what a redirect-style provider keeps server-side.
    const dir = path.join(work, "unit");
    const carry = { codeVerifier: "VERIFIER-kept-server-side", nonce: "NONCE-kept-server-side" };
    const login = {
      clientId: "c", redirectUri, codeChallenge: "x", resource: "r", scope: "brain.read", state: "s",
      exp: Date.now() + 60_000, attempts: 0, carry,
    };
    initOAuthState({ dir, key: KEY });
    putPendingLogin("login_a", login);
    putPendingLogin("login_b", login);
    saveOAuthState();
    const raw = fs.readFileSync(path.join(dir, "oauth-state.json"), "utf8");
    assert.ok(!raw.includes("VERIFIER-kept-server-side") && !raw.includes("NONCE-kept-server-side"), "the state file does not hold it in the clear");
    initOAuthState({ dir, key: KEY }); // a restart
    assert.deepEqual(takePendingLogin("login_a"), login, "it comes back as it was");
    assert.equal(takePendingLogin("login_a"), undefined, "once");
    assert.equal(takePendingLogin(undefined), undefined, "a missing id finds nothing");
    assert.equal(takePendingLogin({ toString: () => "login_b" }), undefined, "an id that is not text finds nothing");
    initOAuthState({ dir, key: "d".repeat(64) }); // the key changed
    assert.equal(takePendingLogin("login_b"), undefined, "a sign-in whose secret no longer decrypts starts again");
    initOAuthState({ dir: null });
    putPendingLogin("login_c", login);
    saveOAuthState(); // no state directory: nothing to write, and no error
    assert.deepEqual(takePendingLogin("login_c"), login, "without a state directory it lives in memory, as before");
    log("⑤ a redirect-style provider's server-side secret is encrypted at rest and dropped when the key changes");

    console.log("\n✅ RESTART-LOGIN: a restart does not expire an open sign-in page.");
  } finally {
    if (proc) { proc.child.kill("SIGKILL"); await proc.exited; }
    initOAuthState({ dir: null });
    await ref.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error("\n❌ restart-login test failed:", e); process.exit(1); });
