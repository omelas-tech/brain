# Brain Memory provider for Hermes Agent

Backs Hermes Agent's memory slot with [Brain Memory](https://brainmemory.ai) — a local-first, human-readable Markdown memory store. Each Hermes profile has its own; you can choose to share `~/.brain/` with Claude Code, Codex, OpenCode, and OpenClaw. Memories decay, strengthen with use, and connect through an associative network — the model decides *what* to remember; the `brain` CLI handles the plumbing deterministically.

## Requirements

- The `brain` CLI, 0.13.0 or later: `npm install -g brain-memory@0.13.0` (the version this release was tested with)
- Python 3.10+ (no pip dependencies)

## Setup

1. Copy this directory to `$HERMES_HOME/plugins/brain/` (usually `~/.hermes/plugins/brain/`).
2. Activate it:

```bash
hermes memory setup        # guided
```

or in `~/.hermes/config.yaml`:

```yaml
memory:
  provider: brain
```

3. Verify: `hermes memory status`

## Where memories live

Each Hermes profile has its own store in `$HERMES_HOME/brain/`, created on first use. Other profiles and other AI tools do not see it.

To share one memory with Claude Code, Codex, OpenCode, OpenClaw or your other Hermes profiles, run `hermes memory setup`, pick `brain` and choose `shared`, or put `"store": "shared"` in `$HERMES_HOME/brain.json`. Hermes then uses `~/.brain/`. Memories are not copied between the two stores. To use another folder, set `BRAIN_DIR` and leave `store` out of `brain.json`.

Upgrading: versions before 1.2.0 always used `~/.brain/`. A profile with a `brain.json` written by `hermes memory setup`, or a `brain-mirror.json`, keeps using it. If an upgraded profile starts empty, choose `shared`.

## What it does

| Lifecycle | Behavior |
|---|---|
| First turn | Adds the session notes to the conversation as quoted reference data, never to the system prompt: status line, pinned facts, procedural-skills index, relevant memory titles. Repeated after a compression or session switch |
| Pre-turn | Prefetches relevant memories for the user's message (background thread) |
| Tools | `brain_recall` (recall + auto-reinforce + full bodies), `brain_memorize` (validated store), `brain_reinforce` |
| Pre-compression | Reminds the model to store un-memorized notable content before context is discarded |
| Session end | Appends a session entry to `contexts.json` in the store (last 100 kept) |
| Built-in memory writes | Mirrors MEMORY.md entries into the store as deduplicated observations |

Cron jobs and subagents can recall and use the tools, but nothing is written automatically on their behalf: no session entry, no mirroring, no automatic reinforcement.

## What it accesses

- **Runs the `brain` CLI as a subprocess.** You install it separately (`npm install -g brain-memory@0.13.0`); this plugin does not install, pin, or update it. The CLI gets the variables it needs to start, find its store and sync (such as `PATH`, `HOME`, proxy and SSH agent settings, and Brain's own `BRAIN_*`), not your model or channel credentials.
- **Reads and writes its store**: `$HERMES_HOME/brain/` by default. Only if you choose `shared` or set `BRAIN_DIR` is it outside `$HERMES_HOME`; `~/.brain/` is then shared with your other AI tools and every Hermes profile that chose it. It also writes `brain.json` and `brain-mirror.json` in `$HERMES_HOME`.
- **Adds memories to the model's context**, so your model provider receives them: pinned memories and titles on the first turn, relevant memories before each turn, and whatever `brain_recall` returns.
- **Stores automatically** a session entry (session ID, times, up to 12 topic words from your messages, memory IDs) and a copy of entries added to Hermes's built-in MEMORY.md/USER.md. Removing a built-in entry does not remove its copy. Transcripts are not stored.
- **Does not separate people.** Anyone allowed to talk to the agent, including in a group chat, can draw on and add to the same store. Use it with an agent only you can message.
- **No network access by default.** With `sync_on_memorize` on, or when the model passes `sync`, the CLI syncs the store to the Brain Cloud account or Git remote you set up. No telemetry and no credentials are read by the plugin.

## Configuration

Stored in `$HERMES_HOME/brain.json`; values in this file take precedence over the environment variables, which take precedence over the defaults.

| Key | Default | Env var | Description |
|---|---|---|---|
| `store` | `profile` | – | `profile`: this Hermes profile's own store in `$HERMES_HOME/brain/`. `shared`: `~/.brain/`, used together with your other AI tools and Hermes profiles |
| `project` | `hermes` | `BRAIN_PROJECT` | Project label for context-dependent recall |
| `top_recall` | `6` | `BRAIN_TOP_RECALL` | Max memories per recall (1–25) |
| `auto_reinforce` | `true` | `BRAIN_AUTO_REINFORCE` | Reinforce memories surfaced by `brain_recall` |
| `brain_bin` | `brain` | `BRAIN_BIN` | Path to the brain CLI |
| `sync_on_memorize` | `false` | `BRAIN_SYNC_ON_MEMORIZE` | Push each store to Brain Cloud / Git remote |

The built-in MEMORY.md/USER.md memory keeps running alongside — this provider supplements it with a long-lived, cross-agent store. See `integrations/hermes/README.md` in the brain-memory repository for hooks-based and MCP-based alternatives.
