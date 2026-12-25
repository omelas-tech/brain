# Brain Memory Plugin - Development Guide

This repository is the **brain-memory** plugin — a hierarchical, file-system-based memory system for AI coding agents (Claude Code, Codex, OpenCode, Copilot CLI, Kilo, Antigravity).

## Architecture

- `commands/brain/*.md` — Slash command prompts (`/brain:remember`, `/brain:memorize`, etc.)
- `prompts/` — the prompt section added to each agent's own file (CLAUDE.md, AGENTS.md and others)
- `templates/` — Default brain structure definitions
- `hooks/` — Session lifecycle hook definitions
- `bin/install.js` — Interactive installer
- `src/` — Shared utilities (scorer, index manager, sync engine)

## Key Design Principles

1. **File system IS the database** — The `~/.brain/` directory tree encodes semantic meaning through its hierarchy
2. **Agent-driven intelligence** — The AI agent performs categorization, scoring, and consolidation guided by command prompts
3. **No runtime dependencies** — Pure file I/O, no databases, no servers
4. **Human-readable** — YAML frontmatter + Markdown, browseable in any file explorer
5. **Git-friendly** — Full version history of memory evolution
6. **One brain, one person** — `~/.brain/` belongs to exactly one human. There is deliberately no `team`, `tenant`, or `scope` concept: `origin: user` means one unambiguous person, the pinned tier has an audience of one, and spreading activation never has to reason about who may see what. This is a design decision, not an omission — see `brain-cloud/docs/rfcs/2026-08-multi-principal-memory.md` for what would have to change and why it is not built. `scope` and `principal` are **reserved** frontmatter field names; do not use them for anything else.
