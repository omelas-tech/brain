# brain-connector

The **Brain Memory Claude connector** — a remote MCP server that exposes the brain's
scored recall to Claude (web / desktop / **iOS** / Cowork). Built with the official MCP TypeScript SDK v2
([`@modelcontextprotocol/server`](https://github.com/modelcontextprotocol) and `/node`) per
Anthropic's `build-mcp-server` guidance. It serves MCP 2026-07-28 through `server/discover`
and the 2025 revisions through `initialize`; see `docs/mcp-2026-07-28-conformance.md`. Design rationale lives in
`brain-cloud/docs/connector-architecture.md`.

It lives in this repo (not the npm package — excluded from `package.json` `files`, like
`website/`) so it reuses the **real** recall engine in `../src` directly. One brain, one
engine, two faces.

## Status: 🟢 LIVE IN PRODUCTION — Phase 1 + 2 (read + write)

Deployed at **`https://mcp.brainmemory.ai/mcp`** (Node service on the VPS beside brain-cloud;
systemd + nginx + certbot, behind a Cloudflare Worker — see `deploy/README.md`). Added at claude.ai and verified on **Claude web +
iPhone**. Tools: `brain_recall`, `brain_review`, `brain_status`, `brain_pending` (read) + `brain_memorize`,
`brain_pin`, `brain_unpin`, `brain_forget`, `brain_remind`, `brain_verify` (write — writes sync back to brain-cloud;
hosts gate them behind confirmation) + `brain_use` (switch between the account's brains).

Two things to know in production:
- **One brain ↔ one account** — the connector serves the brain of whatever **Firebase** identity
  signs in (Google, or email and password with a confirmed address), so the brain must be synced
  to *that* brain-cloud account. A first sign-in creates a free account with an empty brain. See
  [Identity & accounts](#identity--accounts) below for how the connector now surfaces a wrong /
  empty / multi-brain account instead of silently serving a phantom brain.
- **Sessions renew silently for ~a month** — access tokens live 1 h, but the token endpoint issues
  **rotating refresh tokens** (OAuth 2.1: single-use, family-revoked on reuse) with a **sliding
  30-day window** (`CONNECTOR_REFRESH_TTL_MS`), so an active user never sees the login page. Each
  refresh also renews the **Firebase credential server-side** (securetoken API, from the refresh
  token captured at login) — so sync-back and TTL re-pulls keep working far past the old ~1 h
  Firebase ID-token window. Grants + the DCR client registry persist under `CONNECTOR_STATE_DIR`
  (systemd `StateDirectory`; Firebase refresh tokens encrypted at rest via `CONNECTOR_STATE_KEY`,
  our tokens stored hashed), so **deploys/restarts no longer log users out**. Local CLI memories
  (`brain cloud sync` or `push`) reach an active session automatically via a **TTL re-pull**
  (`CONNECTOR_REPULL_TTL_MS`, default 120s) — it re-pulls only when the cloud checksum changed and
  never over an unsynced local write.
  If the connector detects refresh-token reuse after the grace window, it revokes every refresh
  token for that login. Previously issued access tokens can still access the connector until
  their individual expiration, up to one hour after issuance. Account for that window when
  investigating a reuse alert.
- **Clients can end a login** — `POST /revoke` (RFC 7009), with the same client authentication as
  `/token`. Revoking a refresh token ends the whole login at once, its access tokens included;
  revoking an access token ends only that token. The working copy is purged about a minute later,
  so a write still waiting for its upload gets to the store first.
- **Unknown websites are refused** — a browser request to `/mcp` from an origin that is not on the
  list in `src/http-guard.ts` gets `403`, and the origin is logged. Add origins with
  `CONNECTOR_ALLOWED_ORIGINS`. Clients that send no `Origin` are not affected.

`npm test` typechecks and proves the whole path end-to-end **in one server** — the
complete OAuth 2.1 handshake through to real scored recall (token request is **form-urlencoded**,
matching real clients):

```
① unauthenticated MCP call → 401 + WWW-Authenticate (RFC 9728)
② discovery → AS metadata (RFC 8414), PKCE S256
③ Dynamic Client Registration (RFC 7591)
④ authorize → code (iss + state validated, RFC 9207)
⑤ token → audience-bound Bearer (PKCE verified, RFC 8707)
⑥ MCP initialize + tools/list → [brain_recall, brain_review, brain_status, brain_use, brain_memorize, brain_pin, brain_unpin, brain_forget, brain_remind, brain_pending, brain_verify]  (official SDK)
⑦ brain_recall(query) → the brain's REAL scored results (relevance + decayed
   strength + spreading activation), identical to the CLI
```

## How recall stays identical to the CLI

The engine bridge (`src/engine.ts`) runs the repo's `bin/recall.js` with `BRAIN_DIR`
pointed at the authenticated user's brain working copy — so the connector's scoring is
byte-for-byte the CLI's, with zero reimplementation. (`BRAIN_DIR` is the same override
the CLI ships.)

## Run / test

```bash
npm install
npm test          # end-to-end Phase 1 proof
npm start         # serve MCP on http://localhost:8788
```

## Tools

| Tool | Kind | Description |
|------|------|-------------|
| `brain_recall` | read (`readOnlyHint`) | Ranked recall for a query, scored by the brain engine. Each result carries the memory's stored text in `content` (up to 1,600 characters per memory and 12,000 per reply, marked `content_truncated` when shortened). Takes `as_of` / `as_known_of` for dated questions, `also` (up to 8 other phrasings, merged by best score) for broad ones, and `all` (every match above the relevance floor, up to 50) for questions about a whole set. `order` (`newest` / `oldest`), `from` and `to` list by save date instead, for a `project`, a query or the whole brain: "what did I last do on X", "what changed on 2 December". Without them the ranking is the engine's own. |
| `brain_review` | read (`readOnlyHint`) | Maintenance proposals: duplicates, likely supersessions, faded memories and signature problems. Changes nothing. |
| `brain_status` | read (`readOnlyHint`) | Memory count + last-updated for the user's brain, and the account's brains with the one in use marked `active`. When the brain has open reminders, also those: up to 5 that are due now, then the next 5 upcoming, each with its id, and counts of the rest. A brain without open reminders gets the reply it always got. |
| `brain_use` | write (`idempotentHint`) | Switch which of the account's brains the connector serves, by name or id. Remembered across sessions; copies nothing between brains. |
| `brain_memorize` | write (`destructiveHint`) | Store the **explicit content** provided (never the conversation); immediately recallable. |
| `brain_pin` / `brain_unpin` | write (`destructiveHint`, `idempotentHint`) | Move a memory into or out of the always-present tier. |
| `brain_forget` | write (`destructiveHint`) | Archive a memory (recoverable — moved to `_archived/`, not hard-deleted). |
| `brain_remind` | write | One tool for every change to a reminder, by `action`: `set` (`title`, optional `note`, `due`, `project`), `done`, `snooze` (`id` + `due`), `cancel`, `reopen` (`id`). It runs `brain remind` itself, so the checks are the terminal's: one line of 160 characters, a note of 4,000, 200 open reminders, ten years ahead, and text that reads as an instruction or a permission is refused. `due` is an ISO date, read as the start of that day in UTC wherever the connector runs, or an ISO date-time with a zone offset; a time without an offset is refused. No action removes anything (`destructiveHint: false`): `reopen` brings a finished or cancelled reminder back. It does not list reminders: that is a read, and lives in `brain_status`. At most 50 new reminders a day per account (`CONNECTOR_DAILY_REMINDER_CAP`); `set`, `snooze` and `reopen` count as writes, `done` and `cancel` as clean-ups. |
| `brain_pending` | read (`readOnlyHint`) | List memories pending verification, with origin and the reason each was held. |
| `brain_verify` | write (`destructiveHint`) | Approve pending memories by id, or reject them into the archive. Listing is `brain_pending`: a tool that both reads and writes cannot carry one honest hint. |

Writes reuse the deterministic CLIs (`memorize.js` / `pin.js` / `unpin.js` / `forget.js` / `remind.js`) and then
`syncBack()` to brain-cloud.

With `CONNECTOR_ENABLE_SKILLS=1` the connector also serves the brain's verified skills over the MCP
skills extension (`src/skills.ts`). It is off by default.

### Shared brains (off by default)

With `CONNECTOR_TEAM_TOOLS=1`, accounts that use team memory in Brain Cloud get three more tools
(`src/team.ts`). Every other account keeps exactly the tools above.

| Tool | Kind | Description |
|------|------|-------------|
| `team_recall` | read | Search one shared brain. Returns the entries as quoted text with author and date; entries that disagree come together. |
| `team_suggest` | write | Put a suggestion in the caller's own inbox. A person shares it, in the dashboard. |
| `team_status` | read | The caller's shared brains, their role, and how many suggestions wait for them. |

In a coding agent with the local plugin, `/brain:team` uses these tools and explains the setup when they are missing.

Shared entries are kept in memory only, for 15 idle minutes at most, and never enter the personal brain.
A connection that sends the header `X-Brain-Tools: team` gets only these three tools: for people whose
personal memory is the local plugin.

Someone who switched shared brains on but is in none yet sees the three tools too, so an app need not
reconnect later. The model is then told to use them only when the person asks, whatever they chose for
suggestions. That choice counts from the first time the app loads its tools after they have one.

**Sharing without review.** Where the owner of a shared brain allowed it and the user switched it on for
themselves, both in the dashboard, `team_suggest` gains two parameters and can share at once. It does so
only when the model passes `needs_review: false`. If up to five entries look related (a quarter of the
words in common), the model gets them to read first and must name them in `compared_with`. At half the
words in common, or when the text reads like instructions or a permission, the suggestion waits for the
user whatever the model says. It also waits when the model does not recommend sharing it. Nobody else's tool list changes. `team_recall` marks entries that no person
read.

**Advice.** `team_suggest` takes `recommend` (`share`, `dont_share` or `unsure`) and `why`, one line. The
person sees both next to the suggestion and decides.

**Trusted sources.** An entry can come from a program the owner of the shared brain set up. `team_recall`
names that source, and tells the model that outsiders may have written parts of the text. No tool can create a
source or start one.

## Identity & accounts

**One brain ↔ one account.** The connector has no idea which laptop you're on — it serves the
brain belonging to whatever Firebase identity completes the sign-in (Google, or email and password). The verified `uid` maps
deterministically to a brain user (`resolveBrainUserId`), and that user's canonical brain is pulled
from brain-cloud: the brain the user chose with `brain_use`, or else the account's oldest. So the
rule is simple: **connect with the same account your CLI's `brain cloud` syncs to, and use
the same brain** (`brain cloud brains` shows which one the CLI is linked to).

To keep that rule from failing silently, `ensureUserBrain` returns an `identity` signal that the
tools surface to you:

| Situation | `identity.status` | What you see |
|-----------|-------------------|--------------|
| Account has **no** brain in Brain Cloud | `no-cloud-brain` | A note (in `brain_status`, and in `brain_recall` when it finds nothing) telling you this account is empty — most likely you signed in with the wrong account, or you're brand new. |
| Account has exactly **one** brain | `ok` | Nothing — the common, unambiguous case. |
| Account has **several** brains | `multiple-brains` | A note naming the brain in use. `brain_status` lists them all; `brain_use` switches, and the choice (kept with the OAuth state, per user) holds for later sessions. A chosen brain that is later deleted falls back to the oldest. |

This is *guidance, not enforcement* — a genuinely new user with no brain yet still gets a usable
empty brain. **Account-linking** (letting one identity span several brains at once) is
deliberately deferred; choosing one brain at a time is `brain_use`.

## Auth

Two layers — both real now:

1. **OAuth 2.1 between Claude and the connector** (`src/oauth.ts`): authorize / token / register
   / metadata, PKCE S256, RFC 8707 audience binding, RFC 9207 `iss`. Tokens mint into
   `src/auth.ts`'s store; the `/mcp` guard validates them (incl. audience).
2. **Who is the human** (`src/firebase.ts`): `/authorize` bounces the user through **Firebase
   login** (the same project brain-cloud uses). The connector verifies the ID token
   **server-side and secret-free** — RS256 against Google's public certs, checking `aud`/`iss`/
   `exp` — so it needs only the public project config, no service-account key. The verified
   `uid` maps to the brain user, then the OAuth code is minted.

If `FIREBASE_*` env is **not** set, `/authorize` falls back to a fixed dev user
(`STUB:FIREBASE`) so the headless test runs without a browser.

### See the Firebase login work (demo)

```bash
cp .env.example .env      # fill in FIREBASE_API_KEY / AUTH_DOMAIN / PROJECT_ID
npm start                 # http://localhost:8788
# then connect an MCP client (e.g. Claude) to http://localhost:8788/mcp —
# the OAuth flow opens the branded sign-in page (Google, or email and password) from /authorize
```

Signing in through `/authorize` shows the branded consent/login page and, on success, resolves
your verified `firebase_uid` → `brain_user_id` → `brain_dir` — which is how the connector picks
whose brain to serve. (`localhost` is an authorized Firebase domain by default, so popup sign-in
works locally.)

An account that has an authenticator app as a second sign-in step is asked for its six-digit code
on the same page, after the password or Google, before it connects. Set `TWO_FACTOR_RECOVERY_URL`
to show a link for a person who cannot give a code (see `.env.example`).

## Per-user store (`src/store.ts`)

`ensureUserBrain({ userId, brainDir, idToken })` populates the user's brain working copy from a
pluggable provider, then the engine recalls over it. Providers (via `CONNECTOR_STORE`, else
inferred):

- **`brain-cloud`** (production) — pulls the user's `{brainID}.tar.gz` from
  `BRAIN_CLOUD_API_URL` (default `https://api.brainmemory.ai`) using their **Firebase ID token**
  (brain-cloud's middleware accepts it directly), then `tar xzf` into `brainDir`. Refreshed at
  each login.
- **`local`** (dev) — symlinks `brainDir` → `$DEV_LOCAL_BRAIN` (your live `~/.brain`), so your
  machine serves your real brain through the connector.
- **`none`** — assume pre-provisioned (tests).

Always graceful: if the brain is still missing, it empty-inits a valid (recall-safe) brain.

The `brain-cloud` provider speaks the [store contract](../store/CONTRACT.md), so it works
against any store that implements it, including a self-hosted
[`brain-store`](../store/SELF-HOSTING.md). Sync-back is conditional (`If-Match`): if another
device pushed first, the connector discards its working copy, starts again from the store's
brain, re-applies the write and pushes again, so nobody's memories are overwritten.

A memory the store will not take must never be called saved. When the store names a size
limit (`X-Brain-Size-Limit`, see the contract), or has refused an upload for its size, a new
memory or reminder is turned down before anything is written (`src/brain-size.ts`);
everything else keeps working, and forgetting makes room.

## Identity providers (`src/identity.ts`)

Who is logging in, and what the connector presents to the store for them, sits behind one
interface. Select with `CONNECTOR_IDP`:

- **`firebase`** (the default when `FIREBASE_*` is set) — Google sign-in, or email and password
  (the address must be confirmed first). The store credential
  is the Firebase ID token, renewed from the Firebase refresh token.
- **`static`** — for a self-hosted store. The sign-in page takes the token the store's operator
  issued (`brain-store user add`); the store decides who the user is. Requires
  `BRAIN_CLOUD_API_URL` to be set explicitly, so a token can never be sent to the hosted
  default by accident. Rotating or removing the user at the store ends their sessions at the
  next silent renewal.

- **`oidc`** — for a self-hosted store that accepts your organisation's OpenID Connect issuer
  (Entra, Google Workspace, Keycloak, Okta). `/authorize` sends the browser to the issuer
  (authorization code + PKCE + nonce) and the issuer returns it to `/oidc/callback`. The ID
  token is the store credential, renewed from the issuer's refresh token. Needs `OIDC_ISSUER`,
  `OIDC_CLIENT_ID` and an explicit `BRAIN_CLOUD_API_URL`. Token verification is the store's own
  (`store/lib/oidc.js`), so the two can never disagree about what a valid token is. An issuer
  outage answers `503` and keeps the login; a revocation ends it.

With no provider configured the connector refuses to start in production. When the reverse
proxy is not on loopback (another container, say), name it with `CONNECTOR_TRUST_PROXY`, for
example `uniquelocal`; `true` is refused.

## Next

- **Account-linking** — let one user span several brains at once (recall across them), rather than
  serving one chosen brain at a time. See [Identity & accounts](#identity--accounts).
- **Directory submission** — remaining manual steps (test account, MCPB packaging, launch post); see
  the submission checklist in `brain-cloud/docs/connector-architecture.md` §7.
