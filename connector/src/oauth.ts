// OAuth 2.1 Authorization Server for the connector.
//
// Ported from the proven, dependency-free spike (brain-cloud/connector-spike):
// RFC 8414 (AS metadata) + 7591 (DCR) + PKCE S256 + 8707 (resource/audience) +
// 9207 (iss). Mints tokens into auth.ts's store so the resource guard accepts them.
//
// Both former stubs are now fully wired:
//   • Identity — /authorize bounces the user through the active identity provider
//     (identity.ts): Firebase Google login for the hosted service, or a pasted
//     store token for a self-hosted brain-store. Verified server-side either way.
//   • Store — the user's brain is pulled from the store (store.ts) keyed on the
//     verified subject; writes sync back. With no provider configured, /authorize
//     falls back to a fixed dev user so the headless tests run without a browser —
//     never in production.

import crypto from "node:crypto";
import path from "node:path";
import os from "node:os";
import type { Express, Request, Response } from "express";

import { signInEnded, issueToken } from "./auth.js";
import { activeProvider, RenewError, type VerifiedLogin } from "./identity.js";
import { ensureUserBrain, signupClientOf } from "./store.js";
import {
  ClientError,
  ASSERTION_ALGS,
  authenticateTokenClient,
  hashClientSecret,
  isGoogleConnectedAppsRedirect,
  resolveClient,
  validateClientMetadata,
  redirectAllowed,
} from "./clients.js";
import {
  putClient,
  clientCount, removeUnusedClient,
  createRefreshGrant,
  lookupGrant,
  rotateGrant,
  updateGrant,
  revokeFamily,
  revokeFamilySessions,
  revokeSession,
  getSession,
  getClient,
  saveOnce,
  sweepGrants,
  refreshGraceMs,
  putPendingLogin,
  takePendingLogin,
  sweepPendingLogins,
  type PendingLogin,
  type RefreshGrant,
} from "./persist.js";
import { clientLabel } from "./activity.js";

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest();
const rand = () => b64url(crypto.randomBytes(32));

const SCOPES = ["brain.read", "brain.write"];

// The scopes a client actually gets. Unknown scopes are dropped rather than
// stored, so a client that asks only for e.g. `offline_access` (ChatGPT does)
// still ends up with brain.read + brain.write instead of a session where every
// tool fails its scope check. Refresh tokens are issued regardless of scope.
export function grantedScope(requested: string | undefined): string {
  const known = (requested || "").split(/\s+/).filter((s) => SCOPES.includes(s));
  return (known.length ? known : SCOPES).join(" ");
}
const CODE_TTL_MS = 60_000;
const ACCESS_TOKEN_TTL_S = 3600; // matches auth.TOKEN_TTL_MS; short is fine — clients refresh silently

// How long a login lives without use. Sliding window: every silent refresh
// rotates the token and restarts the clock, so an active user never sees the
// login page again; only ~a month of total inactivity does.
const refreshTtlMs = () => Number(process.env.CONNECTOR_REFRESH_TTL_MS ?? 30 * 24 * 3600 * 1000);

interface AuthCode {
  clientId: string; redirectUri: string; codeChallenge: string;
  resource: string; userId: string; scope: string; exp: number;
  brainId?: string; idToken?: string; // the store bearer (a Firebase ID token, or a static store token) — carried to the session for sync-back
  fbRefreshToken?: string; // the provider's renewal secret (Firebase refresh token, or the static store token) — lets the OAuth refresh grant renew identity
  identityNote?: string; // carried to the session: login-time identity-hygiene hint
}
const authCodes = new Map<string, AuthCode>();
// Sign-ins whose page is open (login_id → validated OAuth params) live in
// persist.ts, so a restart does not expire the page. A consent that is waiting
// holds the person's verified identity and stays in memory only.
// Only an explicit decision on the connector origin may finish a federated login.
const pendingConsents = new Map<string, { login: PendingLogin; verified: VerifiedLogin; issuer: string }>();
const LOGIN_TTL_MS = 1_800_000; // long enough to create an account and find the confirmation email
// Bound the open-DCR registry against memory exhaustion. CONNECTOR_MAX_CLIENTS is for tests.
const maxClients = () => {
  const v = Number(process.env.CONNECTOR_MAX_CLIENTS);
  return Number.isInteger(v) && v > 0 ? v : 50_000;
};

