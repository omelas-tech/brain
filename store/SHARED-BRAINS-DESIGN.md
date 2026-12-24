# Shared brains in `brain-store`: design note

How the reference store implements [SHARED-BRAINS.md](SHARED-BRAINS.md). The
contract says what a store must do. This note says how this one does it, and
why.

## 1. Switch

Shared brains are off unless the operator sets `STORE_SHARED_BRAINS=1`. Off, the
store answers every `/api/team` and `/team` path with `404` and does not list
the capability.

The store refuses to start with the switch on and no OpenID Connect issuer
configured, because approval needs a sign-in the store can date (contract §2).
It also needs `STORE_PUBLIC_URL`, the address people open in a browser, to
build the sign-in redirect.

## 2. Four kinds of bearer token

| Token | What it is | Agent routes (§4) | Person routes (§5) |
|---|---|---|---|
| `bst_…` | A static token from `brain-store user add` or `rotate` | `403 person_only` | `403 person_only` |
| An ID token | What the connector forwards after an OIDC sign-in | yes | `403 person_only` |
| `bsp_…` | A page session, issued by the store after a sign-in on its Team page | yes | yes, for 12 hours after the sign-in |
| `bss_…` | The key of a trusted source, shown to the owner once (contract §5.6) | no | no: only the three routes of a source |

The contract allows a store to accept on the person routes only what its own
page was issued. This store does that. An ID token held by a connector cannot
share anything, however recent it is.

A page session is not accepted on any personal route (`/api/brains`,
`/auth/me`). It cannot read or write an archive.

## 3. Sign-in on the Team page, and `auth_time`

The store runs the authorization code flow itself, with PKCE, `state` and
`nonce`:

1. `GET /team/sign-in` redirects to the issuer with `max_age=43200` and a
   `claims` request that marks `auth_time` as essential.
2. `GET /team/callback` exchanges the code, verifies the ID token with the same
   verifier the rest of the store uses, and reads `auth_time`.
3. The store creates a page session: 256 random bits, kept as a hash, bound to
   the user and to that `auth_time`.
4. The page collects the session with one same-origin request
   (`POST /team/session`). The token is never in a URL.

The session works on the person routes until `auth_time` plus 12 hours. It is
never renewed, so the rule that a renewal must not move the sign-in time holds
by construction: there is nothing to renew. After 12 hours the same session
still answers `GET /api/team`, so the page can show "sign in again", and
nothing else: the agent routes refuse it too. An ID token on those routes is not
held to the 12 hours, because a connector renews it without the person.

**No `auth_time`, no session.** If the ID token carries no `auth_time`, or one
in the future, or one older than 12 hours, the sign-in fails with an
explanation. The store does not fall back to the time of the callback, because
a callback can complete silently on an old provider session.

The application registered with the provider is the one the connector already
uses, with one more redirect address: `<STORE_PUBLIC_URL>/team/callback`. One
client keeps a person's `sub` the same on both paths (Microsoft Entra issues a
different `sub` to each application). If the provider issued a client secret,
the store needs it too: `STORE_OIDC_CLIENT_SECRET`.

What each provider does with `auth_time`:

