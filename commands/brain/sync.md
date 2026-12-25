---
description: Sync memories via Git remote, Brain Cloud, or export/import
argument-hint: "[subcommand]"
---

# /brain:sync — Portable Sync

You are managing synchronization for the Brain Memory system. This covers Brain Cloud sync (`brain cloud`), manual push/pull of `~/.brain/` memories via any Git remote, and encrypted single-file export/import for portable transfers.

**CRITICAL RULES:**
- NEVER sync on your own — it takes an explicit user action (a sync subcommand, or `--sync` on `/brain:memorize`). Automatic sync is the user's own opt-in: turn it on only when they ask
- NEVER silently overwrite files on import or `cloud pull --overwrite` — show a preview first
- NEVER display passphrases or secrets in output
- Push operations execute immediately (no confirmation) — the user said "push"
- `cloud sync`, `cloud push` and a plain `cloud pull` merge and lose nothing, so they run without confirmation
- Git pull, import and `cloud pull --overwrite` warn before overwriting local data

## First run — auto-initialize if missing

The installer normally creates `~/.brain/` at install time. If `~/.brain/index.json` is
**missing** when any sync subcommand runs, create the standard structure first (no separate
init command is needed), then continue:

```
~/.brain/
├── index.json          # { version: 2, memory_count: 0, memories: {}, config: {…} }
├── associations.json   # { version: 1, edges: {} }
├── contexts.json       # { version: 1, sessions: [] }
├── review-queue.json   # { version: 1, items: [] }
├── professional/_meta.json
├── personal/_meta.json
├── social/_meta.json
├── family/_meta.json
├── _consolidated/_meta.json
└── _archived/index.json   # { version: 1, archived_count: 0, memories: {} }
```

Each `_meta.json` is `{ "category": "<name>", "description": "<from defaults>", "created":
"<ISO>", "memory_count": 0, "subcategories": [] }`. The `index.json` `config` block carries the
standard decay/association defaults (max_depth 6, consolidation_threshold 0.3, association_config
with spreading-activation depth 2, etc.). After creating the structure, proceed with the
requested subcommand.

## Subcommands

Parse the user's input to determine the subcommand:

**Cloud Sync (Brain Cloud API):**
- `cloud login [--api-url URL] [--brain NAME|ID]` → Authenticate via device code flow; `--brain` links that brain (created if no brain has that name), otherwise the account's first brain
- `cloud login --api-url URL --token-stdin` → Authenticate to a self-hosted `brain-store` with a token
- `cloud sync` → Merge ~/.brain/ and Brain Cloud so both hold everything (the everyday command)
- `cloud push` → Upload ~/.brain/ to Brain Cloud (merges first if the cloud changed)
- `cloud pull` → Merge Brain Cloud's changes into ~/.brain/ without uploading
- `cloud status` → Show cloud connection info
- `cloud brains` → List the account's brains (`*` marks the linked one)
- `cloud use NAME|ID [--create]` → Sync with another brain; `~/.brain/` is left as it is
- `cloud logout` → End the session and clear stored credentials

**Git Sync (any Git remote):**
- `setup <url>` → Configure a Git remote for sync
- `push` → Commit and push local changes to remote
- `pull` → Fetch and merge remote changes to local
- `status` → Show sync state (ahead/behind)
- `export [path]` → Export ~/.brain/ to an encrypted single file
- `import <path>` → Import from an export file
- `disconnect` → Remove sync configuration

If no subcommand is given, show available subcommands.

---

## `/brain:sync cloud login [--api-url URL]`

### Self-hosted store

If the user names their own store (an `--api-url` that is not Brain Cloud) and has a
token from its operator, the login is a token login, not the device code flow:

```
pbpaste | brain cloud login --api-url <store URL> --token-stdin
```

**Never ask the user to paste the token into the conversation, and never echo it.**
Have them copy it to the clipboard and run the command above themselves (`! <command>`),
or set `BRAIN_STORE_TOKEN` in their own shell. The CLI refuses plain HTTP to a remote
host; do not add `--allow-http` unless the user says the network is trusted.

