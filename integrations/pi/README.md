# Brain Memory for Pi

[Pi](https://github.com/earendil-works/pi) is a terminal coding agent that is extended with
TypeScript or JavaScript extensions. This folder holds the extension that gives Pi the same memory
loop Brain's hooks give Claude Code and Codex. Memory stays on your machine, in `~/.brain/`.

> Tested with Pi 1.10.0 on macOS, in print mode against a local stand-in for the model: both ways
> of installing below, a new session, a continued one, the receipt check and the session record.
> Not tested yet: a session in which a real model calls the skills, and Windows. If something does
> not work, [open an issue](https://github.com/omelas-tech/brain/issues).

## Install

There are two ways. Use one.

**From Pi**, as a [Pi package](https://pi.dev/packages):

```bash
pi install npm:brain-memory
```

Pi loads the extension and one `brain-memory` skill from the package. If you have no `brain`
command installed, the extension adds the package's own to the end of the `PATH` Pi gives its
shell commands, so the skill works without a second install (macOS and Linux; on Windows also run
`npm install -g brain-memory`).

**From Brain's installer**, which also writes the instructions section and one skill per command:

```bash
npm install -g brain-memory
brain --pi --global
```

Then start Pi, or run `/reload` in a session that is open.

| What | Where |
|---|---|
| The Brain skills (`/skill:brain-remember`, `/skill:brain-memorize`, …) | `~/.pi/agent/skills/brain-*/` |
| A Brain Memory section in Pi's instructions file | `~/.pi/agent/AGENTS.md` |
| The extension | `~/.pi/agent/extensions/brain-memory/` |

`brain --pi --local` writes to `.pi/` in the current project and to the project's `AGENTS.md`. Pi
loads a project's extensions only after you trust the project. If `PI_CODING_AGENT_DIR` is set, the
global install goes there.

`brain update --pi` refreshes the files and `brain uninstall --pi` removes them. Your other skills,
extensions and instructions are left as they are. If you install both ways, each event still runs
once: the hook runner drops the second copy.

## What the extension does

Pi has no hook file, so the extension runs Brain's four hook scripts (`hooks/` in the brain-memory
package) as child processes, one per event:

| Pi event | Hook | Effect |
|---|---|---|
| `before_agent_start`, first prompt of a session | SessionStart | Pinned memories and the memories relevant to the project are added to the run |
| `before_agent_start`, every prompt | UserPromptSubmit | The memories that match the prompt are added; an unrelated prompt adds nothing |
| `agent_end`, when the reply cites a memory | Stop | The receipts are checked against what Brain showed in this session, and the memories that were used are reinforced |
| `session_shutdown` (quit, `/new`, `/resume`, `/fork`) | SessionEnd | One record of the session in `~/.brain/contexts.json` |

- What the hooks return is added as one hidden message (`customType: "brain-memory"`). Pi stores it
  in the session, so the model keeps it for the rest of the session and a resumed session is not
  given the session block twice.
- Recall on a prompt follows `prompt_recall_top` and `prompt_recall_budget_tokens` in
  `~/.brain/config.json`; `0` turns it off.
- Memories the agent stores from Pi's shell are labelled `pi`, and a `brain recall` it runs there
  counts toward the same session's receipts (Pi gives its shell commands `PI_SESSION_ID`).
- The extension needs `node` on the `PATH` and the brain-memory package: the one it is loaded
  from, or for a copy made by `brain --pi` the one named in `brain-root.json` beside it. If either
  is missing, it logs one line and adds nothing. It never stops a Pi session.
- A session continued within about four seconds of the last one ending is not recorded a second
  time; the hook runner takes it for a repeat of the same event.

## Trying it from this repository

```bash
pi -e ./integrations/pi/extension/index.js
```

Without `brain-root.json`, the extension uses the `hooks/` folder of the repository it sits in.

## Tests

```bash
npm run test:integrations:pi
```

The tests drive the extension through a stand-in for Pi's `ExtensionAPI`. The hook scripts are the
real ones, run as child processes against a throwaway brain.
