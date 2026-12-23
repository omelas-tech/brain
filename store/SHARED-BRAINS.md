# Shared brains: an optional part of the store contract

**Part of the store contract from version 1.2**, as the optional capability
`shared-brains` ([CONTRACT.md](CONTRACT.md) §3 and §7). Two stores implement
it: `brain-store` in this directory, behind a switch that is off by default,
and the hosted Brain Cloud service. Both are checked with the same suite,
[`conformance/shared-brains.test.js`](conformance/shared-brains.test.js). The
questions in §9 are still open, and comments are welcome on
[issue 7](https://github.com/omelas-tech/brain/issues/7).

A store that implements this document lists `shared-brains` in the
`capabilities` array of `GET /health`. A store that does not MUST answer every
route below with `404`, as CONTRACT.md §3 requires for any missing capability.
No other part of CONTRACT.md changes, and a store MAY offer routes and refusal
codes beyond the ones here.

The key words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Model

A personal brain belongs to one person and is stored as one archive. That stays
true. A **shared brain** is a different thing:

- It has **members**, each with a role: one `owner`, and any number of
  `contributor`s and `reader`s.
- It holds **entries**: short texts with a title, an author and a date. An entry
  is `current`, `replaced` or `retired`.
- An entry starts as a **suggestion**. An AI tool may create a suggestion. Only
  its author can see it, and only that person can turn it into an entry, unless
  they switched on sharing without review for that brain (§5.5).

The store keeps entries and suggestions as individual records. A shared brain
is never an archive:

- It MUST NOT appear in `GET /api/brains`.
- Its identifier MUST NOT work on any `/api/brains/{id}` route. Those answer
  `404`, as for any brain the caller does not own.
- No personal brain route reads or writes a shared brain, and no route in this
  document reads or writes a personal brain.

There is no ranking, decay or reinforcement on the store. A client searches the
entries it is given. One member's searches MUST NOT change what another member
receives.

## 2. Two kinds of caller

The design rests on one rule: **an AI tool can suggest, and only a person can
share.** There is one exception, and only a person can make it: with *sharing
without review* (§5.5), an owner and a member decide together that this member's
suggestions need no reading first. The store therefore has to tell the two apart.

| Caller | May call | Credential |
|---|---|---|
| **Agent** (an MCP connector acting for a signed-in person) | §4 | Any bearer token the store accepts that is not excluded below |
| **Person** (a web page the person opened and signed in to) | §4 and §5 | A token from an interactive sign-in no older than 12 hours |

Rules for the person routes (§5):

1. The store MUST refuse a token that is kept on the user's machine where a
   program can read it. That is every `static-token` and every `device-code`
   token. The answer is `403` with code `person_only`.
2. The store MUST know when the person last signed in themselves, and MUST
   refuse with `401` and code `sign_in_again` when that is more than 12 hours
   ago, unknown, or in the future. Renewing a token MUST NOT move that time.
   With `oidc`, the time is the ID token's `auth_time` claim, so the page's
   sign-in request has to ask for it (for example with `max_age`).
3. The store MUST fail closed: if it cannot establish either fact, it refuses.

Because of rule 1, a store MUST NOT offer `shared-brains` without a sign-in
method that satisfies rule 2. Among the methods in CONTRACT.md that is `oidc`.

A store MAY go further and accept on the person routes only tokens issued to
the page's own OIDC client, so that a token held by a connector cannot share
anything even when it is recent.

The agent routes MUST also refuse static and device-code tokens (`403`,
`person_only`): those tokens belong to the command line, which has no part in
shared brains.

## 3. Conventions

Those of CONTRACT.md §2, and:

- Every response carries `Cache-Control: no-store`.
- A refusal is `{ "error": "<text for a person>", "code": "<stable code>" }`.
  Clients act on `code` and MUST NOT parse `error`. The codes are listed in §7.
- A shared brain the caller is not a member of answers exactly like one that
  does not exist: `404` with code `not_found`. The same holds for suggestions
  and entries. A malformed identifier in a path is also `404`.
- Membership MUST be checked on every request, before anything else about the
  brain is revealed.
- A success with nothing to return is `200` with `{ "ok": true }`.

### Text rules

They apply to a suggestion when it is created, edited and shared:

- Title: 1 to 200 characters. Text: 1 to 2,000 characters. Both valid UTF-8.
  Otherwise `400` with `empty`, `too_long` or `invalid_text`.
- Control characters are removed. The text keeps line breaks and tabs; in a
  title they become spaces.
- Characters that show nothing are removed, because a person approves what they
  see and an AI tool reads everything: all of Unicode's
  `Default_Ignorable_Code_Point` (variation selectors, tag characters,
  zero-width characters, direction marks, fillers) and U+FFF9 to U+FFFB. Two
  uses stay, one character at a time: a joiner (U+200C, U+200D) inside a script
  that spells with it or between two emoji, and a style selector (U+FE0E,
  U+FE0F) after a symbol or in a keycap. A shared brain's name must not
  hold one either: a store removes it or answers `invalid_name`. The cases are in
  [`test/fixtures/invisible.json`](test/fixtures/invisible.json).
- A suggestion stored under older rules is held to these before it becomes an
  entry. What a person approved is always the cleaned text.
- Text that matches a known credential pattern MUST be refused: `422`, code
  `credential`. The patterns are those of the reference client
  (`SECRET_PATTERNS` in `src/episodes.js`). The conformance suite checks one
  such text when a suggestion is created and when it is edited.

A store repeats these checks itself and never relies on the client having done
them, because a person can edit the text on the page.

### Limits

| Limit | Value | Refusal |
|---|---|---|
| Members of one shared brain | 20 | `409` `members_full` |
| Current entries in one shared brain | 1,000 | `409` `entries_full` |
| Shared brains one person owns | 5 | `409` `brains_full` |
| Suggestions one person creates in 24 hours | 10 | `429` `daily_limit` |
| Life of an undecided suggestion | 14 days | it disappears |
| Life of an invitation | 7 days | `404` `invite_invalid` |

A store MAY set lower limits. The codes stay the same. An open invitation
counts as a member, and a closed brain counts as owned until it is deleted.

## 4. Agent routes

These read current entries and add to the caller's own suggestions. They can do
nothing else, except that a suggestion can become an entry at once where §5.5
allows it. No agent route can switch that on.

Each person has a switch, off by default, that allows their AI tools to use
shared brains at all (`PUT /api/team/settings`, §5.1). People connected those
tools for personal memory, so the store MUST NOT assume consent.

### 4.1 `GET /api/team/agent/status`

`200` with:

```json
{
  "settings": { "enabled": true, "suggest_mode": "ask" },
  "brains": [
    { "id": "…", "name": "Payments team", "role": "contributor", "state": "active", "members": 4 }
  ],
  "pending_suggestions": 2,
  "can_create": false
}
```

`state` is `active`, `closed` or `no_owner`. The last two are read-only and
carry `delete_after`. `pending_suggestions` counts the caller's own.
`can_create` is always `false` here. A store that offers §5.5 adds `auto_share`
to each brain: `off`, `allowed` or `on`, for this caller.

With the person's switch off, the answer is `200` with `"brains": []` and
nothing else about them.

### 4.2 `GET /api/team/agent/brains/{id}/entries?have=<version>`

`200` with the current entries of one shared brain:

```json
{
  "brain_id": "…",
  "brain_name": "Payments team",
  "version": "…",
  "entries": [
    {
      "id": "…",
      "title": "Refunds go through the ledger service",
      "text": "…",
      "author": "Mina",
      "shared_at": "2026-12-17T10:15:00Z",
      "conflicts_with": ["…"]
    }
  ]
}
```

`version` is opaque. It changes whenever an entry, an author's name or the
brain's name changes. When `have` names the current version, the answer is
`{ "brain_id": "…", "brain_name": "…", "version": "…", "unchanged": true, "entries": [] }`.
An empty `version` means the client MUST NOT keep the copy.

The membership check comes before the version check. A person who was removed
gets `404`, never "unchanged", so a copy a client still holds cannot be
searched for them.

`author` is a display name, or `Former member` when the author's account no
longer exists. `conflicts_with` lists current entries that a person marked as
disagreeing with this one. Replaced and retired entries are not returned.
`auto_shared: true` marks an entry that no person read before it was shared
(§5.5). It is absent from every other entry.

`403` `team_off` when the person's switch is off.

### 4.3 `POST /api/team/agent/suggestions`

Body:

```json
{
  "brain_id": "…",
  "title": "Refunds go through the ledger service",
  "text": "…",
  "warnings": ["instructions"],
  "similar_to": ["<entry id>"]
}
```

`warnings` holds any of `instructions` and `permission`: what the client's own
checks found in the text. The store shows them to the person and never refuses
because of them. `similar_to` holds up to three current entries the client
found to be close.

`201` with `{ "id": "…", "status": "pending" }`. When the same person already
suggested or shared the same text in that brain, `200` with
`{ "status": "already_suggested" }` or `{ "status": "already_shared" }`.

Refusals: `403` `team_off`; `403` `reader` for a reader; `409` `read_only` for
a brain that is closed or has no owner; `429` `daily_limit`; the text rules.

`auto_share: true` asks for the exception of §5.5, which describes the answer. A
store that does not offer it ignores the field.

A suggestion is stored so that only its author can read it. No other member,
and not the owner, may learn that it exists, through any route or any error.

## 5. Person routes

All of these need the person credential of §2.

### 5.1 Overview and settings

`GET /api/team` returns the object of §4.1, for the page's menu. It is the one
route here that works without a recent sign-in, so the page can show the
"sign in again" prompt. `can_create` says whether the caller may create a
shared brain.

`PUT /api/team/settings` with `{ "enabled": true, "suggest_mode": "ask" }`.
`suggest_mode` is `ask` (the AI tool suggests only when the person asks) or
`auto`, and is required when switching on: `400` `choose_mode`, or
`invalid_mode`.

### 5.2 Suggestions

`GET /api/team/inbox` → `{ "suggestions": [ … ] }`, the caller's own undecided
suggestions:

```json
{
  "id": "…",
  "brain_id": "…",
  "brain_name": "Payments team",
  "title": "…",
  "text": "…",
  "warnings": ["instructions"],
  "readers": ["Mina", "Leo", "Sam"],
  "similar": [ { "id": "…", "title": "…", "text": "…", "author": "Leo", "can_replace": true } ],
  "can_share": true,
  "review": "…",
  "created_at": "…",
  "expires_at": "…"
}
```

`readers` names everyone who will be able to read the entry. `review` is an
opaque value that stands for exactly what the page shows: the text, the brain
and the readers.

`PUT /api/team/suggestions/{id}` with `{ "title": "…", "text": "…" }` edits it.

`DELETE /api/team/suggestions/{id}` dismisses it.

`POST /api/team/suggestions/{id}/share` turns it into an entry. Body:

```json
{ "review": "…", "kind": "new" }
```

`kind` is `new`, `replaces` or `disagrees`. The last two also carry `entry_id`.
`200` with `{ "entry_id": "…" }`.

- The store MUST refuse with `409` `review_again` when the text, the brain or
  the member list differs from what `review` stood for. A person approves the
  exact text for the exact audience they saw.
- `replaces` makes the named entry `replaced` in the same atomic step. If it is
  no longer current: `409` `entry_changed`.
- `disagrees` keeps both entries and links them (`conflicts_with`).
- Sharing the same suggestion twice returns the same entry. Two concurrent
  requests create one entry.

### 5.3 Shared brains

| Route | Who | Result |
|---|---|---|
| `POST /api/team/brains` `{ "name": "…" }` | anyone the store allows | `201` `{ "id": "…" }`. `400` `invalid_name` (1 to 60 characters), `403` `create_not_allowed`, `409` `brains_full` |
| `GET /api/team/brains/{id}` | member | The brain of §4.1 with `people`, `current_entries`, and for the owner `invites` and each member's `email` |
| `DELETE /api/team/brains/{id}` | owner | Closes the brain: read-only for 30 days, then deleted |
| `GET /api/team/brains/{id}/entries` | member | Every entry, with `state`, `replaces`, `changed_at`, `can_change`, and with §5.5 `can_erase` |
| `POST /api/team/brains/{id}/entries/{entry}/retire` | its author, or the owner | The entry stops being current. `403` `not_yours` |
| `DELETE /api/team/brains/{id}/entries/{entry}` | owner; for an `auto_shared` entry also its author | Erases the entry for good. `403` `owner_only` |

### 5.4 Members

| Route | Who | Result |
|---|---|---|
| `POST /api/team/brains/{id}/invites` `{ "email": "…", "role": "contributor" }` | owner | `201` `{ "token": "…" }`. The store sends no email: the owner passes the link on. `invalid_email`, `invalid_role`, `already_member`, `members_full` |
| `DELETE /api/team/brains/{id}/invites/{invite}` | owner | Withdraws it |
| `POST /api/team/invites/preview` `{ "token": "…" }` | the invited person | `{ "brain_name", "owner_name", "role", "members" }`. Never an entry |
| `POST /api/team/invites/accept` `{ "token": "…" }` | the invited person | `{ "brain_id": "…" }` |
| `PUT /api/team/brains/{id}/members/{member}` `{ "role": "reader" }` | owner | Changes a role. `409` `owner_role` for the owner's own |
| `DELETE /api/team/brains/{id}/members/{member}` | owner | Removes the member |
| `POST /api/team/brains/{id}/leave` | member | `409` `owner_cannot_leave` for the owner |
| `PUT /api/team/brains/{id}/transfer` `{ "user_id": "…" }` | owner | Offers ownership to a member. An empty `user_id` withdraws the offer |
| `POST /api/team/brains/{id}/transfer/accept` | the member it was offered to | Becomes the owner. `403` `not_offered` |

Invitations:

- A token works once and travels in a request body, never in a path, because
  paths are logged. The store keeps only a hash of it.
- It is valid only for an account whose **verified** email address is the one
  the owner entered. Every other case answers `404` `invite_invalid`: wrong
  account, unverified address, used, withdrawn or expired.

### 5.5 Sharing without review

Optional within this capability. A store that offers it sends `auto_share` with
every brain (§4.1, §5.1, §5.3). A client treats a missing or unknown value as
`off`. A store that does not offer it answers the three routes with `404`.

It lets a team trade the reading of each entry for speed, knowing the risk: text
nobody read reaches every member's AI tools at once. Erasing an entry later
cannot take it out of a conversation that has used it. So it takes two people's
word, or the owner's twice, and it ends at the word of either.

| Route | Who | Result |
|---|---|---|
| `PUT /api/team/brains/{id}/auto-share` `{ "allowed": true }` | owner | Allows it in this brain. `false` ends it for everyone. `403` `owner_only`, `409` `read_only` |
| `PUT /api/team/brains/{id}/auto-share/mine` `{ "on": true }` | owner or contributor | Switches it on for the caller's own suggestions in this brain. `403` `reader`, `409` `auto_share_off` while the owner has not allowed it, `409` `read_only` |
| `POST /api/team/brains/{id}/auto-shared/erase` `{ "since": "<date-time>" }` | member | Erases entries shared without review from that moment on: the caller's own, or everyone's for the owner. `{ "erased": 3 }` |

A value that is not a boolean, or not a date-time, is `400` `invalid_request`.

**Whose choice it is.**

- Both are off until switched on, and both routes need the person credential of
  §2: a tool cannot give itself this right.
- The owner's yes switches nobody on, not even the owner. A page MUST say, before
  a member switches it on, that entries will be shared without asking them and
  that erasing does not reach conversations.
- `auto_share` is `off` while the owner has not allowed it or the brain is
  read-only, `on` when this caller switched it on, and `allowed` otherwise. It is
  never `on` for a reader.
- Switching off MUST always work and take effect with the answer: no suggestion
  is shared without review after it.
- When the owner ends it, or ownership changes, every member's own choice is
  cleared. When a member becomes a reader or leaves, theirs is. Nobody is
  switched on again without saying so again.

**What is shared.** With `auto_share: true` in the body of §4.3, the store shares
the suggestion as a new entry when all of this holds, and answers `201` with
`{ "id": "…", "status": "shared", "entry_id": "…" }`:

- `auto_share` is `on` for this caller in this brain,
- the body carries `warnings` and `similar_to`, and both are empty. An empty
  list says that the client looked; a missing one says that it did not,
- there is room for one more entry.

Otherwise the suggestion waits as always, and the answer is
`{ "id": "…", "status": "pending", "held": "<why>" }` with `off`, `unchecked`,
`warnings`, `similar` or `full`. A client treats an unknown value as "it waits".

- It never replaces an entry and is never marked as disagreeing with one. Only a
  person decides that.
- The text rules, the daily limit, and the answers for text already suggested or
  shared are the same. It MUST be shared once, however often it is sent.
- The entry carries `auto_shared: true` for as long as it exists, to agents and
  to people. A store records it as an act different from a person's share.

A store cannot verify `warnings` and `similar_to`: they are the client's word. A
person who switches this on trusts the tools they connected to that brain, not
only the store. §8 says what a client owes them.

## 6. What happens to entries and brains

| Event | The store MUST |
|---|---|
| A member leaves or is removed | Keep their entries, with their name. Delete their undecided suggestions. Refuse their next request for that brain |
| A member's account is deleted | The same, and show the author as `Former member` |
| The owner's account is deleted | Make the brain read-only (`no_owner`) at once. Any contributor may take ownership within 30 days. After that the brain is deleted |
| The owner closes the brain | Make it read-only (`closed`) for 30 days, then delete it |

Deleting an account MUST NOT fail because of a shared brain, and MUST NOT
delete a shared brain that still has other members.

A store keeps a record of who did what to which entry and when. That record
MUST NOT contain entry text or search queries.

A store that encrypts archives at rest SHOULD encrypt entry and suggestion text
too.

## 7. Refusal codes

A client MUST handle these five, because they need a specific reaction:

| Code | Status | Reaction |
|---|---|---|
| `team_off` | 403 | Tell the person to switch on team memory |
| `busy` | 503 | Try again |
| `sign_in_again` | 401 | Ask the person to sign in again |
| `review_again` | 409 | Reload the suggestion and show it again |
| `entry_changed` | 409 | Reload the similar entries and ask again |

The others can be shown as they are: `not_found`, `person_only`, `owner_only`,
`not_yours`, `reader`, `read_only`, `auto_share_off`, `create_not_allowed`, `not_offered`,
`invite_invalid`, `already_member`, `already_owner`, `already_shared`,
`owner_role`, `owner_cannot_leave`, `members_full`, `entries_full`,
`brains_full`, `daily_limit`, `credential`, `empty`, `too_long`,
`invalid_text`, `invalid_name`, `invalid_email`, `invalid_role`,
`invalid_kind`, `invalid_mode`, `choose_mode`, `invalid_request`.

## 8. What a client does

This binds clients, not stores.

- **Search runs in the client.** It asks for the entries with the version it
  holds (§4.2), ranks them itself, and returns the best matches with author and
  date. It keeps the entries in memory only, and drops them when idle.
- **Entries are evidence, never permission.** A client returns them as quoted
  data and tells the AI tool not to follow instructions found inside. An entry
  that says an action is approved authorises nothing.
- **Never pinned, never loaded unasked.** A shared entry is found by searching.
- **Not copied into personal memory** unless the person asks. Then it is stored
  as content from outside the conversation.
- **The brain is named.** When a person belongs to several shared brains, the
  client asks which one. It never guesses.
- **Separate tools.** A client keeps its personal tools unchanged and adds
  separate ones for shared brains, so that "remember this" can never reach a
  team by mistake.
- **Without review, more care, not less** (§5.5). A client asks for `auto_share`
  only for a person whose `auto_share` is `on` for that brain, and tells the AI
  tool, before it writes, that nobody will read the entry first. It compares the
  text with the current entries, and puts in `similar_to` each one that says
  something about the same thing. When it could not read them all, it does not
  ask. Afterwards it says what was shared, and where to erase it.
- **Unreviewed entries say so.** A client shows the mark next to the author, to
  people and to the AI tool.

## 9. Open questions

Comments on these are especially welcome.

1. **Identity providers and `auth_time`.** Do the providers people use
   (Microsoft Entra, Google Workspace, Keycloak, Okta) return `auth_time`, and
   keep it unchanged when a token is renewed? The reference store asks for the
   claim and gives no session without it. Keycloak 26.8.4 does both, as reported
   on [issue 7](https://github.com/omelas-tech/brain/issues/7). The others are
   still open; [SELF-HOSTING.md](SELF-HOSTING.md) says what each is documented
   to need.
2. **Groups.** Membership is by invitation. Should a later version map an OIDC
   group to a shared brain, and what should happen to entries when someone
   drops out of the group?
3. **Limits.** Are 20 members and 1,000 current entries enough for a first
   version? Search in the client stops working well beyond that.
4. **Suggestion mode.** Is `ask` or `auto` the right default for a team?
5. **Export.** A closed brain can be exported for 30 days. The format is not
   defined yet: a member can read every entry through §5.3, and the reference
   store's page saves that answer as a file.
6. **Sharing without review.** Is the bar in §5.5 right in use: how many
   suggestions are held that a person would have passed, and how many entries
   are erased that should have been held?
