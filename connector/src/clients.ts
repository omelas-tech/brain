// OAuth client resolution and authentication for the connector's AS.
//
// Two ways a client can exist:
//   • Dynamic Client Registration (RFC 7591) — an opaque `client_…` id we minted,
//     looked up in the persisted registry (persist.ts).
//   • Client ID Metadata Document (draft-ietf-oauth-client-id-metadata-document) —
//     the client_id IS an https URL serving the client's metadata. ChatGPT's app
//     review connects this way, and so can claude.ai. Fetched on demand, cached.
//
// Ways a client authenticates at /token:
//   • `none` — a public client; PKCE is the proof (the Claude path).
//   • `private_key_jwt` (RFC 7523) — a signed client assertion verified against the
//     client's key set at `jwks_uri`. ChatGPT's metadata document declares this.
//   • `client_secret_basic` / `client_secret_post` (RFC 6749 §2.3.1) — a secret we
//     mint at registration and keep only as a hash. DCR clients only (a metadata
//     document cannot hold a secret). Confidential DCR clients such as Google's
//     register this way. PKCE stays required for every client.
//
// Dependency-free: JWS verification is node:crypto over JWKs (RS256 / ES256).

import crypto from "node:crypto";
import dns from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import https from "node:https";
import net from "node:net";

import { getClient, type RegisteredClient } from "./persist.js";

export const CLIENT_ASSERTION_TYPE = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
export const ASSERTION_ALGS = ["RS256", "ES256"] as const;
const ASSERTION_MAX_LIFETIME_S = 600; // a client assertion is single-use and short
const CLOCK_LEEWAY_S = 30;
const METADATA_TTL_MS = 3600_000;
const JWKS_TTL_MS = 600_000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_DOC_BYTES = 64 * 1024;
// Some sites' firewalls answer 403 to a request that does not say who it is.
const FETCH_USER_AGENT = "BrainMemory-Connector";
const MAX_REDIRECT_URIS = 10;
// A registration is stored, so what it may hold is bounded. Far above what apps
// register (a callback URL is under 200 characters).
const MAX_REDIRECT_URI_CHARS = 2000;
const MAX_REDIRECT_URIS_CHARS = 4000; // all of one registration together
const MAX_JWKS_URI_CHARS = 2000;
const FORBIDDEN_SCHEMES = ["javascript:", "data:", "file:", "vbscript:", "about:", "blob:", "ftp:", "ws:", "wss:"];

export class ClientError extends Error {
  constructor(public code: "invalid_client" | "invalid_client_metadata", message: string) {
    super(message);
  }
}

// ---- outbound fetch (SSRF-guarded, injectable for tests) ---------------------

type JsonFetcher = (url: string) => Promise<unknown>;

/** Parse an IPv6 literal (optionally with an embedded dotted IPv4 tail and a
 * zone id) into its eight 16-bit groups; null if it is not one. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, "");
  if (!net.isIPv6(s)) return null;
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4[1].split(".").map(Number);
    s = s.slice(0, -v4[1].length) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const [head, tail] = s.includes("::") ? s.split("::") : [s, undefined];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : new Array(8 - h.length - t.length).fill("0");
  const groups = [...h, ...fill, ...t].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

function privateIPv4(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113); // TEST-NET-2/3
}

/**
 * True unless `ip` is a public unicast address. IPv6 is decided on the parsed
 * groups, not the spelling: anything outside global unicast 2000::/3 is
 * refused, which covers loopback, unspecified, IPv4-mapped in every spelling
 * (::ffff:7f00:1 is 127.0.0.1), NAT64 64:ff9b::/96, ULA and link-local. Inside
 * 2000::/3 the transition prefixes that can lead back to an IPv4 address
 * (6to4 2002::/16, Teredo 2001:0::/32) and documentation 2001:db8::/32 are
 * refused too. Anything that does not parse is treated as private.
 */
export function privateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return privateIPv4(ip);
  const g = ipv6Groups(ip);
  if (!g) return true;
  if ((g[0] & 0xe000) !== 0x2000) return true; // outside 2000::/3
  if (g[0] === 0x2002) return true; // 6to4
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true; // Teredo, documentation
  return false;
}

