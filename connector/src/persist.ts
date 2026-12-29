// Persistent OAuth state — the DCR client registry + refresh-token grants, plus
// each user's choice of brain (small, and lost choices would surprise users).
//
// Why this exists: auth codes are in-memory on purpose (they live seconds). But
// refresh grants ARE the login — if they die with the process, every deploy logs
// every user out and even invalidates claude.ai's registered client_id. So these
// two stores survive restarts on disk.
//
// A sign-in that has started and not finished is kept here too. Its page stays
// open for up to half an hour (creating an account, finding the confirmation
// email), so a restart in that time used to make the page answer "expired" and
// send the person back to their app. It is written when the process is told to
// stop and with every other write, not on each page load.
//
// Storage: one JSON file (atomic tmp+rename) under CONNECTOR_STATE_DIR. Our own
// refresh tokens are stored HASHED (SHA-256) — the client holds the only copy.
// The Firebase refresh token inside a grant is a live credential, so it is
// encrypted at rest (AES-256-GCM) with CONNECTOR_STATE_KEY (64 hex chars), or a
// key file auto-generated next to the data (0600) when the env key is unset.
// With no CONNECTOR_STATE_DIR at all, everything stays in-memory (dev/tests).
//
// Used refresh tokens are kept apart. A renewal uses one up, and it is remembered
// until it expires, 30 days later, because one that comes back means the login was
// stolen. They were 94% of the state file, and writing that file holds up every
// request. So once nothing about a used token changes any more (its grace window
// has closed) its grant moves to used-tokens/<day it expires>.jsonl: lines are only
// ever added, and a file is deleted when its day is over. A version from before
// this ignores the folder: every login goes on working there, but it takes such a
// token for an unknown one.
//
// Access tokens are kept here too. Some hosts (ChatGPT) do not refresh after a
// 401: they show the user a "reconnect" prompt, so a token lost in a restart
// logged those users out on every deploy. Tokens are stored hashed, like refresh
// tokens, and the identity token a session carries is encrypted at rest.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface RegisteredClient {
  redirectUris: string[];
  name?: string;
  /** How the client authenticates at /token. Absent = "none" (public client + PKCE). */
  authMethod?: "none" | "private_key_jwt" | "client_secret_basic" | "client_secret_post";
  /** private_key_jwt only: where the client's signing keys are published. */
  jwksUri?: string;
  /** client_secret_* only: SHA-256 (hex) of the secret minted at registration. Never the secret. */
  secretHash?: string;
}

/**
 * Which host a login belongs to, when it changes how the connector behaves.
 * "gemini": Google's Connected Apps (Gemini). Its OAuth client keeps one refresh
 * token for the life of the link ("Persistent Linking"), and its instructions and
 * tool results follow the Connected Apps policy (no instructions inside results,
 * one fixed instruction text). Absent: every other host, unchanged.
 */
export type ClientProfile = "gemini";

export interface RefreshGrant {
  familyId: string; // all rotations of one login share a family — revoked together
  clientId: string;
  userId: string;
  scope: string;
  aud: string; // RFC 8707 — refreshed access tokens keep the audience binding
  brainId?: string;
  identityNote?: string;
  fbRefreshToken?: string; // Firebase refresh token — decrypted in memory, encrypted at rest
  exp: number; // sliding window: each rotation issues a fresh full TTL
  createdAt: number;
  lastUsedAt: number;
  rotatedTo?: string; // hash of the successor token — presence means "already used"
  rotatedAt?: number; // when rotation happened — drives the burst-race grace window
  successorToken?: string; // successor kept (encrypted at rest) ONLY through the grace
  // window so a benign concurrent refresh gets the same answer, not a family kill
  revoked?: boolean;
  accountGone?: boolean; // revoked because the provider no longer has, or has disabled, the account
  /** Gemini: the same refresh token is returned on every refresh and its expiry slides. */
  persistent?: boolean;
  profile?: ClientProfile;
}

