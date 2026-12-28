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
- Where a store offers it, the owner can also let a program of their own, a
  **trusted source**, keep entries in the brain (§5.6).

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

## 2. Kinds of caller

The design rests on one rule: **an AI tool can suggest, and only a person can
share.** There are two exceptions, and only a person can make either: with
*sharing without review* (§5.5), an owner and a member decide together that this
member's suggestions need no reading first, and with a *trusted source* (§5.6),
the owner gives one program a key that adds entries to one shared brain. The
store therefore has to tell the callers apart.

| Caller | May call | Credential |
|---|---|---|
| **Agent** (an MCP connector acting for a signed-in person) | §4 | Any bearer token the store accepts that is not excluded below |
| **Person** (a web page the person opened and signed in to) | §4 and §5 | A token from an interactive sign-in no older than 12 hours |
| **Source** (a program the owner runs) | the source routes of §5.6, nothing else | The key the owner was given for it |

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
| Current entries in one shared brain | 1,000, or what the operator chose | `409` `entries_full` |
| Shared brains one person owns | 5 | `409` `brains_full` |
| Suggestions one person creates in 24 hours | 10, or what the operator chose | `429` `daily_limit` |
| Life of an undecided suggestion | 14 days | it disappears |
| Life of an invitation | 7 days | `404` `invite_invalid` |
| Trusted sources of one shared brain (§5.6) | 10 | `409` `sources_full` |
| Texts one source sends in 24 hours | 200, or what the operator chose | `429` `daily_limit` |
| Current entries that came from sources | half of the brain's limit | `409` `entries_full` |
| Texts of one source that wait for the owner | 20 | `409` `waiting_full` |
| Life of a source's text that waits for the owner | 14 days | it disappears |

The limit on shared brains one person owns has one exemption. A contributor who
takes over a brain that has no owner (§6) MUST NOT be refused with `brains_full`,
even when they already own as many as allowed: otherwise the team's entries
would be deleted after 30 days because of a limit. Creating a brain, and
accepting ownership that an owner offered, stay refused at the limit.

A store MAY set lower limits, and MAY let its operator choose the two daily ones
and the number of current entries, also higher. The codes stay the same. An open invitation
counts as a member, and a closed brain counts as owned until it is deleted.

## 4. Agent routes

These read current entries and add to the caller's own suggestions. They can do
nothing else, except that a suggestion can become an entry at once where §5.5
allows it. No agent route can switch that on.

Each person has a switch, off by default, that allows their AI tools to use
shared brains at all (`PUT /api/team/settings`, §5.1). People connected those
tools for personal memory, so the store MUST NOT assume consent.

Creating or joining a shared brain is a choice to use it. For someone who never
set the switch, a store SHOULD then switch it on, with `suggest_mode` `ask`, so
that their AI tools can search the shared brain and suggest nothing by
themselves. A page MUST say so before the person creates or joins. A store MUST
NOT switch it on for them at any other moment, and MUST NOT change it for
someone who set it before, on or off. Sharing without review (§5.5) never comes
on this way.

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
to each brain: `off`, `allowed` or `on`, for this caller. A store that offers
§5.7 adds `customer_details`: `left_out` or `allowed`.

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

A link stays when one of the two entries is replaced: the new version has it
(§5.2). The shape of this answer is the same either way.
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

