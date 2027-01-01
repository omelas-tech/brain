// Firebase identity for the connector.
//
// Login is client-side (the browser signs in with Google via the Firebase web
// SDK and gets an ID token); the connector verifies that token SERVER-SIDE here.
// Verification is secret-free — we validate the JWT against Google's public
// certs, so the connector needs only the (public) project config, no service
// account key. This is the same Firebase project brain-cloud already uses.

import crypto from "node:crypto";

const CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
}

/** Read the (public) Firebase web config from env. Null if not configured. */
export function firebaseConfig(): FirebaseWebConfig | null {
  const { FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID } = process.env;
  if (!FIREBASE_API_KEY || !FIREBASE_AUTH_DOMAIN || !FIREBASE_PROJECT_ID) return null;
  return {
    apiKey: FIREBASE_API_KEY,
    authDomain: FIREBASE_AUTH_DOMAIN,
    projectId: FIREBASE_PROJECT_ID,
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
    appId: process.env.FIREBASE_APP_ID,
  };
}

export const isFirebaseConfigured = () => firebaseConfig() !== null;

let certCache: { certs: Record<string, string>; exp: number } | null = null;

async function googleCerts(): Promise<Record<string, string>> {
  if (certCache && certCache.exp > Date.now()) return certCache.certs;
  const res = await fetch(CERTS_URL);
  const certs = (await res.json()) as Record<string, string>;
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
  certCache = { certs, exp: Date.now() + maxAge * 1000 };
  return certs;
}

export interface FirebaseIdentity {
  uid: string;
  email?: string;
  name?: string;
}

/**
 * Renew a Firebase ID token from a Firebase REFRESH token (securetoken API).
 * This is what lets a connector session outlive the 1-hour ID token: the OAuth
 * refresh grant renews the Google credential server-side, with no user present.
 * `permanent: true` means the credential itself was refused (revoked / disabled
 * account) — the caller must kill the session; anything else, a fault of our own
 * setup included, is retryable and must NOT invalidate the user's grant.
 */
export class FirebaseRefreshError extends Error {
  permanent: boolean;
  /** Google's own code for the refusal (TOKEN_EXPIRED, USER_NOT_FOUND, …), safe to log. */
  code?: string;
  /** The HTTP status Google answered with, when it answered. */
  status?: number;
  constructor(message: string, permanent: boolean, code?: string, status?: number) {
    super(message);
    this.permanent = permanent;
    this.code = code;
    this.status = status;
  }
}

/**
 * The only answers that end a sign-in: Google says, in these words and with a
 * 400, that the credential or its account is no longer good. The status alone
 * proves nothing: a wrong API key of ours is also a 400, and would otherwise
 * sign out everybody whose app renews.
 */
const SIGN_IN_OVER = new Set(["TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN"]);

/**
 * The code at the start of a Google error message ("TOKEN_EXPIRED", or
 * "INVALID_REFRESH_TOKEN : some text"). Only the code is taken: the rest is free
 * text and may name an account.
 */
const googleErrorCode = (message: unknown): string | undefined =>
  typeof message === "string" ? /^([A-Z][A-Z_]{2,39})(?: ?: .*)?$/.exec(message)?.[1] : undefined;

export async function refreshFirebaseIdToken(refreshToken: string): Promise<{ idToken: string; refreshToken: string }> {
  const cfg = firebaseConfig();
  if (!cfg) throw new FirebaseRefreshError("Firebase not configured", false);
  let res: Response;
  try {
    res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${cfg.apiKey}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
    });
  } catch (e) {
    throw new FirebaseRefreshError(`securetoken unreachable: ${(e as Error).message}`, false);
  }
  if (!res.ok) {
    let detail: unknown;
    try { detail = ((await res.json()) as any)?.error?.message; } catch { /* body optional */ }
    const code = googleErrorCode(detail);
    const over = res.status === 400 && code !== undefined && SIGN_IN_OVER.has(code);
    throw new FirebaseRefreshError(`identity refresh refused: ${detail ?? res.status}`, over, code, res.status);
  }
  // Cut off or not JSON: no token, so the check below asks for another try.
  const d = (await res.json().catch(() => null)) as { id_token?: string; refresh_token?: string } | null;
  if (!d?.id_token) throw new FirebaseRefreshError("identity refresh returned no token", false, undefined, res.status);
  return { idToken: d.id_token, refreshToken: d.refresh_token ?? refreshToken };
}

/** Verify a Firebase ID token (RS256, against Google's certs) and return the identity. */
export async function verifyFirebaseIdToken(idToken: string): Promise<FirebaseIdentity> {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID not set");

  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const [h, p, s] = parts;
  const header = JSON.parse(Buffer.from(h, "base64url").toString());
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());

  const certPem = (await googleCerts())[header.kid];
  if (!certPem) throw new Error("unknown signing key");
  const pubKey = new crypto.X509Certificate(certPem).publicKey;
  const ok = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), pubKey, Buffer.from(s, "base64url"));
  if (!ok) throw new Error("invalid signature");

  if (claims.aud !== projectId) throw new Error("audience mismatch");
  if (claims.iss !== `https://securetoken.google.com/${projectId}`) throw new Error("issuer mismatch");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) throw new Error("token expired");
  if (!claims.sub) throw new Error("no subject");
  // An email-and-password account proves nothing about its address until the
  // user confirms it; Brain Cloud refuses such accounts, so refuse them here too
  // with a message that says what to do. Google sign-in always sets it true.
  const provider = claims.firebase && claims.firebase.sign_in_provider;
  if (provider === "password" && claims.email_verified !== true) {
    throw new Error("email address not confirmed: open the link in the email from Brain Memory (check your junk folder too), then sign in again");
  }

  return { uid: claims.sub, email: claims.email, name: claims.name };
}

