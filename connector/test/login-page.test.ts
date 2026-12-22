// The Firebase sign-in page renders values a stranger controls: the name of a
// self-registered OAuth client (open /register) and the request's Host header.
// None of them may become markup or script, and the page (which takes a Google
// credential and a consent click) must refuse to be framed by another site.
//
// An account can ask for a second step at sign-in, the six-digit code from an
// authenticator app. The page then shows a third panel; for every other
// account it must behave as before. Part ③ runs the page's own script against
// stand-ins for the browser and for Firebase.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { initOAuthState } from "../src/persist.js";
import { loginPageHtml } from "../src/firebase.js";

const log = (s: string) => console.log(`  ${s}`);

// ---- stand-ins for part ③ ----

type Listener = (ev: { preventDefault(): void }) => unknown;
class El {
  value = ""; textContent = ""; disabled = false; placeholder = ""; autocomplete = ""; minLength = 0;
  selected = false;
  onclick: Listener | null = null;
  private classes = new Set<string>();
  private listeners = new Map<string, Listener[]>();
  classList = { add: (c: string) => { this.classes.add(c); }, remove: (c: string) => { this.classes.delete(c); } };
  constructor(public id: string, public hidden: boolean, private page: Page) {}
  isError() { return this.classes.has("err"); }
  addEventListener(type: string, fn: Listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeAttribute() {}
  checkValidity() { return true; }
  focus() { this.page.focused = this.id; }
  select() { this.selected = true; }
  /** Fires an event and waits for what its handlers started, also what they did not wait for themselves. */
  async fire(type: string) {
    await Promise.all((this.listeners.get(type) ?? []).map((fn) => fn({ preventDefault() {} })));
    await new Promise((done) => setImmediate(done));
  }
}

const RIGHT = "123456";
const LOCKED = "999999"; // stands for any code, once codes are no longer checked

class Page {
  focused = "";
  now = 1_000;
  location: string | null = null;
  posted: any[] = [];
  checked: string[] = [];
  private els = new Map<string, El>();
  /** What the first step of a sign-in answers: a signed-in person, or the error that asks for a code. */
  firstStep: () => Promise<unknown> = async () => this.signedIn("token-1");

