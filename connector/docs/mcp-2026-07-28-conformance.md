# MCP 2026-07-28 conformance — verified status

**Updated 2026-12-06: supported.** The connector runs on the v2 TypeScript SDK
(`@modelcontextprotocol/server` 2.4, `@modelcontextprotocol/node`) and serves
2026-07-28 next to the 2025 revisions. The August assessment below is kept for the
record; the table and checklist now show the current status.

The 2026-07-28 specification is **final** (published Jul 28, 2026; RC locked May 21).
Being conformant is the prerequisite for the Google *Gemini Enterprise Agent
Platform* managed-MCP catalog and for passing enterprise MCP discovery/registry
scanners — the third distribution rail alongside the Anthropic surface and the
`SKILL.md` route.

## How it is served

- `createMcpHandler` (src/server.ts) builds a fresh server per request from one factory.
  A 2026-07-28 request is served on the modern path (per-request `_meta` envelope,
  `server/discover`); anything else goes to the SDK's stateless legacy fallback, which
  answers `initialize` exactly as before.
- **The directory clients are unaffected.** Claude and ChatGPT speak the 2025 protocols.
  On those requests the tool list is byte-identical to what the v1 SDK served (draft-07
  schemas, `additionalProperties: false`, `execution.taskSupport: "forbidden"`), so the
  reviewed listings need no new review. `src/tool-schema.ts` does this, and
  `test/surface-snapshot.test.ts` fails if the reviewed surface drifts.
- `tools/list`, `resources/list` and `resources/templates/list` are `cacheScope: "public"`
  with a 10-minute `ttlMs`: identical for every user, no user data. `server/discover`
  stays `private` because its instructions vary per user (empty-brain guidance), and
  skills stay `private` because they are per-user.
- `test/protocol-2026.test.ts` drives a real 2026-07-28 client through discovery, the tool
  list, recall, a write, the write-scope refusal and skills.

## August 2026 assessment (historical)

```
@modelcontextprotocol/sdk@1.29.0 (installed)  LATEST_PROTOCOL_VERSION = 2025-11-25
@modelcontextprotocol/sdk@1.30.0 (latest)     LATEST_PROTOCOL_VERSION = 2025-11-25
```

At the time neither v1 release supported the revision, and hand-rolling the wire format
around the SDK was rejected: a subtly wrong stateless core in an OAuth resource server
is worse than being one spec behind. v2 later shipped it as separate packages.

## What the spec actually requires, item by item

| Requirement | Status | Note |
|---|---|---|
| Stateless core — no `Mcp-Session-Id` | ✅ **met** | `StreamableHTTPServerTransport({ sessionIdGenerator: undefined })`; non-POST `/mcp` answered `405 + Allow: POST` |
| Runs behind a round-robin LB, no sticky sessions | ✅ **met** | No session store; every request re-authenticates from its Bearer token |
| `initialize`/`initialized` retired → `server/discover` | ✅ **met** | Served by the SDK; `initialize` kept for 2025 clients |
| Per-request `_meta` carries protocol version, client identity, capabilities | ✅ **met** | Read by the SDK on the modern path |
| `MCP-Protocol-Version: 2026-07-28` request header | ✅ **met** | `supportedProtocolVersions` lists 2026-07-28 first |
| `ttlMs` + `cacheScope` on `tools/list` (SEP-2549) | ✅ **met** | `cacheHints`: public, 10 minutes |
| `cacheScope` on `tools/call` memory results | ⚠️ **n/a by spec** | See below |

### The `cacheScope` correction

An earlier note in `src/result.ts` claimed the `_meta` cache marker was
"forward-compatible with the final spec". Checked against SEP-2549, that is not
right, in two ways:

1. **Placement** — `cacheScope`/`ttlMs` are *top-level fields* on
   `CacheableResult`, not `_meta` entries.
2. **Message type** — they apply to `tools/list`, `prompts/list`,
   `resources/list`, `resources/read`, and `resources/templates/list`.
   **`tools/call` is not a cacheable result**, so a memory response has no spec
   `cacheScope` to set.

The `_meta` marker in `memoryResult()` **stays** — it is real defense-in-depth
against an intermediary that caches tool output heuristically, and memory
content must never be shared across users. It is just not a conformance claim.

The genuine obligation we are missing is on `tools/list`. Our tool list is
identical for every user and contains no user data, so once the SDK supports it
the correct values are `cacheScope: "public"` with a modest `ttlMs` — which is
also the thing that lets clients stop re-listing tools on every call.

## Migration checklist (done 2026-12-06)

1. ✅ Moved to `@modelcontextprotocol/server` 2.4 and `@modelcontextprotocol/node`; zod 3 → 4.
2. ✅ `ttlMs` + `cacheScope: "public"` on the list results.
3. ✅ `server/discover` served by the SDK; `initialize` kept for 2025 clients.
4. ✅ `MCP-Protocol-Version` accepted; older versions still negotiated.
5. ✅ Per-request `_meta` handled by the SDK.
6. ✅ `test/protocol-2026.test.ts` runs a 2026-07-28 client; `test/surface-snapshot.test.ts`
   pins what 2025 clients see.
7. ✅ `src/result.ts` comment updated; the `_meta` hint stays.
8. ✅ The hand-written skills extension (`src/skills.ts`) now uses the SDK's `SkillsExtension`.

Before deploying: run every tool once from Claude and from ChatGPT with the reviewer
account (see `brain-cloud/docs/LISTINGS.md`).

## Already met, independent of the SDK

These are the enterprise-scanner requirements, and they are done:

- **OAuth 2.1 resource server** — RFC 9728 protected-resource metadata, RFC 8414
  AS metadata, RFC 7591 dynamic client registration, PKCE S256, RFC 8707
  resource/audience binding, RFC 9207 `iss`, single-use codes, Bearer on every
  request, refresh-token rotation with reuse detection.
- **Scoped authorization** — `brain.read` / `brain.write`; write tools refuse a
  read-only token with an explicit error rather than a silent success.
- **Rate limiting** — per-IP, tightest on the open DCR endpoint.
- **Fail-closed identity** — no identity provider ⇒ no token, ever.

## Data-handling facts (for any catalog or scanner submission)

State these accurately; they are checked, and getting them wrong is worse than
saying nothing:

- Memory is **encrypted at rest with server-held keys** (envelope encryption: a
  per-user DEK, KMS-wrapped, EU key location). It is **not** end-to-end and
  **not** zero-knowledge — the server can read user data. Never describe the
  cloud as E2E.
- The *plugin's* git/export sync **is** genuinely end-to-end (passphrase-based);
  that claim is fine and applies only to that path.
- Plaintext working copies on the connector host are reaped on idle and at
  session end.
