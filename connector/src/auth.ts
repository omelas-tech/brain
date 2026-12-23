// Resource-server side of the connector's auth (OAuth 2.1).
//
// Holds the token issuer + the Bearer guard + RFC 9728 metadata. The
// authorization SERVER (authorize/token/register/PKCE/DCR) lives in oauth.ts and
// mints tokens via `issueToken`. The tokens themselves are kept by persist.ts.

import crypto from "node:crypto";

import { putSession, getSession, takeExpiredSessions, liveSessions, endedSession, loginState, type AccessSession, type ClientProfile } from "./persist.js";

/** A live access token's session. Stored by persist.ts so it survives a restart. */
export type Session = AccessSession;

export const TOKEN_TTL_MS = 3600_000;

/** Mint an access token bound to a user, their brain dir, and an audience. */
export function issueToken(
  userId: string,
  brainDir: string,
  opts: { scope?: string; aud: string; brainId?: string; idToken?: string; identityNote?: string; profile?: ClientProfile; clientId?: string; familyId?: string },
): string {
  const token = "at_" + crypto.randomBytes(24).toString("base64url");
  putSession(token, {
    userId,
    brainDir,
    scope: opts.scope ?? "brain.read",
    aud: opts.aud,
    exp: Date.now() + TOKEN_TTL_MS,
    brainId: opts.brainId,
    idToken: opts.idToken,
    identityNote: opts.identityNote,
    ...(opts.profile ? { profile: opts.profile } : {}),
    clientId: opts.clientId,
    familyId: opts.familyId,
  });
  return token;
}

/**
 * Drop expired tokens (otherwise only checked lazily on use) and report the brain
 * working copies whose session has fully ended — i.e. dirs an expired token pointed
 * at that NO surviving live token still references (a user may hold several tokens
 * or have reconnected mid-session). The caller purges those plaintext copies from
 * the host (see server.ts), bounding "session end" exposure.
 */
export function sweepExpiredTokens(now = Date.now()): string[] {
  const candidates = new Set<string>();
  for (const v of takeExpiredSessions(now)) candidates.add(v.brainDir);
  const orphaned: string[] = [];
  for (const dir of candidates) {
    let stillLive = false;
    for (const v of liveSessions()) {
      if (v.brainDir === dir && v.exp >= now) { stillLive = true; break; }
    }
    if (!stillLive) orphaned.push(dir);
  }
  return orphaned;
}

export function bearerToken(authHeader: string | undefined): string | undefined {
  return authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
}

/** Resolve a Bearer token to a live session, or null. */
export function authenticate(authHeader: string | undefined): Session | null {
  const token = bearerToken(authHeader);
  if (!token) return null;
  const s = getSession(token);
  if (!s || s.revoked || s.exp < Date.now()) return null;
  return s;
}

/**
 * Why `authenticate` refused a request, for the log. "no-key" is every client's
 * normal first request; "expired" is normal once an hour, before a renewal;
 * "unknown" means a key we never issued or no longer remember. Never the key itself.
 */
export function refusal(authHeader: string | undefined): string {
  const token = bearerToken(authHeader)?.trim();
  if (!token) return authHeader ? "not-a-bearer-key" : "no-key";
  const end = endedSession(token);
  return end ? `${end.reason} ${end.userId}` : "unknown-key";
}

/**
 * What an app is told when a sign-in is over. Some apps show it to the person, so
 * it says what to do. Plain ASCII without quotes: it also goes in a header
 * (RFC 6750 §3) and in token errors (RFC 6749 §5.2). Nothing is promised about
 * the memories when the account may be gone.
 */
export function signInEnded(familyId: string): string {
  const text = "Your sign-in ended. Reconnect Brain Memory.";
  return loginState(familyId) === "unknown" ? text : `${text} Your memories are safe.`;
}

/**
 * The detail for a refused access token. A token runs out every hour and the app
 * renews it unseen, so only a login that can no longer renew is called ended.
 */
export function refusedTokenDetail(authHeader: string | undefined): string | undefined {
  const token = bearerToken(authHeader)?.trim();
  const familyId = token ? endedSession(token)?.familyId : undefined;
  return familyId && loginState(familyId) !== "live" ? signInEnded(familyId) : undefined;
}

/**
 * Whether a session's token carries a given scope. Scope is a space-delimited
 * string (OAuth 2.1). Until now `scope` was stored but never checked — so a
 * read-only token could call the write tools; this is what closes that.
 */
export function hasScope(session: Session, scope: string): boolean {
  return (session.scope || "").split(/\s+/).includes(scope);
}

/** RFC 9728 Protected Resource Metadata document. */
export function protectedResourceMetadata(issuer: string) {
  return {
    resource: `${issuer}/mcp`,
    authorization_servers: [issuer],
    scopes_supported: ["brain.read", "brain.write"],
    bearer_methods_supported: ["header"],
  };
}

/**
 * The WWW-Authenticate value for a 401/403 (points clients at the PRM, RFC 9728).
 * Omit error details for initial discovery (RFC 6750 §3.1).
 * `error` is the RFC 6750 error code (`invalid_token` / `insufficient_scope`);
 * `description` is the human-readable detail. A machine-readable `error` lets
 * clients distinguish "re-auth" from "wrong scope" instead of guessing.
 */
export function wwwAuthenticate(issuer: string, description?: string, error?: "invalid_token" | "insufficient_scope"): string {
  const prm = `${issuer}/.well-known/oauth-protected-resource`;
  const parts = [`Bearer resource_metadata="${prm}"`];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description}"`);
  return parts.join(", ");
}
