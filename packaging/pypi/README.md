# brain-memory

**[Brain Memory](https://brainmemory.ai)** gives AI agents a long-term memory: Markdown files in `~/.brain/` on your machine, shared by Claude Code, Codex, OpenCode, Copilot CLI, Gemini CLI and others. No account is needed.

This package installs the `brain` command with Python tools. It holds the same files as the [npm package](https://www.npmjs.com/package/brain-memory) of the same version. The program is JavaScript, so a copy of Node.js comes with it (about 60 MB to download, 200 MB on disk). It does not touch a Node.js you already have. This is a command, not a Python library.

## Install

```bash
uv tool install brain-memory     # or: pipx install brain-memory
brain                            # sets up the agents you select
```

To set up agents without questions:

```bash
brain --claude --global
brain --codex --global
```

`uvx brain-memory recall "..."` works for a single command, but setting up agents needs a real install as above.

Some agents run Brain Memory's hooks with `node`. For those, Node.js 18 or later has to be on your `PATH`; the setup tells you if it is missing.

## Update

```bash
uv tool upgrade brain-memory     # or: pipx upgrade brain-memory
brain update
```

## Uninstall

```bash
brain uninstall                  # keeps your memories in ~/.brain/
uv tool uninstall brain-memory   # or: pipx uninstall brain-memory
```

## npm or PyPI?

Install one of them, not both. If you have Node.js, `npm install -g brain-memory` is the smaller download. Both use the same `~/.brain/`.

For [Hermes Agent](https://pypi.org/project/hermes-brain-memory/) there is a plugin of its own, `hermes-brain-memory`, which uses the `brain` command.

- [Documentation](https://brainmemory.ai/docs)
- [Source code](https://github.com/omelas-tech/brain)
- [Changelog](https://github.com/omelas-tech/brain/blob/main/CHANGELOG.md)
