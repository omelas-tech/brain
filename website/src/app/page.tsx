"use client";

import { Fragment, useEffect, useState } from "react";
import Header from "./components/Header";
import Footer from "./components/Footer";
import FilmPlayer, { FILM, SHARED_BRAINS_FILM } from "./components/FilmPlayer";
import { ChatGPTMark, ClaudeMark, GrokMark } from "./components/AgentMarks";
import { changelog } from "../lib/changelog-data";

// Latest released version, baked in at build time from CHANGELOG.md (the
// changelog is cut at every release, so this never drifts from npm).
const VERSION = changelog[0]?.version ?? "0.0.0";

// FAQ — rendered on the page and as FAQPage structured data. Facts only.
const FAQ = [
  {
    q: "What is Brain Memory?",
    a: "Long-term memory for AI agents. Agents store decisions, conventions and preferences as Markdown files and recall them in later sessions.",
  },
  {
    q: "Which agents does it work with?",
    a: "Any agent that supports remote MCP with OAuth can use the hosted connector: Claude Code, Codex, the Claude apps, ChatGPT, GitHub Copilot, Grok Build (formerly Cursor), Antigravity, OpenCode, Devin Desktop (formerly Windsurf), Kilo, Zed, Cline and more. Claude Code, Codex CLI, OpenCode, Copilot CLI and Kilo also have a local plugin with session hooks. OpenClaw and Hermes use Brain as their memory engine, and apps on OpenRouter or any OpenAI-compatible API get recall and memory tools from a small module.",
  },
  {
    q: "Where are memories stored?",
    a: "In ~/.brain/ on your machine, one Markdown file per memory. There is no database. Set BRAIN_DIR to keep the folder elsewhere.",
  },
  {
    q: "How is it different from a vector database?",
    a: "Recall is computed from the files, without embeddings or model calls: keyword relevance, strength after decay, links between memories and the current project. Every agent gets the same ranking.",
  },
  {
    q: "Is it free?",
    a: "Yes. The plugin is MIT-licensed and published on npm as brain-memory. Brain Cloud sync is optional.",
  },
];

const faqStructuredData = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map(({ q, a }) => ({
    "@type": "Question",
    name: q,
    acceptedAnswer: { "@type": "Answer", text: a },
  })),
};

const filmStructuredData = {
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: FILM.title,
  description: FILM.description,
  thumbnailUrl: `https://brainmemory.ai${FILM.poster}`,
  uploadDate: FILM.uploadDate,
  duration: FILM.duration,
  embedUrl: `https://www.youtube-nocookie.com/embed/${FILM.youtubeId}`,
  contentUrl: `https://www.youtube.com/watch?v=${FILM.youtubeId}`,
};

const sharedBrainsFilmStructuredData = {
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: SHARED_BRAINS_FILM.title,
  description: SHARED_BRAINS_FILM.description,
  thumbnailUrl: `https://brainmemory.ai${SHARED_BRAINS_FILM.poster}`,
  uploadDate: SHARED_BRAINS_FILM.uploadDate,
  duration: SHARED_BRAINS_FILM.duration,
  embedUrl: `https://www.youtube-nocookie.com/embed/${SHARED_BRAINS_FILM.youtubeId}`,
  contentUrl: `https://www.youtube.com/watch?v=${SHARED_BRAINS_FILM.youtubeId}`,
};