/**
 * dns.lookup replacement for outbound connections: resolves, refuses if ANY
 * address is private, and hands the socket exactly the addresses it checked.
 * The check and the connection therefore use the same answer, so a DNS
 * rebinding (public on the check, private on the connect) cannot slip through.
 */
export function guardedLookup(
  hostname: string,
  options: { all?: boolean },
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dns.lookup(hostname, { all: true }).then(
    (addrs) => {
      if (addrs.length === 0 || addrs.some((a) => privateAddress(a.address))) {
        callback(Object.assign(new Error(`${hostname} resolves to a non-public address`), { code: "ENONPUBLIC" }), "");
        return;
      }
      if (options.all) callback(null, addrs);
      else callback(null, addrs[0].address, addrs[0].family);
    },
    (err) => callback(err, ""),
  );
}

/** Fetch a small JSON document from a public https URL only (exported for tests). */
export function fetchPublicJson(url: string): Promise<unknown> {
  const u = new URL(url);
  if (u.protocol !== "https:") return Promise.reject(new Error("only https is fetched"));
  const host = u.hostname.replace(/^\[|\]$/g, "");
  // An IP literal never reaches the lookup, so it is checked here.
  if (net.isIP(host) && privateAddress(host)) return Promise.reject(new Error("host is a non-public address"));
  return new Promise((resolve, reject) => {
    const req = https.get(u, {
      lookup: guardedLookup as unknown as typeof import("node:dns").lookup,
      headers: { accept: "application/json", "user-agent": FETCH_USER_AGENT },
      timeout: FETCH_TIMEOUT_MS,
    }, (res) => {
      // A metadata document must be served at its own URL: no redirects.
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > MAX_DOC_BYTES) {
          req.destroy(new Error("document too large"));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (e) {
          reject(e);
        }
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
  });
}

let fetcher: JsonFetcher = fetchPublicJson;

/** Tests only: replace the outbound fetch (no network, http allowed). */
export function setJsonFetcher(f: JsonFetcher | null): void {
  fetcher = f ?? fetchPublicJson;
  metadataCache.clear();
  jwksCache.clear();
}

// ---- client metadata ------------------------------------------------------------

/** Is this client_id a metadata-document URL rather than a registered id? */
export function isMetadataClientId(clientId: unknown): clientId is string {
  if (typeof clientId !== "string" || !clientId.startsWith("https://")) return false;
  try {
    const u = new URL(clientId);
    return u.pathname.length > 1 && !u.hash && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Validate a client's metadata — a CIMD document, or a DCR request body.
 * `documentUrl` is set for a metadata document (its client_id must equal it).
 */
export function validateClientMetadata(meta: unknown, documentUrl?: string): RegisteredClient {
  const bad = (m: string): never => { throw new ClientError("invalid_client_metadata", m); };
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) bad("metadata must be a JSON object");
  const m = meta as Record<string, unknown>;
  if (documentUrl !== undefined && m.client_id !== documentUrl) bad("client_id must equal the document URL");

  const redirectUris = m.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) bad("redirect_uris required");
  if ((redirectUris as unknown[]).length > MAX_REDIRECT_URIS) bad("too many redirect_uris");
  // Only a registration is stored; a metadata document is fetched under its own size limit.
  if (documentUrl === undefined) {
    const sizes = (redirectUris as unknown[]).map((r) => String(r).length);
    if (sizes.some((n) => n > MAX_REDIRECT_URI_CHARS)) bad("redirect_uri too long");
    if (sizes.reduce((a, n) => a + n, 0) > MAX_REDIRECT_URIS_CHARS) bad("redirect_uris too long together");
    if (typeof m.jwks_uri === "string" && m.jwks_uri.length > MAX_JWKS_URI_CHARS) bad("jwks_uri too long");
  }
  for (const r of redirectUris as unknown[]) {
    let u: URL;
    try { u = new URL(String(r)); } catch { return bad("redirect_uri is not a URL"); }
    if (u.hash) bad("redirect_uri must not have a fragment");
    const loopback = u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    // https, loopback http, or an app's own scheme (cursor://, vscode://; RFC 8252).
    const custom = !["http:", "https:"].includes(u.protocol) && !FORBIDDEN_SCHEMES.includes(u.protocol);
    if (!(u.protocol === "https:" || loopback || custom)) bad(`redirect_uri scheme not allowed: ${u.protocol}`);
  }

  const method = (m.token_endpoint_auth_method ?? "none") as string;
  const secretMethod = method === "client_secret_basic" || method === "client_secret_post";
  if (method !== "none" && method !== "private_key_jwt" && !secretMethod) {
    bad(`unsupported token_endpoint_auth_method ${method} (use none, private_key_jwt, client_secret_basic or client_secret_post)`);
  }
  // A metadata document is public: it cannot carry a secret, so a CIMD client
  // authenticates with private_key_jwt or not at all.
  if (secretMethod && documentUrl !== undefined) bad(`${method} needs Dynamic Client Registration, not a metadata document`);
  let jwksUri: string | undefined;
  if (method === "private_key_jwt") {
    jwksUri = typeof m.jwks_uri === "string" ? m.jwks_uri : undefined;
    let parsed: URL | undefined;
    try { parsed = jwksUri ? new URL(jwksUri) : undefined; } catch { /* handled below */ }
    if (!parsed || parsed.protocol !== "https:") bad("private_key_jwt needs an https jwks_uri");
    // A metadata document vouches only for keys on its own host (that host controls the id).
    if (documentUrl && parsed!.hostname.toLowerCase() !== new URL(documentUrl).hostname.toLowerCase()) {
      bad("jwks_uri must be on the metadata document's host");
    }
  }
  const grantTypes = m.grant_types ?? ["authorization_code"];
  if (!Array.isArray(grantTypes) || !grantTypes.includes("authorization_code")) bad("grant_types must include authorization_code");

  return {
    redirectUris: (redirectUris as unknown[]).map(String),
    name: typeof m.client_name === "string" ? m.client_name.slice(0, 120) : undefined,
    authMethod: method as RegisteredClient["authMethod"],
    jwksUri,
  };
}

const metadataCache = new Map<string, { client: RegisteredClient; exp: number }>();

/**
 * Resolve a client_id to its registration: a DCR id from the registry, or a
 * metadata-document URL fetched and validated (cached for an hour).
 * Returns undefined for an unknown id; throws ClientError for a bad document.
 */
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Whether a client may be sent back to `uri`.
 *
 * It must be one of the client's redirect URIs, exactly. One case is wider: a
 * native app listens on a port it is given at the moment it starts, so it cannot
 * name that port in advance. When a registered URI is plain http on this machine
 * (localhost, 127.0.0.1 or [::1]) and names no port, the same URI with any port
 * matches (RFC 8252 section 7.3). Scheme, host, path and query must still be
 * equal, and a client that registered a port keeps exactly that port.
 */
export function redirectAllowed(client: Pick<RegisteredClient, "redirectUris">, uri: unknown): boolean {
  if (typeof uri !== "string" || !uri) return false;
  if (client.redirectUris.includes(uri)) return true;
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.protocol !== "http:" || !LOOPBACK_HOSTS.includes(u.hostname) || u.username || u.password || u.hash) return false;
  return client.redirectUris.some((r) => {
    let reg: URL;
    try { reg = new URL(r); } catch { return false; }
    return reg.protocol === "http:" && reg.port === "" && reg.hostname === u.hostname
      && reg.pathname === u.pathname && reg.search === u.search;
  });
}

export async function resolveClient(clientId: unknown): Promise<RegisteredClient | undefined> {
  if (typeof clientId !== "string" || !clientId) return undefined;
  if (!isMetadataClientId(clientId)) return getClient(clientId);
  const hit = metadataCache.get(clientId);
  if (hit && hit.exp > Date.now()) return hit.client;
  let doc: unknown;
  try {
    doc = await fetcher(clientId);
  } catch (e) {
    throw new ClientError("invalid_client", `client metadata document unavailable: ${(e as Error).message}`);
  }
  const client = validateClientMetadata(doc, clientId);
  if (metadataCache.size > 1000) metadataCache.clear();
  metadataCache.set(clientId, { client, exp: Date.now() + METADATA_TTL_MS });
  return client;
}

// ---- private_key_jwt (RFC 7523) -------------------------------------------------

const jwksCache = new Map<string, { keys: crypto.JsonWebKey[]; exp: number }>();
const usedJtis = new Map<string, number>(); // `${client}|${jti}` → exp (ms)

async function loadKeys(jwksUri: string, force = false): Promise<crypto.JsonWebKey[]> {
  const hit = jwksCache.get(jwksUri);
  if (!force && hit && hit.exp > Date.now()) return hit.keys;
  const doc = (await fetcher(jwksUri)) as { keys?: unknown };
  if (!doc || !Array.isArray(doc.keys)) throw new ClientError("invalid_client", "client key set is invalid");
  const keys = doc.keys.filter((k): k is crypto.JsonWebKey => !!k && typeof k === "object");
  jwksCache.set(jwksUri, { keys, exp: Date.now() + JWKS_TTL_MS });
  return keys;
}

function decodePart(part: string): Record<string, unknown> {
  const v = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  if (!v || typeof v !== "object") throw new Error("not an object");
  return v;
}

/** The unverified `iss` of an assertion — only to find which client to load. */
export function assertionIssuer(assertion: unknown): string | undefined {
  if (typeof assertion !== "string") return undefined;
  try {
    const iss = decodePart(assertion.split(".")[1] ?? "").iss;
    return typeof iss === "string" ? iss : undefined;
  } catch {
    return undefined;
  }
}

function verifySignature(alg: string, signingInput: string, sig: Buffer, jwk: crypto.JsonWebKey): boolean {
  try {
    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    if (alg === "RS256" && key.asymmetricKeyType === "rsa") {
      return crypto.verify("sha256", Buffer.from(signingInput), key, sig);
    }
    if (alg === "ES256" && key.asymmetricKeyType === "ec") {
      return crypto.verify("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" }, sig);
    }
  } catch { /* unusable key — try the next */ }
  return false;
}

