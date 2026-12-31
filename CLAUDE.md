# Brain Memory Plugin - Development Guide

This repository is the **brain-memory** plugin — a hierarchical, file-system-based memory system for AI coding agents (Claude Code, Codex, OpenCode, Copilot CLI, Kilo, Antigravity).

## Architecture

- `commands/brain/*.md` — Slash command prompts (`/brain:remember`, `/brain:memorize`, etc.)
- `prompts/` — the prompt section added to each agent's own file (CLAUDE.md, AGENTS.md and others)
- `templates/` — Default brain structure definitions
- `hooks/` — Session lifecycle hook definitions
- `bin/install.js` — Interactive installer
- `src/` — Shared utilities (scorer, index manager, sync engine)
- `store/` — `brain-store`, the reference sync server, and the store contract (`CONTRACT.md`, `SHARED-BRAINS.md`)
- `connector/` — the MCP connector for chat hosts (`brain_*` tools, and the `team_*` tools for shared brains)

## Key Design Principles

1. **File system IS the database** — The `~/.brain/` directory tree encodes semantic meaning through its hierarchy
2. **Agent-driven intelligence** — The AI agent performs categorization, scoring, and consolidation guided by command prompts
3. **No runtime dependencies** — Pure file I/O, no databases, no servers
4. **Human-readable** — YAML frontmatter + Markdown, browseable in any file explorer
5. **Git-friendly** — Full version history of memory evolution
6. **One brain, one person** — `~/.brain/` belongs to exactly one human. A personal brain deliberately has no `team`, `tenant`, or `scope` concept: `origin: user` means one unambiguous person, the pinned tier has an audience of one, and spreading activation never has to reason about who may see what. Shared brains (`store/SHARED-BRAINS.md`) are a separate thing that lives only in the store and the connector: they never enter `~/.brain/`, and the core (`src/`, `bin/`, `hooks/`, `commands/`) must not read or write them. The one exception is `commands/brain/team.md`: a prompt that has the agent call the connector's `team_*` tools and explains the setup when they are missing. It adds no code to the core and stores nothing in `~/.brain/`. `scope` and `principal` are **reserved** frontmatter field names; do not use them for anything else.
