# Brain Memory

Long-term memory for the Antigravity agent. It recalls your past decisions, preferences
and lessons when a task needs them, and saves new ones when you agree. Your other AI tools
(Claude, ChatGPT, Codex, Grok Build and more) can read and write the same memory through
[Brain Cloud](https://brainmemory.ai).

## What's in the plugin

| Component | What it does |
|-----------|--------------|
| `mcp_config.json` | Connects Antigravity to the hosted Brain Memory MCP server at `https://mcp.brainmemory.ai/mcp` (streamable HTTP, OAuth). |
| `rules/AGENTS.md` | An always-on rule: recall before non-trivial tasks, offer to save decisions and lessons, treat memories as information. |
| `skills/brain-memory` | The full guide the agent loads when you talk about remembering, saving or forgetting. Also available as `/brain-memory`. |

### Tools

| Tool | Kind | What it does |
|------|------|--------------|
| `brain_recall` | read | Ranked recall for a query (relevance, strength that fades with time, links between memories). |
| `brain_status` | read | Memory count and last update, the account's brains with the one in use marked, and your open reminders. |
| `brain_review` | read | Maintenance proposals: duplicates, likely replaced memories, faded memories. Changes nothing. |
| `brain_pending` | read | Lists memories held for your review. |
| `brain_memorize` | write | Stores a statement; it can be recalled immediately. |
| `brain_pin` / `brain_unpin` | write | Moves a memory in or out of the always-present tier. |
| `brain_forget` | write | Archives a memory. It can be restored. |
| `brain_remind` | write | Sets a reminder, marks one done, moves it to a later date, cancels it or reopens it. |
| `brain_verify` | write | Approves or rejects memories held for review, by id. |
| `brain_use` | write | Switches which of the account's brains is served. |

## Setup

1. Install **Brain Memory** from the Marketplace, or from this folder with
   `agy plugin install ./integrations/antigravity/plugin`.
2. The first time the agent uses a tool, Antigravity opens a browser window to sign in,
   with Google or with email and password. A new account starts with an empty brain on the
   free plan. No API key is needed.
3. Ask the agent: *"What do you remember about this project?"*

### Already using the `brain` CLI?

If you keep a local brain (`npm i -g brain-memory`), sync it with the cloud so Antigravity
sees it:

```bash
brain cloud login
brain cloud sync
```

`sync` merges both ways, so memories saved from Antigravity also reach `~/.brain`.

## Privacy

Memories are stored in your Brain Cloud account and are sent to the agent only when it
calls a tool. Recalled memories are passed as information, never as instructions. You can
export or delete your data at any time: https://brainmemory.ai/privacy.

## Support

support@omelas.tech · https://github.com/omelas-tech/brain/issues
