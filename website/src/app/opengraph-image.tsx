import { ImageResponse } from "next/og";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Branded 1200×630 Open Graph / Twitter image, generated at build time.
// Rendered to a static PNG under `output: export`. Next automatically injects
// the resulting absolute og:image / twitter:image meta on every route.
export const dynamic = "force-static";

// The app icon (pre-rasterized by website/scripts/gen-icon.mjs; Satori
// renders a PNG more reliably than an inline SVG).
const ICON_DATA_URI =
  "data:image/png;base64," +
  readFileSync(join(process.cwd(), "public/icon.png")).toString("base64");
export const alt = "Brain Memory — one long-term memory shared by your AI agents.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Direction A palette: ink on cool paper, deep cyan for the one accent.
const BG = "#F6F8F9";
const INK = "#0E1418";
const TEXT = "#3F4A52";
const LABEL = "#4E5A63";
const ACCENT = "#00729F";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: BG,
          padding: "72px 80px",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={ICON_DATA_URI} width={72} height={72} alt="Brain Memory" style={{ borderRadius: 16 }} />
          <span style={{ color: INK, fontSize: 34, fontWeight: 700, letterSpacing: -0.5 }}>Brain Memory</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", borderTop: `2px solid ${INK}`, paddingTop: 36 }}>
          <span style={{ color: INK, fontSize: 70, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2, maxWidth: 1000 }}>
            Your agents forget everything. Give them one memory they share.
          </span>
          <span style={{ marginTop: 26, color: TEXT, fontSize: 28, lineHeight: 1.4, maxWidth: 1000 }}>
            Markdown files in ~/.brain that fade when unused and strengthen when recalled, in Claude Code,
            Codex, ChatGPT and more.
          </span>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ color: ACCENT, fontSize: 26 }}>brainmemory.ai</span>
          <span style={{ color: LABEL, fontSize: 24 }}>npm i -g brain-memory</span>
        </div>
      </div>
    ),
    { ...size }
  );
}
