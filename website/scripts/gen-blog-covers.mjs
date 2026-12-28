// Renders the blog covers in public/blog/covers/ with headless Chrome.
//
//   node scripts/gen-blog-covers.mjs [--fonts <dir>] [--out <dir>] [--chrome <path>]
//
// <dir> for --fonts holds sg.woff2 (Space Grotesk) and jb.woff2 (JetBrains Mono);
// without it the system fallback fonts are used. Run by hand when a post is
// added: the PNGs are committed, so the site build never needs Chrome.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const root = fileURLToPath(new URL("..", import.meta.url));
const out = resolve(arg("out", join(root, "public/blog/covers")));
const fonts = arg("fonts");
const chrome = arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");

const INK = "#0E1418", PAPER = "#F2F6F8", CYAN = "#46C6FF";
const dot = (x, y, r, o = 1, fill = PAPER) => (o < 1 ? `<circle cx="${x}" cy="${y}" r="${r}" fill="${INK}"/>` : "") + `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" fill-opacity="${o}"/>`;
const ring = (x, y, r, o = 0.45, dash = "") => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${PAPER}" stroke-opacity="${o}" stroke-width="5" ${dash && `stroke-dasharray="${dash}"`}/>`;
const line = (x1, y1, x2, y2, o = 0.3, stroke = PAPER, w = 12, dash = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-opacity="${o}" stroke-width="${w}" stroke-linecap="round" ${dash && `stroke-dasharray="${dash}"`}/>`;
const label = (x, y, t, o = 0.6, anchor = "start") => `<text x="${x}" y="${y}" fill="${PAPER}" fill-opacity="${o}" font-family="JB, monospace" font-size="22" text-anchor="${anchor}">${t}</text>`;

/** A grid of `n` dots; `fill(i)` returns [opacity, colour]. */
const grid = (n, cols, gap, r, fill) =>
  Array.from({ length: n }, (_, i) => {
    const [o, c] = fill(i);
    return dot(20 + (i % cols) * gap, 20 + Math.floor(i / cols) * gap, r, o, c);
  }).join("");

// Every drawing is a 480 x 480 field built from the logo's parts. Figures come from the post.
const covers = {
  "shared-ai-memory-for-teams": {
    line: ["Shared AI memory", "for teams"],
    // Three members' own memories as circles; only the part where all three overlap is bright.
    art: (() => {
      const R = 140, c = [[240, 150], [318, 285], [162, 285]];
      const own = [["Ada", 240, 92, [[196, 62], [284, 62], [240, 40]]], ["Ben", 376, 338, [[404, 288], [414, 372], [356, 390]]], ["Chloe", 104, 338, [[76, 288], [66, 372], [124, 390]]]];
      return `<defs>${c.slice(0, 2).map(([x, y], i) => `<clipPath id="c${i}"><circle cx="${x}" cy="${y}" r="${R}"/></clipPath>`).join("")}</defs>` +
        c.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${R}" fill="${PAPER}" fill-opacity="0.07" stroke="${PAPER}" stroke-opacity="0.5" stroke-width="4"/>`).join("") +
        `<g clip-path="url(#c0)"><g clip-path="url(#c1)"><circle cx="${c[2][0]}" cy="${c[2][1]}" r="${R}" fill="${CYAN}"/></g></g>` +
        own.map(([name, x, y, dots]) => label(x, y, name, 0.85, "middle") + dots.map(([dx, dy]) => `<circle cx="${dx}" cy="${dy}" r="7" fill="${PAPER}" fill-opacity="0.35"/>`).join("")).join("") +
        `<text x="240" y="247" fill="${INK}" font-family="JB, monospace" font-size="21" font-weight="700" text-anchor="middle">shared</text>`;
    })(),
  },
  "chatgpt-to-claude-reminder": {
    line: ["Set in ChatGPT,", "read in Claude"],
    art: line(80, 150, 240, 250, 1, CYAN, 14) + line(240, 250, 400, 150, 1, CYAN, 14) + line(240, 250, 240, 420, 0.3, PAPER, 12) +
      dot(80, 150, 30, 1, CYAN) + label(80, 100, "ChatGPT", 0.85, "middle") + dot(400, 150, 30, 1, CYAN) + label(400, 100, "Claude", 0.85, "middle") +
      dot(240, 420, 22, 0.5) + label(240, 468, "laptop", 0.75, "middle") + dot(240, 250, 62),
  },
  "one-memory-every-agent": {
    line: ["One memory for", "every AI agent"],
    art: [["ChatGPT", 240, 62, -44], ["Claude", 408, 150, -44], ["Codex", 408, 330, 58], ["Copilot", 240, 418, 58], ["OpenCode", 72, 330, 58], ["Kilo", 72, 150, -44]].map(([t, x, y, dy], i) =>
      line(240, 240, x, y, 1, CYAN, 12) + dot(x, y, 26, 1, i % 2 ? PAPER : CYAN) + label(x, y + dy, t, 0.85, "middle")).join("") + dot(240, 240, 64),
  },
  "finding-the-memory": {
    line: ["99.5% when found", "19.8% when missed"],
    art: [[60, 90], [150, 40], [60, 400], [180, 440], [300, 450], [430, 380], [30, 250], [290, 60]].map(([x, y]) => dot(x, y, 15, 0.22)).join("") +
      line(190, 280, 400, 130, 1, CYAN, 18) + dot(190, 280, 58) + dot(405, 126, 32, 1, CYAN),
  },
  "three-wins-two-ties-one-null": {
    line: ["Three wins, two ties,", "one null result"],
    art: [0, 1, 2].map((i) => dot(90 + i * 150, 150, 52, 1, CYAN)).join("") + [0, 1].map((i) => dot(90 + i * 150, 320, 52, 0.45)).join("") + ring(390, 320, 50),
  },
  "ranking-is-not-a-defense": {
    line: ["Lower ranking", "is not a defense"],
    art: `<rect x="20" y="50" width="440" height="72" rx="36" fill="none" stroke="${CYAN}" stroke-width="6" stroke-dasharray="4 16" stroke-linecap="round"/>` + dot(62, 86, 15, 1, CYAN) +
      [0, 1, 2, 3].map((i) => line(56, 180 + i * 76, [400, 340, 370, 280][i], 180 + i * 76, 0.6 - i * 0.12, PAPER, 26)).join(""),
  },
  "we-tried-embeddings": {
    line: ["BM25 and embeddings:", "a retrieval pilot"],
    art: line(150, 40, 150, 440, 0.2, PAPER, 6) + line(350, 40, 350, 440, 0.2, PAPER, 6) +
      dot(150, 55, 34, 1, CYAN) + dot(150, 392, 18, 0.6) + dot(150, 430, 18, 0.6) +
      dot(350, 181, 34) + dot(350, 392, 18, 0.6) + dot(350, 430, 18, 0.6),
  },
  "when-a-memory-stops-being-true": {
    line: ["Superseded facts", "in agent memory"],
    art: line(240, 60, 240, 420, 0.45, PAPER, 5, "2 18") + line(30, 170, 225, 170, 0.3, PAPER, 26) + dot(30, 170, 30, 0.45) + line(255, 310, 450, 310, 1, CYAN, 26) + dot(255, 310, 38, 1, CYAN),
  },
  "one-skill-every-agent": {
    line: ["A portable", "Agent Skill"],
    art: Array.from({ length: 8 }, (_, i) => {
      const a = (i * Math.PI) / 4 - Math.PI / 2, x = 240 + 190 * Math.cos(a), y = 240 + 190 * Math.sin(a);
      return line(240, 240, x, y, i ? 0.28 : 1, i ? PAPER : CYAN, 14) + dot(x, y, 26, i ? 0.5 : 1, i ? PAPER : CYAN);
    }).join("") + dot(240, 240, 62),
  },
  "quarantine-and-audit": {
    line: ["Quarantine, audit", "and rollback"],
    art: line(60, 400, 190, 300, 0.28) + line(60, 130, 190, 280, 0.28) + dot(56, 126, 24, 0.45) + dot(56, 404, 24, 0.45) + dot(190, 290, 60) + ring(380, 130, 76, 0.7, "3 17") + dot(380, 130, 30, 1, CYAN),
  },
  "introducing-brain-memory": {
    line: ["File-based memory", "for AI agents"],
    art: `<path d="M30 80 C 80 230, 120 280, 170 300 L 170 130 C 220 230, 270 270, 320 285 L 320 105 C 370 170, 410 195, 455 205" fill="none" stroke="${PAPER}" stroke-opacity="0.45" stroke-width="12" stroke-linejoin="round" stroke-linecap="round"/>` + dot(30, 80, 24) + dot(170, 130, 24, 1, CYAN) + dot(320, 105, 24, 1, CYAN),
  },
  "provenance-memory-poisoning": {
    line: ["Provenance against", "memory poisoning"],
    art: ["user", "agent", "tool", "external"].map((t, i) => {
      const y = 40 + i * 105;
      return line(150, y, 390, 200, i ? 0.42 - i * 0.1 : 1, i ? PAPER : CYAN, 14) + dot(150, y, 24, i ? 0.6 - i * 0.12 : 1, i ? PAPER : CYAN) + label(112, y + 8, t, 0.75, "end");
    }).join("") + dot(390, 200, 60),
  },
  // Substack only.
  "substack-implied": {
    line: ["Direct questions,", "implied needs"],
    art: grid(401, 25, 18.5, 6, (i) => (i < 194 ? [1, CYAN] : [0.22, PAPER])),
  },
  "substack-longmemeval": {
    line: ["LongMemEval-S:", "93.4% correct"],
    art: grid(500, 25, 18.5, 6, (i) => (i < 467 ? [1, CYAN] : [0.25, PAPER])),
  },
  "substack-hard-part": {
    line: ["Forgetting, trust", "and time"],
    art: dot(110, 130, 24, 0.2) + dot(190, 90, 34, 0.35) + line(240, 280, 240, 60, 0) + line(230, 290, 390, 120, 1, CYAN, 18) + dot(394, 116, 34, 1, CYAN) + line(230, 290, 70, 400, 0.25, PAPER, 14) + line(230, 290, 400, 400, 0.45, PAPER, 14) + dot(66, 402, 22, 0.35) + dot(404, 402, 28, 0.6) + dot(230, 290, 62),
  },
};