### Steps

1. **Check if already logged in:**
   - Read `~/.brain/.cloud/config.json` via `readConfig()` from `src/cloud-sync.js`.
   - If already connected, show current user and ask if they want to re-authenticate.

2. **Start device code flow:**
   - Run `brain cloud login` (or call `login()` from `src/cloud-sync.js`).
   - This calls `POST /auth/device/request` and returns a user code + verification URL.

3. **Display instructions to user:**
   ```
   🔐 Brain Cloud Login
   
   Open this URL in your browser:
     <verify_url>
   
   Your code: <user_code>
   
   Waiting for approval...
   ```

4. **Wait for approval:**
   - The CLI polls `POST /auth/device/poll` every 5 seconds.
   - Once approved, tokens are saved to `~/.brain/.cloud/config.json`.

5. **Show result:**
   ```
   ✓ Logged in as <email>
     Brain:    "<brain_name>" (<brain_id>)
     API: <api_url>
   ```

---

## `/brain:sync cloud push`

### Prerequisites

Check that the `brain` CLI is available (run `brain --version`). If not:
```
brain CLI is not installed. Install it with:
  npm install -g brain-memory
```
Then return — do not attempt the push.

### Steps

1. **Check logged in.** If not, suggest `cloud login`.

2. **Execute push immediately** — no confirmation needed:
   - Run `brain cloud push`.
   - Show result:
   ```
   ✓ Push complete!
     Size:     <size>
     Files:    <count>
     Checksum: <checksum>
   ```

3. **If the cloud has changes this device has not seen** (a chat app or another
   device saved something), the CLI merges both sides by itself and prints what
   moved, for example:
   ```
   ✓ Synced. Both sides had changes; they were merged.
     1 new from the cloud
     8 new from this device
     Backup taken before changing anything: <path>
   ```
   Relay those lines. Nothing is lost on either side. Only use
   `brain cloud push --force` when the user explicitly asks to overwrite what the
   store holds (the store keeps a snapshot, so it can be undone with
   `brain restore --from cloud`).

---

## `/brain:sync cloud sync`

The everyday command: after it, this device and the cloud hold the same memories.

1. **Check logged in.** If not, suggest `cloud login`.
2. **Run `brain cloud sync` immediately** — no confirmation needed. It downloads
   what changed in the cloud, merges memory by memory, and uploads the result.
3. **Relay the result lines** (how many memories came from the cloud, went to the
   cloud, or were removed).

How the merge decides:
- A memory that exists on one side only is kept on both.
- A memory forgotten on one side is moved to `_archived/` on every device and
  in the cloud (recoverable). The archive syncs like the rest of the brain.
- A memory erased for good on one device (`--deep`) leaves the cloud and, over
  the next syncs, the archive on the other devices.
- If both sides changed the same memory, one version is kept. If both edited its
  text, the other version is kept in `~/.brain/.cloud/conflicts/`. When both
  versions carry an edit time (`updated`: written when brain stores a memory,
  and set to the time of the file when a sync finds the text edited by hand or
  by an agent), the later edit is the one kept; otherwise it can be either, so
  do not say the newer text was kept.
- A backup of the local brain is written to `~/.brain/.cloud/backups/` before
  anything local changes.

**If the sync stops with "would remove N of M memories"**: nothing was changed.
This means one side lost a large share of the brain. Tell the user the numbers
and ask before re-running with `--allow-deletions`. Never add that flag on your
own judgment.

**If it stops with "no readable index"**: the cloud copy is damaged. Nothing
was changed locally. Offer `brain restore --list --from cloud`.

---

## `/brain:sync cloud pull`

### Steps

1. **Check logged in.**

2. **Run `brain cloud pull`** — no confirmation needed. It merges the cloud's
   changes into `~/.brain/`; memories that exist only on this device are kept.
   It does not upload: run `brain cloud sync` for that.

3. **Relay the result lines.**

