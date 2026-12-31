# Self-hosting Brain

Run your own store, and optionally your own MCP connector in front of it, so
that every agent you use reaches memory that lives on a machine you control.
Nothing here needs a Brain Cloud account.

There are two pieces, and you can stop after the first.

| Piece | What it gives you | Needs |
|---|---|---|
| **`brain-store`** | Sync between your machines with `brain cloud sync`, `push` and `pull` | Node.js 18+, or Docker |
| **The connector** | The same brain inside MCP-only hosts: Claude.ai, ChatGPT, goose and others | Docker, two DNS names, ports 80 and 443 |

The store never reads your memories. It keeps each brain as one archive, exactly
as the client sent it. The interface is documented in [CONTRACT.md](CONTRACT.md).

## 1. The store by itself

```bash
npx -p brain-memory brain-store user add alice     # prints alice's token, once
npx -p brain-memory brain-store serve               # http://127.0.0.1:8787
```

From a checkout of this repository, use `node store/bin/brain-store.js` in place
of `npx -p brain-memory brain-store`.

On each machine that should share the brain:

```bash
pbpaste | brain cloud login --api-url https://store.example.com --token-stdin
brain cloud push      # from the machine that has the memories
brain cloud sync      # on the others, and from then on everywhere
```

`--token-stdin` keeps the token out of your shell history. `--token TOKEN` and
the `BRAIN_STORE_TOKEN` environment variable also work.

The server speaks plain HTTP and binds to `127.0.0.1`. To reach it from other
machines, put a TLS-terminating reverse proxy in front of it; the Compose setup
below does that for you. The `brain` CLI refuses to send a token over plain HTTP
to another host unless you pass `--allow-http`.

### Pushing from two machines

An upload is conditional: it names the archive it started from, so a machine that
has not seen another's changes can never overwrite them by accident. When that
happens, the CLI merges instead of refusing:

```
The cloud has changes this device has not seen. Merging both sides...

✓ Synced. Both sides had changes; they were merged.
```

`brain cloud sync` does the same on any machine, in either direction. The store
keeps the last five archives it replaced, and the first of each of the last 14
days, so even `brain cloud push --force` can be undone: `brain restore --list --from cloud`, then
`brain restore --to <version> --from cloud`.

To sync without thinking about it, run `brain cloud auto on` on each machine.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `STORE_DATA_DIR` | `~/.brain-store` | Where users and archives live |
| `STORE_HOST`, `STORE_PORT` | `127.0.0.1`, `8787` | Bind address |
| `STORE_ENCRYPTION_KEY` | unset | 32 bytes, hex or base64. Turns on encryption at rest. Make one with `brain-store keygen` |
| `STORE_MAX_UPLOAD_MB` | `50` | Largest archive accepted |
| `STORE_MAX_USER_MB` | `0` | Storage per user; `0` is unlimited |
| `STORE_TRUST_PROXY` | unset | Set to `1` behind a reverse proxy, so rate limits see the real client address |
| `STORE_QUIET` | unset | Set to `1` to silence the request log |

Users:

```bash
brain-store user add <name> [--email E]   # create; prints the token once
brain-store user list
brain-store user rotate <name>            # new token; the old one stops working at once
brain-store user remove <name> [--purge]  # --purge also deletes their brains
```

Run one server process per data directory. The lock that makes conditional
uploads safe lives inside the process.

## 2. Store and connector with Docker Compose