  constructor(private html: string) {
    const script = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)][0][1];
    const names = (lib: string) => script.match(new RegExp(`^import \\{ (.*) \\} from ".*${lib}\\.js";$`, "m"))![1].split(", ");
    const firebase: Record<string, unknown> = {
      initializeApp: () => ({}), getAuth: () => ({}), GoogleAuthProvider: class {},
      signInWithPopup: () => this.firstStep(), signInWithEmailAndPassword: () => this.firstStep(),
      createUserWithEmailAndPassword: () => this.firstStep(),
      sendEmailVerification: async () => {}, sendPasswordResetEmail: async () => {}, signOut: async () => {},
      getMultiFactorResolver: (_auth: unknown, err: { resolver: unknown }) => err.resolver,
      TotpMultiFactorGenerator: { FACTOR_ID: "totp", assertionForSignIn: (uid: string, code: string) => ({ uid, code }) },
    };
    const imported = [...names("firebase-app"), ...names("firebase-auth")];
    for (const name of imported) assert.ok(name in firebase, `the page imports ${name}, which the stand-in knows`);
    const page = this;
    const document = { hidden: false, onvisibilitychange: null, getElementById: (id: string) => this.el(id) };
    const window = { set location(to: string) { page.location = to; } };
    const fetch = async (url: string, init: { body: string }) => {
      this.posted.push({ url, ...JSON.parse(init.body) });
      return { status: 200, json: async () => ({ redirect: "https://client.test/back" }) };
    };
    new Function("document", "window", "fetch", "Date", ...imported, script.replace(/^import .*$/gm, ""))(
      document, window, fetch, { now: () => this.now }, ...imported.map((name) => firebase[name]));
  }
  el(id: string) {
    if (!this.els.has(id)) {
      assert.ok(this.html.includes(`id="${id}"`), `the page has an element "${id}"`);
      this.els.set(id, new El(id, new RegExp(`id="${id}"[^>]*\\shidden[\\s>]`).test(this.html), this));
    }
    return this.els.get(id)!;
  }
  signedIn(idToken: string) {
    return { user: { emailVerified: true, email: "mina@example.com", refreshToken: "refresh-" + idToken, getIdToken: async () => idToken } };
  }
  /** The error Firebase raises for an account with an authenticator app. */
  secondStep(factorId = "totp") {
    const resolver = {
      hints: [{ uid: "factor-1", factorId }],
      resolveSignIn: async (assertion: { code: string }) => {
        this.checked.push(assertion.code);
        if (assertion.code === LOCKED) throw { code: "auth/quota-exceeded" };
        if (assertion.code !== RIGHT) throw { code: "auth/invalid-verification-code" };
        return this.signedIn("token-with-code");
      },
    };
    return { code: "auth/multi-factor-auth-required", resolver };
  }
  async withPassword() { this.el("em").value = "mina@example.com"; this.el("pa").value = "a password"; await this.el("pw").fire("submit"); }
  async type(code: string) { this.el("otp").value = code; await this.el("otp").fire("input"); }
  message() { return this.el("msg").textContent; }
  panels() { return ["ask", "wait", "code"].filter((id) => !this.el(id).hidden).join(","); }
}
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
    assert.match(html, /id="swap">Create an account</, "a new person can create an account here");
    assert.match(html, /id="forgot">Forgot password\?</);
    for (const script of html.matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)) {
      new Function(script[1].replace(/^import .*$/gm, "")); // parses
    }
    log("① login page escapes client name, title, origin and script data");

    // The panel for the code is in the page, hidden until a sign-in asks for it.
    assert.match(html, /<section class="wait code" id="code" hidden>/, "the code panel starts hidden");
    const field = html.match(/<input id="otp"[^>]*>/)![0];
    assert.match(field, /inputmode="numeric"/);
    assert.match(field, /autocomplete="one-time-code"/);
    // No length limit on the field itself: a browser would cut a pasted "123 456" short.
    assert.ok(!/maxlength/i.test(field), "the code field has no maxlength");
    assert.equal(html.match(/<input id="otp"/g)!.length, 1, "the six boxes are one field");
    // Everything Firebase is loaded from one version.
    const versions = new Set([...html.matchAll(/gstatic\.com\/firebasejs\/([\d.]+)\//g)].map((m) => m[1]));
    assert.equal(versions.size, 1, "one Firebase version on the page");
    assert.match(html, /import \{[^}]*getMultiFactorResolver, TotpMultiFactorGenerator \}/);

    // The link for a lost authenticator app: only when its address is configured, and inert.
    assert.ok(!html.includes("I can't use my authenticator app"), "no recovery link unless one is configured");
    process.env.TWO_FACTOR_RECOVERY_URL = "http://plain.test/recover";
    assert.ok(!loginPageHtml({ action: "/a", title: "t" }).includes("plain.test"), "a recovery address must be https");
    process.env.TWO_FACTOR_RECOVERY_URL = `https://app.test/recover"><script>alert(5)</script>`;
    const linked = loginPageHtml({ action: "/a", title: "t" });
    assert.ok(!linked.includes(`<script>alert`), "a recovery address cannot become markup");
    assert.ok(linked.includes(`<a href="https://app.test/recover&quot;&gt;&lt;script&gt;alert(5)&lt;/script&gt;" target="_blank" rel="noopener noreferrer">`), "the recovery address is shown escaped");
    delete process.env.TWO_FACTOR_RECOVERY_URL;
    log("① the code panel is in the page, hidden, with one field; the recovery link is opt-in and inert");
  }

  // 3. The page's own script, with stand-ins for the browser and Firebase.
  {
    const html = loginPageHtml({ action: "/authorize/complete", loginId: "login-1", title: "Connect", clientName: "Example" });
    const open = () => new Page(html);

    // An account without a second step: unchanged, the code panel never shows.
    let page = open();
    assert.equal(page.panels(), "ask");
    await page.withPassword();
    assert.deepEqual(page.posted, [{ url: "/authorize/complete", login_id: "login-1", id_token: "token-1", refresh_token: "refresh-token-1" }]);
    assert.equal(page.location, "https://client.test/back");
    assert.equal(page.el("code").hidden, true);
    assert.deepEqual(page.checked, []);

    // With a second step, by password and by Google: the panel, then the code, then on as before.
    for (const start of ["password", "google"] as const) {
      page = open();
      page.firstStep = async () => { throw page.secondStep(); };
      if (start === "password") await page.withPassword(); else await page.el("btn").fire("click");
      assert.equal(page.panels(), "code", `${start}: the code panel replaces the form`);
      assert.equal(page.focused, "otp");
      assert.equal(page.message(), "");
      assert.deepEqual(page.posted, [], "nothing is connected before the code");

      await page.type("000000");
      assert.equal(page.message(), "That code is not right. Check your app and try again.");
      assert.ok(page.el("msg").isError());
      assert.equal(page.panels(), "code");
      assert.equal(page.el("otp").selected, true, "the refused digits are selected");
      assert.equal(page.el("codebtn").disabled, false);
      assert.deepEqual(page.posted, []);

      await page.type(" 123 4567"); // as an app shows it, and one digit too many
      assert.equal(page.el("otp").value, RIGHT);
      assert.deepEqual(page.checked, ["000000", RIGHT], "the sixth digit sends the code, once");
      assert.deepEqual(page.posted, [{ url: "/authorize/complete", login_id: "login-1", id_token: "token-with-code", refresh_token: "refresh-token-with-code" }]);
      assert.equal(page.location, "https://client.test/back");
    }

    // A short code is not sent; the button sends a full one again.
    page = open();
    page.firstStep = async () => { throw page.secondStep(); };
    await page.withPassword();
    await page.type("123");
    await page.el("codef").fire("submit");
    assert.equal(page.message(), "Type the six digits from your app.");
    assert.deepEqual(page.checked, []);
    await page.type(LOCKED);
    assert.equal(page.message(), "Too many wrong codes. Wait a minute, then try again.");
    await page.el("codef").fire("submit");
    assert.deepEqual(page.checked, [LOCKED, LOCKED]);
    assert.equal(page.panels(), "code");

    // Back returns to the form, and the step that was left takes no more codes.
    await page.el("codeback").fire("click");
    assert.equal(page.panels(), "ask");
    assert.equal(page.message(), "");
    assert.equal(page.el("pwbtn").disabled, false);
    await page.type(RIGHT);
    assert.deepEqual(page.checked, [LOCKED, LOCKED]);
    assert.deepEqual(page.posted, []);

    // The page's life applies to the code step too.
    page = open();
    page.firstStep = async () => { throw page.secondStep(); };
    await page.withPassword();
    page.now += 30 * 60_000;
    await page.type(RIGHT);
    assert.match(page.message(), /This page has expired/);
    assert.deepEqual(page.checked, []);
    assert.equal(page.panels(), "ask");

    // A second step of another kind is said plainly, and the form stays.
    page = open();
    page.firstStep = async () => { throw page.secondStep("phone"); };
    await page.withPassword();
    assert.equal(page.message(), "This account asks for a second step that this page cannot show.");
    assert.equal(page.panels(), "ask");
    assert.equal(page.el("pwbtn").disabled, false);

    // A wrong password is still a wrong password.
    page = open();
    page.firstStep = async () => { throw { code: "auth/invalid-credential" }; };
    await page.withPassword();
    assert.match(page.message(), /Incorrect email or password/);
    assert.equal(page.panels(), "ask");
    log("③ a sign-in that asks for a code gets the code panel; every other sign-in is unchanged");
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