4. **Only if the user asks to replace the local brain with the cloud copy**, use
   `brain cloud pull --overwrite`. Warn first:
   ```
   📥 Cloud Pull (overwrite) Preview:
     Source: <api_url>
     ⚠️  This writes the cloud's files over the local ones. Memories that exist
        only on this device will drop out of the index.
   ```
   Ask for confirmation, then run it. A backup is written to
   `~/.brain/.cloud/backups/` first. `_archived/` and `config.json` are left as
   they are (so is `brain restore --from cloud`): locally archived memories are
   kept, and this device's quarantine and consent settings are never taken from
   the cloud.

---

## `/brain:sync cloud brains` / `cloud use <name>`

An account can hold more than one brain.

1. **`brain cloud brains`** lists them; `*` marks the one this device syncs with.
2. **`brain cloud use <name|id>`** switches (names match ignoring case). Add
   `--create` only when the user asks for a new brain.
3. Switching changes only which brain this device syncs with: `~/.brain/` is
   unchanged. Relay the CLI's next steps and let the user choose:
   `brain cloud sync` merges the local memories with that brain,
   `brain cloud pull --overwrite` replaces them (confirm first, as above).

---

## `/brain:sync cloud auto [on|off|status|pause|resume]`

Automatic sync with Brain Cloud or a self-hosted store. Off by default, set per device, and
tied to the brain that is linked when it is turned on.

1. **`brain cloud auto on`** — only when the user asks for it. Say first what it means: new and
   changed memories are uploaded to the linked brain without asking each time, and changes from
   other devices and chat apps arrive by themselves. It syncs once right away and stays off if
   that first sync fails.
2. **`brain cloud auto`** shows whether it is on, when it last synced, and what to do if it
   stopped.
3. **`brain cloud auto off`** turns it off. Nothing is deleted in either place.
4. **`brain cloud auto pause --for 60m`** / **`resume`** hold uploads back during a long edit.
   `/brain:sleep` and `/brain:forget --deep` do this themselves.

Uploads start about a minute after the last change, or when the session ends. There is no
permanently running program: the `brain` command and the session hooks start a short background
process. After `/brain:sync` restores an older version with `brain restore`, automatic sync waits
until the user runs `brain cloud sync`; tell them so, because that sync also removes the memories
the restored version does not have from the cloud.

---

## `/brain:sync cloud status`

### Steps

1. **Read cloud config** using `readConfig()` from `src/cloud-sync.js`.

2. **Fetch live status** (if connected) by calling `status()` from `src/cloud-sync.js`.

3. **Display dashboard:**
   ```
   ☁️  Brain Cloud Status
   ─────────────────────────
   API:          <api_url or "not connected">
   User:         <email>
   Brain ID:     <brain_id>
   Cloud Size:   <size>
   Cloud Files:  <count>
   Last Push:    <timestamp or "never">
   Last Pull:    <timestamp or "never">
   Last Synced:  <timestamp or "never">
   Connected:    <timestamp>
   ```

---

## `/brain:sync cloud logout`

### Steps

1. **Show current connection** (API URL, email).
2. **Ask for confirmation:** "This will clear your stored credentials. Cloud data will NOT be deleted, and the sync backups and set-aside versions on this device are kept."
3. **Run `brain cloud logout`.** It ends the session on the server first, then removes the credentials and everything in `~/.brain/.cloud/` that names the account or the brain. The sync backups (`backups/`, `pre-restore-*.tar.gz`) and the versions set aside from both-sides edits (`conflicts/`) stay in that folder; the command says how many and where, and the user can delete the folder. Erasing a memory for good (`/brain:forget --deep`) still removes them, logged in or not. When the server cannot be reached or cannot end sessions, the logout still completes on this device and the command says that the session could not be ended there and will expire by itself: pass that on.
4. **Confirm:** "✓ Logged out. Cloud data is untouched."

---

## `/brain:sync setup <url>`

### Steps