/** What an access token resolves to (auth.ts calls this a Session). */
export interface AccessSession {
  userId: string;
  brainDir: string; // the user's brain working copy (BRAIN_DIR for the engine)
  scope: string;
  aud: string; // RFC 8707 audience — the MCP resource this token is bound to
  exp: number;
  brainId?: string; // brain-cloud brain id — for sync-back after writes (Phase 2)
  idToken?: string; // identity token from login — decrypted in memory, encrypted at rest
  identityNote?: string; // hygiene hint computed at login (e.g. wrong/empty account)
  profile?: ClientProfile; // host-specific behaviour (see ClientProfile); absent = default
  clientId?: string; // the client it was issued to; absent on tokens from before /revoke existed
  familyId?: string; // the login it came from: revoking that login ends this token too
  revoked?: boolean; // refused from now on; swept (and its working copy purged) at `exp`
}

/** A sign-in whose page is open: the OAuth request it will answer once the person is known. */
export interface PendingLogin {
  clientId: string; redirectUri: string; codeChallenge: string;
  resource: string; scope: string; state?: string; exp: number;
  clientName?: string;
  attempts: number; // failed completions so far (see IdentityProvider.maxAttempts)
  carry?: Record<string, string>; // redirect-style providers: PKCE verifier + nonce, server-side only; encrypted at rest
}

const STATE_FILE = "oauth-state.json";
const USED_DIR = "used-tokens";
const KEY_FILE = "state.key";

let stateDir: string | null = null;
let stateKey: Buffer | null = null;
let loaded = false;

const clients = new Map<string, RegisteredClient>();
const grants = new Map<string, Readonly<RefreshGrant>>(); // key: hashToken(refresh token)
// Grants of used tokens that live in the used-token files, not in the state file.
// A token is in one of the two maps, never in both.
const usedGrants = new Map<string, Readonly<RefreshGrant>>();
// What each grant looks like in the state file, its secrets encrypted: most do not
// change between two saves. A grant is replaced, never edited (setGrant freezes
// it), so its text stays right for as long as the object is in use.
let grantText = new WeakMap<Readonly<RefreshGrant>, string>();
// Which Brain Cloud brain each user chose to serve (brain_use). Absent → the
// account's oldest brain. Keyed by brain user id; survives restarts like a login.
const brainChoices = new Map<string, string>();

/**
 * The last switch of a user's brain (brain_use), and which of the user's other
 * sign-ins have not been told yet. The choice is the account's, so a switch in
 * one app moves the others: each of them says so once, and holds its first
 * write (server.ts). `pending` holds the sign-ins that existed at the switch,
 * each with the brain it last used: a switch there and back leaves a sign-in on
 * the brain it knows, so it has nothing to be told.
 */
export interface BrainSwitch {
  brainId: string;
  name: string;
  fromName?: string; // the brain this sign-in last used, when it was known
  app: string; // the app the switch was made in (activity.ts ClientApp)
  at: number;
}
interface KnownBrain { id?: string; name?: string }
interface StoredSwitch extends Omit<BrainSwitch, "fromName"> { pending: Record<string, KnownBrain> }
const brainSwitches = new Map<string, StoredSwitch>();
const sessions = new Map<string, AccessSession>(); // key: hashToken(access token)
const pendingLogins = new Map<string, PendingLogin>(); // key: login id (the page carries it)

export const hashToken = (token: string) =>
  crypto.createHash("sha256").update(token).digest("base64url");

// How long after a rotation the OLD token still answers with the SAME successor
// instead of a family kill. Real clients produce this benignly: two refreshes in
// flight at once, or a retry after the first response was lost on the network.
// Past the window, a replay is treated as theft (OAuth 2.1 reuse detection).
export const refreshGraceMs = () => Number(process.env.CONNECTOR_REFRESH_GRACE_MS ?? 60_000);

// ---- encryption at rest (Firebase refresh tokens only) ---------------------

function encryptSecret(plain: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf-8"), cipher.final()]);
  return `v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${ct.toString("base64url")}`;
}

function decryptSecret(blob: string, key: Buffer): string {
  const [v, iv, tag, ct] = blob.split(":");
  if (v !== "v1") throw new Error("unknown secret format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf-8");
}