/** Drop expired auth codes, pending logins, and refresh grants. */
export function sweepExpired(now = Date.now()): void {
  for (const [k, v] of authCodes) if (v.exp < now) authCodes.delete(k);
  sweepPendingLogins(now);
  for (const [k, v] of pendingConsents) if (v.login.exp < now) pendingConsents.delete(k);
  sweepGrants(now);
}

/** Build the OAuth callback URL back to the client (code + state + iss). */
function callbackUrl(redirectUri: string, issuer: string, params: Record<string, string>, state?: string): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  if (state) u.searchParams.set("state", state);
  u.searchParams.set("iss", issuer); // RFC 9207
  return u.toString();
}

// The consent page's look: the sign-in page's dark ground and accent, with nothing
// loaded from anywhere (the page is served under `default-src 'none'`, so its one
// style block is allowed by hash).
const CONSENT_STYLE = `
:root{--bg:#07090A;--surface:#0F1417;--line:rgba(231,245,240,.15);--fg:#E9EFEC;--fg-2:#97A09C;--accent:#46C6FF}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:28px 20px;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:440px;background:var(--surface);border:1px solid var(--line);border-radius:22px;padding:34px 32px 28px;overflow-wrap:anywhere}
.eyebrow{font:500 11px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);margin:0 0 10px}
h1{font-size:22px;font-weight:600;letter-spacing:-.02em;margin:0 0 14px}
p{margin:0 0 14px;color:var(--fg-2)}
strong{color:var(--fg);font-weight:500}
dl{margin:0 0 16px;padding:14px 16px;border:1px solid var(--line);border-radius:12px;display:grid;gap:10px}
dt{font:11px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--fg-2)}
dd{margin:2px 0 0;font:13px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fg)}
form{display:flex;gap:10px;margin-top:22px}
button{flex:1;padding:12px;border-radius:12px;font:600 15px system-ui,sans-serif;cursor:pointer;border:1px solid var(--line);background:transparent;color:var(--fg)}
button[value=allow]{background:var(--accent);border-color:var(--accent);color:#07090A}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
`;
const CONSENT_CSP =
  `default-src 'none'; style-src 'sha256-${crypto.createHash("sha256").update(CONSENT_STYLE).digest("base64")}'; frame-ancestors 'none'; base-uri 'none'`;