/**
 * Verify a private_key_jwt client assertion: RS256/ES256 signature by a key in
 * the client's set, iss == sub == client_id, aud is ours, short-lived, and a
 * jti never seen before. Throws ClientError("invalid_client").
 */
export async function verifyClientAssertion(
  assertion: unknown,
  opts: { clientId: string; jwksUri: string; audiences: string[]; now?: number },
): Promise<void> {
  const bad = (m: string): never => { throw new ClientError("invalid_client", m); };
  if (typeof assertion !== "string") bad("client_assertion required");
  const parts = (assertion as string).split(".");
  if (parts.length !== 3) bad("client assertion is malformed");
  let header: Record<string, unknown>, claims: Record<string, unknown>;
  try {
    header = decodePart(parts[0]);
    claims = decodePart(parts[1]);
  } catch {
    return bad("client assertion is malformed");
  }
  const alg = header!.alg as string;
  if (!(ASSERTION_ALGS as readonly string[]).includes(alg)) bad("client assertion algorithm is not allowed");
  const kid = header!.kid as string | undefined;
  const sig = Buffer.from(parts[2], "base64url");
  const signingInput = `${parts[0]}.${parts[1]}`;

  const matches = (keys: crypto.JsonWebKey[]) =>
    keys.filter((k) => (k as { use?: string }).use === undefined || (k as { use?: string }).use === "sig")
      .filter((k) => kid === undefined || (k as { kid?: string }).kid === kid)
      .some((k) => verifySignature(alg, signingInput, sig, k));
  let ok = matches(await loadKeys(opts.jwksUri).catch((e) => bad(`client key set unavailable: ${e.message}`)));
  // The client may have rotated keys since we cached the set: refetch once.
  if (!ok) ok = matches(await loadKeys(opts.jwksUri, true).catch((e) => bad(`client key set unavailable: ${e.message}`)));
  if (!ok) bad("client assertion signature does not match the client's keys");

  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const c = claims!;
  if (c.iss !== opts.clientId || c.sub !== opts.clientId) bad("client assertion iss/sub must be the client_id");
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.some((a) => opts.audiences.includes(a as string))) bad("client assertion audience is not this server");
  if (typeof c.exp !== "number") bad("client assertion needs exp");
  const exp = c.exp as number;
  if (exp + CLOCK_LEEWAY_S < now) bad("client assertion expired");
  if (exp - now > ASSERTION_MAX_LIFETIME_S) bad("client assertion lives too long");
  if (typeof c.nbf === "number" && c.nbf - CLOCK_LEEWAY_S > now) bad("client assertion not yet valid");
  if (typeof c.jti !== "string" || !c.jti) bad("client assertion needs a jti");

  const nowMs = now * 1000;
  for (const [k, e] of usedJtis) if (e < nowMs) usedJtis.delete(k);
  const key = `${opts.clientId}|${c.jti}`;
  if (usedJtis.has(key)) bad("client assertion was already used");
  usedJtis.set(key, (exp + CLOCK_LEEWAY_S) * 1000);
}

