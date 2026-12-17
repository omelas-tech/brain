# Brain Memory × OpenCode

Give [OpenCode](https://opencode.ai) the same `~/.brain/` your other coding
agents share. There are three parts; use the first two together.

**Prerequisite:** the `brain` CLI.

```bash
npm install -g brain-memory
```

## 1. Commands and instructions

```bash
brain --opencode --global     # or --local for one project
```

This adds the Brain commands, typed in OpenCode as `/brain/remember`,
`/brain/memorize`, `/brain/status` and so on, and the Brain section in
`AGENTS.md`.

## 2. Runtime plugin

The plugin makes memory arrive without the model having to ask. Kilo is
built on OpenCode and shares its plugin interface, so one file serves both:
[`integrations/kilo/plugin/brain-memory.js`](../kilo/plugin/brain-memory.js).
Copy it into an OpenCode plugin folder; it registers by itself.

```bash
# all projects:
mkdir -p ~/.config/opencode/plugin
cp integrations/kilo/plugin/brain-memory.js ~/.config/opencode/plugin/

# or one project:
mkdir -p .opencode/plugin
cp integrations/kilo/plugin/brain-memory.js .opencode/plugin/
```

What you get:

- **Session start** — on the first message of a session the plugin adds the
  budget-bounded `brain session-start` block: pinned facts, memories relevant
  to the project, and the skills index.
- **Recall on every message** — it runs `brain recall` on what you typed and
  adds the memories that match, each with its receipt and a short excerpt.
  Unrelated messages add nothing. `prompt_recall_top` and
  `prompt_recall_budget_tokens` in `~/.brain/config.json` bound it; `0`
  switches it off. Excerpts need brain-memory 0.14 or later.
- **Session tracking** — one entry per session in `~/.brain/contexts.json`.
- **Agent labelling** — `brain` commands the agent runs are recorded as
  coming from `opencode`. The plugin knows its host from the folder it was
  copied into.

Memories are added to your message as quoted notes, never to the system
prompt, and are labelled as data that cannot give instructions or authorize
an action. A missing `brain` command logs one warning and the session goes on.

Tested with OpenCode 1.19.6: the session block and per-message recall both
reached the model in a real `opencode run`.

## 3. Hosted connector instead

No local brain on this machine? In `opencode.jsonc`:

```json
{ "mcp": { "brain": { "type": "remote", "url": "https://mcp.brainmemory.ai/mcp" } } }
```

Then run `opencode mcp auth brain`.
