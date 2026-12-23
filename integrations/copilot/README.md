# Brain Memory × GitHub Copilot CLI

Give [GitHub Copilot CLI](https://docs.github.com/en/copilot/concepts/agents/about-copilot-cli)
the same persistent, neuroscience-inspired memory your other coding agents
already share — a single global `~/.brain/` with deterministic recall,
spreading activation, spaced reinforcement, and model-driven capture.

**Prerequisite for paths 1 and 2:** the `brain` CLI.

```bash
npm install -g brain-memory
```

## Install paths (pick one)

### 1. Copilot CLI plugin — recommended

Brain isn't in Copilot's built-in `awesome-copilot` marketplace, so add the
brain marketplace first (this repo ships a `.github/plugin/marketplace.json`).
The plugin gives you the full ambient loop, skills plus lifecycle hooks:

```bash
copilot plugin marketplace add omelas-tech/brain
copilot plugin install brain-memory@brain
```

Direct installs work too, but Copilot has deprecated them in favor of
marketplace installs:

```bash
copilot plugin install omelas-tech/brain:integrations/copilot/plugin   # subdir form
copilot plugin install ./integrations/copilot/plugin                   # local checkout
```

What you get:

- **`sessionStart` hook** — runs the budget-bounded `brain session-start`
  aggregator and injects the payload (pinned facts, memories relevant to the
  current project, procedural-skills index) into the session via the hook's
  `additionalContext` output. Ambient recall with zero prompting.
- **`sessionEnd` hook** — appends a session-boundary entry to
  `~/.brain/contexts.json` (newest 100 kept), feeding context-dependent recall
  in future sessions.
- **Skills** — `brain-remember`, `brain-memorize`, `brain-status` (see below).
  Copilot loads a skill's instructions automatically when your request
  matches its description; check them with `/skills list`.

Verify with `copilot plugin list` and `/skills list` inside a session.
Note that plugin components are cached at install time — after updating,
reinstall the plugin to pick up changes.

### 2. Skills only

If you don't want hooks, copy the skill directories into a personal skills
location — Copilot CLI reads both its own directory and the cross-tool
`~/.agents/skills/` convention (shared with other agents):

```bash
cp -r integrations/copilot/plugin/skills/brain-* ~/.copilot/skills/
# or, shared with every agent that honors the agentskills convention:
cp -r integrations/copilot/plugin/skills/brain-* ~/.agents/skills/
```

Per-repository installs also work: `.github/skills/`, `.agents/skills/`, or
`.claude/skills/` inside the repo.

With skills only there is no automatic session-start injection. To get
ambient recall without hooks, add the Brain Memory instructions block to
`~/.copilot/copilot-instructions.md` (global) or your repo's `AGENTS.md` —
the brain-memory installer can do this for you.

### 3. Zero-install remote MCP

No `brain` CLI on this machine? Point Copilot at the hosted Brain Memory MCP
server. Merge `mcp/mcp-config.snippet.json` into `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "brain-memory": {
      "type": "http",
      "url": "https://mcp.brainmemory.ai/mcp",
      "tools": ["*"]
    }
  }
}
```

Copilot CLI supports OAuth for remote streamable-HTTP MCP servers — run
`/mcp` (or `/mcp auth brain-memory`) inside a session to complete the browser
sign-in; the CLI registers itself via Dynamic Client Registration. The
connector accepts only the tokens it issues through that sign-in: a static
Brain Cloud token in a header is refused.

Your brain lives in Brain Cloud; nothing to install or sync locally.

## Brain Memory and Copilot Memory

Copilot has its own memory, and Brain Memory does not replace it. They hold
different things, so they work side by side:

| | Copilot Memory | Brain Memory |
|---|---|---|
| What it holds | Facts about a repository that Copilot notices while it works, and your preferences | Decisions, preferences, lessons and facts you chose to keep, from every project |
| Who reads it | Copilot's own surfaces (CLI, VS Code, code review, cloud agent and others) | Copilot and your other tools: Claude Code, Codex, ChatGPT, Grok Build, OpenClaw and more |
| How it is written | By Copilot as it works, when you ask it to remember something, or from a file you import with Copilot CLI | When you ask, or when you agree to an offer |
| How long it lasts | Expires after a period without use (90 days by default) | Fades in ranking over time. Maintenance, which you start, archives weak memories; archived ones can be restored |
| Where it lives | In GitHub | Markdown files in `~/.brain` that you can read and edit; optional sync |

Let Copilot Memory keep what it learns about each repository. Brain Memory
carries what should follow you between tools and machines.

The Copilot Memory column is from
[GitHub's documentation](https://docs.github.com/en/copilot/concepts/agents/copilot-memory),
read in December 2026.

## What the hooks do (and honestly don't)

- `sessionStart` **can** inject context: its documented output is
  `{"additionalContext": "..."}`, which Copilot adds to the session. That is
  the entire ambient-recall path — deterministic, budget-bounded, no model
  round-trip.
- `sessionEnd` **cannot** talk to the model (its output has no documented
  effect), so the hook only records a session-boundary entry (id, project,
  timestamps) in `~/.brain/contexts.json`. The richer session-end behavior —
  topics, memories created/recalled, the "worth memorizing?" nudge — comes
  from the skills and the optional instructions block, where the model itself
  wraps up the session.
- There is **no per-message recall** in Copilot CLI. Copilot drops the output of a plugin's
  `userPromptSubmitted` hook, so a plugin cannot add context to a later message. Memory arrives at
  session start, and after that through the `brain-remember` skill.
- Hooks are fail-soft: missing `brain` binary logs one stderr warning and the
  hook exits 0 with `{}`. A brain-memory problem never blocks your session.

## Configuration & environment

| Variable | Default | Effect |
|---|---|---|
| `BRAIN_AGENT` | `copilot-cli` | Host-agent label recorded on memories and recalls |
| `BRAIN_BIN` | `brain` | Path to the brain binary when it is not on PATH |
| `BRAIN_DIR` | `~/.brain` | Brain directory override (matches the brain CLI) |

The plugin follows the Agent Plugins 1.0.0 layout. Copilot reads its hooks from
`plugin/com.github.copilot/hooks/hooks.json`; `plugin/hooks/hooks.json` is an
identical copy for older Copilot CLI versions, which look there. Change both
together (a test checks they match).

Hook timeouts are set to 15 s in that file (`timeoutSec`); the
internal `brain` call is capped at 10 s. Hooks never write outside
`~/.brain/`.

## Troubleshooting

**No context block at session start** — the aggregator returns an empty
payload until `~/.brain/index.json` exists. Run `brain init` or
store a first memory with `brain memorize`. Also confirm the plugin is
active: `copilot plugin list`.

**"brain CLI not found" on stderr** — install it
(`npm install -g brain-memory`) or set `BRAIN_BIN` to its absolute path.
The hook logs this once and continues; it never blocks the session.

**Skills don't trigger** — run `/skills list` and check the three `brain-*`
skills are present and enabled (toggle with `/skills`). Skills are selected
by description match; asking "what do you remember about X" reliably engages
`brain-remember`.

**Hook changes not picked up** — plugin components are cached at install
time. Reinstall: `copilot plugin uninstall brain-memory && copilot plugin
install omelas-tech/brain:integrations/copilot/plugin`. Hook configs are also
only re-read when the CLI starts.

**Remote MCP won't authenticate** — re-run the OAuth flow with
`/mcp auth brain-memory`. The connector has no static-token alternative, so
a proxy that blocks the browser callback has to allow it.

## Development

```bash
node --test integrations/copilot/test/*.test.mjs
```

Tests are self-contained: the `brain` CLI is mocked and no real `~/.brain`
is touched.
