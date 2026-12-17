# hermes-brain-memory

**[Brain Memory](https://brainmemory.ai) provider for [Hermes Agent](https://hermes-agent.nousresearch.com)** — local-first, human-readable Markdown memory. Each Hermes profile has its own store. Choose `shared` at setup to use one `~/.brain/` with Claude Code, Codex, OpenCode, and OpenClaw, so Hermes remembers what your other agents learned, and vice versa.

Memories are plain Markdown files with YAML frontmatter (greppable, diffable, editable). They decay over time, strengthen with use (spaced reinforcement), and connect through an associative network with spreading activation. The model decides *what* to remember via explicit tools; the `brain` CLI scores recall deterministically.

**Zero pip dependencies** — this package and the provider it installs are Python stdlib only.

## Install

```bash
# 1. The brain CLI, 0.13.0 or later (tested with 0.13.0)
npm install -g brain-memory@0.13.0

# 2. This package + the provider
pip install hermes-brain-memory       # or: uv tool install / pipx install hermes-brain-memory
hermes-brain-memory install           # copies the provider into $HERMES_HOME/plugins/brain
```

## Upgrade

```bash
pip install --upgrade hermes-brain-memory
hermes-brain-memory install --force   # replaces the installed provider files
hermes gateway stop                   # ends the background process that still runs the old version
```

Upgrading the package alone does not change the provider Hermes loads; the second command does. Hermes starts its background process again when needed; if you run the gateway as a service, use `hermes gateway restart` instead.

## Activate

```bash
hermes config set memory.provider brain
hermes memory setup        # optional guided configuration
hermes memory status       # verify: "brain" should show as installed & available
```

Or set it directly in `$HERMES_HOME/config.yaml` (usually `~/.hermes/config.yaml`):

```yaml
memory:
  provider: brain
```

Only one external memory provider can be active at a time; Hermes' built-in MEMORY.md/USER.md memory keeps running alongside.

## Where memories live

Each Hermes profile has its own store in `$HERMES_HOME/brain/`, created on first use. Other profiles and other AI tools do not see it.

To share one memory with Claude Code, Codex, OpenCode, OpenClaw or your other Hermes profiles, run `hermes memory setup`, pick `brain` and choose `shared`, or put `"store": "shared"` in `$HERMES_HOME/brain.json`. Hermes then uses `~/.brain/`. Memories are not copied between the two stores. To use another folder, set `BRAIN_DIR` and leave `store` out of `brain.json`.

Upgrading: versions before 1.2.0 always used `~/.brain/`. A profile with a `brain.json` written by `hermes memory setup`, or a `brain-mirror.json`, keeps using it. If an upgraded profile starts empty, choose `shared`.

## What it does

| Lifecycle | Behavior |
|---|---|
| First turn | Adds the session notes to the conversation as quoted reference data, never to the system prompt: status line, pinned facts, procedural-skills index, relevant memory titles. Repeated after a compression or session switch |
| Pre-turn | Prefetches relevant memories for the user's message (background thread, non-blocking) |
| Tools | `brain_recall` (deterministic recall + full bodies + auto-reinforce), `brain_memorize` (validated store), `brain_reinforce` (spaced reinforcement by ID) |
| Pre-compression | Reminds the model to store un-memorized notable content before context is discarded |
| Session end | Appends a session entry to `contexts.json` in the store (last 100 kept) |
| Built-in memory writes | Mirrors MEMORY.md entries into the store as content-hash-deduplicated observations |
| Backup | A profile's own store is inside `$HERMES_HOME`; a shared `~/.brain` is declared via `backup_paths()`, so `hermes backup` covers both |

Cron jobs and subagents can recall and use the tools, but nothing is written automatically on their behalf.

The store belongs to one person: anyone who can message the agent, including in a group chat, can draw on and add to it. Use it with an agent only you can message.

No transcript dumping: `sync_turn` does lightweight in-memory topic tracking only. Nothing leaves the machine unless you enable Brain's own sync (Brain Cloud or a private Git remote).

## Installer commands

```bash
hermes-brain-memory install [--force]   # copy/update the provider (idempotent; --force overwrites)
hermes-brain-memory uninstall           # remove it ($HERMES_HOME/plugins/brain only; your memories are untouched)
hermes-brain-memory status              # install state, brain CLI, active memory.provider
```

`HERMES_HOME` (or `--hermes-home PATH`) selects the Hermes profile to install into; default `~/.hermes`.

## Configuration

Stored in `$HERMES_HOME/brain.json` (written by `hermes memory setup`); values in this file take precedence over the environment variables, which take precedence over the defaults.

| Key | Default | Env var | Description |
|---|---|---|---|
| `store` | `profile` | – | `profile`: this Hermes profile's own store in `$HERMES_HOME/brain/`. `shared`: `~/.brain/`, used together with your other AI tools and Hermes profiles |
| `project` | `hermes` | `BRAIN_PROJECT` | Project label for context-dependent recall |
| `top_recall` | `6` | `BRAIN_TOP_RECALL` | Max memories per recall (1–25) |
| `auto_reinforce` | `true` | `BRAIN_AUTO_REINFORCE` | Reinforce memories surfaced by `brain_recall` |
| `brain_bin` | `brain` | `BRAIN_BIN` | Path to the brain CLI |
| `sync_on_memorize` | `false` | `BRAIN_SYNC_ON_MEMORIZE` | Push each store to Brain Cloud / Git remote |

## Requirements

- [Hermes Agent](https://hermes-agent.nousresearch.com) (a version with pluggable memory providers)
- The `brain` CLI from the [`brain-memory`](https://www.npmjs.com/package/brain-memory) npm package
- Python 3.10+ — no pip dependencies

## Docs & source

- Brain Memory: [brainmemory.ai](https://brainmemory.ai)
- Source & full integration docs: [github.com/omelas-tech/brain](https://github.com/omelas-tech/brain) (`integrations/hermes/`)
- Hermes memory providers: [hermes-agent.nousresearch.com/docs/user-guide/features/memory-providers](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory-providers)

## License

MIT © Omelas
