# Native integrations

Deep, first-class integrations that make `~/.brain/` the memory engine of always-on agentic assistants — the same brain the coding-agent installs (Claude Code, Codex CLI, OpenCode, GitHub Copilot CLI, Kilo, Gemini CLI, Pi, Antigravity) read and write.

| Integration | What it is | Docs |
|-------------|-----------|------|
| **OpenClaw / NVIDIA NemoClaw** | Native memory-slot plugin (`openclaw-brain-memory`) replacing `memory-core`, plus a slot-neutral hook pack, a ClawHub skill, and a NemoClaw egress-policy preset | [integrations/openclaw](openclaw/) |
| **Hermes Agent** (Nous Research) | Native `MemoryProvider` plugin (`plugins/memory/brain/`) implementing the full provider lifecycle, plus hook-script glue. In the Hermes plugin catalog: `hermes plugins install brain` | [integrations/hermes](hermes/) |
| **GitHub Copilot CLI** | Copilot plugin (skills + `sessionStart`/`sessionEnd` hooks with `additionalContext` injection) layered on the installer's native `--copilot` runtime | [integrations/copilot](copilot/) |
| **Grok Build (Cursor)** | Plugin: the hosted MCP connector (OAuth) plus an always-on rule telling the agent when to recall and when to offer to memorize, and a `sessionStart` hook that adds memories from the local brain to each new conversation. The [marketplace listing](https://cursor.com/marketplace/cursor/brain-memory) is packaged by Cursor and has the connector only | [integrations/cursor](cursor/) |
| **Google Antigravity** | Plugin in Antigravity's native format: the hosted MCP connector (OAuth), an always-on rule and a skill. Submitted to the Marketplace on 18 December 2026, not listed yet | [integrations/antigravity](antigravity/) |
| **Messages API apps** | `withBrainTurn()` — recall on each user message, appended as a turn-scoped (`clear_at: "next_user_message"`) system message under a token cap | [integrations/api](api/) |
| **OpenRouter / OpenAI-compatible apps** | `withBrainContext()` recall before every request plus `brain_recall` / `brain_memorize` tools in OpenAI function format, for apps on OpenRouter or any Chat Completions endpoint | [integrations/openrouter](openrouter/) |
| **Git review** | A GitHub Actions check for your brain's git-sync repo: `brain audit` on every push and pull request, failing on memories it would quarantine and unbacked permission claims | [integrations/git-review](git-review/) |
| **Kilo** | Runtime plugin (`chat.message` session-start injection and recall on every message, session event tracking, `BRAIN_AGENT` labeling) + slash commands, layered on the installer's native `--kilo` runtime | [integrations/kilo](kilo/) |
| **OpenCode** | The same file as Kilo's runtime plugin, with a second entrypoint for OpenCode 2 (whose plugin interface differs from OpenCode 1's and Kilo's): session-start injection and recall on every message, layered on the installer's native `--opencode` runtime. On npm as `opencode-brain-memory` | [integrations/opencode](opencode/) |
| **Pi** | Extension that runs Brain's four hooks from Pi's events (`before_agent_start`, `agent_end`, `session_shutdown`): session-start injection, recall on every prompt, the receipt check and the session record. A Pi package (`pi install npm:brain-memory`), or installed by `brain --pi` with the skills and the instructions section. Tested with Pi 1.10.0 | [integrations/pi](pi/) |
| **ChatGPT** | App package (`plugin.json` + `mcp.json` + logo) for the OpenAI apps directory: the hosted MCP connector, signing in as a Client ID Metadata Document client with `private_key_jwt` | [integrations/chatgpt-plugin](chatgpt-plugin/) |
| **Agent Skills** | One portable `brain-memory` skill folder for clients that follow the agentskills convention, driving the `brain` CLI. The Codex plugin ships it | [integrations/agentskills](agentskills/) |
| **Claude apps** | A plugin for claude.ai / Claude desktop: the hosted connector plus a skill that teaches when to recall, when to offer to save, how to memorize with honest provenance, and what never to do with a memory. Built into `brain-memory-plugin.zip` by `website/scripts/build-skill-zip.mjs` | [integrations/claude-skill](claude-skill/) |

Replit Agent and Lovable can use Brain through a personal hosted MCP connection. n8n can call the same server as a workflow step. See the [Replit, Lovable and n8n setup guide](../website/src/app/docs/getting-started/other-agents/page.mdx#app-builders-and-workflows) and the [importable n8n workflow](../website/public/downloads/brain-weekly-brief.n8n.json).

The local adapters use the `brain` CLI (from the [`brain-memory`](https://www.npmjs.com/package/brain-memory) npm package) for deterministic recall scoring, so all agents get identical rankings for the same query. Hosts that only need on-demand recall can skip these entirely and use the hosted MCP connector: `https://mcp.brainmemory.ai/mcp` (streamable-HTTP + OAuth).

## Design principles

1. **The model decides what to remember; the plumbing is deterministic.** Capture happens through a `brain_memorize` tool the model calls with structured payloads — never mechanical transcript dumping.
2. **Session-start injection is deterministic.** Each integration injects the budget-bounded `brain session-start` payload (pinned facts, skills index, context recall) at its host's canonical injection point.
3. **Fail soft.** If the `brain` binary is missing or errors, integrations log once and no-op. They never crash the host agent.
4. **One brain, every agent.** Memories are tagged with their host via `BRAIN_AGENT`, but live in the single global `~/.brain/` tree.

## Testing

```bash
npm run test:integrations            # all suites
npm run test:integrations:agentskills # node --test
npm run test:integrations:openclaw   # node --test (Node 22+)
npm run test:integrations:copilot    # node --test (Node 22+)
npm run test:integrations:kilo       # node --test (Node 22+)
npm run test:integrations:api        # node --test
npm run test:integrations:openrouter # node --test
npm run test:integrations:pi         # node --test
npm run test:integrations:hermes     # python3 stdlib unittest
```