/** Env key if set (64 hex chars), else a key file in the state dir (created 0600). */
function resolveKey(dir: string, keyOverride?: string | null): Buffer {
  const raw = keyOverride ?? process.env.CONNECTOR_STATE_KEY;
  if (raw) {
    const b = Buffer.from(raw.trim(), "hex");
    if (b.length !== 32) throw new Error("CONNECTOR_STATE_KEY must be 64 hex chars (32 bytes)");
    return b;
  }
  const keyPath = path.join(dir, KEY_FILE);
  if (fs.existsSync(keyPath)) {
    const b = Buffer.from(fs.readFileSync(keyPath, "utf-8").trim(), "hex");
    if (b.length !== 32) throw new Error(`${keyPath} is corrupt (expected 64 hex chars)`);
    return b;
  }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, k.toString("hex") + "\n", { mode: 0o600 });
  return k;
}

// ---- load / save ------------------------------------------------------------

/**
 * (Re)initialize the state store. Reads CONNECTOR_STATE_DIR / CONNECTOR_STATE_KEY
 * from env unless overridden; `dir: null` forces memory-only. Idempotent — calling
 * it again reloads from disk, which is exactly what a test uses to simulate a
 * process restart. Returns whether persistence is active (for the boot log).
 */
export function initOAuthState(opts?: { dir?: string | null; key?: string | null }): { persistent: boolean; dir: string | null } {
  clients.clear();
  grants.clear();
  usedGrants.clear();
  brainChoices.clear();
  brainSwitches.clear();
  sessions.clear();
  pendingLogins.clear();
  ended.clear();
  grantText = new WeakMap(); // made with the key in use until now
  unsaved = false;
  loaded = true;
  stateDir = opts?.dir !== undefined ? opts.dir : process.env.CONNECTOR_STATE_DIR || null;
  stateKey = null;
  if (!stateDir) return { persistent: false, dir: null };

  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    stateKey = resolveKey(stateDir, opts?.key);
    const file = path.join(stateDir, STATE_FILE);
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf-8"));
      for (const [id, c] of Object.entries(raw.clients ?? {})) clients.set(id, c as RegisteredClient);
      for (const [userId, brainId] of Object.entries(raw.brainChoices ?? {})) {
        if (typeof brainId === "string") brainChoices.set(userId, brainId);
      }
      for (const [userId, sw] of Object.entries<any>(raw.brainSwitches ?? {})) {
        // `pending` was a list for the first hour this existed (21 Dec 2026). A
        // record in that form does not say which brain each sign-in last used, so
        // it is dropped: nobody is told about that switch.
        if (sw && typeof sw.brainId === "string" && typeof sw.name === "string" && typeof sw.at === "number" &&
            sw.pending && typeof sw.pending === "object" && !Array.isArray(sw.pending)) {
          const pending: Record<string, KnownBrain> = {};
          for (const [login, known] of Object.entries<any>(sw.pending)) {
            pending[login] = {
              ...(typeof known?.id === "string" ? { id: known.id } : {}),
              ...(typeof known?.name === "string" ? { name: known.name } : {}),
            };
          }
          brainSwitches.set(userId, { brainId: sw.brainId, name: sw.name, app: typeof sw.app === "string" ? sw.app : "other", at: sw.at, pending });
        }
      }
      let dropped = 0;
      for (const [hash, g] of Object.entries<any>(raw.grants ?? {})) {
        const { fbRefreshTokenEnc, successorTokenEnc, ...rest } = g;
        const grant: RefreshGrant = rest;
        try {
          if (fbRefreshTokenEnc) grant.fbRefreshToken = decryptSecret(fbRefreshTokenEnc, stateKey);
          if (successorTokenEnc) grant.successorToken = decryptSecret(successorTokenEnc, stateKey);
        } catch {
          dropped++; // key changed — the grant can't renew identity; force re-login
          continue;
        }
        setGrant(hash, grant);
      }
      const now = Date.now();
      for (const [hash, a] of Object.entries<any>(raw.sessions ?? {})) {
        const { idTokenEnc, ...rest } = a;
        const session: AccessSession = rest;
        if (!(session.exp > now)) continue; // expired while we were down
        try {
          if (idTokenEnc) session.idToken = decryptSecret(idTokenEnc, stateKey);
        } catch {
          continue; // key changed — the client refreshes or reconnects
        }
        sessions.set(hash, session);
      }
      const str = (v: unknown): v is string => typeof v === "string";
      for (const [id, l] of Object.entries<any>(raw.pendingLogins ?? {})) {
        if (!l || !(l.exp > now)) continue; // its page expired while we were down
        if (![l.clientId, l.redirectUri, l.codeChallenge, l.resource, l.scope].every(str)) continue;
        const login: PendingLogin = {
          clientId: l.clientId, redirectUri: l.redirectUri, codeChallenge: l.codeChallenge,
          resource: l.resource, scope: l.scope, exp: l.exp,
          attempts: typeof l.attempts === "number" ? l.attempts : 0,
          ...(str(l.state) ? { state: l.state } : {}),
          ...(str(l.clientName) ? { clientName: l.clientName } : {}),
        };
        try {
          if (l.carryEnc) login.carry = JSON.parse(decryptSecret(l.carryEnc, stateKey));
        } catch {
          continue; // key changed: this sign-in starts again from the app
        }
        pendingLogins.set(id, login);
      }
      loadUsedGrants(stateDir, now, (hash, grant) => {
        if (!grants.has(hash)) usedGrants.set(hash, Object.freeze(grant)); // in both: the state file is the newer word
      });
      if (dropped) console.error(`[connector] dropped ${dropped} refresh grant(s) that no longer decrypt (state key changed?) — those users must reconnect`);
    }
    return { persistent: true, dir: stateDir };
  } catch (e) {
    console.error(`[connector] OAuth state persistence DISABLED (${(e as Error).message}) — sessions will not survive restarts`);
    stateDir = null;
    stateKey = null;
    return { persistent: false, dir: null };
  }
}

