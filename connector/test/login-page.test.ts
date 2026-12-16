// The Firebase sign-in page renders values a stranger controls: the name of a
// self-registered OAuth client (open /register) and the request's Host header.
// None of them may become markup or script, and the page (which takes a Google
// credential and a consent click) must refuse to be framed by another site.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { initOAuthState } from "../src/persist.js";
import { loginPageHtml } from "../src/firebase.js";

const log = (s: string) => console.log(`  ${s}`);
const PAYLOAD = `</span><script>alert("xss")</script><img src=x onerror=alert(1)>`;

async function main() {
  // 1. The template itself: every interpolated value is inert.
  {
    const html = loginPageHtml({
      action: "/authorize/complete</script><script>alert(2)</script>",
      loginId: "id</script><script>alert(3)</script>",
      title: `Connect <b>${PAYLOAD}</b>`,
      clientName: PAYLOAD,
      origin: `evil.test"><script>alert(4)</script>`,
    });
    assert.ok(!html.includes(`<script>alert`), "no injected <script> survives");
    assert.ok(!html.includes(`<img src=x`), "no injected element survives");
    assert.ok(html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"), "client name shown as text");
    assert.ok(!/<\/script><script>alert\(2\)/.test(html), "action cannot close the inline script");
    assert.match(html, /<input type="checkbox" id="nomail">/, "email opt-out offered, not pre-ticked");
    assert.ok(html.indexOf("getting-started guide") < html.indexOf('id="btn"'), "notice comes before the sign-in buttons");
    assert.match(html, /id="swap">Create an account</, "a new person can create an account here");
    assert.match(html, /id="forgot">Forgot password\?</);
    for (const script of html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)) {
      new Function(script[1].replace(/^import .*$/gm, "")); // parses
    }
    log("① login page escapes client name, title, origin and script data");
  }

  // 2. Through the app: a hostile self-registered name reaches /authorize inert,
  //    and the page is served frame-protected.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-login-page-"));
  for (const k of ["NODE_ENV", "CONNECTOR_DEV_AUTH", "CONNECTOR_STORE", "DEV_LOCAL_BRAIN", "OIDC_ISSUER", "OIDC_CLIENT_ID"]) delete process.env[k];
  process.env.CONNECTOR_BRAIN_BASE = path.join(work, "copies");
  process.env.CONNECTOR_IDP = "firebase";
  process.env.FIREBASE_API_KEY = "test-key";
  process.env.FIREBASE_AUTH_DOMAIN = "test.firebaseapp.com";
  process.env.FIREBASE_PROJECT_ID = "test-project";
  process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
  initOAuthState({ dir: path.join(work, "state"), key: crypto.randomBytes(32).toString("hex") });

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
  try {
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const reg: any = await (await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirectUri], client_name: PAYLOAD }),
    })).json();
    assert.ok(reg.client_id, "registration accepted");

    const url = new URL(`${base}/authorize`);
    url.search = new URLSearchParams({
      response_type: "code", client_id: reg.client_id, redirect_uri: redirectUri,
      code_challenge: crypto.createHash("sha256").update("v".repeat(43)).digest("base64url"),
      code_challenge_method: "S256", resource: `${base}/mcp`, scope: "brain.read brain.write", state: "s",
    }).toString();
    const res = await fetch(url, { redirect: "manual" });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(!html.includes(`<script>alert`), "registered client name is not rendered as markup");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    log("② firebase /authorize page: hostile client name inert, framing refused");
  } finally {
    srv.close();
  }
}

main().then(() => console.log("✓ login page tests passed"), (e) => { console.error(e); process.exit(1); });