/**
 * Authenticate the client at the token endpoint. Returns the effective client_id
 * (for private_key_jwt it may come only from the assertion) or throws ClientError.
 */
export async function authenticateTokenClient(
  body: Record<string, unknown>,
  audiences: string[],
  authorization?: string,
): Promise<string> {
  // client_secret_basic: credentials in the Authorization header, each part
  // form-urlencoded before base64 (RFC 6749 §2.3.1).
  // A header naming a different client than the body is ignored, not trusted: the
  // body's client then has to authenticate on its own terms below.
  let basic = parseBasicAuth(authorization);
  if (basic && body.client_id && body.client_id !== basic.id) basic = null;
  if (basic && !body.client_id) body.client_id = basic.id;
  const hasAssertion = body.client_assertion !== undefined;
  if (hasAssertion && body.client_assertion_type !== CLIENT_ASSERTION_TYPE) {
    throw new ClientError("invalid_client", "unsupported client_assertion_type");
  }
  const clientId = (typeof body.client_id === "string" && body.client_id) || (hasAssertion ? assertionIssuer(body.client_assertion) : undefined);
  if (!clientId) throw new ClientError("invalid_client", "client_id required");
  if (hasAssertion && body.client_id && assertionIssuer(body.client_assertion) !== body.client_id) {
    throw new ClientError("invalid_client", "client_id does not match the assertion");
  }
  const client = await resolveClient(clientId);
  if (!client) throw new ClientError("invalid_client", "unknown client");
  if (client.authMethod === "private_key_jwt") {
    if (!hasAssertion) throw new ClientError("invalid_client", "this client must authenticate with private_key_jwt");
    await verifyClientAssertion(body.client_assertion, { clientId, jwksUri: client.jwksUri!, audiences });
  } else if (hasAssertion) {
    throw new ClientError("invalid_client", "this client is public; it must not send a client assertion");
  } else if (client.authMethod === "client_secret_basic" || client.authMethod === "client_secret_post") {
    // Either place is accepted: clients disagree on where to put it, and the
    // secret proves the same thing wherever it travels.
    const secret = basic?.secret ?? (typeof body.client_secret === "string" ? body.client_secret : undefined);
    if (!secret || !client.secretHash || !secretMatches(secret, client.secretHash)) {
      throw new ClientError("invalid_client", "client authentication failed");
    }
  }
  return clientId;
}