/** Read the used-token files: a [hash, grant] on each line, the last line about a token counting. */
function loadUsedGrants(dir: string, now: number, keep: (hash: string, grant: RefreshGrant) => void): void {
  const folder = path.join(dir, USED_DIR);
  let bad = 0;
  try {
    if (!fs.existsSync(folder)) return;
    const today = usedFile(now);
    for (const name of fs.readdirSync(folder).sort()) {
      if (!/^\d{4}-\d\d-\d\d\.jsonl$/.test(name) || name < today) continue;
      for (const line of fs.readFileSync(path.join(folder, name), "utf-8").split("\n")) {
        if (!line) continue;
        try {
          const [hash, g] = JSON.parse(line);
          if (typeof hash !== "string" || typeof g.familyId !== "string" || typeof g.exp !== "number") throw new Error("not a grant");
          if (g.exp >= now) keep(hash, g);
        } catch {
          bad++; // cut short by a crash while it was written
        }
      }
    }
  } catch (e) {
    console.error(`[connector] used-token files could not be read: ${(e as Error).message}`);
  }
  if (bad) console.error(`[connector] skipped ${bad} unreadable line(s) about used refresh tokens`);
}

/** The file for used tokens that expire at `exp`: one for each day (UTC). */
const usedFile = (exp: number) => `${new Date(exp).toISOString().slice(0, 10)}.jsonl`;

/**
 * Write these grants to the used-token files, and take them out of the state file
 * with its next write. If that fails they stay in (or go back to) the state file,
 * so a full disk loses nothing. A crash between the two writes leaves a token in
 * both places, which is fine: see loadUsedGrants. Each line starts with the line
 * break, so one that a crash cut short does not spoil the next.
 */
function keepAsUsed(list: [string, Readonly<RefreshGrant>][]): void {
  if (!stateDir || !list.length) return;
  const files = new Map<string, [string, Readonly<RefreshGrant>][]>();
  for (const entry of list) {
    const name = usedFile(entry[1].exp);
    const same = files.get(name);
    if (same) same.push(entry); else files.set(name, [entry]);
  }
  const folder = path.join(stateDir, USED_DIR);
  for (const [name, entries] of files) {
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      fs.appendFileSync(path.join(folder, name), entries.map((e) => "\n" + JSON.stringify(e)).join(""), { mode: 0o600 });
      for (const [hash, g] of entries) { usedGrants.set(hash, g); grants.delete(hash); }
    } catch (e) {
      console.error(`[connector] used-token file not written, ${entries.length} token(s) stay in the state file: ${(e as Error).message}`);
      for (const [hash, g] of entries) setGrant(hash, g);
    }
  }
}

/** Nothing about this grant changes any more, unless its whole login is revoked, and it holds no secret. */
const isSettled = (g: Readonly<RefreshGrant>) => g.rotatedTo != null && !g.successorToken && !g.fbRefreshToken;