/**
 * The connector's OAuth consent / sign-in screen.
 *
 * Visuals are ported from the approved `Brain Connect.html` design (dark; accent now the brand blue
 * "deep-lab" brand): the firing-node brain glyph (no emoji), a Claude Code → your
 * brain connection visual, the requested scopes, an ambient connectome backdrop,
 * and a Google button. Behaviour is unchanged from the old minimal page: Google
 * login via the Firebase web SDK, then POST the resulting ID token (as JSON) to
 * `action`. On a JSON `{redirect}` response it navigates there (the OAuth flow);
 * otherwise it shows the returned JSON.
 *
 * `clientName`, `scope`, and `origin` tailor the consent copy to the actual
 * request (the OAuth client, what it asked for, and the host shown in the trust
 * footer); all are optional so the demo page renders with sensible defaults.
 */
/** Escape text for an HTML element or a quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

/** JSON for an inline <script>: `<` and line separators cannot end the script or break the literal. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** How long the page waits for an address to be confirmed; just under the server's LOGIN_TTL_MS. */
const LOGIN_PAGE_MS = 29 * 60_000;

/** Brain Cloud's address for the account emails, or null to let Firebase send them. */
function accountEmailApi(): string | null {
  const url = (process.env.BRAIN_CLOUD_API_URL ?? "").replace(/\/+$/, "");
  return /^https:\/\//.test(url) ? url : null;
}

/**
 * Where a person goes when their account asks for a code from an authenticator
 * app and they cannot give one. Unset by default: the page then shows no link.
 */
function codeRecoveryUrl(): string | null {
  const url = process.env.TWO_FACTOR_RECOVERY_URL ?? "";
  return /^https:\/\/[^\s]+$/.test(url) ? url : null;
}