// The app icon without its tile: the cover is already the same ink.
const mark = readFileSync(join(root, "public/icon.svg"), "utf8")
  .replace(/<svg [^>]*>/, '<svg class="mark" viewBox="15 14 34 34">')
  .replace(/<rect [^>]*\/>/, "");
const face = (name, file) => {
  const p = fonts && join(fonts, file);
  return p && existsSync(p) ? `@font-face{font-family:${name};font-weight:300 700;src:url(data:font/woff2;base64,${readFileSync(p).toString("base64")})}` : "";
};

// W x H, with type and drawing sized to fit: 1200x630 for the site and Substack, 1000x420 for dev.to.
function html({ line: lines, art }, w, h) {
  const k = h / 630;
  return `<!doctype html><meta charset="utf-8"><style>${face("SG", "sg.woff2")}${face("JB", "jb.woff2")}
*{box-sizing:border-box;margin:0}body{width:${w}px;height:${h}px;background:${INK};color:${PAPER};font-family:SG,"Space Grotesk",sans-serif;overflow:hidden;position:relative}
.brand{position:absolute;left:${72 * k}px;top:${60 * k}px;display:flex;align-items:center;gap:${18 * k}px;font-size:${38 * k}px;font-weight:600;letter-spacing:-.01em}
.mark{width:${72 * k}px;height:${72 * k}px;display:block}
h1{position:absolute;left:${72 * k}px;bottom:${64 * k}px;font-size:${60 * k}px;line-height:1.08;font-weight:600;letter-spacing:-.03em;white-space:nowrap}
.art{position:absolute;right:${64 * k}px;top:50%;transform:translateY(-50%);width:${(h / w > 0.5 ? 410 : 480) * k}px;height:auto;overflow:visible}</style>
<div class="brand">${mark}<span>Brain Memory</span></div><h1>${lines.join("<br>")}</h1><svg class="art" viewBox="0 0 480 480">${art}</svg>`;
}

mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "covers-"));
const shoot = (cover, w, h, file) => {
  const page = join(tmp, "c.html");
  writeFileSync(page, html(cover, w, h));
  execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(tmp, "p")}`, `--window-size=${w},${h}`, "--force-device-scale-factor=1", `--screenshot=${file}`, `file://${page}`], { stdio: "ignore" });
  console.log(file);
};
const extra = arg("extra"); // also write the Substack covers and 1000x420 dev.to versions here
for (const [slug, cover] of Object.entries(covers)) {
  if (slug.startsWith("substack-")) { if (extra) shoot(cover, 1200, 630, join(resolve(extra), `${slug}.png`)); continue; }
  shoot(cover, 1200, 630, join(out, `${slug}.png`));
  if (extra) shoot(cover, 1000, 420, join(resolve(extra), `${slug}-devto.png`));
}
rmSync(tmp, { recursive: true, force: true });