export default function Home() {
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add("in");
            io.unobserve(e.target);
          }
        });
      },
      { threshold: 0.12, rootMargin: "0px 0px -8% 0px" }
    );
    document.querySelectorAll(".reveal").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <>
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(faqStructuredData).replace(/</g, "\\u003c"),
        }}
      />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(filmStructuredData).replace(/</g, "\\u003c"),
        }}
      />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(sharedBrainsFilmStructuredData).replace(/</g, "\\u003c"),
        }}
      />
      <Header />

      <main id="top">
        {/* ============ HERO ============ */}
        <section className="wrap hm-hero">
          <div className="copy">
            <p className="label">Long-term memory for Claude Code, Codex, ChatGPT and more · v{VERSION}</p>
            <h1>Your agents forget everything. Give them one memory they share.</h1>
            <p className="sub">
              Brain Memory keeps what agents learn as Markdown files in ~/.brain. Memories fade when
              unused and strengthen when recalled, so the useful ones surface first, in every agent you run.
            </p>
            <div className="actions">
              <span className="cmd-pill">
                <span className="prompt" aria-hidden="true">$</span>
                <span>npm i -g brain-memory</span>
                <CopyButton text="npm i -g brain-memory" label="Copy install command" />
              </span>
              {connectLinks.map(({ name, href, Mark }) => (
                <a key={name} className="connect-pill" href={href}>
                  <Mark />
                  Connect your {name}
                </a>
              ))}
            </div>
            <div className="more-links">
              <a className="link-arrow" href="/docs/getting-started/quick-start">Read the quick start →</a>
              <a className="link-arrow" href="/docs/getting-started/other-agents">Other agents →</a>
            </div>
          </div>

          <div className="hero-film">
            <FilmPlayer eager />
            <p className="hero-film-note">Brain Memory in a minute · the video loads from YouTube only when you press play.</p>
          </div>
        </section>

        {/* ============ AGENTS ============ */}
        <section className="agents-band" aria-label="Agents">
          <div className="wrap">
            <span className="label">One brain, read by</span>
            {AGENTS.map((a) => <span key={a}>{a}</span>)}
            <a className="more" href="/docs/getting-started/other-agents">and any MCP client →</a>
          </div>
        </section>

        {/* ============ HOW IT WORKS ============ */}
        <section className="wrap hm-sec" id="how">
          <h2 className="hm-h2 reveal">Three things happen to every memory.</h2>
          <div className="rule-grid reveal" style={{ marginTop: 44 }}>
            {steps.map((s) => (
              <div key={s.label}>
                <span className="label" style={{ fontSize: 13 }}>{s.label}</span>
                <h3>{s.title}</h3>
                <p>{s.body}</p>
              </div>
            ))}
          </div>
          <p className="small-note reveal" style={{ marginTop: 28 }}>
            New to the subject? Read <a href="/docs/concepts/ai-agent-memory">what AI agent memory is</a>, the
            four types and five ways to build it.
          </p>
        </section>

        {/* ============ A MEMORY ============ */}
        <section className="wrap hm-sec" id="memory-file" aria-label="What a memory looks like">
          <div className="film-row reveal">
            <div className="copy">
              <h2>What a memory looks like.</h2>
              <p>
                A plain Markdown file you can read, edit and keep in git. The frontmatter tracks how strong
                it is; every recall makes it stronger and slower to fade.
              </p>
            </div>
            <div className="player">
              <figure className="memfile" aria-label="A memory file as Brain Memory stores it">
                <div className="mf-head">
                  <span>~/.brain/professional/acme-api/use-cursor-pagination.md</span>
                  <b>decision</b>
                </div>
                <pre>{`---
    type: decision
    cognitive_type: semantic
    strength: 0.93
    decay_rate: 0.996
    access_count: 4
    related: [api-error-format, orders-table-lock]
    ---
    `}<span className="h"># Use cursor pagination for every list endpoint</span>{`
    Offset pages skipped rows when orders were inserted
    mid-scroll. Cursor on (created_at, id) fixed it.`}</pre>
                <div className="mf-chart">
                  <div className="row"><span>strength over 60 days</span><b>0.93 now</b></div>
                  <svg viewBox="0 0 480 90" width="100%" height="90" role="img" aria-label="Strength falls between recalls and jumps back up at each of four recalls">
                    <line x1="0" y1="80" x2="480" y2="80" stroke="var(--border-subtle)" />
                    <path d="M0 18 C 40 30, 70 44, 100 50 L100 26 C 150 36, 190 46, 220 52 L220 22 C 270 30, 310 38, 340 42 L340 16 C 380 20, 420 24, 450 26 L450 12 L480 13" fill="none" stroke="var(--accent-text)" strokeWidth="2" />
                    <g fill="var(--fg)">
                      <circle cx="100" cy="26" r="3.5" /><circle cx="220" cy="22" r="3.5" /><circle cx="340" cy="16" r="3.5" /><circle cx="450" cy="12" r="3.5" />
                    </g>
                  </svg>
                  <p>Each dot is a recall. The longer the gap, the bigger the boost, and the slower it fades afterwards.</p>
                </div>
              </figure>
            </div>
          </div>
        </section>

        {/* ============ SHARED BRAINS ============ */}
        <section className="wrap hm-sec" id="teams" aria-label="Shared brains for teams">
          <div className="film-row reveal">
            <div className="copy">
              <h2>A shared brain for your team.</h2>
              <p>
                A small, separate memory for what your team has agreed on. An AI tool suggests an entry,
                you approve it, and every teammate&apos;s tools can find it. Your own brain stays private.
              </p>
              <p className="small-note">
                Part of Brain Cloud. Free for up to 3 members.{" "}
                <a href="/docs/advanced/shared-brains">Set up a shared brain →</a>
              </p>
            </div>
            <div className="player">
              <FilmPlayer film={SHARED_BRAINS_FILM} />
              <p className="hero-film-note">Shared brains in a minute · the video loads from YouTube only when you press play.</p>
            </div>
          </div>
        </section>

        {/* ============ BENCHMARKS ============ */}
        <section className="wrap hm-sec" id="benchmarks">
          <div className="reveal">
            <h2 className="hm-h2">93.4% on LongMemEval-S, with keyword search and no embeddings.</h2>
            <p className="hm-lede">
              All 500 questions, LongMemEval&apos;s official prompts, Claude Sonnet 5.5 as reader and judge.
              In the same range as Mem0, Supermemory and Mastra.
            </p>
          </div>
          <div className="rule-grid stats reveal" style={{ marginTop: 36 }}>
            <div><span className="big">93.4<span className="u">%</span></span><p>of 500 questions answered correctly. GPT-4o with the full history in its prompt: 60.6%.</p></div>
            <div><span className="big">97.8<span className="u">%</span></span><p>of questions had every needed session recalled, from about 48 per question.</p></div>
            <div><span className="big">$0.06</span><p>per question to run end to end. The whole benchmark is reproducible for about $32.</p></div>
          </div>
          <p className="small-note reveal" style={{ marginTop: 20 }}>
            Sonnet-judged: the official judge is gpt-4o, so comparisons are approximate.{" "}
            <a href="/docs/benchmarks/longmemeval">Full report</a> · <a href="/docs/benchmarks">Comparison</a> ·{" "}
            <a href="/benchmarks/longmemeval-s-2026-12-08.json">Raw JSON</a>
          </p>

          <div className="reveal" style={{ marginTop: 64 }}>
            <h3 className="hm-h2" style={{ fontSize: "1.6em" }}>LoCoMo-Plus: strong on what you ask, weaker on what you imply.</h3>
            <p className="hm-lede">
              All 2,387 samples, the repository&apos;s official prompts, Sonnet 5.5 as reader and judge. Its
              &ldquo;Cognitive&rdquo; samples test whether a reply reflects something mentioned in passing weeks
              earlier, without being asked about it.
            </p>
          </div>
          <div className="rule-grid stats reveal" style={{ marginTop: 36 }}>
            <div><span className="big">76.6<span className="u">%</span></span><p>on the five classic LoCoMo categories (1,986 questions), under a judge that penalises extra detail.</p></div>
            <div><span className="big">58.4<span className="u">%</span></span><p>on Cognitive memory. The paper&apos;s full-context gpt-4o and Gemini readers: 21&ndash;26%.</p></div>
            <div><span className="big">99.5<span className="u">%</span></span><p>on Cognitive when the earlier remark was recalled, which happened 48% of the time. Recall is the gap, and the next thing we&apos;re fixing.</p></div>
          </div>
          <p className="small-note reveal" style={{ marginTop: 20 }}>
            Sonnet-judged; the paper judged with Gemini-2.5-Flash and older readers, so the comparison is context, not a ranking.{" "}
            <a href="/docs/benchmarks/locomo-plus">Full report</a> ·{" "}
            <a href="/benchmarks/locomo-plus-2026-12-08.json">Raw JSON</a>
          </p>
        </section>

        {/* ============ MECHANISMS ============ */}
        <section className="wrap hm-sec" id="neuro">
          <div className="hm-split reveal">
            <h2 className="hm-h2">Each mechanism follows a published model.</h2>
            <div className="body" style={{ overflowX: "auto" }}>
              <table className="rule-table">
                <thead><tr><th scope="col">mechanism</th><th scope="col">in brain memory</th></tr></thead>
                <tbody>
                  {neuroRows.map((r) => (
                    <tr key={r.name}><td style={{ whiteSpace: "nowrap" }}>{r.name}</td><td>{r.impl}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        {/* ============ INSTALL ============ */}
        <section className="wrap hm-sec" id="quickstart">
          <h2 className="hm-h2 reveal">Install, then connect your agent.</h2>
          <div className="install-row reveal">
            <div className="install-card">
              <span className="label">hosted · Brain Cloud account</span>
              <h3>Add the connector</h3>
              <p>One URL for every agent. Sign-in is OAuth.</p>
              <div className="codebox">
                <code>https://mcp.brainmemory.ai/mcp</code>
                <CopyButton text="https://mcp.brainmemory.ai/mcp" label="Copy connector URL" />
              </div>
              <dl>
                {connectorHosts.map((c) => (
                  <Fragment key={c.name}>
                    <dt>{c.name}</dt>
                    <dd className={c.mono ? "m" : undefined}>{c.href ? <a href={c.href}>{c.setup}</a> : c.setup}</dd>
                  </Fragment>
                ))}
              </dl>
            </div>
            <div className="install-card">
              <span className="label">local · no account</span>
              <h3>Or run it locally</h3>
              <p>The npm plugin writes to ~/.brain on your machine.</p>
              <pre><span className="c">$</span>{" npm i -g brain-memory\n"}<span className="c">$</span>{" brain --claude      "}<span className="c"># or --codex, --opencode, --copilot, --kilo</span></pre>
              <p className="note">
                Antigravity support (--antigravity) is experimental. Brain Cloud sync is optional: free up to
                20 MB, Pro is €0.99 a month for 1 GB and 10 brains.
              </p>
            </div>
          </div>
        </section>

        {/* ============ FAQ ============ */}
        <section className="wrap hm-sec" id="faq">
          <div className="hm-split reveal">
            <h2 className="hm-h2">Questions.</h2>
            <div className="body faq">
              {FAQ.map(({ q, a }, i) => (
                <details key={q} open={i === 0}>
                  <summary>{q}</summary>
                  <p>{a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ============ REFERENCES ============ */}
        <section className="wrap hm-sec" id="references">
          <div className="hm-split reveal">
            <h2 className="hm-h2">Sources.</h2>
            <div className="body refs">
              {referenceGroups.map((group) => (
                <div key={group.heading}>
                  <h3>{group.heading}</h3>
                  {group.refs.map((ref) => (
                    <a key={ref.id + ref.title} href={ref.url} target="_blank" rel="noopener noreferrer">
                      {ref.title}
                      <span>{ref.id}</span>
                    </a>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}

/* ─── Copy affordance icons ───────────────────────────────────────── */
function ClipboardIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}
function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/* ─── Copy button: icon-only, confirms with a check ─────────────── */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`icon-btn${copied ? " is-copied" : ""}`}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={async () => {
        try { await navigator.clipboard.writeText(text); } catch {}
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <CheckIcon /> : <ClipboardIcon />}
    </button>
  );
}


/* ─── Static content ──────────────────────────────────────────────── */
const AGENTS = [
  "Claude Code", "Codex", "Claude apps", "ChatGPT", "GitHub Copilot", "Grok Build (Cursor)",
  "Antigravity", "OpenCode", "Devin Desktop", "Kilo", "Zed", "OpenRouter",
];

const steps = [
  { label: "01 · write", title: "Agents write it down", body: "Decisions, conventions and preferences become Markdown files you can open, edit, grep and commit. No database." },
  { label: "02 · fade or strengthen", title: "Use decides what stays", body: "Unused memories decay on a forgetting curve. Recalled ones get stronger and link to what they were recalled with." },
  { label: "03 · share", title: "Every agent recalls it", body: "Recall is computed from the files, without embeddings or model calls, so every agent gets the same ranking." },
];

const neuroRows = [
  { name: "Ebbinghaus decay", impl: "Strength falls exponentially, at a rate set by memory type." },
  { name: "Spacing effect", impl: "Longer gaps between recalls give larger, longer-lasting boosts." },
  { name: "Spreading activation", impl: "Recalling a memory also surfaces its linked memories." },
  { name: "Hebbian learning", impl: "Memories recalled together become more strongly linked." },
  { name: "Context-dependent recall", impl: "Memories from the current project rank higher." },
  { name: "Synaptic homeostasis", impl: "Sleep scales all strengths down to prevent inflation." },
];

// One-click connects shown next to the install command in the hero.
const connectLinks = [
  { name: "Claude", href: "https://claude.ai/directory/brain", Mark: ClaudeMark },
  { name: "ChatGPT", href: "https://chatgpt.com/plugins/plugin_asdk_app_6b115597aa948191864324de2a8e74d4", Mark: ChatGPTMark },
  { name: "Grok Build", href: "https://cursor.com/marketplace/cursor/brain-memory", Mark: GrokMark },
];

// The hosted MCP connector (streamable HTTP + OAuth): setup per host.
const connectorHosts: { name: string; setup: string; mono?: boolean; href?: string }[] = [
  { name: "Claude Code", setup: "claude mcp add --transport http brain …/mcp", mono: true },
  { name: "Codex CLI", setup: "codex mcp add brain --url …/mcp", mono: true },
  { name: "OpenCode", setup: "opencode mcp add brain --url …/mcp", mono: true },
  { name: "Copilot CLI", setup: "mcp-config.json → type http + url" },
  { name: "Kilo", setup: "kilo.jsonc → mcp remote url" },
  { name: "Antigravity", setup: "mcp_config.json → serverUrl" },
  { name: "Claude apps", setup: "Add Brain Memory to Claude →", href: "https://claude.ai/directory/brain" },
  { name: "ChatGPT", setup: "Add Brain Memory to ChatGPT →", href: "https://chatgpt.com/plugins/plugin_asdk_app_6b115597aa948191864324de2a8e74d4" },
  { name: "Grok Build (Cursor)", setup: "Add from the marketplace →", href: "https://cursor.com/marketplace/cursor/brain-memory" },
  { name: "More agents", setup: "Zed, Cline, Devin Desktop, VS Code and others →", href: "/docs/getting-started/other-agents" },
];

const referenceGroups = [
  {
    heading: "Foundations",
    refs: [
      { title: "Cognitive Architectures for Language Agents (CoALA)", id: "arXiv 2309.02427", url: "https://arxiv.org/abs/2309.02427" },
      { title: "MemGPT: Towards LLMs as Operating Systems", id: "arXiv 2310.08560", url: "https://arxiv.org/abs/2310.08560" },
      { title: "Generative Agents: Interactive Simulacra of Human Behavior", id: "arXiv 2304.03442", url: "https://arxiv.org/abs/2304.03442" },
      { title: "Ebbinghaus — Über das Gedächtnis (1885)", id: "foundational", url: "https://en.wikipedia.org/wiki/Forgetting_curve" },
    ],
  },
  {
    heading: "Memory benchmarks",
    refs: [
      { title: "LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory", id: "arXiv 2410.10813", url: "https://arxiv.org/abs/2410.10813" },
      { title: "Locomo-Plus: Beyond-Factual Cognitive Memory Evaluation Framework for LLM Agents", id: "arXiv 2602.10715", url: "https://arxiv.org/abs/2602.10715" },
      { title: "MemoryAgentBench: A Unified Evaluation for Long-Term Memory Agents", id: "arXiv 2507.05257", url: "https://arxiv.org/abs/2507.05257" },
      { title: "SWE-Bench-CL: Continual Learning for Coding Agents", id: "arXiv 2507.00014", url: "https://arxiv.org/abs/2507.00014" },
      { title: "Mem0: Scalable Long-Term Memory for Production AI Agents", id: "arXiv 2504.19413", url: "https://arxiv.org/abs/2504.19413" },
      { title: "BEAM: Benchmarking Long-Term Memory up to 10M Tokens", id: "arXiv 2510.27246", url: "https://arxiv.org/abs/2510.27246" },
    ],
  },
  {
    heading: "Methodology",
    refs: [
      { title: "Preference Leakage: A Pitfall in LLM-as-a-Judge", id: "arXiv 2502.01534", url: "https://arxiv.org/abs/2502.01534" },
      { title: "Replacing Judges with Juries: a Panel of LLM Evaluators (PoLL)", id: "arXiv 2404.18796", url: "https://arxiv.org/abs/2404.18796" },
      { title: "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena", id: "arXiv 2306.05685", url: "https://arxiv.org/abs/2306.05685" },
      { title: "When Judgment Becomes Noise", id: "arXiv 2509.20293", url: "https://arxiv.org/abs/2509.20293" },
      { title: "LastingBench: Defending Benchmarks Against Data Leakage", id: "arXiv 2506.21614", url: "https://arxiv.org/abs/2506.21614" },
    ],
  },
  {
    heading: "Memory security",
    refs: [
      { title: "OWASP Top 10 for Agentic Applications — ASI06: Memory & Context Poisoning", id: "OWASP 2026", url: "https://genai.owasp.org/" },
      { title: "MemGhost: Persistent Manipulation of LLM Agents via Memory Injection", id: "arXiv 2607.05189", url: "https://arxiv.org/abs/2607.05189" },
      { title: "A Survey on Long-Term Memory Security in LLM Agents", id: "arXiv 2604.16548", url: "https://arxiv.org/abs/2604.16548" },
    ],
  },
];
