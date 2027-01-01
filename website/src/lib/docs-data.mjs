// Single source of truth for the documentation page registry.
//
// Consumed by:
//   - src/lib/docs.ts          (typed nav + docMeta helper for the app)
//   - src/app/sitemap.ts       (URL list)
//   - scripts/build-search-index.mjs
//   - scripts/build-llms.mjs   (llms.txt / llms-full.txt)
//
// Keep this list complete and in sync with the actual MDX files under
// src/app/docs/. The `dir` of each page is derived from its `href`.

export const SITE_URL = "https://brainmemory.ai";

/** @typedef {{ title: string, description: string, href: string, category: string, order: number, noindex?: boolean }} DocPage */

// `noindex: true` keeps a page in the docs menu but out of search engines: docMeta
// emits a robots noindex tag and sitemap.ts leaves the page out.

/** @type {DocPage[]} */
export const docPages = [
  // Getting Started
  {
    title: "Overview",
    description:
      "Introduction to Brain Memory — a neuroscience-inspired memory system for AI coding agents.",
    href: "/docs",
    category: "Getting Started",
    order: 0,
  },
  {
    title: "Installation",
    description:
      "Install the Brain Memory plugin for Claude Code, OpenAI Codex CLI, OpenCode, and Antigravity — or add the hosted MCP connector.",
    href: "/docs/getting-started/installation",
    category: "Getting Started",
    order: 1,
  },
  {
    title: "Quick Start",
    description: "Get up and running with Brain Memory in under 5 minutes.",
    href: "/docs/getting-started/quick-start",
    category: "Getting Started",
    order: 2,
  },
  {
    title: "Use Brain in Claude apps",
    description: "Recall your brain from Claude on the web, desktop, and your phone via the Brain connector (remote MCP).",
    href: "/docs/getting-started/claude-apps",
    category: "Getting Started",
    order: 3,
  },
  {
    title: "Use Brain in ChatGPT",
    description: "Recall and save your Brain Memory from ChatGPT through the hosted Brain connector (remote MCP).",
    href: "/docs/getting-started/chatgpt",
    category: "Getting Started",
    order: 4,
  },
  {
    title: "Connect other agents",
    description: "Connect Grok Build (Cursor), GitHub Copilot, Antigravity, OpenCode, Devin Desktop (Windsurf), Zed, Cline and other MCP clients to the same brain through the hosted connector.",
    href: "/docs/getting-started/other-agents",
    category: "Getting Started",
    order: 5,
  },
  {
    title: "Use Brain with OpenRouter",
    description: "Give apps built on OpenRouter, or any OpenAI-compatible API, the same Brain Memory your coding agents use: recall on every turn plus brain_recall and brain_memorize tools.",
    href: "/docs/getting-started/openrouter",
    category: "Getting Started",
    order: 6,
  },
  {
    title: "Sign in again",
    description: "What to do when an app says Brain Memory needs authentication or stops using your memories: sign in again in Claude, ChatGPT, Grok Build (Cursor), Claude Code and Codex.",
    href: "/docs/getting-started/sign-in-again",
    category: "Getting Started",
    order: 7,
  },

  // Concepts
  {
    title: "What Is AI Agent Memory?",
    description:
      "What agent memory is, the four types, five ways to build it, what goes wrong, and how to choose.",
    href: "/docs/concepts/ai-agent-memory",
    category: "Concepts",
    order: -1,
  },
  {
    title: "Brain vs claude-mem",
    description:
      "How Brain Memory and claude-mem differ on capture, storage, search, trust, privacy and price, and when to choose each.",
    href: "/docs/concepts/brain-vs-claude-mem",
    category: "Concepts",
    order: 9,
  },
  {
    title: "Memory Types",
    description:
      "Learn about the 8 memory types: decision, insight, goal, experience, learning, relationship, preference, and observation. Plus reminders, which do not fade.",
    href: "/docs/concepts/memory-types",
    category: "Concepts",
    order: 0,
  },
  {
    title: "Cognitive Types",
    description:
      "Understand episodic, semantic, and procedural memory — modeled after human cognition.",
    href: "/docs/concepts/cognitive-types",
    category: "Concepts",
    order: 1,
  },
  {
    title: "Strength & Decay",
    description:
      "How memories strengthen through recall and weaken over time via exponential decay.",
    href: "/docs/concepts/strength-decay",
    category: "Concepts",
    order: 2,
  },
  {
    title: "Associative Network",
    description:
      "Memories connect via weighted edges with spreading activation and Hebbian learning.",
    href: "/docs/concepts/associative-network",
    category: "Concepts",
    order: 3,
  },
  {
    title: "Context-Dependent Recall",
    description:
      "Memories encoded in a similar context to the current session are scored higher during recall.",
    href: "/docs/concepts/context-recall",
    category: "Concepts",
    order: 4,
  },
  {
    title: "Salience & Confidence",
    description:
      "Emotional significance and epistemic certainty scores that influence memory behavior.",
    href: "/docs/concepts/salience-confidence",
    category: "Concepts",
    order: 5,
  },
  {
    title: "Provenance & Trust",
    description:
      "Every memory is labelled by origin, and origin bounds what it may claim — at write time and at recall.",
    href: "/docs/concepts/provenance-trust",
    category: "Concepts",
    order: 6,
  },
  {
    title: "Pinned Memory",
    description:
      "Pin critical conventions and preferences to the always-present tier — loaded every session, never decaying.",
    href: "/docs/concepts/pinned-memory",
    category: "Concepts",
    order: 7,
  },
  {
    title: "Procedural Skills",
    description:
      "Reusable how-to workflows served via progressive disclosure and learned from repeated experience.",
    href: "/docs/concepts/procedural-skills",
    category: "Concepts",
    order: 8,
  },

  // Commands — the everyday loop (remember/memorize) is ambient; the rest is a
  // small manual surface plus a background maintenance job.
  {
    title: "remember",
    description:
      "Recall relevant memories using spreading activation and context-dependent scoring.",
    href: "/docs/commands/remember",
    category: "Commands",
    order: 0,
  },
  {
    title: "memorize",
    description:
      "Store new memories from the current session context with automatic categorization.",
    href: "/docs/commands/memorize",
    category: "Commands",
    order: 1,
  },
  {
    title: "status",
    description:
      "Dashboard with brain health overview, memory counts, and strength distribution.",
    href: "/docs/commands/status",
    category: "Commands",
    order: 2,
  },
  {
    title: "pin",
    description:
      "Pin a memory to the always-present tier — loaded every session, never decaying. Toggles: also unpins.",
    href: "/docs/commands/pin",
    category: "Commands",
    order: 3,
  },
  {
    title: "remind",
    description:
      "Set a reminder: shown at the start of a session, from its date on, until you finish it.",
    href: "/docs/commands/remind",
    category: "Commands",
    order: 4,
  },
  {
    title: "team",
    description:
      "Search your team's shared brain from a coding agent, or suggest an entry for it. Says what to set up when something is missing.",
    href: "/docs/commands/team",
    category: "Commands",
    order: 5,
  },
  {
    title: "forget",
    description:
      "Decay or archive memories. With --deep, performs forensic erasure — traces and removes every reference.",
    href: "/docs/commands/forget",
    category: "Commands",
    order: 6,
  },
  {
    title: "import",
    description:
      "Cold-start a brain from transcripts your agents already wrote. Incremental — safe to re-run.",
    href: "/docs/commands/import",
    category: "Commands",
    order: 7,
  },
  {
    title: "sync",
    description:
      "Sync via Brain Cloud, Git remote, or export/import (auto-initializes the brain on first run).",
    href: "/docs/commands/sync",
    category: "Commands",
    order: 8,
  },
  {
    title: "skills",
    description:
      "Manage your agent's skills: step-by-step instructions saved as SKILL.md files that it loads when a task needs them. List, show, add, verify or remove them.",
    href: "/docs/commands/skill",
    category: "Commands",
    order: 9,
  },
  {
    title: "verify",
    description:
      "Use /brain:verify to review memories that came from web pages, tool output or other outside sources, and decide which ones your agent may use.",
    href: "/docs/commands/verify",
    category: "Commands",
    order: 10,
  },
  {
    title: "sleep",
    description:
      "Full maintenance cycle: replay, homeostasis, consolidation, review reinforcement, pruning, and REM dreaming. Usually runs in the background.",
    href: "/docs/commands/sleep",
    category: "Commands",
    order: 11,
  },

  // Advanced
  {
    title: "Scoring Formula",
    description:
      "The v4 recall scoring formula: relevance, decayed strength, recency, spreading bonus, context match, and salience.",
    href: "/docs/advanced/scoring-formula",
    category: "Advanced",
    order: 0,
  },
  {
    title: "Spaced Reinforcement",
    description:
      "How recall spacing affects strength boosts and decay rate improvements.",
    href: "/docs/advanced/spaced-reinforcement",
    category: "Advanced",
    order: 1,
  },
  {
    title: "Sleep Cycle",
    description:
      "Deep dive into the sleep maintenance cycle: replay, homeostasis, crystallization, and dreaming.",
    href: "/docs/advanced/sleep-cycle",
    category: "Advanced",
    order: 2,
  },
  {
    title: "Cross-Agent Sharing",
    description:
      "Share memories across Claude Code, OpenAI Codex CLI, OpenCode, and Antigravity agents.",
    href: "/docs/advanced/cross-agent",
    category: "Advanced",
    order: 3,
  },
  {
    title: "Portable Sync",
    description:
      "Git-based sync and encrypted export/import for cross-device memory portability.",
    href: "/docs/advanced/portable-sync",
    category: "Advanced",
    order: 4,
  },
  {
    title: "Working Memory & Session Start",
    description:
      "How Brain feeds the context window at session start through a single budget-bounded aggregator that never overflows working memory.",
    href: "/docs/advanced/working-memory",
    category: "Advanced",
    order: 5,
  },
  {
    title: "Portable Skill Distribution",
    description:
      "Ship Brain as a portable agentskills.io SKILL.md folder that runs unmodified across Claude Code, Copilot, Cursor, Codex, and more.",
    href: "/docs/advanced/skill-distribution",
    category: "Advanced",
    order: 6,
  },
  {
    title: "Self-Hosting a Store",
    description:
      "Run brain-store, an open reference server for the Brain store contract, and your own MCP connector in front of it.",
    href: "/docs/advanced/self-hosting",
    category: "Advanced",
    order: 7,
  },
  {
    title: "Moving Memory In and Out",
    description:
      "Export brain memories to Claude Code memory files, a pasteable text list, AWS AgentCore, or the draft shared agent-memory record, and import them back.",
    href: "/docs/advanced/moving-memory",
    category: "Advanced",
    order: 8,
  },
  {
    title: "Shared Brains",
    description:
      "Give your team's AI tools one shared memory. Claude, ChatGPT, Claude Code and Codex find the team's decisions and conventions. Free for up to 3 members.",
    href: "/docs/advanced/shared-brains",
    category: "Advanced",
    order: 9,
  },
  {
    title: "Two-Factor Sign-In (2FA)",
    description:
      "Add a second step to your Brain Cloud sign-in: a six-digit code from an authenticator app. How to turn it on, recovery codes, and what to do when the phone is lost.",
    href: "/docs/advanced/two-factor-sign-in",
    category: "Advanced",
    order: 10,
  },

  // Reference
  {
    title: "File Structure",
    description:
      "Complete reference for the ~/.brain/ directory layout and file organization.",
    href: "/docs/reference/file-structure",
    category: "Reference",
    order: 0,
  },
  {
    title: "Memory File Format",
    description:
      "YAML frontmatter schema and Markdown body format for memory files.",
    href: "/docs/reference/memory-format",
    category: "Reference",
    order: 1,
  },
  {
    title: "Configuration",
    description:
      "Configuration options for decay rates, scoring weights, and sync settings.",
    href: "/docs/reference/configuration",
    category: "Reference",
    order: 2,
  },
  {
    title: "CLI Reference",
    description:
      "The brain CLI commands that have no slash command: supersede, review, audit, keys, episodes, port, restore, session-start, reinforce, unpin and cloud.",
    href: "/docs/reference/cli",
    category: "Reference",
    order: 3,
  },
  {
    title: "Connector Reference",
    description:
      "The hosted MCP connector: endpoint, OAuth sign-in, scopes, every tool with its read or write class, errors and rate limits.",
    href: "/docs/reference/connector",
    category: "Reference",
    order: 4,
  },
  {
    title: "Changelog",
    description:
      "Release history and version notes for the Brain Memory plugin.",
    href: "/docs/reference/changelog",
    category: "Reference",
    order: 5,
  },

  // Benchmarks
  {
    title: "Overview",
    description:
      "Brain Memory scores 93.4% on LongMemEval-S with keyword search and no embeddings. Results and comparison with other memory systems.",
    href: "/docs/benchmarks",
    category: "Benchmarks",
    order: 0,
  },
  {
    title: "LongMemEval-S report",
    description:
      "Full LongMemEval-S report: official prompts, Sonnet 5.5 reader and judge, deviations, per-type results, error analysis, cost and how to reproduce.",
    href: "/docs/benchmarks/longmemeval",
    category: "Benchmarks",
    order: 1,
  },
  {
    title: "LoCoMo-Plus report",
    description:
      "LoCoMo-Plus on Brain 0.10.0: 76.6% on the five LoCoMo categories, 58.4% on Cognitive memory. Setup, deviations, error analysis and how to reproduce.",
    href: "/docs/benchmarks/locomo-plus",
    category: "Benchmarks",
    order: 2,
  },
  {
    title: "Internal suite (archived)",
    description:
      "The earlier preregistered internal scenarios A–G: distractors, contradictions, skills and a poisoned memory. Archived.",
    href: "/docs/benchmarks/internal-suite",
    noindex: true,
    category: "Benchmarks",
    order: 3,
  },
  {
    title: "Internal suite: methodology",
    description:
      "Archived. How the internal suite scored retrieval, its cross-family judge panel and distractor haystacks.",
    href: "/docs/benchmarks/methodology",
    noindex: true,
    category: "Benchmarks",
    order: 4,
  },
  {
    title: "Internal suite: scenarios",
    description:
      "Archived. The internal suite's scenarios with fixtures, rubrics and arm matrices.",
    href: "/docs/benchmarks/scenarios",
    noindex: true,
    category: "Benchmarks",
    order: 5,
  },
  {
    title: "Internal suite: results",
    description:
      "Archived. Results of the internal suite run on 2026-11-10, with raw JSON.",
    href: "/docs/benchmarks/results",
    noindex: true,
    category: "Benchmarks",
    order: 6,
  },
];

export const categoryOrder = {
  "Getting Started": 0,
  Concepts: 1,
  Commands: 2,
  Advanced: 3,
  Reference: 4,
  Benchmarks: 5,
};

/**
 * Derive the MDX directory (relative to src/app/docs/) for a page from its href.
 * "/docs" -> "" ; "/docs/commands/init" -> "commands/init".
 * @param {DocPage} page
 * @returns {string}
 */
export function dirForPage(page) {
  return page.href.replace(/^\/docs\/?/, "");
}