This runs the store, the connector and [Caddy](https://caddyserver.com), which
obtains TLS certificates by itself.

1. Point two DNS names at the host, for example `store.example.com` and
   `mcp.example.com`, and open ports 80 and 443.
2. Configure:

   ```bash
   cd store/deploy
   cp env.example .env
   docker compose run --rm store keygen     # paste into STORE_ENCRYPTION_KEY
   openssl rand -hex 32                     # paste into CONNECTOR_STATE_KEY
   ```

   Fill in the two domain names as well.
3. Start it, and create a user:

   ```bash
   docker compose up -d --build
   docker compose exec store node store/bin/brain-store.js user add alice
   ```

4. Connect a client. In any MCP host, add the server `https://mcp.example.com/mcp`.
   For example:

   ```bash
   claude mcp add --transport http brain https://mcp.example.com/mcp
   ```

   The host opens a sign-in page served by your connector. Paste the token from
   step 3. The CLI on your own machines uses `https://store.example.com` with the
   same token, as in part 1.

The connector is stateless in the sense that matters: it holds no memories of
its own. At login it pulls the user's brain from the store into memory, answers
recall from that copy, writes changes back, and discards the copy after fifteen
idle minutes or when the session ends.

It uploads after every write, without being asked. When its copy is older than
120 seconds (`CONNECTOR_REPULL_TTL_MS`; `0` turns this off), the next request
checks the store and downloads the brain again if it changed. If the store
changed between the connector's download and its upload, the connector discards
its copy, downloads the current brain, applies the same write again and uploads.

## 3. Signing in through your organisation's identity provider

For more than a handful of people, issuing tokens by hand does not scale. The
store can instead accept ID tokens from an OpenID Connect issuer you already run:
Microsoft Entra, Google Workspace, Keycloak, Okta. People sign in with their work
account, and the store creates their user and first brain the first time it sees
them. Static tokens keep working alongside, which is how the `brain` CLI still
connects (`brain-store user rotate <oidc user id>` issues one for an OIDC user).

1. Register an application with your identity provider. Its redirect URI is
   `https://mcp.example.com/oidc/callback`. Note the issuer URL and the client id.
2. Configure the store and the connector with the same issuer and client id:

   | Store | Connector |
   |---|---|
   | `STORE_OIDC_ISSUER` | `OIDC_ISSUER` |
   | `STORE_OIDC_AUDIENCE` (the client id) | `OIDC_CLIENT_ID` |
   | `STORE_OIDC_ALLOWED_DOMAINS`, `STORE_OIDC_ALLOWED_EMAILS` | `OIDC_ALLOWED_DOMAINS`, `OIDC_ALLOWED_EMAILS` |
   | | `CONNECTOR_IDP=oidc` |
   | | `OIDC_CLIENT_SECRET`, if your provider issues one |
   | | `OIDC_SCOPES` (default `openid email profile offline_access`) |
   | | `OIDC_AUTH_PARAMS`, extra query parameters for the sign-in request |

3. Provider notes:
   - **Microsoft Entra:** use the tenant-specific issuer,
     `https://login.microsoftonline.com/<tenant id>/v2.0`. Everyone in that tenant
     can then sign in; no allow-list is needed.
   - **Google:** the issuer `https://accounts.google.com` gives tokens to anyone
     with a Google account, so the store refuses to start without an allow-list.
     Set `STORE_OIDC_ALLOWED_DOMAINS` to your Workspace domain. Google does not
     accept the `offline_access` scope: set `OIDC_SCOPES=openid email profile` and
     `OIDC_AUTH_PARAMS=access_type=offline&prompt=consent`.
   - Allow-lists match an address only when the provider marks it verified, or
     match Google's hosted-domain claim.

Only RS256 and ES256 signatures are accepted. The token's issuer, audience,
expiry and nonce are all checked, and the issuer must be reached over HTTPS.

This path is tested against a mock issuer that signs real tokens. It has not yet
been exercised against each real provider; expect to adjust scopes and parameters
for yours, and please report what you had to change.

## 4. Shared brains for a team

Off by default. A shared brain has members, and holds short entries that each
member chose to share. An AI tool can suggest an entry; it lands in that
person's own inbox, and the person shares it, on a page the store serves
(or lets their tools share without asking, see "Sharing without review" below). [SHARED-BRAINS.md](SHARED-BRAINS.md) is the specification and
[SHARED-BRAINS-DESIGN.md](SHARED-BRAINS-DESIGN.md) says how this store does it.

It needs section 3: the store has to know that a person signed in themselves,
and when. A token you issued by hand cannot share anything, and the store
refuses to start with shared brains on and no identity provider.

1. At your identity provider, add a second redirect URI to the application from
   section 3: `https://store.example.com/team/callback`. Use the same
   application, so that a person is the same user in the connector and on the
   page.
2. Set at the store:

   | Variable | |
   |---|---|
   | `STORE_SHARED_BRAINS=1` | The switch |
   | `STORE_PUBLIC_URL=https://store.example.com` | Where people open the store. The Team page is at `/team` |
   | `STORE_OIDC_CLIENT_SECRET` | Only if your provider requires one for this application |
   | `STORE_TEAM_AUTH_PARAMS` | Extra query parameters for the page's sign-in request |
   | `STORE_OIDC_EMAIL_TRUSTED=1` | Only if your provider sends no `email_verified` claim and you know every address it sends belongs to that person |

   and at the connector `CONNECTOR_TEAM_TOOLS=1` and
   `BRAIN_TEAM_PAGE_URL=https://store.example.com/team`. In the Compose setup,
   set `STORE_SHARED_BRAINS=1` and `CONNECTOR_TEAM_TOOLS=1` in `.env`; the two
   addresses follow from `STORE_DOMAIN`.
3. Each person opens the Team page and signs in. An owner creates a shared
   brain and invites people by address. The store sends no email: the page
   shows a link once, and the owner passes it on. Creating or joining the
   first shared brain switches team memory on for that person's AI tools
   (before 0.29.0, each person switches it on there). They can switch it off
   on the same page at any time, and an earlier choice stays as it is.

In a coding agent with the local plugin, `/brain:team` searches a shared brain
or suggests an entry, once the agent is connected to your connector.

**The sign-in time.** The page asks your provider when the person signed in
(the `auth_time` claim) and gives no session without it. Sharing works for 12
hours after that; then the page asks the person to sign in again.

- **Microsoft Entra:** `auth_time` is an optional claim. Add it to the ID token
  under the application's token configuration.
- **Google:** the claim is sent only when the client has session age claims
  enabled in its settings.
- **Keycloak:** works with the default client settings, as reported for 26.8.4
  on [issue 7](https://github.com/omelas-tech/brain/issues/7). The client needs
  the `basic` client scope with its `auth_time` mapper, which it has by default.
- **Okta and others:** not checked. If sign-in ends with a message about
  `auth_time`, your provider did not send it.

Our own tests use a mock issuer that signs real tokens, not each real provider.
Please report what you had to change.

**Who can do what.** Anyone who can sign in can create a shared brain (up to 5)
and invite up to 20 members. An invitation works only for an account whose
verified address is the one the owner entered. Removing a store user
(`brain-store user remove`) takes them out of every shared brain and deletes
their undecided suggestions; what they shared stays, shown as from "Former
member". A shared brain whose owner was removed becomes read-only, any
contributor can take it over on the page, and after 30 days without an owner
it is deleted.

**Sharing without review** (since 0.19.0). Normally a person reads every entry before their
teammates' AI tools can. A shared brain's owner can allow members to skip that,
on the page of the shared brain, and each member then decides for themselves.
It is off until both have said yes, no AI tool can switch it on, and either can
end it at once. Entries shared this way are marked "shared by AI, not reviewed".
Suggestions that resemble an entry, or read like instructions or a permission,
still wait. The person whose tool shared an entry can erase it, and the owner
can erase all of them from a chosen moment on. Text a teammate's AI tool has
already read stays in that chat.

There is nothing to set at the server. The store and the connector must both be
0.19.0 or newer: with an older connector, every suggestion waits as before.

**Your AI tool's advice** (since 0.20.0). With each suggestion the AI tool can say
whether it would share it, and why. The page shows that next to the text. It
comes from the tool that wrote the suggestion, not from a second model, and you
decide.

**Trusted sources** (since 0.20.0). The owner of a shared brain can let a program
keep its own entries there, for example your meeting notes or a status page. On
the page of the shared brain, under **Trusted sources**, give it a name and copy
its key. The program then sends one request per text:

```bash
curl -X POST https://store.example.com/api/team/source/entries \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"ref":"status-acme","title":"Acme","text":"Waiting for their signature."}'
```

- `ref` is your own name for the thing. The same `ref` again updates that entry,
  so a status that changes every half hour stays one entry.
- To take one back, send `{"ref":"status-acme"}` to `/api/team/source/entries/remove`.
  `GET /api/team/source` lists what the source has.
- An entry holds 2,000 characters, so send a summary and not a whole transcript.
- A source reaches only its own entries. The owner can stop it at once, or remove
  it together with everything it added.
- **What it reads may come from outsiders.** Nobody reads these entries first, and
  the sender of an email can write what your mail program passes on. Text that
  reads like instructions or a permission, or that is about a person's health,
  beliefs, identity or record (since 0.27.0), waits for the owner, but that check
  compares patterns and can miss things. Entries are marked with the name of the
  source, for people and for AI tools.

We provide the key and these routes, no reader for a mail or meeting service.

**Customer details** (since 0.26.0). AI tools are told to keep customer details
out of what they suggest, and the page asks you to confirm an entry has none.
If your team's work is about its customers, the owner of a shared brain can
allow them there, on the page of the shared brain under **Customer details**.
AI tools are then told that an entry in that shared brain may name a customer
and say where the work with it stands, with no more about the people there than
the entry needs, and the confirmation on the page says the same. Passwords and
sensitive personal information stay out as before.

- It is a setting of one shared brain, off until its owner allows it, and a new
  owner has to allow it again. Other shared brains keep the usual rule.
- The store checks nothing because of it. It is your team's decision about what
  its members may share with each other, and every member and their AI tools
  can read such an entry.
- Trusted sources were never asked to leave customers out, so this changes
  nothing for them.

There is nothing to set at the server. The store and the connector must both be
0.26.0 or newer: with an older connector, AI tools are told to leave customer
details out as before. Apps keep the wording they read when they connected, so
reconnect an app, or start a new session, after the owner changes this.

**A part for a named audience** (since 0.26.0). Sometimes the whole team may
read something, but only some people outside it may be told, for example when a
customer tells you about a plan and asks you to keep it from other customers.
Mark that part in the entry:

```
Acme moves to the new billing module in spring.
<confidential audience="Acme only">It also plans to change its payment provider.</confidential>
```

When an AI tool finds such an entry, the connector tells it that the part is for
that audience: it shows the part to its user and says who it is for, leaves it
out of what it writes for anyone else unless the user says otherwise, and keeps
the tags when it copies the text.

- Write it exactly like this: `audience` only, up to 80 characters, on one line.
  A tag with anything else in it, such as a note, is treated as ordinary text.
- A person, an AI tool or a trusted source can write it. Nobody approves it
  separately.
- **It is a request to an AI tool, not a lock.** Every member can read the whole
  entry on the page and in their AI tool, and an AI tool can get it wrong. For
  something only some members may read, use a separate shared brain.
- The connector must be 0.26.0 or newer. An older one shows the tags as text and
  says nothing about them.

**Limits.** Set these at the store if the defaults do not fit:

| Variable | Default | |
|---|---|---|
| `STORE_SHARED_SUGGESTIONS_PER_DAY` | 10 | Suggestions per person in 24 hours, 1 to 200 |
| `STORE_SHARED_SOURCE_WRITES_PER_DAY` | 200 | Texts per trusted source in 24 hours, 1 to 10,000. Unchanged texts do not count |
| `STORE_SHARED_ENTRIES` | 1,000 | Current entries in one shared brain, 1 to 10,000 (since 0.21.0). Trusted sources can fill half of them |

An update to an entry does not count as a new one. A large shared brain costs time
at each change, because the connector then builds its search index again and
answers nobody while it does. On a laptop that took about 0.2 seconds with 1,000
entries, 1 with 5,000 and 2 with 10,000; a small server needs longer. If you lower
the number later, nothing is removed: a shared brain above it takes no new entries
until it is below it again.

## Updating

- **The store by itself:** stop it, then start it with
  `npx -p brain-memory@latest brain-store serve`. Without `@latest`, npx can
  reuse the version it already downloaded.
- **Docker Compose:** `git pull` in the repository, then
  `docker compose up -d --build` in `store/deploy`. That rebuilds the store and
  the connector together.

The data directory stays as it is. Copy it first all the same (next section).

## Backups

Everything is under the store's data directory (the `store-data` volume in
Compose): `users.json` and `brains/`, and with shared brains also `team/` and
`removed-users/`. Copy that directory. With encryption at
rest switched on, a copy is useless without `STORE_ENCRYPTION_KEY`, so keep the
key somewhere separate from the backups, and do not lose it.

## What to know before you expose this to the internet

- **TLS is not optional.** Tokens are bearer credentials. The Compose setup
  terminates TLS in Caddy; if you use another proxy, do the same.
- **Tokens are stored hashed** (SHA-256 of 256 random bits). A stolen
  `users.json` does not yield usable tokens. A token shown by `user add` cannot
  be shown again; rotate it if it is lost.
- **Encryption at rest protects a stolen disk or backup, not a compromised
  server.** The server holds the key while it runs. This is server-side
  encryption, not end-to-end encryption. With a key set, shared brains'
  entries and suggestions are encrypted the same way. The names of
  shared brains, who belongs to them, invited addresses, and the record of
  who did what are not.
- **The connector holds plaintext working copies while a user is active.** In
  the Compose setup they live on a memory-backed filesystem and are never written
  to disk.
- **Failed logins are rate limited** by client address, at the store and at the
  connector's sign-in endpoint.
- **Remove a store user to revoke store access.** For an OIDC user, removal
  blocks that issuer and subject from signing in again, including with a fresh
  ID token. The block survives restarts and `--purge`. Preserve the
  `blocked-oidc/` directory in store backups. For OIDC accounts removed before
  upgrading, run `brain-store user remove <oidc user id>` again to record the
  block. Token rotation revokes just the previous static token. Already-issued
  connector access tokens may remain usable until expiry.

Report security problems privately: see [SECURITY.md](../SECURITY.md).

## Checking your deployment

The conformance suite is a black-box test of the contract. Create a disposable
user, then:

```bash
STORE_URL=https://store.example.com STORE_TOKEN=bst_… node --test store/conformance/
```

It overwrites the brain it works on. Do not point it at a user whose memories
you want to keep.
