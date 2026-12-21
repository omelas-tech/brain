# opencode-brain-memory

Long-term memory for [OpenCode](https://opencode.ai), kept on your own
computer in `~/.brain/` and shared with your other AI agents. This is the
[Brain Memory](https://brainmemory.ai) runtime plugin as an npm package, for
OpenCode 2 and OpenCode 1.

## Install

The plugin calls the `brain` command, so install that first:

```bash
npm install -g brain-memory
brain --opencode --global     # the /brain commands and the AGENTS.md section
```

Then add the plugin.

**OpenCode 2**

```bash
opencode plugin add opencode-brain-memory
```

or by hand in `opencode.jsonc`:

```json
{ "plugins": ["opencode-brain-memory"] }
```

**OpenCode 1** (1.18.29 or later), in `opencode.json`:

```json
{ "plugin": ["opencode-brain-memory"] }
```

OpenCode installs the package itself the next time it starts.

## What it does

- **Session start.** On the first message of a session it adds your pinned
  facts, the memories relevant to the project and the skills index, within
  the budget set in `~/.brain/config.json`.
- **Recall on every message.** It runs `brain recall` on what you typed and
  adds the memories that match, each with its receipt and a short excerpt.
  An unrelated message adds nothing.
- **Session tracking.** One entry per session in `~/.brain/contexts.json`.
- **Agent labelling.** `brain` commands the agent runs are recorded as coming
  from `opencode`.

Memories are added as quoted notes, never to the system prompt, and are
labelled as data that cannot give instructions or authorize an action. If
the `brain` command is missing, the plugin logs one warning and the session
goes on. It has no dependencies and makes no network requests.

## If you copied the plugin file before

Earlier instructions had you copy `brain-memory.js` into
`~/.config/opencode/plugins/` (or `plugin/`). Delete that copy once the
package is installed. If both are present only one of them runs, so nothing
is added twice. OpenCode 1 logs a warning about the other; OpenCode 2 skips
it without one.

## More

Full guide, the hosted connector and the other agents Brain Memory supports:
<https://github.com/omelas-tech/brain/tree/main/integrations/opencode>

MIT
