<p align="center">
  <img src="assets/icon.png" alt="Brain Memory" width="128" height="128">
</p>

<h1 align="center">Brain Memory</h1>

<p align="center">
  <a href="https://github.com/omelas-tech/brain/actions/workflows/ci.yml"><img src="https://github.com/omelas-tech/brain/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/brain-memory"><img src="https://img.shields.io/npm/v/brain-memory" alt="npm version"></a>
  <a href="https://github.com/omelas-tech/brain/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/brain-memory" alt="license"></a>
  <a href="https://socket.dev/npm/package/brain-memory"><img src="https://badge.socket.dev/npm/package/brain-memory" alt="Socket badge"></a>
  <a href="https://inite.ai/en/mcp-check/mcp.brainmemory.ai/mcp"><img src="https://inite.ai/api/checks/mcp/badge/mcp.brainmemory.ai/mcp.svg" alt="MCP security check of the hosted server"></a>
</p>

Brain Memory is a persistent memory system for AI agents. It stores memories as Markdown files in
`~/.brain/` and provides a command-line tool, `brain`, that agents use to store, recall and
maintain them. The same memories are available to every supported agent on the machine.

Brain Memory answers 93.4% of LongMemEval-S questions correctly using keyword search, with no
embeddings ([results and limitations](https://brainmemory.ai/docs/benchmarks)).

Full documentation: [brainmemory.ai/docs](https://brainmemory.ai/docs)

## Requirements

- Node.js 18 or later.
- One or more supported agents: Claude Code, OpenAI Codex CLI, OpenCode, GitHub Copilot CLI, Kilo,
  Gemini CLI, Qwen Code, Factory Droid, Devin CLI, Pi or Google Antigravity.

## Installation

There are two ways to install Brain Memory. They can be used together.

### Local installation

Memories are stored on your machine. No account is required.

```bash
npm install -g brain-memory
brain
```

The first command installs the package and the `brain` command. The second command starts the
setup program, which configures the agents you select.

Python users can run `uv tool install brain-memory` (or `pipx install brain-memory`) instead of the
first command. Install it one way, not both.

To configure agents without the setup program:

```bash
brain --claude --global
brain --codex --global
brain --all --global
```

Install with a system Node.js rather than a version manager such as nvm, so that `brain` remains
available to agents. See [Installation](https://brainmemory.ai/docs/getting-started/installation)
for details.

### Hosted connector

Memories are stored in Brain Cloud and are available in any application that supports remote MCP
servers, including Claude.ai and ChatGPT. An account is required. Sign in with Google or with email
and password. If you have no account, signing in creates a free one with an empty brain.

The connector address is `https://mcp.brainmemory.ai/mcp`.

```bash
claude mcp add --web brain https://mcp.brainmemory.ai/mcp             # Claude Code and the Claude apps (paid claude.ai plans)
claude mcp add --transport http brain https://mcp.brainmemory.ai/mcp  # Claude Code only (any plan or API key)
codex mcp add brain --url https://mcp.brainmemory.ai/mcp
```

`--web` (Claude Code 2.1.335 or later) adds Brain to your claude.ai account as a connector, not to
Claude Code's config, so one sign-in covers Claude Code, claude.ai, desktop and mobile. Claude Code
loads claude.ai connectors only when you are signed in with a claude.ai account, not with an API
key. Use one of the two Claude lines, not both, or Claude Code gets Brain's tools twice.

For other applications, add the address as a custom connector and sign in when asked. See
[Claude apps](https://brainmemory.ai/docs/getting-started/claude-apps),
[ChatGPT](https://brainmemory.ai/docs/getting-started/chatgpt), and
[Connect other agents](https://brainmemory.ai/docs/getting-started/other-agents) for Grok Build
(formerly Cursor), GitHub Copilot, Antigravity, Gemini CLI, Devin Desktop (formerly Windsurf), Zed, Cline and
more, including Replit Agent, Lovable and an importable n8n workflow. Apps on OpenRouter or another OpenAI-compatible API can use
[`integrations/openrouter`](integrations/openrouter/).

Brain Memory is also in the [Grok Build (Cursor) marketplace](https://cursor.com/marketplace/cursor/brain-memory):
run `/add-plugin brain-memory` in the agent.

For the Claude apps there is also a plugin that adds a skill to the connector, so Claude knows when
to recall and when to offer to save. The Claude apps page has the download.

If you also use the local installation, `brain cloud login` followed by `brain cloud sync` merges
`~/.brain/` and the cloud copy in both directions.

The connector gives the application these tools:

| Tool | Purpose |
|---|---|
| `brain_recall` | Search the memories, by words, date or both. |
| `brain_memorize` | Store a memory. |
| `brain_remind` | Set a reminder, list reminders, finish one or move it to a later date. |
| `brain_status` | Show the state of the brain and the open reminders. |
| `brain_pin`, `brain_unpin` | Load a memory in every session, or stop doing so. |
| `brain_forget` | Archive a memory. |
| `brain_pending`, `brain_verify` | List the memories that wait for your approval, and approve or reject them. |
| `brain_review` | List duplicates and likely replaced memories. Changes nothing. |
| `brain_use` | Switch to another of your brains. |
| `team_recall`, `team_suggest`, `team_status` | Search a shared brain, suggest an entry for it, and list the shared brains you belong to. See [Shared brains for a team](#shared-brains-for-a-team). |

## Reminders

A reminder is a note with a date. Brain shows it when a session starts, from that date on, until
you say it is handled. It is a note to you: an agent does not start the work it describes unless
you ask.

- In an agent: `/brain:remind renew the certificate on 11 January`, or say "remind me to ...".
- On the command line: `brain remind "Renew the certificate" --at 2027-01-11`, `brain remind list`,
  `brain remind done <id>` and `brain remind snooze <id> --at <date>`.
- Through the connector: the `brain_remind` tool, in Claude, ChatGPT and other applications.

Reminders are private to you. See [Reminders](https://brainmemory.ai/docs/commands/remind).

## Shared brains for a team

A shared brain is a small, separate memory that the AI tools of a whole team can search. It holds
short entries that its members chose to share: a decision and its reason, a convention, a lesson
that cost time. A teammate who asks "how do we name database migrations?" gets the team's answer,
with the author and the date.

1. An AI tool suggests an entry with `team_suggest`. Only you can see the suggestion.
2. You read it on the Team page of the dashboard and share it.
3. Your teammates' AI tools find it with `team_recall`.

Ask in your own words, or use the command in an agent with the local installation:

| In your own words | Command |
|---|---|
| "Check the team memory: how do we name database migrations?" | `/brain:team how do we name database migrations?` |
| "Suggest this to the team: we deploy on Tuesdays, because support is fully staffed then." | `/brain:team suggest we deploy on Tuesdays, because support is fully staffed then` |
| "Which shared brains am I in?" | `/brain:team status` |

A shared brain needs a Brain Cloud account and the hosted connector. If one of them is missing,
`/brain:team` says which and how to set it up.

Your own brain stays private, and nothing moves from it into a shared brain automatically. Shared
brains are part of [Brain Cloud](https://app.brainmemory.ai), free for up to 3 members, and are
reached through the hosted connector, not through `~/.brain/` or the `brain` CLI. The self-hosted
`brain-store` offers them too. See [Shared brains](https://brainmemory.ai/docs/advanced/shared-brains).

## Usage

After installation, agents recall relevant memories at the start of each session and offer to store
new ones at the end. The following commands are also available in the agent:

| Command | Purpose |
|---|---|
| `/brain:remember [query]` | Recall memories relevant to a query. |
| `/brain:memorize [topic]` | Store memories from the current session. |
| `/brain:status` | Show the state of the memory store. |
| `/brain:pin [id]` | Load a memory in every session. |
| `/brain:remind [what] [when]` | Set a reminder, shown at the start of a session until it is finished. |
| `/brain:team [question]` | Search your team's shared brain, or suggest an entry for it. Needs an account: see [Shared brains for a team](#shared-brains-for-a-team). |
| `/brain:forget [target]` | Archive or erase memories. |
| `/brain:import` | Create initial memories from past agent sessions. |
| `/brain:verify` | Review memories that are waiting for approval. |
| `/brain:sync` | Synchronise memories between machines. |
| `/brain:skills` | Manage stored procedures. |
| `/brain:sleep` | Run maintenance on the memory store. |

Some command-line commands are used directly:

| Command | Purpose |
|---|---|
| `brain cloud sync` | Merge `~/.brain/` and Brain Cloud, memory by memory, in both directions. |
| `brain cloud auto on` | Do that automatically in the background from now on. Off by default. |
| `brain remind "<title>" [--at <date>]` | Set a reminder. `brain remind list`, `done <id>` and `snooze <id>` manage them. |
| `brain review` | List duplicates, likely replaced memories, summaries built on a replaced memory, faded memories and signature problems. Changes nothing. |
| `brain sleep begin\|end\|undo\|status` | The record around a sleep cycle: a backup before it, a log entry and audit event after it, and `undo` to put the backup back. |
| `brain keys` | Show this machine's signing key and manage trusted signers. |
| `brain episodes` | Ingest, search and read past Claude Code and Codex sessions. They stay on this machine. |
| `brain port` | Export memories to, or import them from, another memory system. |

Run `brain help` for the full list of command-line commands.

## Data and privacy

- Memories are plain Markdown files in `~/.brain/` and can be read and edited directly.
- With the local installation, Brain Memory does not upload your memories unless you configure
  synchronisation, through Brain Cloud or a Git repository that you choose. Memories that an agent
  recalls become part of its conversation, so they are sent to the model provider it uses.
- Content from outside sources, such as web pages or tool output, is held for your approval before
  agents can use it.
- Memories are signed when written, so changes made outside Brain Memory can be detected.
- Files under `~/.brain/.local/`, including signing keys and session history, are never
  synchronised.

## Updating and uninstalling

```bash
npm install -g brain-memory
brain update
```

```bash
brain uninstall
npm uninstall -g brain-memory
```

Uninstalling keeps `~/.brain/`. Add `--delete-data` to `brain uninstall` to remove it.

## Documentation

- [Installation](https://brainmemory.ai/docs/getting-started/installation)
- [Quick start](https://brainmemory.ai/docs/getting-started/quick-start)
- [Concepts](https://brainmemory.ai/docs/concepts/memory-types)
- [Configuration](https://brainmemory.ai/docs/reference/configuration)
- [Moving memory between systems](https://brainmemory.ai/docs/advanced/moving-memory)
- [Reminders](https://brainmemory.ai/docs/commands/remind)
- [Shared brains](https://brainmemory.ai/docs/advanced/shared-brains)
- [Self-hosting](https://brainmemory.ai/docs/advanced/self-hosting)
- [Benchmarks](https://brainmemory.ai/docs/benchmarks)
- [Integrations](integrations/) for OpenClaw, NVIDIA NemoClaw and Hermes Agent
- [Changelog](CHANGELOG.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues as described in
[SECURITY.md](SECURITY.md).

## License

MIT