`warnings` holds any of `instructions`, `permission` and `sensitive` (about a
person's health, identity or record): what the client's own
checks found in the text. A store looks at the text too and adds what it finds
(§5.2), so a client that did not look, or looked less, changes nothing about what
the person is shown. The store shows them to the person and never refuses
because of them. `similar_to` holds up to three current entries the client
found to be close.

`201` with `{ "id": "…", "status": "pending" }`. When the same person already
suggested or shared the same text in that brain, `200` with
`{ "status": "already_suggested" }` or `{ "status": "already_shared" }`.

A client MAY add what the AI tool thinks of its own suggestion: `advice`, one of
`share`, `dont_share` and `unsure`, and `advice_reason`, one line of up to 300
characters. It is help for the person who decides (§5.2) and decides nothing.

- A store that does not know the fields ignores them. One that does ignores an
  `advice` it does not know, and MUST NOT refuse a suggestion because of either.
- It cleans the reason like a title and cuts it to 300 characters. It leaves out
  a reason that matches a credential pattern.
- Both are kept with the suggestion, under the same rules: only its author sees
  them, and they are deleted with it. They never become part of an entry or of
  the activity record, and they are dropped when the person edits the text.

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
shared brain. With §5.6, a brain the caller owns carries `sources_waiting`, the
number of texts that wait for them there, when there are any.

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
  "advice": "dont_share",
  "advice_reason": "The customer is named in it.",
  "review": "…",
  "created_at": "…",
  "expires_at": "…"
}
```

`readers` names everyone who will be able to read the entry. `review` is an
opaque value that stands for exactly what the page shows: the text, the brain
and the readers.

`advice` and `advice_reason` are there when the AI tool sent them (§4.3). A page
says whose advice it is, chooses nothing because of it, and keeps a suggestion
that was not advised `share` out of any way to share several at once.

`PUT /api/team/suggestions/{id}` with `{ "title": "…", "text": "…" }` edits it.
When the title or the text changed, the store looks at the new text and replaces
`warnings` by what it finds there: the warnings a person sees are about the text
they are about to share, not about the one the AI tool sent. `advice` goes too,
since it was about another text.

**What a store looks for.** Text that reads like instructions or like a
permission, as the reference client finds it (`src/content-lint.js`), and text
about a person's health, beliefs, identity or record (`src/sensitivity.js`). The
reference store repeats both in `store/lib/instructions.js` and
`store/lib/sensitive.js`. These compare patterns in English, with a short list
for other languages; they miss things, and a store promises no more than that it
looked.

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
- `replaces` carries those links over. For every current entry the replaced
  one was linked to, the new entry is linked to it in the same atomic step.
  New wording for one side does not settle a disagreement, and the store
  cannot tell whether it did. Nothing is carried to or from an entry that is
  no longer current. A link that was carried over is carried over again at the
  next replacement, unless it was cleared (§5.3): a cleared link does not come
  back on a later version.
- Sharing the same suggestion twice returns the same entry. Two concurrent
  requests create one entry.

### 5.3 Shared brains

| Route | Who | Result |
|---|---|---|
| `POST /api/team/brains` `{ "name": "…" }` | anyone the store allows | `201` `{ "id": "…" }`. `400` `invalid_name` (1 to 60 characters), `403` `create_not_allowed`, `409` `brains_full`, `409` `brain_name_taken` |
| `GET /api/team/brains/{id}` | member | The brain of §4.1 with `people`, `current_entries`, and for the owner `invites` and each member's `email` |
| `DELETE /api/team/brains/{id}` | owner | Closes the brain: read-only for 30 days, then deleted |
| `GET /api/team/brains/{id}/entries` | member | Every entry, with `state`, `replaces`, `changed_at`, `can_change`, and with §5.5 `can_erase`. With `conflicts_carried_over` where a link was carried over (below) |
| `POST /api/team/brains/{id}/entries/{entry}/retire` | its author, or the owner | The entry stops being current. `403` `not_yours` |
| `DELETE /api/team/brains/{id}/entries/{entry}` | owner; for an `auto_shared` entry also its author | Erases the entry for good. `403` `owner_only` |
| `DELETE /api/team/brains/{id}/entries/{entry}/conflicts/{other}` | the owner, or the author of either entry | Clears a link that was carried over (below). `403` `not_yours`, `409` `not_carried_over`, `409` `read_only` |

**Links that were carried over.** In the list for people, an entry carries
`conflicts_carried_over` next to `conflicts_with`: the ids, among those in
`conflicts_with`, of the entries whose link to this one was made on an earlier
version of either entry and carried over when that version was replaced
(§5.2).

```json
"conflicts_with": ["…"],
"conflicts_carried_over": ["…"]
```

It is absent when no link of the entry was carried over, and it is never in
the answer for AI tools (§4.2), whose shape does not change. A page that does
not know it shows the link like any other.

`DELETE /api/team/brains/{id}/entries/{entry}/conflicts/{other}` clears the
link between two entries. It is a person route: a connector's token is refused
like on every other one (§2).

- The owner may, and so may the author of either entry. Anyone else: `403`
  `not_yours`. An `entry` that does not exist: `404` `not_found`.
- Only a link that was carried over can be cleared. One a person made between
  these two entries themselves answers `409` `not_carried_over`: it ends when
  one of the two is retired or erased, as it always did.
- Clearing twice is fine, and so is clearing where there is no link: `200`
  `{ "ok": true }`, and nothing changes.
- A brain that is read-only (`closed`, `no_owner`) answers `409` `read_only`.
- The `version` of §4.2 changes, so clients fetch the entries again, and the
  record of §6 gets `mark_cleared`.

**Names.** A new shared brain MUST NOT take a name its creator already uses
for another shared brain they own: `409` `brain_name_taken`, and nothing is
created. Two names are the same when they are equal as the store would keep
them (§3), without the white space around them and without regard to letter
case (`Payments`, ` payments ` and `PAYMENTS` are one name).

- Only the caller's own shared brains count, those where they are the owner,
  closed ones included until they are deleted. A brain they are a member of,
  and anybody else's brain, may have the same name. Personal brains are not
  compared with shared ones: CONTRACT.md §4.4 has the same rule for them.
- A store that lets the owner rename a shared brain MUST apply the rule to the
  new name, and MUST NOT refuse a rename to the name the brain already has, in
  any letter case.
- The rule is about new names only. Brains that already share a name keep
  working in every way, and a store MUST NOT rename or refuse them. Accepting
  or taking ownership (§5.4) is never refused for a name, so an owner can still
  come to own two brains of one name.
- Of several requests at the same moment for the same name, one creates the
  brain and the others are refused.
- A client needs no special reaction: it shows `error`, like any refusal it
  does not know.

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
| `POST /api/team/brains/{id}/transfer/accept` | the member it was offered to | Becomes the owner. `403` `not_offered`. `409` `brains_full` when an owner offered it and the member already owns as many as allowed |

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
`warnings`, `similar`, `advice` or `full`. `warnings` is also the answer when the
client sent an empty list and the store itself found something. A client treats an unknown value as
"it waits". `advice` means that the tool sent an `advice` other than `share`.

- It never replaces an entry and is never marked as disagreeing with one. Only a
  person decides that.
- The text rules, the daily limit, and the answers for text already suggested or
  shared are the same. It MUST be shared once, however often it is sent.
- The entry carries `auto_shared: true` for as long as it exists, to agents and
  to people. A store records it as an act different from a person's share.

A store cannot verify `similar_to`, and its own look at the text (§5.2) is no
more than patterns: the rest is the client's word. A
person who switches this on trusts the tools they connected to that brain, not
only the store. §8 says what a client owes them.

### 5.6 Trusted sources

Optional within this capability. A client finds out by asking: a store that does
not offer it answers the owner's routes below with `404`.

Meeting notes, a ticket system or a status page produce text all day, and nobody
wants to press a button for each. A **source** is a program that the owner of a
shared brain trusts to keep its own entries there. The owner answers for it. What
it reads may have been written by outsiders, so its entries say where they came
from, and text that reads like instructions or a permission, or that is about a
person's health, beliefs, identity or record, still waits for the owner.

**The owner's routes.** They need the person credential of §2. No agent route,
and no source, can create a source or start one.

| Route | Result |
|---|---|
| `GET /api/team/brains/{id}/sources` | `{ "sources": [ … ], "waiting": [ … ], "limits": { … } }` |
| `POST /api/team/brains/{id}/sources` `{ "name": "Meeting notes" }` | `201` `{ "id": "…", "key": "…" }`. `400` `invalid_name`, `409` `name_taken`, `409` `sources_full` |
| `POST /api/team/brains/{id}/sources/{source}/key` | `{ "key": "…" }`: a new key. The old one stops working at once. Also starts a stopped source |
| `DELETE /api/team/brains/{id}/sources/{source}/key` | Stops the source: its key works no more. Its entries stay |
| `DELETE /api/team/brains/{id}/sources/{source}` | Removes the source and erases everything it added. `{ "erased": 12 }` |
| `POST /api/team/brains/{id}/sources/waiting/{item}/share` | Shares a text that waits. `{ "entry_id": "…" }` |
| `DELETE /api/team/brains/{id}/sources/waiting/{item}` | Discards it. The same text for the same `ref` does not wait again |

All of them are for the owner: `403` `owner_only`. Creating, a new key and
sharing need a writable brain: `409` `read_only`. Stopping, removing and
discarding MUST always work and take effect with the answer.

A source is `{ "id", "name", "running", "created_at", "last_seen_at", "entries" }`.
`running` says that it has a key that works. Its name is fixed. A waiting item is
`{ "id", "source_id", "source", "title", "text", "warnings", "entry_id",
"created_at", "expires_at" }`; `entry_id` names the current entry it would change.
Its `id` stands for exactly this text: a newer text gets a new one, and the old one
answers `404`, so the owner never shares what they did not read. `limits` holds `sources`, `writes_per_day`, `entries` and `waiting`.

**The key.** At least 256 random bits. The store keeps a hash and shows the key
once. It is sent as `Authorization: Bearer <key>`, works for one shared brain, and
is refused on every other route of the store. No other credential works on the
source's routes: `401` `source_key`.

**The source's routes.**

| Route | Result |
|---|---|
| `POST /api/team/source/entries` `{ "ref": "…", "title": "…", "text": "…" }` | Adds the entry, or updates the one this source has under `ref` |
| `POST /api/team/source/entries/remove` `{ "ref": "…" }` | Erases that entry for good. `{ "removed": true }`, or `false` when there was none |
| `GET /api/team/source` | What this source has: `{ "name", "brain_name", "limits", "written_today", "entries": [ { "ref", "entry_id", "state", "updated_at" } ] }`. No text |

`ref` is the source's own name for a thing: a file path, a ticket number. 1 to
200 characters, without control or invisible characters, or U+FFFD, which broken text turns into:
`400` `invalid_ref`. The
answer to the first route is one of:

| Status | Body | Meaning |
|---|---|---|
| `201` | `{ "status": "added", "entry_id": "…" }` | A new entry |
| `200` | `{ "status": "updated", "entry_id": "…" }` | The entry holds the new text now |
| `200` | `{ "status": "unchanged", "entry_id": "…" }` | It already did |
| `202` | `{ "status": "waiting", "warnings": [ … ] }` | It waits for the owner. What was shared before stays |
| `200` | `{ "status": "discarded" }` | The owner has already discarded this text |

- An update keeps the entry's identifier and its links to entries that disagree,
  sets `shared_at` to now, and keeps no history. So a status that changes every
  half hour is one entry.
- A source reaches its own entries only. It can never read, change or remove an
  entry of a person or of another source, and no answer tells it about one.
- **A person's decision stands.** Once the owner retires or erases a source's
  entry, that `ref` is closed for the source: `409` `source_blocked`. It stays
  closed when the source removes the retired entry. Nobody replaces a source's entry through §5.2
  (`403` `not_yours`), because the source would go on updating the old one.
- The text rules of §3 apply. The store runs the instruction and permission checks
  of the reference client itself (`src/content-lint.js`), because here no client
  did. Text that one of them finds waits for the owner. The checks are patterns,
  most of them for English, with the most common phrasings in other languages
  (`src/lint-languages.json`): they miss things.
- For one `ref` the latest text counts. It takes the place of one that waits, and
  a text that needs no wait removes it.
- Added, updated and waiting texts count towards the daily limit. Unchanged ones
  and removals do not.
- Closing a brain, and a change of owner, stop every source. While a brain has no
  owner, a source can only remove: `409` `read_only`.
- Removing a source also deletes what waits. So does closing the brain.

**What everybody sees.** An entry of a source carries `source: "<name>"`, to
agents and to people. Its `author` is that name too. It carries
`auto_shared: true` unless the owner approved exactly this text, so a client that
does not know `source` still shows it as not reviewed. `POST …/auto-shared/erase`
(§5.5) leaves these entries alone.

### 5.7 Customer details

Optional within this capability, and for every store: a hosted service may leave
it out because of its own terms. A store that offers it sends `customer_details`
with every brain (§4.1, §5.1, §5.3) and with every suggestion in the inbox
(§5.2). A client treats a missing or unknown value as `left_out`. A store that
does not offer it answers the route with `404`.

By default a client tells AI tools to keep customer details out of what they
suggest, and a page asks the person to confirm there are none. A team whose work
is about its customers cannot use a shared brain that way. The owner can say
that entries in one shared brain may name customers.

| Route | Who | Result |
|---|---|---|
| `PUT /api/team/brains/{id}/customer-details` `{ "allowed": true }` | owner | Allows them in this brain. `false` leaves them out again. `403` `owner_only`, `409` `read_only` to allow them in a read-only brain |

A value that is not a boolean is `400` `invalid_request`.

- It is `left_out` until the owner allows it, and the route needs the person
  credential of §2: a tool cannot give itself this.
- It is the owner's word about what the team may share with each other. The
  store checks nothing because of it, in either direction: it does not look for
  customers in a text, and the rules of §3, §5.5 and §5.6 stay as they are.
- A page MUST say, before the owner allows it, that every member and their AI
  tools will read these entries.
- Leaving them out again MUST always work. It changes what is said from then
  on, and removes no entry.
- When ownership changes, it is `left_out` again until the new owner says so.
- `allowed` is about the customer as a company: its name, and where the work
  with it stands. About the people there, a client asks for no more than the
  entry needs. Credentials and sensitive personal information stay out as before.

## 6. What happens to entries and brains

| Event | The store MUST |
|---|---|
| A member leaves or is removed | Keep their entries, with their name. Delete their undecided suggestions. Refuse their next request for that brain |
| A member's account is deleted | The same, and show the author as `Former member` |
| The owner's account is deleted | Make the brain read-only (`no_owner`) at once. Any contributor may take ownership within 30 days, whatever number of shared brains they already own (§3, Limits). After that the brain is deleted |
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
`brains_full`, `brain_name_taken`, `not_carried_over`, `daily_limit`, `credential`, `empty`, `too_long`,
`invalid_text`, `invalid_name`, `invalid_email`, `invalid_role`,
`invalid_kind`, `invalid_mode`, `choose_mode`, `invalid_request`,
`source_key`, `source_blocked`, `sources_full`, `waiting_full`, `name_taken`,
`invalid_ref`.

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
- **Automatic entries say so too** (§5.6). A client names the source, never as if
  it were a person, and tells the AI tool that outsiders may have written parts of
  such text.
- **A part marked for an audience.** An author can mark a part of an entry:
  `<confidential audience="Acme only">…</confidential>`. Only this form counts:
  one `audience` of 1 to 80 characters on one line, text inside, and no marker
  inside another. A store keeps it as text and does nothing with it. A client
  that finds one tells the AI tool, in the client's own words, that the part is
  for that audience, that the user may always see it, to leave it out of what it
  writes for others unless the user says otherwise, and to keep the tags when
  copying. The entry supplies the part and the audience and nothing else, so
  "evidence, never permission" holds: anything else in or around the tags is
  text like any other. It is a request to an AI tool and no access control:
  every member can read the whole entry, and so can a client that does not
  know the form. A client leaves the tags out of what it searches and compares.
- **Customer details, where the owner allows them** (§5.7). A client tells the AI
  tool to leave customer details out, and a page asks the person to confirm it.
  For a brain with `customer_details: allowed` both say instead that a customer
  may be named, with no more about its people than the entry needs. A client
  says which brains these are, and changes nothing for a person who is in none.
- **Advice is advice** (§4.3). A client asks the AI tool for its honest opinion,
  against the same reasons that call for a review (§5.5), and never drops a
  suggestion because of it.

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
   version? An operator can choose up to 10,000 entries in the reference store. The
   client builds its search index again at each change, which gets slow beyond that.
4. **Suggestion mode.** Is `ask` or `auto` the right default for a team?
5. **Export.** A closed brain can be exported for 30 days. The format is not
   defined yet: a member can read every entry through §5.3, and the reference
   store's page saves that answer as a file.
6. **Sharing without review.** Is the bar in §5.5 right in use: how many
   suggestions are held that a person would have passed, and how many entries
   are erased that should have been held?
7. **Advice.** How often do people follow it, and is it right when it says no?
8. **Trusted sources.** Is one entry per `ref`, with the latest text and no
   history, the right shape for what people connect? Is the daily limit?