| Provider | State of knowledge |
|---|---|
| Any conforming provider | OpenID Connect Core requires `auth_time` in the ID token when the request carries `max_age` (§2, §3.1.2.1) |
| Microsoft Entra | `auth_time` is an optional claim on v2.0 ID tokens: it has to be added to the application's token configuration ([optional claims reference](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference)). Not yet tried against a tenant |
| Google | `auth_time` is returned when "Session age claims" is switched on for the client and the request asks for it in `claims` ([Sign in with Google: security bundle](https://developers.google.com/identity/siwg/security-bundle)). The store sends that request. Not yet tried |
| Keycloak | Returns `auth_time` without configuration. Reported for 26.8.4 with default client settings ([issue 7](https://github.com/omelas-tech/brain/issues/7), 2026-12-23). The claim comes from the `auth_time` mapper in the `basic` client scope; without it there is no `auth_time` and the store gives no session. A refresh and a second sign-in on the same Keycloak session leave the time unchanged |
| Okta | Expected to return `auth_time` without configuration. Not yet tried |

Our own tests use the mock issuer in `test/`. Keycloak is the one real provider
somebody has reported on, from a local trial. Other providers may need adjusting; `STORE_TEAM_AUTH_PARAMS` adds query parameters
to the sign-in request for that.

## 4. Who a person is

The store learns three things from the ID token and keeps them in `users.json`:
the address, whether the provider marks it verified, and a display name
(`name`, or the part of the address before the `@`).

An invitation is valid only for an account whose verified address is the one
the owner entered. Some providers do not send `email_verified` although the
organisation assigns every address. For those, `STORE_OIDC_EMAIL_TRUSTED=1`
tells the store to treat every address from the issuer as verified. Use it only
with an issuer that belongs to one organisation.

## 5. On disk

```
<data>/team/
  brains/<brain id>/
    brain.json      name, state, members, open invitations (token hashes), offer of ownership,
                    trusted sources (key hashes), how many texts wait and until when
    entries.bin     every entry with its text, and which entries disagree; texts of
                    sources that wait for the owner; refs a person closed, as hashes
    activity.log    who did what to which entry, one JSON line each, never text
  people/<user id>.bin   that person's switch, and their own suggestions
  sessions.json     page sessions, as hashes
<data>/removed-users/<user id>   written by `brain-store user remove`
```

- A shared brain is never under `brains/`, where personal archives live, so no
  personal route can reach one.
- A suggestion is in its author's file and nowhere else. No route reads another
  person's file.
- With `STORE_ENCRYPTION_KEY` set, `entries.bin` is sealed with a key derived
  for that shared brain and each person's file with a key derived for that
  person (AES-256-GCM, HKDF-SHA256, the same format as archives). `brain.json`
  holds no entry text and stays readable.
- Every file is written to a temporary name and renamed.

## 6. Consistency

The store is one process per data directory, as before. Every team operation
reads, decides and writes without yielding, so two requests cannot interleave:
two approvals of one suggestion produce one entry, and a member list cannot
change between the check and the write.

Sharing writes three files: the entry, the activity record, and the person's own
file. The entry goes first and carries the suggestion's identifier. If the
process stops after it, the rest is finished the first time that person's file is
read after the start, or before the owner erases the entry. So a share ends as
one entry, recorded once, and an erased text does not wait in an inbox again.

Sharing without review (contract §5.5) takes the same path. The suggestion is
written to the person's file first and then shared, so a stop in between leaves
it waiting in their inbox. The entry carries `auto_shared`, and the activity
record says `auto_shared` where a person's share says `shared`.

The owner's yes is a field of `brain.json`, a member's yes a field of their
membership there. Ending it removes all of them in one write.

**Trusted sources** (contract §5.6, `lib/team-sources.js`). A source's request
answers before a person's sign-in is looked at, so its key means nothing on any
other route. A text writes the entry first and the count of the day after it: a
stop in between can let one text go uncounted, never lose or double one. Removing
a source ends its key first and erases its entries after that, so a stop in
between leaves no way in, and the owner presses Remove again. When a source was
last seen is written at most every 5 minutes, so one that only looks does not
write a file each time.

The instruction and permission checks are a copy of the client's patterns in
`lib/instructions.js`, because the store ships without the client. The phrasings in
other languages are data, in `lib/lint-languages.json`, a copy of the client's file.
Tests hold both to the same list of texts and the same file.

## 7. Removing an account

`brain-store user remove` leaves a marker and touches no team file. The running
server acts on markers before it serves a team request:

- The person stops being a member everywhere. Their entries stay and show
  `Former member`. Their suggestions are deleted.
- A shared brain they owned becomes read-only (`no_owner`) and is deleted after
  30 days unless a contributor takes it over. If nobody else is a member, it is
  deleted at once.

The marker, not a missing record, is what counts: a damaged or restored
`users.json` cannot empty a team.

`--purge` deletes the person's personal brains, as before. It does not delete
entries they shared with a team: the owner erases those, one by one.

## 8. Limits

Those of the contract: 20 members (open invitations count), 1,000 current
entries, 5 shared brains per owner, 10 suggestions per person in 24 hours, 14
days for a suggestion, 7 for an invitation, 30 for a closed brain, 10 trusted
sources with 200 texts each in 24 hours. The operator can change three of them:
`STORE_SHARED_SUGGESTIONS_PER_DAY` (1 to 200),
`STORE_SHARED_SOURCE_WRITES_PER_DAY` (1 to 10,000) and `STORE_SHARED_ENTRIES`
(1 to 10,000). The store does not start with a value it cannot read. A shared brain
is one file that is written whole at each change, and the connector then loads it
and builds its search index again, which is why the last two have a ceiling. Team data
does not count against `STORE_MAX_USER_MB`.

## 9. Not built

- Sending email. The owner passes the invitation link on.
- Mapping an identity provider's groups to shared brains (contract §9).
- A fallback for providers that cannot return `auth_time`.
- Connectors that read mail or meetings for a source. The key and three routes are
  what a program needs.
- Restricting who may create a shared brain: everyone who can sign in can.