/** Delete the used-token files whose day is over: every token in them has expired. */
function dropOldUsedFiles(now: number): void {
  if (!stateDir) return;
  const folder = path.join(stateDir, USED_DIR);
  try {
    if (!fs.existsSync(folder)) return;
    for (const name of fs.readdirSync(folder)) {
      if (/^\d{4}-\d\d-\d\d\.jsonl$/.test(name) && name < usedFile(now)) fs.rmSync(path.join(folder, name));
    }
  } catch (e) {
    console.error(`[connector] old used-token file not deleted: ${(e as Error).message}`);
  }
}

/** Every grant, used ones included. */
function* allGrants(): Iterable<Readonly<RefreshGrant>> {
  yield* grants.values();
  yield* usedGrants.values();
}

function ensureLoaded(): void {
  if (!loaded) initOAuthState();
}

/** Keep a grant, or put a changed copy in its place. Frozen: an edit in place would never reach the file. */
function setGrant(hash: string, grant: RefreshGrant): void {
  usedGrants.delete(hash);
  grants.set(hash, Object.freeze({ ...grant }));
}

/** A grant as the state file holds it. Made once for each grant: see grantText. */
function savedGrant(g: Readonly<RefreshGrant>): string {
  let text = grantText.get(g);
  if (text === undefined) {
    const { fbRefreshToken, successorToken, ...rest } = g;
    const enc: Record<string, string> = {};
    if (fbRefreshToken && stateKey) enc.fbRefreshTokenEnc = encryptSecret(fbRefreshToken, stateKey);
    if (successorToken && stateKey) enc.successorTokenEnc = encryptSecret(successorToken, stateKey);
    text = JSON.stringify({ ...rest, ...enc });
    grantText.set(g, text);
  }
  return text;
}

// Set while saveOnce runs: how deep, and whether something it changed has to be written.
let holding = 0;
let unsaved = false;

/**
 * Make several changes and write the state file once, after the last one. The
 * file is written before this returns, so a token is on disk before anyone is
 * given it. Also written when `change` throws: what it changed until then counts.
 *
 * `change` has to be synchronous. With an async one the write happens at its first
 * await, and each change after that is written by itself: slower, nothing lost.
 */
export function saveOnce<T>(change: () => T): T {
  holding++;
  try {
    return change();
  } finally {
    holding--;
    if (holding === 0 && unsaved) persistNow();
  }
}

/**
 * Atomic write of the whole state file; never throws. It holds up every request
 * while it runs: changes that belong together go through saveOnce, and used tokens
 * are kept elsewhere (keepAsUsed).
 */
function persistNow(): void {
  if (!stateDir) return;
  if (holding > 0) { unsaved = true; return; }
  unsaved = false;
  try {
    const grantsText = [...grants].map(([hash, g]) => `${JSON.stringify(hash)}:${savedGrant(g)}`).join(",");
    const others = {
      brainChoices: Object.fromEntries(brainChoices),
      brainSwitches: Object.fromEntries(brainSwitches),
      sessions: Object.fromEntries(
        [...sessions].map(([hash, a]) => {
          const { idToken, ...rest } = a;
          return [hash, idToken && stateKey ? { ...rest, idTokenEnc: encryptSecret(idToken, stateKey) } : rest];
        }),
      ),
      pendingLogins: Object.fromEntries(
        [...pendingLogins].filter(([, l]) => l.exp > Date.now()).map(([id, l]) => {
          const { carry, ...rest } = l;
          // What a redirect-style provider keeps server-side is a secret: without
          // a key it is left out, and that sign-in does not survive the restart.
          if (carry && !stateKey) return [id, null];
          return [id, carry && stateKey ? { ...rest, carryEnc: encryptSecret(JSON.stringify(carry), stateKey) } : rest];
        }).filter(([, l]) => l !== null),
      ),
    };
    const file = path.join(stateDir, STATE_FILE);
    const tmp = `${file}.tmp`;
    const text = `{"version":1,"clients":${JSON.stringify(Object.fromEntries(clients))},"grants":{${grantsText}},${JSON.stringify(others).slice(1)}`;
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    console.error(`[connector] failed to persist OAuth state: ${(e as Error).message}`);
  }
}

/** Write the state as it is now. For shutdown: what changed without a write of its own (sign-ins in progress) is kept. */
export function saveOAuthState(): void {
  ensureLoaded();
  persistNow();
}

