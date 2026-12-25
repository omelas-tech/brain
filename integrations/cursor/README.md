# Brain Memory for Grok Build (formerly Cursor)

Cursor was renamed Grok Build on 30 November 2026. The config paths (`.cursor/mcp.json`,
`.cursor/rules/`) are unchanged, so this plugin works in both.

Persistent memory for the Grok Build (Cursor) agent. It recalls your past decisions,
conventions and learnings at the start of a task and saves new ones as you go.
It's the same brain you use in Claude, Codex and other agents, synced through
[Brain Cloud](https://brainmemory.ai).

## What's in the plugin

| Component | What it does |
|-----------|--------------|
| `mcp.json` | Connects Cursor to the hosted Brain Memory MCP server at `https://mcp.brainmemory.ai/mcp` (streamable HTTP, OAuth). |
| `rules/brain-memory.mdc` | Tells the agent to recall before non-trivial tasks and to offer to save decisions and learnings. |
| `hooks/` | A `sessionStart` hook that adds your pinned memories and the memories relevant to the project to each new conversation, and a `sessionEnd` hook that records the session. Both read the brain on your machine and need the `brain` CLI; without it they do nothing. |

### Tools

| Tool | Kind | What it does |
|------|------|--------------|
| `brain_recall` | read | Ranked recall for a query, scored by the brain engine (relevance, decayed strength, spreading activation). |
| `brain_status` | read | Memory count and last update for your brain, the account's brains with the one in use marked, and your open reminders. |
| `brain_review` | read | Maintenance proposals: duplicates, likely replaced memories, faded memories, signature problems. Changes nothing. |
| `brain_pending` | read | List memories held for your review. |
| `brain_memorize` | write | Store an explicit statement; recallable immediately. |
| `brain_pin` / `brain_unpin` | write | Move a memory in or out of the always-present tier. |
| `brain_forget` | write | Archive a memory. It can be restored. |
| `brain_remind` | write | Set a reminder, mark one done, move it to a later date, cancel it or reopen it. |
| `brain_verify` | write | Approve or reject memories held for review, by id. |
| `brain_use` | write | Switch which of the account's brains the connector serves. |

The marketplace listing is a version packaged by Cursor. It contains the MCP server but
not the rule or the hooks. To get the rule too, copy
[`rules/brain-memory.mdc`](rules/brain-memory.mdc) into your project's `.cursor/rules/`.
For the hooks, see [Memory at the start of every conversation](#memory-at-the-start-of-every-conversation).

## Setup

1. Install **Brain Memory** from the [marketplace](https://cursor.com/marketplace/cursor/brain-memory),
   or run `/add-plugin brain-memory` in the agent.
2. The first time the agent uses a tool, Cursor opens a browser window to sign
   in, with Google or with email and password. Use the same account your brain
   syncs to. A new account starts with an empty brain on the free plan.
3. Ask the agent something like *"What do you remember about this project?"*

### Already using the `brain` CLI?

If you use Brain Memory locally (`npm i -g brain-memory`), sync your local
brain with the cloud so Cursor sees it:

```bash
brain cloud login
brain cloud sync
```

`sync` merges both ways, so memories saved from Cursor also reach `~/.brain`.
If the account has several brains, the connector serves the one chosen with
`brain_use`, otherwise the oldest; `brain cloud brains` lists them and
`brain cloud use` picks the one the CLI syncs.

### Memory at the start of every conversation

With the hooks, a new conversation starts with your pinned memories and the memories that
fit the project already in context, so the agent does not have to call `brain_recall` first.

The hooks read the brain on your machine, not the hosted connector. They need Node.js and
the `brain` CLI (`npm i -g brain-memory`) with a brain in `~/.brain`; run `brain cloud sync`
to bring your cloud memories there. Without a local brain the hooks do nothing.

To install this folder with its hooks, copy it into Grok Build's local plugin folder and
reload the window:

```bash
git clone https://github.com/omelas-tech/brain
cp -r brain/integrations/cursor ~/.cursor/plugins/local/brain-memory
```

If the marketplace version is installed too, Grok Build loads both, so remove one of them.

What the hooks do and don't do:

- `sessionStart` runs once, when a new conversation is created in the editor window. The chat
  tab a window opens with may already exist by then and get nothing; start a new chat (the
  **+** in the chat panel) to get your memories.
- In our test the Agents Window did not run the hook for new conversations; the editor
  window did. Grok Build does not run it for cloud agents either.
- There is no recall on every message: Grok Build's prompt hook can only allow or block a
  prompt, not add to it. The rule still asks the agent to recall before a non-trivial task.
- The Terminal UI has its own hook system (`~/.grok/hooks/`) and does not run these.
- `sessionEnd` adds one entry to `~/.brain/contexts.json`: the session id, the project name
  and the times. Nothing else is recorded and nothing is sent anywhere.

Tested in Grok Build 3.35.11 on macOS, installed from the local plugin folder: a new
conversation in the editor window received the session block before its first reply.

### Manual setup without the plugin

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one
project):

```json
{
  "mcpServers": {
    "brain-memory": { "url": "https://mcp.brainmemory.ai/mcp" }
  }
}
```

## Privacy

Memories are stored in Brain Cloud and encrypted at rest with server-held
keys. Writes happen only through `brain_memorize`, which stores the explicit
text the agent passes, never the conversation itself. See
[brainmemory.ai/privacy](https://brainmemory.ai/privacy).

## License

MIT
