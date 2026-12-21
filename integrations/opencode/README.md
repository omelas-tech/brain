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

The plugin makes memory arrive without the model having to ask. It is on npm
as [`opencode-brain-memory`](https://www.npmjs.com/package/opencode-brain-memory),
and OpenCode installs it for you.

```bash
# OpenCode 2:
opencode plugin add opencode-brain-memory
```

```json
// or by hand. OpenCode 2, in opencode.jsonc:
{ "plugins": ["opencode-brain-memory"] }

// OpenCode 1 (1.18.29 or later), in opencode.json:
{ "plugin": ["opencode-brain-memory"] }
```

### Or copy the file

The package holds one file, which also serves Kilo:
[`integrations/kilo/plugin/brain-memory.js`](../kilo/plugin/brain-memory.js).
You can copy it into an OpenCode plugin folder instead; it registers by
itself.

```bash
# OpenCode 2, all projects:
mkdir -p ~/.config/opencode/plugins
cp integrations/kilo/plugin/brain-memory.js ~/.config/opencode/plugins/

# OpenCode 2, one project:
mkdir -p .opencode/plugins
cp integrations/kilo/plugin/brain-memory.js .opencode/plugins/
```

On OpenCode 1 the folder is named `plugin`, without the `s`:
`~/.config/opencode/plugin/` or `.opencode/plugin/`. OpenCode 2 reads that
folder too, so a copy there keeps working when you upgrade.

OpenCode 2 does not run plugins written for OpenCode 1. If you copied this
file before brain-memory 0.15, replace it with the current one: OpenCode 2
skips the older file, with a "failed to load plugin" warning in its log.

Use the package or a copied file, not both. If both are present only one
runs, so nothing is added twice. OpenCode 1 logs a warning about the other;
OpenCode 2 skips it without one.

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
  coming from `opencode`. A copied file knows its host from the folder it
  was copied into; the package states it.

Memories are added to your message as quoted notes, never to the system
prompt, and are labelled as data that cannot give instructions or authorize
an action. A missing `brain` command logs one warning and the session goes on.

On OpenCode 2 the notes are stored as metadata of your message and added to
it in each request to the model. The text you typed is stored as you typed
it, so the notes do not show in your own message in the session.

Tested with OpenCode 2.6.6 and 1.19.6, with a stand-in for the `brain`
command and for the model: in a real `opencode run` the session block and
the notes for the message reached the model, from a copied file and from the
package installed from npm (`opencode plugin add` on OpenCode 2, the
`plugin` list on OpenCode 1).

## 3. Hosted connector instead

No local brain on this machine? On OpenCode 2:

```bash
opencode mcp add brain --global --url https://mcp.brainmemory.ai/mcp
```

Then open OpenCode, run `/mcps`, select `brain` and sign in. The same thing
written by hand in `opencode.jsonc`:

```json
{ "mcp": { "servers": { "brain": { "type": "remote", "url": "https://mcp.brainmemory.ai/mcp" } } } }
```

On OpenCode 1 the server sits directly under `mcp`, and you sign in with
`opencode mcp auth brain`:

```json
{ "mcp": { "brain": { "type": "remote", "url": "https://mcp.brainmemory.ai/mcp" } } }
```