// ---- sign-ins in progress -----------------------------------------------------

/** Keep a sign-in whose page was just served (or put one back for another try). No write: see the top of the file. */
export function putPendingLogin(id: string, login: PendingLogin): void {
  ensureLoaded();
  pendingLogins.set(id, login);
}

/** Take a sign-in out by the id its page sent. Single-use: it is gone afterwards. */
export function takePendingLogin(id: unknown): PendingLogin | undefined {
  ensureLoaded();
  if (typeof id !== "string") return undefined;
  const login = pendingLogins.get(id);
  pendingLogins.delete(id);
  return login;
}

/** Drop the sign-ins whose page has expired. */
export function sweepPendingLogins(now = Date.now()): void {
  for (const [id, l] of pendingLogins) if (l.exp < now) pendingLogins.delete(id);
}

// ---- client registry ---------------------------------------------------------

export function getClient(clientId: string): RegisteredClient | undefined {
  ensureLoaded();
  return clients.get(clientId);
}

export function putClient(clientId: string, client: RegisteredClient): void {
  ensureLoaded();
  clients.set(clientId, client);
  persistNow();
}

/**
 * Make room in a full registry: remove the longest-registered client that
 * nothing refers to (no refresh grant, access token or open sign-in page, nor
 * any id in `alsoInUse`). Returns its id, or undefined when every client is in
 * use. Not written here: the registration that follows writes the state.
 */
export function removeUnusedClient(alsoInUse: Iterable<string> = []): string | undefined {
  ensureLoaded();
  const inUse = new Set<string>(alsoInUse);
  for (const g of allGrants()) inUse.add(g.clientId);
  for (const s of sessions.values()) if (s.clientId) inUse.add(s.clientId);
  for (const l of pendingLogins.values()) inUse.add(l.clientId);
  for (const id of clients.keys()) {
    if (inUse.has(id)) continue;
    clients.delete(id);
    return id;
  }
  return undefined;
}

export function clientCount(): number {
  ensureLoaded();
  return clients.size;
}

// ---- brain choice ----------------------------------------------------------------

/** The brain this user chose to serve, or undefined for the account's oldest. */
export function getBrainChoice(userId: string): string | undefined {
  ensureLoaded();
  return brainChoices.get(userId);
}

/** Remember the user's choice; `undefined` goes back to the oldest brain. */
export function setBrainChoice(userId: string, brainId: string | undefined): void {
  ensureLoaded();
  if (brainId) brainChoices.set(userId, brainId);
  else brainChoices.delete(userId);
  persistNow();
}

/** One sign-in, across its token renewals. A token from no sign-in (dev, tests) stands for itself. */
function loginKey(session: AccessSession): string | undefined {
  if (session.familyId) return session.familyId;
  for (const [hash, s] of sessions) if (s === session) return `at:${hash}`;
  return undefined;
}

/**
 * The user switched brains from `session`: remember the choice, and that every
 * other live sign-in of this user has yet to be told. `fromId`/`fromName` are
 * the brain in use until now. A sign-in that was still to be told about an
 * earlier switch keeps the brain it last used; if this switch goes back to that
 * brain, it has nothing to be told.
 */
export function recordBrainSwitch(session: AccessSession, sw: Omit<BrainSwitch, "fromName"> & { fromId?: string; fromName?: string }): void {
  ensureLoaded();
  const me = loginKey(session);
  const now = Date.now();
  const logins = new Set<string>();
  for (const g of allGrants()) {
    if (g.userId === session.userId && !g.revoked && g.exp > now) logins.add(g.familyId);
  }
  for (const [hash, s] of sessions) {
    if (s.userId === session.userId && !s.revoked && s.exp > now) logins.add(s.familyId ?? `at:${hash}`);
  }
  if (me) logins.delete(me);
  const earlier = brainSwitches.get(session.userId)?.pending ?? {};
  const pending: Record<string, KnownBrain> = {};
  for (const login of logins) {
    const known: KnownBrain = earlier[login] ?? {
      ...(sw.fromId ? { id: sw.fromId } : {}),
      ...(sw.fromName ? { name: sw.fromName } : {}),
    };
    if (known.id && known.id === sw.brainId) continue; // back on the brain it last used
    pending[login] = known;
  }
  brainChoices.set(session.userId, sw.brainId);
  brainSwitches.set(session.userId, { brainId: sw.brainId, name: sw.name, app: sw.app, at: sw.at, pending });
  persistNow();
}

