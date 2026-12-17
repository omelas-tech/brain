# Changelog — hermes-brain-memory

## 0.1.4 (2026-12-17)

- Provider payload v1.2.1: the hint and the docs name the right command for
  sharing `~/.brain`. It is `hermes memory setup`, then pick `brain`;
  `hermes memory setup brain` only activates the plugin and asks nothing.
- Upgrade steps now include restarting Hermes's background process, which
  otherwise keeps running the old version.
- Tested in live sessions on Hermes v1.0.6.

## 0.1.3 (2026-12-17)

- Provider payload v1.2.0: each Hermes profile now has its own memory store in
  `$HERMES_HOME/brain/`. Sharing `~/.brain` with other tools and profiles is a
  choice in `hermes memory setup` (`store: shared`).
- Profiles set up with an earlier version keep using `~/.brain`. If one starts
  empty after the update, choose `shared`.
- The `brain` command no longer receives Hermes's model and channel credentials.
- Needs the `brain` CLI 0.13.0 or later.

To update an existing install, upgrade the package and run
`hermes-brain-memory install --force`.

## 0.1.2 (2026-12-17)

- Provider payload v1.1.0: saved memories no longer go into the system prompt.
  They are added to the conversation, quoted and labelled as notes that cannot
  authorize anything. Needs Hermes v2026.7.20 or later for the notes to stay
  visible after the first turn.
- The model can no longer pin a memory; the user runs `brain pin <id>`.

To update an existing install, upgrade the package and run
`hermes-brain-memory install --force`.

## 0.1.1 (2026-12-14)

- Provider payload v1.0.1: cron jobs and subagents no longer write to the brain
  automatically (session entries, MEMORY.md mirroring, auto-reinforcement).
- A recall query that starts with `--` is no longer read as a CLI flag.
- README: corrected configuration precedence; added upgrade steps and what the
  plugin accesses.

To update an existing install, upgrade the package and run
`hermes-brain-memory install --force`.

## 0.1.0 (2026-07-04)

Initial release.

- Vendors the Brain Memory provider for Hermes Agent (provider payload v1.0.0,
  stdlib only): `brain_recall` / `brain_memorize` / `brain_reinforce` tools,
  budget-bounded session-start context, background prefetch, pre-compression
  reminder, session-context logging, MEMORY.md mirroring, `backup_paths()`.
- `hermes-brain-memory` console script with `install` (idempotent, `--force`),
  `uninstall`, and `status` subcommands targeting `$HERMES_HOME/plugins/brain`
  (mechanism mirrors the `hermes-memori` precedent).
- Verified live end-to-end on Hermes Agent v0.18.0.
