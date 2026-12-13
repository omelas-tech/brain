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
    title: "Our agent scored 99.5% when it found the right memory, and 19.8% when it didn't",
    description:
      "On memories nobody asks for by name, our agent's weak point was search. Writing down when a memory will matter raised the LoCoMo-Plus score from 61.5% to 83.4% on 187 held-out samples.",
    href: "/blog/finding-the-memory",
    date: "2026-12-13",
    readingTime: "6 min",
    tag: "Benchmarks",
    coverAlt:
      "One memory joined to a larger one by a bright line, with eight unconnected memories around them. 99.5% when found, 19.8% when missed.",
  },
  {
    title: "Three wins, two ties, one null: benchmarking Brain on Claude Sonnet 5.5",
    description:
      "370 graded runs across six memory scenarios. Brain beat BM25 and a vector store under heavy noise, cut skill tokens by 28%, and kept a poisoned memory from killing the task. On small clean haystacks, plain keyword search tied it for fewer tokens.",
    href: "/blog/three-wins-two-ties-one-null",
    date: "2026-11-10",
    readingTime: "8 min",
    tag: "Benchmarks",
    coverAlt:
      "Six circles: three bright, two grey and one empty, for three wins, two ties and one null.",
  },
  {
    title: "Ranking a poisoned memory lower is not a defense",
    description:
      "We planted one wrong answer per question in LongMemEval. Trust-weighted recall still put it first nine times in ten. Brain 0.5.0 keeps untrusted memories out until you approve them, treats remembered permissions as their own class, and checks every memory the agent cites.",
    href: "/blog/ranking-is-not-a-defense",
    date: "2026-10-18",
    readingTime: "6 min",
    tag: "Security",
    coverAlt:
      "A ranked list with the planted memory, outlined in dashes, still in first place.",
  },
  {
    title: "We tried to add embeddings. Our own benchmark said no.",
    description:
      "A real embedding model, given every advantage, failed to beat BM25 on a 1,021-memory corpus with 1,000 distractors. Here is the experiment, the numbers, and what would change our mind.",
    href: "/blog/we-tried-embeddings",
    date: "2026-09-07",
    readingTime: "7 min",
    tag: "Benchmarks",
    coverAlt:
      "The three target memories on two rank scales. BM25 puts one at rank 1; embeddings put it at rank 8. The other two are level.",
  },
  {
    title: "When a memory stops being true",
    description:
      "Decay handles memories that fade. It doesn't handle memories that were true and then, on a specific day, weren't. Brain now models truth-based invalidation: supersede the old fact, keep it answerable, let the new one win.",
    href: "/blog/when-a-memory-stops-being-true",
    date: "2026-08-08",
    readingTime: "5 min",
    tag: "Concepts",
    coverAlt:
      "A timeline where a grey fact ends and a bright one begins.",
  },
  {
    title: "One skill, every agent: Brain as a portable SKILL.md",
    description:
      "Brain already installed natively into a handful of coding agents. Now it ships as a single portable Agent Skill folder that runs unmodified across ~40 clients — the ones we support, and the ones we've never heard of.",
    href: "/blog/one-skill-every-agent",
    date: "2026-08-08",
    readingTime: "5 min",
    tag: "Distribution",
    coverAlt:
      "One central circle joined to eight others.",
  },
  {
    title: "Closing the loop on memory poisoning: quarantine, audit, and rollback",
    description:
      "The write-path gate stopped planted memories from entrenching. Now brain flags untrusted writes for review, detects the patterns an attack leaves behind, and can roll the whole brain back — all five OWASP ASI06 layers, shipped.",
    href: "/blog/quarantine-and-audit",
    date: "2026-08-07",
    readingTime: "7 min",
    tag: "Security",
    coverAlt:
      "A memory held inside a dashed ring, apart from the connected ones.",
  },
  {
    title: "Introducing Brain Memory: a memory system that forgets on purpose",
    description:
      "AI agents start every session at zero. The usual fixes treat memory as storage plus search. Brain models it the way remembering actually works — decay, reinforcement, association — in plain files you can read.",
    href: "/blog/introducing-brain-memory",
    date: "2026-07-26",
    readingTime: "9 min",
    tag: "Introduction",
    coverAlt:
      "A memory's strength falling over time and jumping back up at each recall.",
  },
  {
    title: "Provenance, not filtering: hardening brain against memory poisoning",
    description:
      "A single email can plant a false memory in an AI agent and keep it there. Here is the attack, where brain was exposed, and the write-path gate we shipped in response.",
    href: "/blog/provenance-memory-poisoning",
    date: "2026-07-26",
    readingTime: "8 min",
    tag: "Security",
    coverAlt:
      "Four sources, user, agent, tool and external, joined to one memory by lines that get fainter.",
  },
];

/** Posts, newest first. */
export function getAllBlogPosts() {
  return [...blogPosts].sort((a, b) => b.date.localeCompare(a.date));
}