/** The switch this sign-in has not been told about, if there is one; `fromName` is the brain it last used. */
export function untoldBrainSwitch(session: AccessSession): BrainSwitch | undefined {
  ensureLoaded();
  const sw = brainSwitches.get(session.userId);
  if (!sw) return undefined;
  const key = loginKey(session);
  const known = key ? sw.pending[key] : undefined;
  if (!known) return undefined;
  return { brainId: sw.brainId, name: sw.name, app: sw.app, at: sw.at, ...(known.name ? { fromName: known.name } : {}) };
}

/** This sign-in has now been told. */
export function toldBrainSwitch(session: AccessSession): void {
  ensureLoaded();
  const sw = brainSwitches.get(session.userId);
  const key = loginKey(session);
  if (!sw || !key || !(key in sw.pending)) return;
  delete sw.pending[key];
  persistNow();
}

// ---- access tokens ---------------------------------------------------------------

/** Keep an access token's session. Only the token's hash is stored. */
export function putSession(token: string, session: AccessSession): void {
  ensureLoaded();
  sessions.set(hashToken(token), session);
  persistNow();
}

export function getSession(token: string): AccessSession | undefined {
  ensureLoaded();
  return sessions.get(hashToken(token));
}

// Why recently swept tokens ended, so a refused request can be explained in the log.
// Memory only, the oldest dropped first; after a restart such a token reads as unknown.
const ENDED_MAX = 5000;
type EndedSession = { userId: string; reason: "expired" | "revoked"; familyId?: string };
const ended = new Map<string, EndedSession>(); // key: hashToken

/** How a token that no longer works ended, or undefined if it is not one of ours (or too old to tell). */
export function endedSession(token: string, now = Date.now()): EndedSession | undefined {
  const s = getSession(token);
  if (s?.revoked) return { userId: s.userId, reason: "revoked", familyId: s.familyId };
  if (s && s.exp < now) return { userId: s.userId, reason: "expired", familyId: s.familyId };
  return s ? undefined : ended.get(hashToken(token));
}

/** Remove expired sessions and return them (auth.ts decides what to purge). */
export function takeExpiredSessions(now = Date.now()): AccessSession[] {
  ensureLoaded();
  const expired: AccessSession[] = [];
  for (const [hash, a] of sessions) {
    if (a.exp < now) {
      expired.push(a);
      sessions.delete(hash);
      ended.set(hash, { userId: a.userId, reason: a.revoked ? "revoked" : "expired", familyId: a.familyId });
      if (ended.size > ENDED_MAX) ended.delete(ended.keys().next().value!);
    }
  }
  if (expired.length) persistNow();
  return expired;
}

// A revoked session is kept this long before the session-end sweep takes it, so a
// write whose upload is paced (12s by default) reaches the store before the
// sweep purges the working copy.
const REVOKED_LINGER_MS = 60_000;

function revokeSessions(match: (hash: string, s: AccessSession) => boolean, now = Date.now()): number {
  ensureLoaded();
  let n = 0;
  for (const [hash, s] of sessions) {
    if (s.revoked || !match(hash, s)) continue;
    sessions.set(hash, { ...s, revoked: true, idToken: undefined, exp: Math.min(s.exp, now + REVOKED_LINGER_MS) });
    n++;
  }
  if (n) persistNow();
  return n;
}

/** Refuse one access token from now on. */
export function revokeSession(token: string): number {
  const target = hashToken(token);
  return revokeSessions((hash) => hash === target);
}

/** Refuse every access token that came from one login. */
export function revokeFamilySessions(familyId: string): number {
  return revokeSessions((_hash, s) => s.familyId === familyId);
}

/** Every session still held, live or not yet swept. */
export function liveSessions(): Iterable<AccessSession> {
  ensureLoaded();
  return sessions.values();
}

// ---- refresh grants ------------------------------------------------------------

/** Mint a refresh token for a grant. Only the hash is kept. */
export function createRefreshGrant(grant: RefreshGrant): string {
  ensureLoaded();
  const token = "rt_" + crypto.randomBytes(32).toString("base64url");
  setGrant(hashToken(token), grant);
  persistNow();
  return token;
}

