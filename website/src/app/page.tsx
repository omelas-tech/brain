"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Header from "./components/Header";
import Footer from "./components/Footer";
import FilmPlayer, { FILM, REMINDERS_FILM, SHARED_BRAINS_FILM } from "./components/FilmPlayer";
import { ChatGPTMark, ClaudeMark, GrokMark } from "./components/AgentMarks";
import { changelog } from "../lib/changelog-data";

// Latest released version, baked in at build time from CHANGELOG.md (the
// changelog is cut at every release, so this never drifts from npm).
const VERSION = changelog[0]?.version ?? "0.0.0";

// FAQ — rendered on the page and as FAQPage structured data. Facts only.
const FAQ = [
  {
    q: "What is Brain Memory?",
    a: "Brain Memory is long-term memory for AI agents and chat apps. It saves decisions, conventions and preferences as Markdown files and recalls them in later sessions.",
  },
  {
    q: "Which AI agents does it work with?",
    a: "Claude, ChatGPT, Claude Code, Codex, GitHub Copilot, Grok Build (formerly Cursor), Antigravity, OpenCode, Devin Desktop (formerly Windsurf), Kilo, Zed, Cline and any other agent that supports remote MCP with OAuth. Claude Code, Codex CLI, OpenCode, Copilot CLI and Kilo also have a local plugin with session hooks. OpenClaw and Hermes can use it as their memory engine, and apps on OpenRouter or any OpenAI-compatible API can add it with a small module.",
  },
  {
    q: "Where are memories stored?",
    a: "With the local plugin, in ~/.brain/ on your machine: one Markdown file per memory, no database. Set BRAIN_DIR to use another folder. With the hosted connector, in your Brain Cloud account.",
  },
  {
    q: "How is it different from a vector database?",
    a: "It uses no embeddings and no model calls. Memories are ranked by keyword relevance, strength, links to other memories and the current project, so every agent gets the same ranking.",
  },
  {
    q: "Is it free?",
    a: "Yes. The plugin is open source (MIT) and published on npm as brain-memory. Brain Cloud, which the hosted connector uses, is free up to 20 MB.",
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

const remindersFilmStructuredData = {
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: REMINDERS_FILM.title,
  description: REMINDERS_FILM.description,
  thumbnailUrl: `https://brainmemory.ai${REMINDERS_FILM.poster}`,
  uploadDate: REMINDERS_FILM.uploadDate,
  duration: REMINDERS_FILM.duration,
  embedUrl: `https://www.youtube-nocookie.com/embed/${REMINDERS_FILM.youtubeId}`,
  contentUrl: `https://www.youtube.com/watch?v=${REMINDERS_FILM.youtubeId}`,
};

// The smaller items of "What is new", newest first. The large one beside them is
// the latest feature with a film. Change both at a release that has news.
const NEWS = [
  {
    date: "2026-12-23",
    day: "23 Dec 2026",
    title: "Recall by date",
    body: "Ask what you last did on a project, or what changed on a certain day.",
    href: "/docs/commands/remember",
  },
  {
    date: "2026-12-23",
    day: "23 Dec 2026",
    title: "Two-factor sign-in",
    body: "Optional, for Brain Cloud accounts. Turn it on under Settings.",
    href: "/docs/advanced/two-factor-sign-in",
  },
  {
    date: "2026-12-20",
    day: "20 Dec 2026",
    title: "Four more coding agents",
    body: "Brain Memory installs in Pi, Qwen Code, Factory Droid and Devin CLI.",
    href: "/docs/getting-started/other-agents",
  },
];

export default function Home() {
  // The line above the menu plays the reminders film in the hero's player. Only
  // one of the two players that hold this film runs at a time.
  const heroFilm = useRef<HTMLDivElement>(null);
  const [heroReminders, setHeroReminders] = useState(false);
  const [newsPlayer, setNewsPlayer] = useState(0);

  function playRemindersInHero() {
    setHeroReminders(true);
    setNewsPlayer((n) => n + 1);
    heroFilm.current?.scrollIntoView({ block: "nearest" });
  }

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
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(remindersFilmStructuredData).replace(/</g, "\\u003c"),
        }}
      />

      {/* One line of news, on this page only. Remove it some weeks after the release. */}
      <aside className="news-line" aria-label="Announcement">
        <div className="wrap">
          <span className="long">New: say &ldquo;remind me&rdquo; to your coding agent, and it comes back on the day.</span>
          <span className="short">Reminders in your coding agent</span>
          <button type="button" onClick={playRemindersInHero} aria-label={`Watch: ${REMINDERS_FILM.title} (${REMINDERS_FILM.length})`}>
            <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 4.5v15l13-7.5z" fill="currentColor" />
            </svg>
            Watch<span className="long">· {REMINDERS_FILM.length}</span>
          </button>
          <a className="long" href="/docs/commands/remind">How it works →</a>
        </div>
      </aside>
      <Header />

      <main id="top">
        {/* ============ HERO ============ */}
        <section className="wrap hm-hero">
          <div className="copy">
            <p className="label">Open source · v{VERSION}</p>
            <h1>Long-term memory for your AI tools.</h1>
            <p className="sub">
              Brain Memory saves key information from your AI sessions and recalls it in Claude,
              ChatGPT and other AI agents.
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

          <div className="hero-film" ref={heroFilm}>
            {heroReminders ? (
              <>
                <FilmPlayer key="reminders" film={REMINDERS_FILM} startPlaying />
                <p className="hero-film-note">
                  Reminders in 37 seconds · <a href="/docs/commands/remind">how reminders work</a> ·{" "}
                  <button type="button" onClick={() => setHeroReminders(false)}>back to the main film</button>
                </p>
              </>
            ) : (
              <>
                <FilmPlayer key="main" eager />
                <p className="hero-film-note">Brain Memory in one minute · loads from YouTube only when you press play.</p>
              </>
            )}
          </div>
        </section>

        {/* ============ AGENTS ============ */}
        <section className="agents-band" aria-label="Agents">
          <div className="wrap">
            <span className="label">Works with</span>
            {AGENTS.map((a) => <span key={a}>{a}</span>)}
            <a className="more" href="/docs/getting-started/other-agents">and any MCP client →</a>
          </div>
        </section>

        {/* ============ WHAT IS NEW ============ */}
        <section className="wrap hm-sec news" id="new">
          <div className="news-head">
            <h2 className="hm-h2">What is new.</h2>
            <a className="link-arrow" href="/docs/reference/changelog">All updates →</a>
          </div>
          <div className="news-row">
            <article className="lead">
              <FilmPlayer key={newsPlayer} film={REMINDERS_FILM} onPlay={() => setHeroReminders(false)} />
              <p className="hero-film-note">Reminders in 37 seconds · loads from YouTube only when you press play.</p>
              <div className="copy">
                <p className="label"><time dateTime="2026-12-25">25 Dec 2026</time> · version 0.23.0</p>
                <h3>Reminders in your coding agent</h3>
                <p>
                  Say &ldquo;remind me on Monday&rdquo;. Your agent shows it when you start a session, from that
                  day on, until you say it is done. Not in the Claude and ChatGPT apps yet.
                </p>
                <a className="link-arrow" href="/docs/commands/remind">How reminders work →</a>
              </div>
            </article>
            <ul>
              {NEWS.map((n) => (
                <li key={n.title}>
                  <a href={n.href}>
                    <time className="label" dateTime={n.date}>{n.day}</time>
                    <strong>{n.title}</strong>
                    <span>{n.body}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ============ HOW IT WORKS ============ */}
        <section className="wrap hm-sec" id="how">
          <h2 className="hm-h2 reveal">How Brain Memory works.</h2>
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
            Background: <a href="/docs/concepts/ai-agent-memory">what AI agent memory is</a>, its four types and
            five ways to build it.
          </p>
        </section>

        {/* ============ A MEMORY ============ */}
        <section className="wrap hm-sec" id="memory-file" aria-label="What a memory looks like">
          <div className="film-row reveal">
            <div className="copy">
              <h2>Every memory is a Markdown file.</h2>
              <p>
                You can read it, edit it and keep it in Git. The file also records the memory&apos;s strength:
                each recall makes it stronger and slower to fade.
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
                  <p>Each dot is a recall. A longer gap gives a larger boost, and the memory then fades more slowly.</p>
                </div>
              </figure>
            </div>
          </div>
        </section>

        {/* ============ SHARED BRAINS ============ */}
        <section className="wrap hm-sec" id="teams" aria-label="Shared brains for teams">
          <div className="film-row reveal">
            <div className="copy">
              <h2>Shared AI memory for teams.</h2>
              <p>
                A shared brain holds what your team has agreed on. An AI tool suggests an entry, you approve
                it, and every teammate&apos;s tools can recall it. Your own memory stays private.
              </p>
              <p className="small-note">
                Part of Brain Cloud, free for up to 3 members.{" "}
                <a href="/docs/advanced/shared-brains">Set up a shared brain →</a>
              </p>
            </div>
            <div className="player">
              <FilmPlayer film={SHARED_BRAINS_FILM} />
              <p className="hero-film-note">Shared brains in one minute · loads from YouTube only when you press play.</p>
            </div>
          </div>
        </section>

        {/* ============ BENCHMARKS ============ */}
        <section className="wrap hm-sec" id="benchmarks">
          <div className="reveal">
            <h2 className="hm-h2">93.4% on the LongMemEval-S memory benchmark, without embeddings.</h2>
            <p className="hm-lede">
              All 500 questions, with the official prompts and Claude Sonnet 5.5 as reader and judge. The
              result is in the same range as Mem0, Supermemory and Mastra.
            </p>
          </div>
          <div className="rule-grid stats reveal" style={{ marginTop: 36 }}>
            <div><span className="big">93.4<span className="u">%</span></span><p>of 500 questions answered correctly. GPT-4o with the full history in its prompt scores 60.6%.</p></div>
            <div><span className="big">97.8<span className="u">%</span></span><p>of questions had every relevant session recalled, from about 48 sessions each.</p></div>
            <div><span className="big">$0.06</span><p>per question, end to end. The full benchmark costs about $32 to reproduce.</p></div>
          </div>
          <p className="small-note reveal" style={{ marginTop: 20 }}>
            The official judge is GPT-4o; ours is Sonnet, so comparisons are approximate.{" "}
            <a href="/docs/benchmarks/longmemeval">Full report</a> · <a href="/docs/benchmarks">Comparison</a> ·{" "}
            <a href="/benchmarks/longmemeval-s-2026-12-08.json">Raw JSON</a>
          </p>

          <div className="reveal" style={{ marginTop: 64 }}>
            <h3 className="hm-h2" style={{ fontSize: "1.6em" }}>LoCoMo-Plus: strong on direct questions, weaker on implied context.</h3>
            <p className="hm-lede">
              All 2,387 samples, with the official prompts and Sonnet 5.5 as reader and judge. The
              &ldquo;Cognitive&rdquo; samples test whether a reply takes account of a remark made weeks earlier,
              without being asked about it.
            </p>
          </div>
          <div className="rule-grid stats reveal" style={{ marginTop: 36 }}>
            <div><span className="big">76.6<span className="u">%</span></span><p>on the five original LoCoMo categories (1,986 questions), with a judge that penalises extra detail.</p></div>
            <div><span className="big">58.4<span className="u">%</span></span><p>on Cognitive samples. GPT-4o and Gemini with full context score 21&ndash;26% in the paper.</p></div>
            <div><span className="big">99.5<span className="u">%</span></span><p>on Cognitive samples when the earlier remark was recalled, which happened 48% of the time. Improving recall is our next priority.</p></div>
          </div>
          <p className="small-note reveal" style={{ marginTop: 20 }}>
            The paper used Gemini-2.5-Flash as judge and older readers, so this comparison is context, not a ranking.{" "}
            <a href="/docs/benchmarks/locomo-plus">Full report</a> ·{" "}
            <a href="/benchmarks/locomo-plus-2026-12-08.json">Raw JSON</a>
          </p>
        </section>

        {/* ============ MECHANISMS ============ */}
        <section className="wrap hm-sec" id="neuro">
          <div className="hm-split reveal">
            <h2 className="hm-h2">Based on published memory research.</h2>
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
          <h2 className="hm-h2 reveal">Set up Brain Memory.</h2>
          <div className="install-row reveal">
            <div className="install-card">
              <span className="label">hosted · Brain Cloud account</span>
              <h3>Hosted connector</h3>
              <p>One MCP server URL for every AI agent, with OAuth sign-in.</p>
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
              <h3>Local plugin</h3>
              <p>An npm package that stores memories in ~/.brain on your machine.</p>
              <pre><span className="c">$</span>{" npm i -g brain-memory\n"}<span className="c">$</span>{" brain --claude\n"}<span className="c"># or --codex, --opencode, --copilot, --kilo</span></pre>
              <p className="note">
                Antigravity support (--antigravity) is experimental. Brain Cloud sync is optional and free
                up to 20 MB. Pro is €0.99 a month for 1 GB and 10 brains.
              </p>
            </div>
          </div>
        </section>

        {/* ============ FAQ ============ */}
        <section className="wrap hm-sec" id="faq">
          <div className="hm-split reveal">
            <h2 className="hm-h2">Frequently asked questions.</h2>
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
            <h2 className="hm-h2">References.</h2>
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
  { label: "01 · save", title: "Agents save key information", body: "Decisions, conventions and preferences are stored as Markdown files. No database is needed." },
  { label: "02 · rank", title: "Use determines strength", body: "Unused memories fade over time. Recalled memories become stronger and link to related ones." },
  { label: "03 · recall", title: "Every agent recalls it", body: "All your AI agents search the same memory and get the same ranking, without embeddings or model calls." },
];

const neuroRows = [
  { name: "Ebbinghaus decay", impl: "Strength falls exponentially, at a rate set by memory type." },
  { name: "Spacing effect", impl: "Longer gaps between recalls give larger, longer-lasting boosts." },
  { name: "Spreading activation", impl: "Recalling a memory also surfaces its linked memories." },
  { name: "Hebbian learning", impl: "Memories recalled together become more strongly linked." },
  { name: "Context-dependent recall", impl: "Memories from the current project rank higher." },
  { name: "Synaptic homeostasis", impl: "A maintenance cycle scales all strengths down to prevent inflation." },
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