export function loginPageHtml(opts: {
  action: string;
  loginId?: string;
  title: string;
  clientName?: string;
  scope?: string;
  origin?: string;
}): string {
  const cfg = firebaseConfig();
  // Every value below can come from an untrusted party (a self-registered
  // client's name, the request's Host header), so all of it is escaped.
  const clientLabel = escapeHtml(opts.clientName || "An MCP client");
  const scopes = (opts.scope || "brain.read brain.write").split(/\s+/).filter(Boolean);
  const canWrite = scopes.includes("brain.write");
  const verb = canWrite ? "read and write" : "read";
  const origin = escapeHtml(opts.origin || "mcp.brainmemory.ai");
  const title = escapeHtml(opts.title);
  const recovery = codeRecoveryUrl();

  // The brand mark, the same drawing as website/public/icon.svg (64-space).
  const MARK =
    `<g transform="translate(-0.4 3.65)">` +
    `<g stroke-width="3" stroke-linecap="round" fill="none">` +
    `<line x1="30" y1="34" x2="32" y2="12" stroke="#46C6FF"/>` +
    `<line x1="30" y1="34" x2="51" y2="44" stroke="#F2F6F8" stroke-opacity="0.5"/>` +
    `<line x1="30" y1="34" x2="13" y2="47" stroke="#F2F6F8" stroke-opacity="0.25"/>` +
    `</g>` +
    `<circle cx="32" cy="11" r="4.4" fill="#46C6FF"/>` +
    `<circle cx="51.5" cy="44.5" r="3.4" fill="#F2F6F8" fill-opacity="0.5"/>` +
    `<circle cx="12.5" cy="47.5" r="2.6" fill="#F2F6F8" fill-opacity="0.25"/>` +
    `<circle cx="30" cy="34" r="8" fill="#F2F6F8"/>` +
    `</g>`;
  const faviconSvg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0E1418"/>` +
    `<g transform="translate(32 32) scale(0.72) translate(-32 -32)">${MARK}</g></svg>`;
  const favicon = `data:image/svg+xml,${encodeURIComponent(faviconSvg)}`;

  // Requested scopes — only show "Write & reinforce" when brain.write was asked for.
  const scopeRows =
    `<div class="scope">
      <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="2.6"/></svg>
      <div class="tx"><strong>Recall memories</strong><span>Run deterministic recall and read stored memories</span></div>
    </div>` +
    (canWrite ? `<div class="scope">
      <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
      <div class="tx"><strong>Write &amp; reinforce</strong><span>Create memories and strengthen them on recall</span></div>
    </div>` : "") +
    `<div class="scope">
      <svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 1-9 9 9 9 0 0 1-6.7-3M3 12a9 9 0 0 1 9-9 9 9 0 0 1 6.7 3M3 4v5h5M21 20v-5h-5"/></svg>
      <div class="tx"><strong>Sync across agents</strong><span>Keep one brain consistent across your CLI tools</span></div>
    </div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<link rel="icon" type="image/svg+xml" href="${favicon}" />
<style>
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap');

:root {
  --bg:        #07090A;
  --surface:   #0F1417;
  --surface-2: #151B1F;
  --surface-3: #1B2329;
  --border:        rgba(231, 245, 240, 0.09);
  --border-strong: rgba(231, 245, 240, 0.15);
  --fg:   #E9EFEC;
  --fg-2: #97A09C;
  --fg-3: #5A625F;
  --fg-4: #3C423F;
  --accent:        #46C6FF;
  --accent-bright: #8FDDFF;
  --accent-soft:   color-mix(in srgb, var(--accent) 12%, transparent);
  --accent-line:   color-mix(in srgb, var(--accent) 42%, transparent);
  --accent-glow:   color-mix(in srgb, var(--accent) 40%, transparent);
  --border-accent: rgba(70, 198, 255, 0.30);
  --sans: 'Space Grotesk', system-ui, sans-serif;
  --mono: 'JetBrains Mono', ui-monospace, monospace;
  --ease: cubic-bezier(0.22, 0.61, 0.36, 1);
}

* , *::before, *::after { box-sizing: border-box; }
html, body { height: 100%; }
body {
  margin: 0; background: var(--bg); color: var(--fg);
  font-family: var(--sans); font-size: 15px; line-height: 1.55;
  -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
  display: flex; align-items: center; justify-content: center;
  min-height: 100%; padding: 28px 20px; overflow-x: hidden; overflow-y: auto;
}
svg { display: block; }
::selection { background: rgba(70,198,255,0.26); color: #F2F6F8; }

#field { position: fixed; inset: 0; z-index: 0; }
.vignette {
  position: fixed; inset: 0; z-index: 1; pointer-events: none;
  background: radial-gradient(78% 70% at 50% 46%, transparent 0%, rgba(7,9,10,0.62) 58%, var(--bg) 100%);
}

.card {
  position: relative; z-index: 2; width: min(440px, calc(100vw - 40px));
  margin: auto;
  background: rgba(15, 20, 23, 0.82);
  backdrop-filter: blur(18px) saturate(1.1); -webkit-backdrop-filter: blur(18px) saturate(1.1);
  border: 1px solid var(--border-strong); border-radius: 22px;
  padding: 38px 36px 30px;
  box-shadow: 0 30px 80px -20px rgba(0,0,0,0.7), 0 0 0 1px rgba(0,0,0,0.3);
  animation: rise .7s var(--ease) both;
}
@keyframes rise { from { opacity: 0; transform: translateY(14px) scale(.99); } to { opacity: 1; transform: none; } }

.connect-row { display: flex; align-items: center; justify-content: center; gap: 0; margin-bottom: 30px; }
.node {
  width: 62px; height: 62px; border-radius: 16px; flex: none;
  display: grid; place-items: center; position: relative;
}
.node.client { background: var(--surface-2); border: 1px solid var(--border-strong); }
.node.client svg { width: 28px; height: 28px; color: var(--fg-2); }
.node.brain {
  background: radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--accent) 22%, var(--surface-2)), var(--surface-2));
  border: 1px solid var(--border-accent);
  box-shadow: 0 0 28px -4px var(--accent-glow);
}
.node.brain svg { width: 40px; height: 40px; }
.node .tag {
  position: absolute; top: calc(100% + 9px); left: 50%; transform: translateX(-50%);
  font-family: var(--mono); font-size: 0.62rem; letter-spacing: 0.04em; color: var(--fg-3); white-space: nowrap;
  max-width: 150px; overflow: hidden; text-overflow: ellipsis; /* an app's name of any length stays by its icon */
}
.wire { width: 70px; height: 28px; position: relative; }
.wire svg { width: 100%; height: 100%; overflow: visible; }
.wire .track { stroke: var(--border-strong); stroke-width: 1.5; fill: none; stroke-dasharray: 3 4; }
.wire .spark { fill: var(--accent-bright); filter: drop-shadow(0 0 5px var(--accent)); }

.lede { text-align: center; }
.lede .eyebrow {
  font-family: var(--mono); font-size: 0.66rem; letter-spacing: 0.2em; text-transform: uppercase;
  color: var(--fg-3); margin-bottom: 12px;
}
.lede h1 { margin: 0; font-size: 1.42rem; font-weight: 600; letter-spacing: -0.02em; }
.lede p { margin: 10px auto 0; max-width: 320px; color: var(--fg-2); font-size: 0.94rem; overflow-wrap: anywhere; }
.lede p b { color: var(--fg); font-weight: 500; }
.lede .hint b { color: var(--fg); font-weight: 500; }
.lede .hint { margin-top: 12px; font-family: var(--mono); font-size: 0.72rem; line-height: 1.5; color: var(--fg-2); }

.scopes { margin: 28px 0 26px; border: 1px solid var(--border); border-radius: 14px; overflow: hidden; }
.scopes .sc-head {
  font-family: var(--mono); font-size: 0.62rem; letter-spacing: 0.16em; text-transform: uppercase;
  color: var(--fg-3); padding: 12px 16px; background: var(--surface-2); border-bottom: 1px solid var(--border);
}
.scope { display: flex; gap: 13px; padding: 14px 16px; border-bottom: 1px solid var(--border); }
.scope:last-child { border-bottom: 0; }
.scope .ic { width: 17px; height: 17px; flex: none; color: var(--accent); margin-top: 1px; }
.scope .tx strong { display: block; font-size: 0.9rem; font-weight: 500; color: var(--fg); }
.scope .tx span { font-size: 0.82rem; color: var(--fg-3); }

.gbtn {
  display: flex; align-items: center; justify-content: center; gap: 12px; width: 100%;
  font-family: var(--sans); font-size: 0.98rem; font-weight: 600; color: #06131A;
  background: var(--accent); border: 0; border-radius: 12px; padding: 14px 20px;
  cursor: pointer; transition: background .2s, box-shadow .2s, transform .12s;
}
.gbtn:hover { background: var(--accent-bright); box-shadow: 0 0 32px -4px var(--accent-glow); }
.gbtn:active { transform: translateY(1px); }
.gbtn:disabled { opacity: .6; cursor: progress; }
.gbtn .gwrap { width: 20px; height: 20px; background: #fff; border-radius: 4px; display: grid; place-items: center; }
.gbtn .gwrap svg { width: 14px; height: 14px; }

.or { display: flex; align-items: center; gap: 12px; margin: 18px 0 14px; font-family: var(--mono); font-size: 0.66rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--fg-4); }
.or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--border); }
.pw { display: grid; gap: 10px; }
.pw input {
  width: 100%; font-family: var(--sans); font-size: 0.95rem; color: var(--fg);
  background: var(--surface-2); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px;
}
.pw input:focus { outline: none; border-color: var(--accent); }
.pw button {
  width: 100%; font-family: var(--sans); font-size: 0.95rem; font-weight: 600; color: var(--fg);
  background: transparent; border: 1px solid var(--border-strong); border-radius: 12px; padding: 12px 20px; cursor: pointer;
}
.pw button:hover { border-color: var(--accent); }
.pw button:disabled { opacity: .6; cursor: progress; }

.pw input:focus-visible, .pw button:focus-visible, .gbtn:focus-visible, .links button:focus-visible { outline: 2px solid var(--accent-bright); outline-offset: 2px; }
.links { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 16px; margin-top: 8px; }
.links button { min-height: 44px; padding: 0; font: inherit; font-size: 0.88rem; color: var(--fg); background: none; border: 0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.links button:hover { color: var(--accent-bright); }
.links button:disabled { opacity: .6; cursor: default; }
.wait { text-align: center; margin-top: 28px; padding-top: 26px; border-top: 1px solid var(--border); }
.lede:has(~ #wait:not([hidden])) .ask, .lede:has(~ #sent:not([hidden])) .ask, .lede:has(~ #code:not([hidden])) .ask, .lede:has(~ #over:not([hidden])) .ask { display: none; }
.wait h2 { margin: 0 0 10px; font-size: 1.2rem; font-weight: 600; }
.wait p { margin: 0 0 12px; color: var(--fg-2); font-size: 0.94rem; overflow-wrap: anywhere; }
.wait p b { color: var(--fg); font-weight: 500; }
.wait .gbtn { margin-top: 18px; }
.wait h2:focus { outline: none; } /* focused by the page, for screen readers; not a control */
.wait .links { justify-content: center; gap: 0 24px; }
.links a { display: inline-flex; align-items: center; min-height: 44px; font-size: 0.88rem; color: var(--fg); text-underline-offset: 3px; }
.links a:hover { color: var(--accent-bright); }
.links a:focus-visible { outline: 2px solid var(--accent-bright); outline-offset: 2px; }

/* The six digits of a code, one box each. It is one input, so pasting, autofill
   and screen readers work as in any field: the boxes are a background and the
   letter spacing puts one digit in each. A box and the gap after it take 56 of
   the 326px width and shrink with the frame. The input is wider than its frame,
   so the caret after the sixth digit has room and the row never slides. */
.code form { display: grid; gap: 12px; justify-items: center; margin-top: 18px; }
.code label { font-size: 0.88rem; color: var(--fg-2); }
.code .hint { margin: 0; font-size: 0.82rem; }
.boxes { width: 100%; max-width: 326px; height: 54px; overflow: clip; container-type: inline-size; }
.boxes input {
  --pitch: 17.178cqw;
  display: block; width: 125cqw; height: 54px; margin: 0; border: 0; border-radius: 0; outline: 0;
  padding: 0 0 0 calc((var(--pitch) * 0.8214 - 1ch) / 2); text-align: left;
  font: 500 24px var(--mono); letter-spacing: calc(var(--pitch) - 1ch);
  color: var(--fg); caret-color: var(--accent);
  background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 56 54' preserveAspectRatio='none'%3E%3Crect x='.5' y='.5' width='45' height='53' rx='10' fill='%23151B1F' stroke='%23E7F5F0' stroke-opacity='.22' vector-effect='non-scaling-stroke'/%3E%3C/svg%3E") 0 0 / var(--pitch) 100% repeat-x;
}
.boxes input:focus { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 56 54' preserveAspectRatio='none'%3E%3Crect x='.5' y='.5' width='45' height='53' rx='10' fill='%23151B1F' stroke='%2346C6FF' stroke-opacity='1' vector-effect='non-scaling-stroke'/%3E%3C/svg%3E"); }
[hidden] { display: none !important; }

.status { margin-top: 14px; text-align: center; font-family: var(--mono); font-size: 0.74rem; color: var(--fg-2); min-height: 1em; }
.status.err { color: #FF9B8C; }

.foot { margin-top: 18px; text-align: center; }
.origin {
  display: inline-flex; align-items: center; gap: 7px; font-family: var(--mono); font-size: 0.72rem; color: var(--fg-3); white-space: nowrap;
  background: var(--surface-2); border: 1px solid var(--border); border-radius: 999px; padding: 5px 12px;
}
.origin .lock { width: 11px; height: 11px; color: var(--fg-3); }
.origin b { color: var(--fg-2); font-weight: 500; }
.terms { margin-top: 14px; font-size: 0.76rem; color: var(--fg-4); }
.terms a { color: var(--fg-3); border-bottom: 1px solid var(--border-strong); }
.terms a:hover { color: var(--accent-bright); }

@media (prefers-reduced-motion: reduce) {
  .card { animation: none; }
  .wire .spark { display: none; }
}
</style>
</head>
<body>

<canvas id="field" aria-hidden="true"></canvas>
<div class="vignette"></div>

<main class="card" data-screen-label="oauth-connect">
  <div class="connect-row">
    <div class="node client">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9l3 3-3 3M13 15h4"/></svg>
      <span class="tag">${clientLabel}</span>
    </div>
    <div class="wire">
      <svg viewBox="0 0 70 28" preserveAspectRatio="none">
        <path class="track" d="M2 14 H68"/>
        <circle class="spark" r="2.6"><animateMotion dur="1.8s" repeatCount="indefinite" path="M2 14 H68" keyPoints="0;1" keyTimes="0;1" calcMode="linear"/><animate attributeName="opacity" dur="1.8s" repeatCount="indefinite" values="0;1;1;0" keyTimes="0;0.1;0.85;1"/></circle>
      </svg>
    </div>
    <div class="node brain">
      <svg viewBox="0 0 64 64" aria-hidden="true">${MARK}</svg>
      <span class="tag">your brain</span>
    </div>
  </div>

  <div class="lede">
    <div class="eyebrow">Authorize connection</div>
    <h1>${title}</h1>
    <p><b>${clientLabel}</b> wants to ${verb} memories in your Brain Memory store.</p>
    <p class="hint ask"><b>Connected before?</b> Your memories are safe. Choose the same account as last time: another one opens an empty brain.</p>
    <p class="hint ask">New here? Continue with Google or create an account with your email address. It is free.</p>
    ${canWrite ? `<p class="hint ask">Once connected, start a new chat and say: &ldquo;Use Brain Memory to remember that I prefer short answers.&rdquo;</p>` : ""}
  </div>

  <div id="ask">
  <div class="scopes">
    <div class="sc-head">This will allow it to</div>
    ${scopeRows}
  </div>

  <button class="gbtn" id="btn">
    <span class="gwrap">
      <svg viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.6 2.4 30.1 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.6c0-1.6-.1-3.1-.4-4.6H24v9.1h12.4c-.5 2.9-2.1 5.3-4.6 7l7.2 5.6c4.2-3.9 6.6-9.6 6.6-16.4z"/><path fill="#FBBC05" d="M10.5 28.4c-.5-1.4-.8-3-.8-4.4s.3-3 .7-4.4l-7.9-6.2C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.6l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.1 0 11.3-2 15-5.5l-7.2-5.6c-2 1.4-4.6 2.2-7.8 2.2-6.3 0-11.6-4.1-13.5-9.7l-7.9 6.2C6.5 42.6 14.6 48 24 48z"/></svg>
    </span>
    Continue with Google
  </button>

  <div class="or">or</div>
  <form class="pw" id="pw">
    <input id="em" type="email" name="email" autocomplete="username" placeholder="Email" aria-label="Email" required>
    <input id="pa" type="password" name="password" autocomplete="current-password" placeholder="Password" aria-label="Password" required>
    <button type="submit" id="pwbtn">Sign in with email</button>
  </form>
  <div class="links">
    <button type="button" id="swap">Create an account</button>
    <button type="button" id="forgot">Forgot password?</button>
  </div>
  </div>

  <section class="wait" id="wait" hidden>
    <h2 id="waith" tabindex="-1">Check your inbox</h2>
    <p>We sent a confirmation link to <b id="waitem"></b>. Open it and confirm your address.</p>
    <p>Keep this page open. It connects ${clientLabel} by itself once your address is confirmed.</p>
    <p>Can't find it? Look in your junk or spam folder for an email from <b>Brain Memory</b>.</p>
    <div class="links">
      <button type="button" id="resend">Send it again</button>
      <button type="button" id="other">Use another account</button>
    </div>
  </section>

  <section class="wait" id="sent" hidden>
    <h2 id="senth" tabindex="-1">Check your inbox</h2>
    <p>If <b id="sentem"></b> has an account, we sent a link to choose a new password.</p>
    <p>Once you have chosen it, come back to this page and sign in to connect ${clientLabel}.</p>
    <p>Can't find it? Look in your junk or spam folder for an email from <b>Brain Memory</b>.</p>
    <button type="button" class="gbtn" id="sentback">Back to sign in</button>
    <div class="links">
      <button type="button" id="sentagain">Send it again</button>
    </div>
  </section>

  <section class="wait code" id="code" hidden>
    <h2>Enter your code</h2>
    <p>Open your authenticator app and type the six-digit code it shows for this account.</p>
    <form id="codef">
      <label for="otp">Six-digit code</label>
      <div class="boxes"><input id="otp" type="text" inputmode="numeric" autocomplete="one-time-code" aria-describedby="otphelp" required></div>
      <p class="hint" id="otphelp">You can paste it too. It is checked as soon as the sixth digit is in.</p>
      <button class="gbtn" type="submit" id="codebtn">Continue</button>
    </form>
    <div class="links">
      <button type="button" id="codeback">Back</button>
      ${recovery ? `<a href="${escapeHtml(recovery)}" target="_blank" rel="noopener noreferrer">I can't use my authenticator app</a>` : ""}
    </div>
  </section>

  <section class="wait" id="over" hidden>
    <h2 id="overh" tabindex="-1"></h2>
    <p id="overp"></p>
    <button type="button" class="gbtn" id="reload">Reload this page</button>
  </section>

  <p class="status" id="msg" role="status"></p>

  <div class="foot">
    <span class="origin">
      <svg class="lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="9" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
      <b>${origin}</b> · OAuth 2.0
    </span>
    <p class="terms">By connecting you agree to the <a href="https://brainmemory.ai/terms" target="_blank" rel="noopener noreferrer">Terms</a> and <a href="https://brainmemory.ai/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.</p>
  </div>
</main>

<script>
/* ambient connectome — calm, centered, dim. Reads --accent.
   (Ported from Brain Connect.html; color strings use concatenation, not template
   literals, so this whole block embeds cleanly in the server-side template.) */
(function () {
  const canvas = document.getElementById('field');
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const A = { r: 70, g: 198, b: 255 };
  let W, H, DPR, cx, cy, R, nodes = [], edges = [], pulses = [], frame = 0, spin = 0.0011, rotY = 0.5, recallT = 30;
  const rand = (a, b) => a + Math.random() * (b - a);
  const g3 = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.4;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  let glow;
  function buildGlow() {
    const s = 64, c = document.createElement('canvas'); c.width = c.height = s;
    const g = c.getContext('2d'), gr = g.createRadialGradient(s/2, s/2, 0, s/2, s/2, s/2);
    gr.addColorStop(0, 'rgba(' + A.r + ',' + A.g + ',' + A.b + ',1)');
    gr.addColorStop(0.4, 'rgba(' + A.r + ',' + A.g + ',' + A.b + ',0.18)');
    gr.addColorStop(1, 'rgba(' + A.r + ',' + A.g + ',' + A.b + ',0)');
    g.fillStyle = gr; g.fillRect(0, 0, s, s); glow = c;
  }
  function build() {
    nodes = [];
    for (let i = 0; i < 120; i++) nodes.push({ x: g3()*1.0, y: g3()*0.78, z: g3()*0.9, s: rand(0.05,0.3), edges: [] });
    edges = []; const seen = new Set();
    for (let i = 0; i < nodes.length; i++) {
      const ds = [];
      for (let j = 0; j < nodes.length; j++) if (j !== i) { const a=nodes[i],b=nodes[j]; ds.push([(a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2, j]); }
      ds.sort((p,q)=>p[0]-q[0]);
      for (let k = 0; k < 3; k++) { const j = ds[k][1], key = i<j?i+'_'+j:j+'_'+i; if (seen.has(key)) continue; seen.add(key); edges.push({a:i,b:j}); }
    }
    nodes.forEach(n => n.edges = []);
    edges.forEach((e, i) => { nodes[e.a].edges.push(i); nodes[e.b].edges.push(i); });
  }
  function fire(idx, en) { nodes[idx].s = 1; for (const ei of nodes[idx].edges) { const e = edges[ei]; pulses.push({ from: idx, to: e.a===idx?e.b:e.a, t: 0, en }); } }
  function resize() {
    DPR = Math.min(devicePixelRatio||1, 2); W = innerWidth; H = innerHeight;
    canvas.width = W*DPR; canvas.height = H*DPR; ctx.setTransform(DPR,0,0,DPR,0,0);
    cx = W/2; cy = H/2; R = Math.min(W, H) * 0.46;
  }
  function step() {
    frame++; rotY += spin;
    for (const n of nodes) n.s = Math.max(0.05, n.s * 0.987);
    if (!reduced && --recallT <= 0) { let idx = (Math.random()*nodes.length)|0; for (let t=0;t<5;t++){const c=(Math.random()*nodes.length)|0; if(nodes[c].s<nodes[idx].s)idx=c;} fire(idx, 0.8); recallT = rand(38, 80)|0; }
    const cosY=Math.cos(rotY), sinY=Math.sin(rotY), cosX=Math.cos(-0.18), sinX=Math.sin(-0.18);
    for (const n of nodes) {
      let x1 = n.x*cosY - n.z*sinY, z1 = n.x*sinY + n.z*cosY, y1 = n.y*cosX - z1*sinX, z2 = n.y*sinX + z1*cosX;
      const p = 3.0 / (3.0 - z2*0.9); n.sx = cx + x1*R*p; n.sy = cy + y1*R*p; n.depth = z2; n.p = p;
    }
    const nx = [];
    for (const p of pulses) { p.t += 0.024; if (p.t >= 1) { const to = nodes[p.to]; to.s = Math.min(1, to.s + p.en*0.7); const e2 = p.en*0.6; if (e2 > 0.16) for (const ei of to.edges){ const e=edges[ei], n2=e.a===p.to?e.b:e.a; if(n2!==p.from && Math.random()<0.65) nx.push({from:p.to,to:n2,t:0,en:e2}); } } else nx.push(p); }
    pulses = nx.length > 160 ? nx.slice(-160) : nx;
  }
  function draw() {
    ctx.clearRect(0,0,W,H);
    ctx.lineWidth = 1;
    for (const e of edges) { const a=nodes[e.a], b=nodes[e.b], st=(a.s+b.s)*0.5, dp=(a.depth+b.depth)*0.5, al=clamp(0.04+st*0.4,0,0.5)*(0.4+(dp+1)*0.3); if(al<0.02)continue; ctx.strokeStyle='rgba(' + A.r + ',' + A.g + ',' + A.b + ',' + al + ')'; ctx.beginPath(); ctx.moveTo(a.sx,a.sy); ctx.lineTo(b.sx,b.sy); ctx.stroke(); }
    const order = nodes.map((n,i)=>i).sort((i,j)=>nodes[i].depth-nodes[j].depth);
    ctx.globalCompositeOperation = 'lighter';
    for (const i of order) { const n=nodes[i], dz=(n.depth+1)*0.5, sz=(1+n.s*2.6)*n.p*(0.6+dz*0.5);
      if (n.s>0.12 && glow){ const gs=sz*(5+n.s*8); ctx.globalAlpha=clamp(n.s*0.5,0,0.6)*(0.4+dz*0.6); ctx.drawImage(glow,n.sx-gs/2,n.sy-gs/2,gs,gs); }
      ctx.globalAlpha=clamp(0.28+n.s*0.6,0,1)*(0.4+dz*0.6); ctx.beginPath(); ctx.arc(n.sx,n.sy,Math.max(0.5,sz),0,7); ctx.fillStyle='rgb(' + (lerp(A.r,250,n.s*n.s)|0) + ',' + (lerp(120,210,n.s)|0) + ',' + (lerp(50,150,n.s*0.5)|0) + ')'; ctx.fill();
    }
    for (const p of pulses) { const a=nodes[p.from], b=nodes[p.to], x=lerp(a.sx,b.sx,p.t), y=lerp(a.sy,b.sy,p.t), sz=2*p.en+1.2; if(glow){const gs=sz*8; ctx.globalAlpha=clamp(p.en,0,1)*0.8; ctx.drawImage(glow,x-gs/2,y-gs/2,gs,gs);} ctx.globalAlpha=1; ctx.beginPath(); ctx.arc(x,y,sz,0,7); ctx.fillStyle='rgb(255,236,200)'; ctx.fill(); }
    ctx.globalCompositeOperation='source-over'; ctx.globalAlpha=1;
  }
  function loop(){ step(); draw(); requestAnimationFrame(loop); }
  buildGlow(); build(); resize(); addEventListener('resize', resize);
  for (let i=0;i<5;i++) setTimeout(()=>fire((Math.random()*nodes.length)|0,0.8), i*150);
  loop();
})();
</script>

<script type="module">
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, signOut, getMultiFactorResolver, TotpMultiFactorGenerator } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
const app = initializeApp(${scriptJson(cfg)});
const auth = getAuth(app);
const api = ${scriptJson(accountEmailApi())};
const client = ${scriptJson(opts.clientName || "your app")};
const $ = (id) => document.getElementById(id);
const msg = $('msg'), em = $('em'), pa = $('pa');
const busy = (on) => { for (const id of ['btn', 'pwbtn', 'swap', 'forgot']) $(id).disabled = on; };
const say = (text) => { msg.classList.remove('err'); msg.textContent = text; };
const fail = (text) => { msg.classList.add('err'); msg.textContent = text; busy(false); };
const opened = Date.now(), LIFE_MS = ${LOGIN_PAGE_MS};
const tooOld = () => Date.now() - opened > LIFE_MS;

// This page can no longer sign anybody in: say so instead of the form. A reload
// starts a new sign-in with the same request. Whether the app still takes the
// answer that late is up to the app, so the text names the way back too.
function expired(title = 'This page was open too long', why = 'For your safety it stopped working after 30 minutes.') {
  showForm(); say('');
  $('ask').hidden = true; $('over').hidden = false;
  $('overh').textContent = title;
  $('overp').textContent = why + ' Reload it to go on. If ' + client + ' then shows an error, start again there and connect Brain Memory once more.';
  $('overh').focus();
}
$('reload').addEventListener('click', () => window.location.reload());
let sending = false; // the sign-in is with the server, which still takes it for a minute
let done = false; // connected: an app with an address of its own (cursor://) leaves this page open
const lookAtClock = () => { if (tooOld() && !sending && !done && $('over').hidden) expired(); };
setTimeout(lookAtClock, LIFE_MS + 1000);
// The clock stands still while a computer sleeps: look again when the page is seen.
document.onvisibilitychange = () => { if (!document.hidden) lookAtClock(); };

// Brain Cloud sends the account emails from its own domain. If it cannot (or
// this connector runs without it), Firebase sends its version. Refusals for
// asking too often are final.
async function accountEmail(path, init, fallback) {
  let status = 0;
  if (api) {
    try { status = (await fetch(api + path, { method: 'POST', signal: AbortSignal.timeout(15000), ...init })).status; } catch { /* unreachable */ }
  }
  if (status === 429) throw { code: 'auth/too-many-requests' };
  if (status !== 204) await fallback();
}

let polling = null;
const stopWaiting = () => { clearInterval(polling); polling = null; };

async function sendConfirmation(user) {
  $('resend').disabled = true;
  // Firebase makes about one link a minute for an account: asked sooner, it refuses.
  setTimeout(() => { $('resend').disabled = false; }, 60000);
  try {
    say('Sending the email…');
    const token = await user.getIdToken();
    await accountEmail('/auth/verify-email', { headers: { authorization: 'Bearer ' + token } }, () => sendEmailVerification(user));
    say('Email sent. Waiting for you to confirm…');
  } catch (e) {
    if (/too-many-requests/.test(String(e && e.code))) say('We sent you an email recently. Please use that one, or try again later.');
    else { msg.classList.add('err'); msg.textContent = 'The email could not be sent. Try again in a moment.'; }
  }
}

// Email-and-password accounts must confirm their address first: Brain Cloud
// links accounts by email and refuses an unverified one.
function waitForConfirmation(user) {
  $('ask').hidden = true; $('code').hidden = true; $('wait').hidden = false;
  $('waitem').textContent = user.email;
  $('waith').focus();
  let checking = false;
  const check = async () => {
    if (checking || !polling) return;
    if (tooOld()) return expired();
    checking = true;
    try {
      await user.reload();
      if (user.emailVerified && polling) {
        await user.getIdToken(true); // the old token still says "not confirmed"
        if (!polling) return; // left for another account meanwhile
        stopWaiting();
        await finish({ user });
      }
    } catch {
      // Still waiting: a passing network error, the next check tries again.
      if (!polling) { showForm(); fail('Could not finish connecting. Sign in again to continue.'); }
    } finally { checking = false; }
  };
  stopWaiting();
  polling = setInterval(check, 4000);
  document.onvisibilitychange = () => { if (!document.hidden) { lookAtClock(); check(); } };
  $('resend').onclick = () => sendConfirmation(user);
  return sendConfirmation(user);
}

function showForm() {
  stopWaiting();
  pending = null;
  $('wait').hidden = true; $('sent').hidden = true; $('code').hidden = true; $('ask').hidden = false;
  busy(false);
}
$('other').addEventListener('click', async () => { showForm(); say(''); await signOut(auth).catch(() => {}); em.focus(); });

async function finish(cred) {
  if (!cred.user.emailVerified) return waitForConfirmation(cred.user);
  const id_token = await cred.user.getIdToken();
  say('Connecting…');
  sending = true;
  // The Firebase REFRESH token lets the connector renew the (1-hour) ID token
  // server-side, so the session doesn't force a new sign-in every hour.
  let data = {};
  try {
    const res = await fetch(${scriptJson(opts.action)}, {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ login_id: ${scriptJson(opts.loginId ?? null)}, id_token, refresh_token: cred.user.refreshToken })
    });
    data = await res.json().catch(() => ({}));
  } finally { sending = false; }
  if (data.redirect) { done = true; say('Connected. Going back to ' + client + '…'); window.location = data.redirect; return; }
  showForm();
  if (data.error === 'invalid_request') return expired('This page has expired', 'A sign-in page works once, and for 30 minutes.');
  fail('The connection did not go through. Close this page, go back to ' + client + ' and connect Brain Memory again.');
}