export function lookupGrant(token: string): { hash: string; grant: Readonly<RefreshGrant> } | null {
  ensureLoaded();
  const hash = hashToken(token);
  const grant = grants.get(hash) ?? usedGrants.get(hash);
  return grant ? { hash, grant } : null;
}

/**
 * Rotate: mint the successor token and mark the old grant as used (rotatedTo).
 * The used grant is kept until it expires — presenting it again inside the grace
 * window replays the same successor (burst race); after it, it's the OAuth 2.1
 * reuse signal that revokes the whole family. The successor's plaintext is held
 * on the old grant (encrypted at rest) only until the grace window closes.
 */
export function rotateGrant(oldHash: string, next: RefreshGrant): string {
  ensureLoaded();
  const token = "rt_" + crypto.randomBytes(32).toString("base64url");
  const newHash = hashToken(token);
  setGrant(newHash, next);
  const old = grants.get(oldHash) ?? usedGrants.get(oldHash);
  if (old) {
    setGrant(oldHash, {
      ...old,
      rotatedTo: newHash,
      rotatedAt: Date.now(),
      successorToken: token,
      fbRefreshToken: undefined,
    });
  }
  persistNow();
  return token;
}

/** Patch a grant in place (e.g. Google rotated the Firebase refresh token). */
export function updateGrant(hash: string, patch: Partial<RefreshGrant>): void {
  ensureLoaded();
  const g = grants.get(hash) ?? usedGrants.get(hash);
  if (!g) return;
  setGrant(hash, { ...g, ...patch });
  persistNow();
}

/**
 * Whether a login can still renew. "live": yes, so an access token of it that ran
 * out is only the hourly renewal. "ended": it cannot, the person has to sign in
 * again. "unknown": it cannot, and the account may be gone or the login forgotten.
 */
export function loginState(familyId: string, now = Date.now()): "live" | "ended" | "unknown" {
  ensureLoaded();
  let known = false;
  let gone = false;
  for (const g of allGrants()) {
    if (g.familyId !== familyId) continue;
    if (!g.revoked && !g.rotatedTo && g.exp > now) return "live";
    known = true;
    gone ||= g.accountGone === true;
  }
  return known && !gone ? "ended" : "unknown";
}

/** Revoke every grant in a family (token reuse, or identity-provider refusal). */
export function revokeFamily(familyId: string, opts: { accountGone?: boolean } = {}): number {
  ensureLoaded();
  let n = 0;
  for (const [hash, g] of grants) {
    if (g.familyId === familyId && !g.revoked) {
      setGrant(hash, { ...g, revoked: true, fbRefreshToken: undefined, successorToken: undefined, ...(opts.accountGone ? { accountGone: true } : {}) });
      n++;
    }
  }
  const used: [string, Readonly<RefreshGrant>][] = [];
  for (const [hash, g] of usedGrants) {
    if (g.familyId === familyId && !g.revoked) {
      used.push([hash, Object.freeze({ ...g, revoked: true, ...(opts.accountGone ? { accountGone: true } : {}) })]);
    }
  }
  keepAsUsed(used); // one more line about each: the last one counts
  n += used.length;
  if (n) persistNow();
  return n;
}

/**
 * Drop expired grants (revoked ones go when they expire too) and scrub successor
 * plaintext from rotated grants whose grace window has closed — past that point
 * the only legitimate holder of the successor is the client itself, and the grant
 * leaves the state file (see keepAsUsed).
 */
export function sweepGrants(now = Date.now()): void {
  ensureLoaded();
  let n = 0;
  const settled: [string, Readonly<RefreshGrant>][] = [];
  for (const [hash, g] of grants) {
    if (g.exp < now) {
      grants.delete(hash);
      n++;
    } else if (g.successorToken && g.rotatedAt != null && now - g.rotatedAt > refreshGraceMs()) {
      setGrant(hash, { ...g, successorToken: undefined });
      n++;
    }
  }
  if (stateDir) for (const entry of grants) if (isSettled(entry[1])) settled.push(entry);
  if (settled.length) { keepAsUsed(settled); n++; }
  for (const [hash, g] of usedGrants) if (g.exp < now) usedGrants.delete(hash);
  dropOldUsedFiles(now);
  if (n) persistNow();
}