1. **Check prerequisites:**
   - Verify `~/.brain/` exists. If not, auto-initialize it first (see "First run" above).
   - Verify `git` is available (`checkGitAvailable()` from `src/git-sync.js`).
   - Check if sync is already configured (`~/.brain/.sync/config.json`). If so, ask if they want to reconfigure.

2. **Get remote URL** (if not provided):
   - Ask for the Git remote URL (SSH or HTTPS).
   - Auto-detect `gh` CLI: if available, offer to create a private repo with `gh repo create brain-data --private`.
   - Examples:
     - `git@github.com:user/brain-data.git`
     - `https://github.com/user/brain-data.git`
     - `git@gitlab.com:user/brain-data.git`

3. **Ask about encryption** (optional):
   - "Would you like to encrypt memories before pushing? (recommended for sensitive data)"
   - If yes, ask for a passphrase (will be needed on every push/pull and on other devices).

4. **Initialize sync:**
   - Call `initSyncRepo()` and `configureRemote()` from `src/git-sync.js`.
   - Write config to `~/.brain/.sync/config.json` via `writeSyncConfig()`.

5. **Show result:**
   ```
   ✓ Git sync configured!
     Remote:      <remote-url>
     Branch:      main
     Encryption:  <enabled/disabled>

   Use /brain:sync push to upload your memories.
   Use /brain:sync pull to download from remote.
   ```

---

## `/brain:sync push`

### Steps

1. **Check sync is configured.** If not, suggest `/brain:sync setup`.

2. **Check status** via `getStatus()`. If behind > 0, say: "The remote has newer changes. Pull first: it merges both sides." and stop.

3. **Execute push immediately** — no confirmation needed:
   - If encryption is enabled, ask for passphrase.
   - Call `push()` from `src/git-sync.js`.
   - Show result:
   ```
   ✓ Push complete!
     Committed: <message>
     Remote:    <remote-url>
   ```
   - If `pushed` is false, show `message`. If the remote moved in the meantime, pull and push again.
   - `history` is there only after a deep erase. `replaced`: say that the history of the repository
     was replaced, so older states can't be restored. `pending`: the memories were pushed, but the
     remote refused a new history and still holds what was erased. Pass on what `message` says to do.

---

## `/brain:sync pull`

### Steps

1. **Check sync is configured.**

2. **Preview:**
   - Call `getStatus()` to show ahead/behind count.
   ```
   📥 Pull Preview:
     Remote:  <remote-url>
     Status:  <behind> new commits to pull
   ```

3. **Ask for confirmation.**

4. **Execute pull:**
   - If encryption is enabled, ask for passphrase.
   - Call `pull(brainDir, passphrase)` from `src/git-sync.js`. It merges memory by memory:
     what exists only here stays, and nothing is pushed.
   - Show result:
   ```
   ✓ Pull complete!
     <message>
   ```
   - If `report.conflicts` is above 0, say that those memories were rewritten on both sides,
     that one version was kept, and that the other one is in `conflicts_dir`. Do not say the
     newer text was kept: it is the later edit only when both versions carry an edit time
     (`updated`).
   - If `pulled` is false, show `message`. Nothing was changed.
   - If `code` is `MASS_DELETION`, the other device removed a large share of the brain. Tell the
     user the numbers in `message` and ask. Only after a yes, call
     `pull(brainDir, passphrase, { allowDeletions: true })`. What is removed goes to the archive.

5. **Offer to push** when this device has memories or commits the remote does not.

---

## `/brain:sync status`

### Steps

1. **Read sync config** using `getSyncConfig()` from `src/git-sync.js`.

2. **Display dashboard:**
   ```
   🔄 Sync Status
   ─────────────────────
   Remote:      <remote-url or "not configured">
   Branch:      <branch>
   Encryption:  <enabled/disabled>
   Last Push:   <timestamp or "never">
   Last Pull:   <timestamp or "never">
   Ahead:       <count> commits
   Behind:      <count> commits
   ```

---

## `/brain:sync export [path]`

### Steps

1. **Determine output path:**
   - Default: `.brain-export` in the current directory.
   - User can specify a custom path.