/** SHA-256 hex of a client secret: what the registry keeps instead of the secret. */
export function hashClientSecret(secret: string): string {
  return crypto.createHash("sha256").update(secret, "utf8").digest("hex");
}

function secretMatches(secret: string, expectedHash: string): boolean {
  const a = Buffer.from(hashClientSecret(secret), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseBasicAuth(header: string | undefined): { id: string; secret: string } | null {
  if (!header || !/^basic /i.test(header)) return null;
  let decoded: string;
  try { decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8"); } catch { return null; }
  const i = decoded.indexOf(":");
  if (i <= 0) return null;
  const dec = (v: string) => { try { return decodeURIComponent(v.replace(/\+/g, " ")); } catch { return v; } };
  return { id: dec(decoded.slice(0, i)), secret: dec(decoded.slice(i + 1)) };
}

/** Google's OAuth callback hosts for Connected Apps (Gemini), per its OAuth guide. */
const GOOGLE_REDIRECT_HOSTS = new Set([
  "oauth-redirect.googleusercontent.com",
  "oauth-redirect-sandbox.googleusercontent.com",
  "oauth-redirect-test.googleusercontent.com",
]);

/** True when a redirect URI is one of Google's Connected Apps callbacks. */
export function isGoogleConnectedAppsRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" && GOOGLE_REDIRECT_HOSTS.has(u.hostname.toLowerCase())
      && /^\/(r|a)\//.test(u.pathname);
  } catch {
    return false;
  }
}
