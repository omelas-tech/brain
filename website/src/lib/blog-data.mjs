// Single source of truth for the blog post registry.
//
// Consumed by:
//   - src/lib/blog.ts     (typed post list + blogMeta helper for the app)
//   - src/app/blog/page.tsx
//   - src/app/sitemap.ts
//
// Keep this list in sync with the MDX files under src/app/blog/. The directory
// of each post is derived from its `href`. Newest first.
//
// `coverAlt` describes the post's cover, public/blog/covers/<slug>.png, which
// scripts/gen-blog-covers.mjs draws. Leave it out when a post has no cover.

/** @typedef {{ title: string, description: string, href: string, date: string, readingTime: string, tag: string, coverAlt?: string }} BlogPost */

/** @type {BlogPost[]} */
export const blogPosts = [
  {
    title: "Shared AI memory for teams: one team memory across Claude Code, Codex and ChatGPT",
    description:
      "A team whose members use different AI tools can give them one shared memory. This article compares three ways to share what a team knows, explains how a shared brain works and states its limits.",
    href: "/blog/shared-ai-memory-for-teams",
    date: "2026-12-28",
    readingTime: "6 min",
    tag: "Guides",
    coverAlt:
      "Three overlapping circles named Ada, Ben and Chloe. Only the middle, where all three overlap, is bright and marked shared.",
  },
  {
    title: "Case study: a reminder set in ChatGPT, read in Claude two minutes later",
    description:
      "A reminder was set in ChatGPT on a computer and read back in the Claude app on a phone about two minutes later, through one memory connected to both. This case study documents the record, the mechanism, further scenarios and the limits.",
    href: "/blog/chatgpt-to-claude-reminder",
    date: "2026-12-25",
    readingTime: "6 min",
    tag: "Case study",
    coverAlt:
      "ChatGPT and Claude, each joined by a bright line to one memory between them, with a laptop joined below.",
  },
  {
    title: "One memory for every AI agent: keeping context when you change tools",
    description:
      "Brain Memory gives Claude Code, Codex, ChatGPT and other AI agents one shared memory. This article explains how to connect each tool, tests the behaviour with a replaced decision and states the limits.",
    href: "/blog/one-memory-every-agent",
    date: "2026-12-13",
    readingTime: "6 min",
    tag: "Guides",
    coverAlt:
      "One central memory joined by bright lines to ChatGPT, Claude, Codex, Copilot, OpenCode and Kilo.",
  },
  {
    title: "Our agent scored 99.5% when it found the right memory, and 19.8% when it didn't",
    description:
      "On LoCoMo-Plus Cognitive samples, retrieval was the limiting factor for an AI agent with Brain Memory. Recording when a memory is likely to matter raised the score from 61.5% to 83.4% on 187 held-out samples.",
    href: "/blog/finding-the-memory",
    date: "2026-12-13",
    readingTime: "6 min",
    tag: "Benchmarks",
    coverAlt:
      "One memory joined to a larger one by a bright line, with eight unconnected memories around them. 99.5% when found, 19.8% when missed.",
  },
  {
    title: "Benchmarking Brain Memory on Claude Sonnet 5.5: three wins, two ties, one null",
    description:
      "An evaluation of 370 graded runs across six memory scenarios. Brain outperformed both baselines among 1,000 distractors, reduced skill tokens by 28% and kept a task running despite a poisoned memory. In small collections, keyword search matched it at lower cost.",
    href: "/blog/three-wins-two-ties-one-null",
    date: "2026-11-10",
    readingTime: "5 min",
    tag: "Benchmarks",
    coverAlt:
      "Six circles: three bright, two grey and one empty, for three wins, two ties and one null.",
  },
  {
    title: "Ranking a poisoned memory lower is not a defense",
    description:
      "One false answer was planted per question in LongMemEval. With trust-weighted ranking, it remained the top result for 90.2% of questions. Excluding unreviewed memories restored retrieval to its clean level. This article reports the experiment and the resulting changes in Brain 0.5.0.",
    href: "/blog/ranking-is-not-a-defense",
    date: "2026-10-18",
    readingTime: "4 min",
    tag: "Security",
    coverAlt:
      "A ranked list with the planted memory, outlined in dashes, still in first place.",
  },
  {
    title: "BM25 versus embeddings for agent memory: a pilot with 1,021 memories",
    description:
      "A trained embedding model did not outperform BM25 in a retrieval pilot with 1,021 memories. This article reports the ranks, explains why a common baseline is misleading and sets out what the pilot cannot show.",
    href: "/blog/we-tried-embeddings",
    date: "2026-09-07",
    readingTime: "3 min",
    tag: "Benchmarks",
    coverAlt:
      "The three target memories on two rank scales. BM25 puts one at rank 1; embeddings put it at rank 8. The other two are level.",
  },
  {
    title: "Superseded facts: separating truth from decay in agent memory",
    description:
      "Decay lowers the rank of memories that are no longer used. It does not identify facts that have been replaced. This article explains how Brain Memory records supersession and validity periods, and how the approach relates to temporal databases.",
    href: "/blog/when-a-memory-stops-being-true",
    date: "2026-08-08",
    readingTime: "3 min",
    tag: "Concepts",
    coverAlt:
      "A timeline where a grey fact ends and a bright one begins.",
  },
  {
    title: "Brain Memory as a portable Agent Skill",
    description:
      "Brain Memory is distributed as a single SKILL.md folder that any client supporting the open Agent Skills format can load. This article explains the format, the package contents, the trust rules it carries and its limits.",
    href: "/blog/one-skill-every-agent",
    date: "2026-08-08",
    readingTime: "3 min",
    tag: "Distribution",
    coverAlt:
      "One central circle joined to eight others.",
  },
  {
    title: "Quarantine, audit and rollback for poisoned agent memory",
    description:
      "Brain Memory holds untrusted memories for review, scans its own write history for signs of poisoning and can restore an earlier state. This article describes each control, the test results that followed and the remaining gaps.",
    href: "/blog/quarantine-and-audit",
    date: "2026-08-07",
    readingTime: "4 min",
    tag: "Security",
    coverAlt:
      "A memory held inside a dashed ring, apart from the connected ones.",
  },
  {
    title: "Introducing Brain Memory: file-based agent memory that models forgetting",
    description:
      "Brain Memory stores an AI agent's memories as Markdown files and ranks them by relevance, decayed strength and context. This article describes the design, the research behind it, the first benchmark results and the known limits.",
    href: "/blog/introducing-brain-memory",
    date: "2026-07-26",
    readingTime: "5 min",
    tag: "Introduction",
    coverAlt:
      "A memory's strength falling over time and jumping back up at each recall.",
  },
  {
    title: "Provenance-based hardening against memory poisoning in AI agents",
    description:
      "A single email can plant a false memory in an AI agent. This article summarises the published evidence, identifies where Brain Memory was exposed, and describes the origin-based write controls introduced in response, with their limits.",
    href: "/blog/provenance-memory-poisoning",
    date: "2026-07-26",
    readingTime: "5 min",
    tag: "Security",
    coverAlt:
      "Four sources, user, agent, tool and external, joined to one memory by lines that get fainter.",
  },
];

/** Posts, newest first. */
export function getAllBlogPosts() {
  return [...blogPosts].sort((a, b) => b.date.localeCompare(a.date));
}