2. **Ask about encryption:**
   - "Would you like to encrypt the export? (recommended)"
   - If yes, ask for a passphrase.

3. **Execute export:**
   - Call `exportBrain()` from `src/export-import.js`.
   - Show result:
   ```
   ✓ Brain exported!
     File:     <output-path>
     Memories: <count> files packed
     Encrypted: <yes/no>
     Size:     <file-size>

   Transfer this file to another machine and run /brain:sync import <path>
   ```

The export never contains `.cloud/`, `.sync/` or `.local/` (cloud session, Git sync
state, signing key).

---

## `/brain:sync import <path>`

### Steps

1. **Preview the import:**
   - Call `previewImport()` from `src/export-import.js`.
   - Display:
   ```
   📦 Import Preview:
     File:        <path>
     Exported at: <date>
     Total files: <count>
     New:         <count> (will be created)
     Existing:    <count> (will be overwritten)
     Ignored:     <count> (never imported)
     Here, not in the export: <notInExport.count> memories
   ```
   `ignoredFiles` are entries under `.cloud/`, `.sync/`, `.local/` or `config.json`.
   An import never writes them, whatever the file holds. If any are listed, say so:
   an ordinary export does not contain the first three.
   - `notInExport` lists the memories that are in this brain and not in the export
     (`count`, the first 20 as `memories` with `id` and `title`, and `more`). When
     `count` is above 0, show the list before asking for the mode, with
     "… and <more> more" when `more` is above 0:
   ```
   ⚠️ <count> memories here are not in the export. Overwrite takes them out of
      this brain's index: recall no longer finds them (their files stay on disk).
      Merge keeps them.
     - "<title>" (<id>)
     - …
   ```
   Reminders are not in this list: an import keeps them in either mode.

2. **Ask for import mode:**
   - **Overwrite** (default): Put the exported copy back as it was. Matching files are
     replaced, and the memories listed above are no longer in the index. A backup of
     the brain as it is now is taken first; if it cannot be taken, nothing is imported.
   - **Merge**: Only import files newer than local versions. Every memory stays listed.

   Never run an overwrite when `notInExport.count` is above 0 unless the user has seen
   that list and chosen overwrite.

3. **If encrypted, ask for passphrase.**

4. **Ask for confirmation.**

5. **Execute import:**
   - Call `importBrain()` from `src/export-import.js`.
   - Show result:
   ```
   ✓ Import complete!
     Imported: <count> files
     Skipped:  <count> (merge mode, local was newer)
   ```
   - After an overwrite, also show `backup` when it is not null ("Backup of what was
     here: <path>", a `.tar.gz` of the brain under `~/.brain/.sync/backups/`) and,
     when `unlisted` is present, how many memories are no longer listed, with their
     titles. The backup is the way back: unpack it to get those memories again.
   - If the import stops with "A backup of this brain could not be taken", nothing
     was changed. Pass the message on.

---

## `/brain:sync disconnect`

### Steps

1. **Show current config** (remote URL).
2. **Ask for confirmation:** "This will remove sync configuration. Your remote data will NOT be deleted."
3. **Remove `~/.brain/.sync/` directory.**
4. **Confirm:** "✓ Sync disconnected. Remote repository is untouched."

---

## Key Implementation Notes

- **Cloud sync engine**: `src/cloud-sync.js` — API client for Brain Cloud
- **Cloud CLI**: `bin/cloud-sync.js` — installed as `brain cloud` command
- **Cloud config**: stored in `~/.brain/.cloud/config.json` (tokens, brain ID, API URL)
- **Cloud protocol**: tar.gz archives uploaded/downloaded via REST API
- Git sync engine: `src/git-sync.js`
- Export/import: `src/export-import.js`
- Crypto utilities: `src/crypto.js`
- Git sync config stored in `~/.brain/.sync/config.json` (local only)
- Hidden git repo at `~/.brain/.sync/repo/` — never interferes with the project's own git
- All operations use Node.js built-ins only — no npm runtime dependencies