// An account can ask for a second step after the password or Google: the
// six-digit code from an authenticator app. The sign-in is finished with it.
let pending = null; // the sign-in that still owes its code
const otp = $('otp');
const codeBusy = (on) => { $('codebtn').disabled = on; $('codeback').disabled = on; };
function askForCode(e) {
  if (tooOld()) return expired();
  const resolver = getMultiFactorResolver(auth, e);
  const factor = resolver.hints.find((hint) => hint.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  if (!factor) return fail('This account asks for a second step that this page cannot show.');
  pending = { resolver, factor, typed: '', checking: false };
  otp.value = '';
  $('ask').hidden = true; $('code').hidden = false;
  say(''); codeBusy(false);
  otp.focus();
}
async function checkCode() {
  const step = pending;
  if (!step || step.checking) return;
  if (tooOld()) return expired();
  const refuse = (text) => { msg.classList.add('err'); msg.textContent = text; };
  if (otp.value.length !== 6) return refuse('Type the six digits from your app.');
  step.checking = true; codeBusy(true); say('Checking the code…');
  let cred;
  try {
    cred = await step.resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(step.factor.uid, otp.value));
  } catch (e) {
    step.checking = false;
    if (pending !== step) return; // left the step meanwhile
    codeBusy(false);
    const code = String((e && e.code) || '');
    // After about six wrong codes in a row no code is checked for that account
    // for up to a minute, a right one included: the answer is "quota-exceeded".
    refuse(/invalid-verification-code/.test(code) ? 'That code is not right. Check your app and try again.'
      : /quota-exceeded|too-many-requests/.test(code) ? 'Too many wrong codes. Wait a minute, then try again.'
      : /network-request-failed/.test(code) ? 'No connection. Check your internet and try again.'
      : 'The code could not be checked. Go back and sign in again.');
    otp.focus(); otp.select(); // the refused digits stay, selected: the next code replaces them
    return;
  }
  if (pending !== step) return;
  try { await finish(cred); } catch (e) { showForm(); explain(e); }
}
// An app shows "123 456": keep the digits of whatever is typed or pasted. The sixth digit sends the code.
otp.addEventListener('input', () => {
  const digits = otp.value.replace(/\\D/g, '').slice(0, 6);
  if (otp.value !== digits) otp.value = digits;
  const before = pending ? pending.typed : '';
  if (pending) pending.typed = digits;
  if (digits.length === 6 && digits !== before) checkCode();
});
$('codef').addEventListener('submit', (ev) => { ev.preventDefault(); checkCode(); });
$('codeback').addEventListener('click', () => { showForm(); say(''); (em.value ? pa : em).focus(); });