function renderConsent(login: PendingLogin, consentId: string, account?: string): string {
  const escape = (text: string) => text.replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
  const permissions = login.scope.split(" ").map(scope =>
    scope === "brain.read" ? "Read your memories" : "Write to your memories");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to Brain Memory</title><style>${CONSENT_STYLE}</style></head><body><main>
<p class="eyebrow">Authorize connection</p><h1>Allow access to your brain?</h1>
${account ? `<p>Signed in as <strong>${escape(account)}</strong></p>` : ""}
<p>Application: <strong>${escape(login.clientName || login.clientId)}</strong></p>
<dl><div><dt>Client ID</dt><dd>${escape(login.clientId)}</dd></div>
<div><dt>Return destination</dt><dd>${escape(login.redirectUri)}</dd></div>
<div><dt>Requested permissions</dt><dd>${permissions.join(", ")} (${escape(login.scope)})</dd></div></dl>
<p>This application can renew access after you leave.</p>
<form action="/oidc/consent" method="post"><input type="hidden" name="consent" value="${consentId}">
<button name="decision" value="deny">Cancel</button> <button name="decision" value="allow">Allow access</button></form></main></body></html>`;
}

function mintAuthCode(p: { clientId: string; redirectUri: string; codeChallenge: string; resource: string; scope: string; userId: string; brainId?: string; idToken?: string; fbRefreshToken?: string; identityNote?: string }): string {
  const code = "code_" + rand();
  authCodes.set(code, { ...p, exp: Date.now() + CODE_TTL_MS });
  return code;
}

const issuerOf = (req: Request) => `${req.protocol}://${req.get("host")}`;
export const mcpResource = (issuer: string) => `${issuer}/mcp`;

/**
 * Is the no-Firebase dev auto-approve stub permitted? Only when explicitly opted
 * in (CONNECTOR_DEV_AUTH=1) AND not running in production. Production NEVER allows
 * it, regardless of the flag — see also the boot guard in server.ts.
 */
export function devAuthAllowed(): boolean {
  return process.env.CONNECTOR_DEV_AUTH === "1" && process.env.NODE_ENV !== "production";
}

// Maps a provider subject (a Firebase uid, or `static:<store user id>`) → brain user.
export function resolveBrainUserId(subject: string): string {
  return "brain_" + b64url(sha256(subject)).slice(0, 12);
}

// STUB:STORE — real flow ensures this dir is populated from the user's canonical
// store (brain-cloud bundle, or BYOS git/Drive). Base is configurable for tests.
// Default to an EPHEMERAL OS-temp base so plaintext working copies never land in a
// persistent home dir on dev / non-systemd hosts; prod overrides this to a RAM
// tmpfs (CONNECTOR_BRAIN_BASE=/run/brain-connector). Either way, copies are reaped
// when idle / on session end (see store.purgeBrain + the reaper in server.ts).
export function resolveBrainDir(userId: string): string {
  const base = process.env.CONNECTOR_BRAIN_BASE || path.join(os.tmpdir(), "brain-connector", "users");
  return path.join(base, userId, ".brain");
}

/**
 * A login has been verified: provision the user's brain from the store, mint the
 * auth code, and return the URL that takes the browser back to the OAuth client.
 */
async function finishLogin(login: PendingLogin, verified: VerifiedLogin, issuer: string): Promise<string> {
  const userId = resolveBrainUserId(verified.subject);
  const id_token = verified.storeToken;

  // STUB:STORE (now real) — populate this user's brain from their canonical
  // store, via their store credential, before issuing the code.
  const store = await ensureUserBrain({
    userId, brainDir: resolveBrainDir(userId), idToken: id_token, refresh: true,
    signupClient: signupClientOf(login.redirectUri, login.clientName),
  });
  // Log the opaque user id only — never the email (PII) — for ops correlation.
  // The identity status (ok / no-cloud-brain / multiple-brains) is non-PII and
  // useful for spotting wrong-account sign-ins in the field.
  console.log(`[connector] login ${userId} — brain via ${store.source} (${store.memoryCount} memories, identity: ${store.identity?.status ?? "n/a"}) client=${clientLabel(login.clientName, login.clientId)}`);

  const code = mintAuthCode({
    clientId: login.clientId, redirectUri: login.redirectUri, codeChallenge: login.codeChallenge,
    resource: login.resource, scope: login.scope, userId,
    brainId: store.brainId, idToken: id_token, // carry to session for write sync-back
    fbRefreshToken: verified.renewal,
    identityNote: store.identity?.note, // surfaced to the user by the MCP tools
  });
  return callbackUrl(login.redirectUri, issuer, { code }, login.state);
}

export function registerOAuthRoutes(app: Express): void {
  // RFC 8414 — Authorization Server Metadata
  app.get("/.well-known/oauth-authorization-server", (req, res) => {
    const issuer = issuerOf(req);
    res.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      revocation_endpoint: `${issuer}/revoke`, // RFC 7009
      scopes_supported: SCOPES,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      // Public clients prove themselves with PKCE (Claude); ChatGPT's metadata
      // document declares private_key_jwt (RFC 7523) with its own key set.
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt", "client_secret_basic", "client_secret_post"],
      token_endpoint_auth_signing_alg_values_supported: [...ASSERTION_ALGS],
      revocation_endpoint_auth_methods_supported: ["none", "private_key_jwt", "client_secret_basic", "client_secret_post"],
      revocation_endpoint_auth_signing_alg_values_supported: [...ASSERTION_ALGS],
      // A client_id may be an https URL serving its own metadata (CIMD).
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true, // RFC 9207
    });
  });

  // RFC 7591 — Dynamic Client Registration
  app.post("/register", (req: Request, res: Response) => {
    let client;
    try {
      client = validateClientMetadata(req.body ?? {});
    } catch (e) {
      const desc = (e as Error).message;
      // Log the refusal and the request's shape (never its values) — a host that
      // can't register never reaches the sign-in page, so this is the only trace.
      console.warn(`[connector] DCR refused: ${desc} (fields: ${Object.keys(req.body ?? {}).join(",") || "none"})`);
      const code = /redirect_uri/.test(desc) ? "invalid_redirect_uri" : "invalid_client_metadata";
      res.status(400).json({ error: code, error_description: desc });
      return;
    }
    if (clientCount() >= maxClients()) {
      // Full: the longest-registered client that no sign-in uses makes room. A
      // client someone is signed in with, or is signing in with, is never removed.
      const signingIn = [...authCodes.values()].map((c) => c.clientId)
        .concat([...pendingConsents.values()].map((c) => c.login.clientId));
      if (!removeUnusedClient(signingIn)) {
        res.status(503).json({ error: "temporarily_unavailable", error_description: "client registry full" });
        return;
      }
      console.warn("[connector] client registry full: removed the longest-registered client that no sign-in uses");
    }
    const clientId = "client_" + rand();
    const method = client.authMethod ?? "none";
    // A confidential DCR client gets a secret, shown once; only its hash is kept.
    const clientSecret = method === "client_secret_basic" || method === "client_secret_post"
      ? "cs_" + crypto.randomBytes(32).toString("base64url") : undefined;
    putClient(clientId, clientSecret ? { ...client, secretHash: hashClientSecret(clientSecret) } : client);
    res.status(201).json({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: method,
      ...(client.jwksUri ? { jwks_uri: client.jwksUri } : {}),
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
  });

  // Authorization endpoint (PKCE S256 + resource required)
  app.get("/authorize", async (req: Request, res: Response) => {
    const issuer = issuerOf(req);
    const q = req.query as Record<string, string>;
    let client;
    try {
      client = await resolveClient(q.client_id);
    } catch (e) {
      // A bad metadata document: never redirect to a URI we could not validate.
      console.warn(`[connector] authorize refused client ${String(q.client_id).slice(0, 120)}: ${(e as Error).message}`);
      res.status(400).json({ error: "invalid_client", error_description: (e as Error).message });
      return;
    }
    if (!client || !redirectAllowed(client, q.redirect_uri)) {
      res.status(400).json({ error: "invalid_request", error_description: "unknown client_id or redirect_uri" });
      return;
    }
    const fail = (error: string, desc?: string) =>
      res.redirect(302, callbackUrl(q.redirect_uri, issuer, { error, error_description: desc! }, q.state));
    if (q.response_type !== "code") return fail("unsupported_response_type");
    if (q.code_challenge_method !== "S256") return fail("invalid_request", "PKCE S256 required");
    if (!q.code_challenge) return fail("invalid_request", "code_challenge required");
    // RFC 8707: a client that names a resource must name this one. One that names
    // none gets this server's — there is only one resource to bind tokens to.
    if (q.resource === undefined || q.resource === "") q.resource = mcpResource(issuer);
    if (q.resource !== mcpResource(issuer)) return fail("invalid_target", "resource must be this MCP server");

    const params = {
      clientId: q.client_id, redirectUri: q.redirect_uri, codeChallenge: q.code_challenge,
      resource: q.resource, scope: grantedScope(q.scope),
    };

    // Establish WHO the user is.
    const idp = activeProvider();
    if (!idp) {
      // FAIL CLOSED: with no identity provider, the only way to "log in" is the
      // dev stub below, which auto-approves a FIXED shared user. That must NEVER
      // happen in production (it would hand anyone a token for a shared brain), so
      // it is gated behind an explicit opt-in AND refused under NODE_ENV=production.
      // The server also refuses to BOOT in production without Firebase (server.ts);
      // this is the defense-in-depth layer for a misconfigured non-prod box.
      if (!devAuthAllowed()) {
        return fail("server_error", "login unavailable: identity provider not configured");
      }
      // STUB:FIREBASE (dev/test only) — headless auto-approve of a fixed user.
      const userId = resolveBrainUserId("firebase-uid-TEST");
      const code = mintAuthCode({ ...params, userId });
      return res.redirect(302, callbackUrl(q.redirect_uri, issuer, { code }, q.state));
    }

    // Real login: stash the validated OAuth params, render the provider's sign-in
    // page. /authorize/complete verifies what it posts back and mints the code.
    const loginId = "login_" + rand();
    if (idp.startRedirect) {
      // Redirect-style provider: the issuer hosts the login. Our login id travels
      // as `state`; the PKCE verifier and nonce stay here, never in the browser.
      idp.startRedirect({ callbackUrl: `${issuer}/oidc/callback`, state: loginId }).then((started) => {
        putPendingLogin(loginId, { ...params, clientName: client.name, state: q.state, exp: Date.now() + LOGIN_TTL_MS, attempts: 0, carry: started.carry });
        res.redirect(302, started.url);
      }, (e: Error) => {
        console.error(`[connector] identity provider unavailable: ${e.message}`);
        fail("temporarily_unavailable", "identity provider unavailable");
      });
      return;
    }
    putPendingLogin(loginId, { ...params, clientName: client.name, state: q.state, exp: Date.now() + LOGIN_TTL_MS, attempts: 0 });
    // Every login page asks for a credential or a consent click: never let
    // another site frame it, whichever provider renders it.
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(idp.loginPage({
      action: "/authorize/complete",
      loginId,
      title: "Connect your brain",
      clientName: client.name,
      scope: params.scope,
      origin: req.get("host"),
      clientId: params.clientId,
      redirectUri: params.redirectUri,
    }));
  });

  // Redirect-style providers land here on the way back from the issuer.
  app.get("/oidc/callback", async (req: Request, res: Response) => {
    const issuer = issuerOf(req);
    const q = req.query as Record<string, string>;
    const login = takePendingLogin(q.state); // single-use
    const idp = activeProvider();
    if (!login || login.exp < Date.now() || !login.carry || !idp?.finishRedirect) {
      res.status(400).type("text").send("This sign-in link is unknown or has expired. Start again from your client.");
      return;
    }
    const back = (error: string, desc: string) =>
      res.redirect(302, callbackUrl(login.redirectUri, issuer, { error, error_description: desc }, login.state));
    if (q.error || !q.code) return back("access_denied", q.error ? `sign-in was not completed (${q.error})` : "no authorization code");
    try {
      const verified = await idp.finishRedirect({ callbackUrl: `${issuer}/oidc/callback`, code: q.code, carry: login.carry });
      const consentId = rand();
      pendingConsents.set(consentId, { login, verified, issuer });
      res.set({
        "Cache-Control": "no-store",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy": CONSENT_CSP,
      });
      res.type("html").send(renderConsent(login, consentId, verified.account));
    } catch (e: any) {
      back("access_denied", `login failed: ${e.message}`);
    }
  });

  app.post("/oidc/consent", async (req, res) => {
    const { consent, decision } = req.body ?? {};
    const pending = typeof consent === "string" ? pendingConsents.get(consent) : undefined;
    if (!pending || pending.login.exp <= Date.now() || issuerOf(req) !== pending.issuer ||
        req.get("origin") !== pending.issuer || (decision !== "allow" && decision !== "deny")) {
      res.status(400).send("Invalid or expired decision. Start again from your client.");
      return;
    }
    pendingConsents.delete(consent);
    res.set("Cache-Control", "no-store");
    if (decision === "deny") {
      res.redirect(303, callbackUrl(pending.login.redirectUri, pending.issuer, { error: "access_denied" }, pending.login.state));
      return;
    }
    try {
      res.redirect(303, await finishLogin(pending.login, pending.verified, pending.issuer));
    } catch (e) {
      // Provisioning failed after the user approved: tell the client, as the
      // callback path does, instead of leaving the browser on a bare 500 page.
      console.error(`[connector] login failed after consent: ${(e as Error).message}`);
      res.redirect(303, callbackUrl(pending.login.redirectUri, pending.issuer, { error: "temporarily_unavailable", error_description: "sign-in could not be completed; try again" }, pending.login.state));
    }
  });

  // Completes a login: verify what the provider's page posted, resolve the brain
  // user, mint the auth code, and hand the client-callback URL back to the page.
  app.post("/authorize/complete", async (req: Request, res: Response) => {
    const issuer = issuerOf(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const login_id = body.login_id as string;
    const login = takePendingLogin(login_id); // single-use (re-armed below for a provider that allows retries)
    if (!login || login.exp < Date.now()) {
      res.status(400).json({ error: "invalid_request", error_description: "unknown or expired login" });
      return;
    }
    const idp = activeProvider();
    if (!idp) {
      res.status(400).json({ error: "invalid_request", error_description: "login unavailable: identity provider not configured" });
      return;
    }
    let verified;
    try {
      verified = await idp.verifyLogin(body);
    } catch (e: any) {
      // A pasted token can be mistyped: let the same page try again, a bounded
      // number of times, rather than sending the user back to their client.
      login.attempts += 1;
      const retry = login.attempts < idp.maxAttempts;
      if (retry) putPendingLogin(login_id, login);
      res.status(401).json({
        error: "access_denied",
        error_description: `login failed: ${e.message}${retry ? "" : idp.maxAttempts > 1 ? " — too many attempts, please reconnect from your client" : ""}`,
      });
      return;
    }
    res.json({ redirect: await finishLogin(login, verified, issuer) });
  });

  // Token endpoint — authorization_code (PKCE + audience binding) and
  // refresh_token (silent renewal — the reason users don't re-login hourly).
  app.post("/token", async (req: Request, res: Response) => {
    const b = { ...(req.body ?? {}) };
    // Authenticate the client first (PKCE-only public clients pass straight
    // through; private_key_jwt clients must present a valid assertion). The
    // assertion's audience may be our issuer or this token endpoint.
    const issuer = issuerOf(req);
    try {
      b.client_id = await authenticateTokenClient(b, [issuer, `${issuer}/token`], req.headers.authorization);
    } catch (e) {
      if (!(e instanceof ClientError)) throw e;
      console.warn(`[connector] token: client authentication failed: ${e.message}`);
      res.status(401).json({ error: "invalid_client", error_description: e.message });
      return;
    }
    if (b.grant_type === "refresh_token") return handleRefreshGrant(b, res);
    if (b.grant_type !== "authorization_code") {
      res.status(400).json({ error: "unsupported_grant_type" });
      return;
    }
    const entry = authCodes.get(b.code);
    authCodes.delete(b.code); // single-use
    if (!entry || entry.exp < Date.now()) {
      res.status(400).json({ error: "invalid_grant", error_description: "unknown or expired code" });
      return;
    }
    if (entry.clientId !== b.client_id || entry.redirectUri !== b.redirect_uri) {
      res.status(400).json({ error: "invalid_grant", error_description: "client/redirect mismatch" });
      return;
    }
    if (b64url(sha256(b.code_verifier || "")) !== entry.codeChallenge) {
      res.status(400).json({ error: "invalid_grant", error_description: "PKCE verification failed" });
      return;
    }
    // Omitted is fine (the code is already bound to its resource); a different one is not.
    if (b.resource && b.resource !== entry.resource) {
      res.status(400).json({ error: "invalid_target", error_description: "resource mismatch" });
      return;
    }
    // Gemini (Google Connected Apps) logins: told apart by Google's callback host.
    const profile = isGoogleConnectedAppsRedirect(entry.redirectUri) ? "gemini" as const : undefined;
    const familyId = "fam_" + rand();
    const { access_token, refresh_token } = saveOnce(() => {
      const access_token = issueToken(entry.userId, resolveBrainDir(entry.userId), {
        scope: entry.scope,
        aud: entry.resource, // RFC 8707 audience binding
        brainId: entry.brainId, idToken: entry.idToken, // for write sync-back
        identityNote: entry.identityNote, // login-time identity-hygiene hint
        profile,
        clientId: entry.clientId, familyId,
      });
      const now = Date.now();
      const refresh_token = createRefreshGrant({
        familyId,
        clientId: entry.clientId, userId: entry.userId, scope: entry.scope, aud: entry.resource,
        brainId: entry.brainId, identityNote: entry.identityNote, fbRefreshToken: entry.fbRefreshToken,
        exp: now + refreshTtlMs(), createdAt: now, lastUsedAt: now,
        // Google keeps one refresh token per link and does not take a new one back
        // ("Persistent Linking"): rotating would log Gemini users out at the next refresh.
        ...(profile ? { profile, persistent: true } : {}),
      });
      return { access_token, refresh_token };
    });
    res.json({ access_token, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token, scope: entry.scope });
  });

  // Token revocation (RFC 7009): how a client ends a login when the user
  // disconnects. A refresh token ends the whole login, access tokens included; an
  // access token ends only itself. An unknown token is a success: it is already dead.
  app.post("/revoke", async (req: Request, res: Response) => {
    const b = { ...(req.body ?? {}) };
    const issuer = issuerOf(req);
    try {
      b.client_id = await authenticateTokenClient(b, [issuer, `${issuer}/token`, `${issuer}/revoke`], req.headers.authorization);
    } catch (e) {
      if (!(e instanceof ClientError)) throw e;
      console.warn(`[connector] revoke: client authentication failed: ${e.message}`);
      res.status(401).json({ error: "invalid_client", error_description: e.message });
      return;
    }
    if (typeof b.token !== "string" || !b.token) {
      res.status(400).json({ error: "invalid_request", error_description: "token required" });
      return;
    }
    // token_type_hint is only a lookup hint; our two kinds never collide.
    const grant = lookupGrant(b.token)?.grant;
    const session = grant ? undefined : getSession(b.token);
    const owner = grant?.clientId ?? session?.clientId;
    if (owner && owner !== b.client_id) {
      res.status(400).json({ error: "invalid_grant", error_description: "token was not issued to this client" });
      return;
    }
    if (grant) {
      saveOnce(() => {
        revokeFamily(grant.familyId);
        revokeFamilySessions(grant.familyId);
      });
      console.log(`[connector] login revoked by its client for ${grant.userId}`);
    } else if (session) {
      revokeSession(b.token);
    }
    res.status(200).end();
  });
}

/**
 * The refresh_token grant. Renews the whole credential chain with no user present:
 *   ① validate + rotate our refresh token (OAuth 2.1: single-use, family-revoked
 *     on reuse — a replayed token means theft, so every sibling dies with it.
 *     Exception: inside a short grace window a replay is a benign burst race —
 *     concurrent refreshes or a retry after a lost response — and gets the SAME
 *     successor token back instead of a family kill);
 *   ② renew the STORE credential through the identity provider, so the new
 *     session can still pull/sync-back (with Firebase, the 1-hour ID token from
 *     login is long dead by now; with a static token, this is where a token
 *     rotated or removed at the store ends the session);
 *   ③ re-provision the brain working copy if it was purged, and mint the access
 *     token. Transient failures return 503 — the client keeps its refresh token
 *     and retries; only a real revocation invalidates the grant.
 */
async function handleRefreshGrant(b: Record<string, string>, res: Response): Promise<void> {
  const invalid = (desc: string) =>
    void res.status(400).json({ error: "invalid_grant", error_description: desc });

  const found = typeof b.refresh_token === "string" && b.refresh_token ? lookupGrant(b.refresh_token) : null;
  if (!found) return invalid("unknown or expired refresh token");
  const { hash, grant } = found;
  const now = Date.now();
  if (grant.revoked) return invalid(signInEnded(grant.familyId));
  if (grant.exp < now) return invalid(signInEnded(grant.familyId));
  if (b.client_id !== grant.clientId) return invalid("client mismatch");
  if (b.resource && b.resource !== grant.aud) {
    res.status(400).json({ error: "invalid_target", error_description: "resource mismatch" });
    return;
  }
  if (grant.rotatedTo) {
    // Replay of an already-rotated token. Within the grace window, answer with
    // the SAME successor (burst race — see rotateGrant); past it, theft: kill
    // the family. The successor must itself still be pristine.
    const inGrace = grant.successorToken != null && grant.rotatedAt != null && now - grant.rotatedAt <= refreshGraceMs();
    const succ = inGrace ? lookupGrant(grant.successorToken!) : null;
    if (succ && !succ.grant.revoked && !succ.grant.rotatedTo && succ.grant.exp > now) {
      return renewSession(succ.hash, succ.grant, { rotate: false, presentedToken: grant.successorToken! }, res);
    }
    const n = revokeFamily(grant.familyId);
    console.error(`[connector] refresh-token reuse detected for ${grant.userId} — revoked ${n} grant(s) in family`);
    return invalid("Refresh token reuse detected. Refresh tokens for this login were revoked. Existing access tokens remain valid until they expire (up to one hour).");
  }
  // Persistent (Gemini) grants are never rotated: the same token comes back, with
  // its expiry slid forward. Every other grant rotates, single-use, as before.
  return renewSession(hash, grant, { rotate: !grant.persistent, presentedToken: b.refresh_token }, res);
}

/** One line per renewal: shows whether an app stays connected after its first hour. */
function logRenewed(grant: RefreshGrant): void {
  const client = getClient(grant.clientId);
  const host = signupClientOf(client?.redirectUris[0] ?? grant.clientId, client?.name);
  console.log(`[connector] renewed ${grant.userId} client=${host || "unknown"}`);
}

/** Steps ②+③ of the refresh grant: renew identity, re-provision, mint tokens. */
async function renewSession(
  hash: string,
  grant: RefreshGrant,
  opts: { rotate: boolean; presentedToken: string },
  res: Response,
): Promise<void> {
  const invalid = (desc: string) =>
    void res.status(400).json({ error: "invalid_grant", error_description: desc });
  const now = Date.now();

  // Renew the store credential. A grant minted under a provider but carrying no
  // renewal secret can't renew identity — fail closed rather than silently serving
  // an empty brain.
  let idToken: string | undefined;
  let fbRefreshToken = grant.fbRefreshToken;
  const idp = activeProvider();
  if (idp) {
    if (!fbRefreshToken) return invalid("This sign-in cannot be renewed. Reconnect Brain Memory.");
    try {
      const renewed = await idp.renew(fbRefreshToken);
      idToken = renewed.storeToken;
      fbRefreshToken = renewed.renewal;
    } catch (e) {
      const reason = (e instanceof RenewError && e.code) || "other";
      if (!(e instanceof RenewError && e.permanent)) {
        // Loud, because it can be our own setup (a wrong key): then every renewal fails.
        const status = (e instanceof RenewError && e.status) || "none";
        console.error(`[connector] refresh for ${grant.userId} failed at the identity provider, login kept: status=${status} reason=${reason}`);
        res.status(503).json({ error: "temporarily_unavailable", error_description: "identity provider unreachable — retry" });
        return;
      }
      // The provider refused the credential (account revoked/disabled, or the
      // store token rotated) → the login is over.
      revokeFamily(grant.familyId, { accountGone: reason === "USER_NOT_FOUND" || reason === "USER_DISABLED" });
      console.log(`[connector] refresh for ${grant.userId} refused by identity provider — family revoked reason=${reason}`);
      return invalid(signInEnded(grant.familyId));
    }
  }

  // Re-provision the working copy (it may have been purged since the last call).
  const brainDir = resolveBrainDir(grant.userId);
  const store = await ensureUserBrain({ userId: grant.userId, brainDir, idToken });
  if (store.source.includes("(failed:")) {
    // brain-cloud outage mid-refresh: issuing a token now would serve an empty
    // brain. Let the client retry — it keeps both its tokens.
    res.status(503).json({ error: "temporarily_unavailable", error_description: "brain store unreachable — retry" });
    return;
  }
  const brainId = store.brainId ?? grant.brainId;
  const identityNote = store.identity?.note ?? grant.identityNote;

  // Revocation can happen while identity renewal or store provisioning awaits I/O.
  // Read the current grant again before issuing or persisting any new credential.
  const current = lookupGrant(opts.presentedToken)?.grant;
  if (!current || current.revoked || current.exp <= Date.now()) return invalid("refresh token revoked or expired");
  // Two refreshes with one token can both pass the checks above before either
  // rotates (they await the identity provider in parallel). Whichever finishes
  // second must not mint a second live chain: it either joins the first one's
  // successor (the burst race rotateGrant already tolerates) or, outside the grace
  // window or if that successor moved on, it is treated as reuse.
  if (current.rotatedTo) {
    const raced = current.successorToken != null && current.rotatedAt != null
      && Date.now() - current.rotatedAt <= refreshGraceMs() ? lookupGrant(current.successorToken) : null;
    if (!opts.rotate || !raced || raced.grant.revoked || raced.grant.rotatedTo || raced.grant.exp <= Date.now()) {
      const n = revokeFamily(grant.familyId);
      console.error(`[connector] concurrent refresh-token reuse for ${grant.userId} — revoked ${n} grant(s) in family`);
      return invalid("Refresh token reuse detected. Refresh tokens for this login were revoked. Existing access tokens remain valid until they expire (up to one hour).");
    }
    const access_token = saveOnce(() => {
      updateGrant(raced.hash, { brainId, identityNote, fbRefreshToken, lastUsedAt: now });
      return issueToken(grant.userId, brainDir, { scope: grant.scope, aud: grant.aud, brainId, idToken, identityNote, profile: grant.profile, clientId: grant.clientId, familyId: grant.familyId });
    });
    logRenewed(grant);
    res.json({ access_token, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token: current.successorToken, scope: grant.scope });
    return;
  }

  const { access_token, refresh_token } = saveOnce(() => {
    let refresh_token: string;
    if (opts.rotate) {
      refresh_token = rotateGrant(hash, {
        ...grant,
        brainId, identityNote, fbRefreshToken,
        exp: now + refreshTtlMs(), // sliding window restarts on every use
        lastUsedAt: now,
      });
    } else {
      // Grace replay: hand back the SAME successor token; just keep its grant current
      // (Google may have rotated the Firebase refresh token underneath us). A
      // persistent grant also slides its expiry, as a rotation would have.
      refresh_token = opts.presentedToken;
      updateGrant(hash, {
        brainId, identityNote, fbRefreshToken, lastUsedAt: now,
        ...(grant.persistent ? { exp: now + refreshTtlMs() } : {}),
      });
    }
    const access_token = issueToken(grant.userId, brainDir, {
      scope: grant.scope, aud: grant.aud, brainId, idToken, identityNote, profile: grant.profile,
      clientId: grant.clientId, familyId: grant.familyId,
    });
    return { access_token, refresh_token };
  });
  logRenewed(grant);
  res.json({ access_token, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_S, refresh_token, scope: grant.scope });
}