function explain(e) {
  const code = String((e && e.code) || '');
  if (/multi-factor-auth-required/.test(code)) return askForCode(e);
  if (/popup-closed|cancelled/.test(code)) return fail('Sign-in was cancelled.');
  if (/popup-blocked/.test(code)) return fail('Your browser blocked the Google window. Allow pop-ups for this page and try again.');
  if (/email-already-in-use/.test(code)) { setMode(false); return fail('This address already has an account. Sign in, or use "Forgot password?".'); }
  if (/weak-password|password-does-not-meet/.test(code)) return fail('Choose a longer password, at least 8 characters.');
  if (/invalid-email/.test(code)) return fail('Enter a valid email address.');
  if (/invalid-credential|wrong-password|user-not-found/.test(code)) return fail('Incorrect email or password. New here? Choose "Create an account".');
  if (/too-many-requests/.test(code)) return fail('Too many attempts. Wait a few minutes and try again.');
  if (/network-request-failed/.test(code)) return fail('No connection. Check your internet and try again.');
  fail('Something went wrong. Try again in a moment.');
}

$('btn').addEventListener('click', async () => {
  try {
    busy(true); say('Opening Google sign-in…');
    await finish(await signInWithPopup(auth, new GoogleAuthProvider()));
  } catch (e) { explain(e); }
});

let creating = false;
function setMode(create) {
  creating = create;
  $('pwbtn').textContent = create ? 'Create account' : 'Sign in with email';
  $('swap').textContent = create ? 'I already have an account' : 'Create an account';
  $('forgot').hidden = create;
  pa.autocomplete = create ? 'new-password' : 'current-password';
  pa.placeholder = create ? 'Password (at least 8 characters)' : 'Password';
  if (create) pa.minLength = 8; else pa.removeAttribute('minlength');
}
$('swap').addEventListener('click', () => { setMode(!creating); say(''); (em.value ? pa : em).focus(); });

$('pw').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    busy(true); say(creating ? 'Creating your account…' : 'Signing in…');
    await finish(await (creating ? createUserWithEmailAndPassword : signInWithEmailAndPassword)(auth, em.value.trim(), pa.value));
  } catch (e) { explain(e); }
});

// A forgotten password. Firebase cancels the link in a reset email as soon as it
// makes the next one. Who taps twice and then opens the first email finds a dead
// link, so from this page one address gets one email a minute.
const RESET_WAIT_MS = 60000;
const askedAt = new Map(); // address -> when its last reset email was asked for
let sentTo = ''; // the address the "Check your inbox" view is about
const justAsked = (email) => Date.now() - (askedAt.get(email.toLowerCase()) ?? -Infinity) < RESET_WAIT_MS;
function lookAtResend() {
  const wait = justAsked(sentTo);
  $('sentagain').disabled = wait;
  $('sentagain').textContent = wait ? 'Send it again in a minute' : 'Send it again';
}
function showSent(email, text) {
  if (tooOld()) return expired();
  sentTo = email;
  $('sentem').textContent = email;
  pa.value = ''; // it was the wrong one
  $('ask').hidden = true; $('sent').hidden = false;
  busy(false); say(text); lookAtResend();
  $('senth').focus({ preventScroll: true });
  $('sent').scrollIntoView({ block: 'nearest' }); // Safari on a small phone leaves the heading above the screen
}
async function sendReset(email, text) {
  try {
    busy(true); $('sentagain').disabled = true; say('Sending the email…');
    await accountEmail('/auth/reset-password', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) }, () => sendPasswordResetEmail(auth, email));
  } catch (e) {
    lookAtResend();
    if (/too-many-requests/.test(String(e && e.code))) return fail('Too many requests. Use the newest email from us, or try again in an hour.');
    return explain(e);
  }
  askedAt.set(email.toLowerCase(), Date.now());
  setTimeout(lookAtResend, RESET_WAIT_MS + 1000);
  showSent(email, text);
}
$('forgot').addEventListener('click', () => {
  const email = em.value.trim();
  if (!email || !em.checkValidity()) { fail('Enter your email address above first, then choose "Forgot password?" again.'); em.focus(); return; }
  return justAsked(email) ? showSent(email, '') : sendReset(email, '');
});
$('sentagain').addEventListener('click', () => sendReset(sentTo, 'Sent again. Only the link in the newest email works.'));
$('sentback').addEventListener('click', () => { showForm(); say(''); pa.focus(); });
</script>
</body>
</html>`;
}
