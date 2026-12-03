// Generates the wide Brain Memory LinkedIn covers (dark + light): the brand
// neuron app tile centered on a flat canvas, no text — matching the
// Omelas card_brain presentation. Output: website/public/linkedin_cover{,_light}.png
// at 6336×1584 (4× the 1584×396 LinkedIn banner).
//
// Run: node website/scripts/gen-linkedin-cover.mjs
// Deps: rsvg-convert (brew install librsvg). Pure file I/O — no fonts, no network.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");

import { DARK, tileBody } from "./brand-mark.mjs";

const W = 6336, H = 1584, cx = W / 2, cy = H / 2;
const TILE_SIZE = 1080;        // ~68% of banner height — prominent, centered

function coverSvg({ bg, shadow, shadowOpacity }) {
  const s = TILE_SIZE / 64, x = cx - TILE_SIZE / 2, y = cy - TILE_SIZE / 2, r = 14 * s;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="sh" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="26" stdDeviation="40" flood-color="${shadow}" flood-opacity="${shadowOpacity}"/></filter></defs>
  <rect width="${W}" height="${H}" fill="${bg}"/>
  <g filter="url(#sh)"><rect x="${x}" y="${y}" width="${TILE_SIZE}" height="${TILE_SIZE}" rx="${r}" ry="${r}" fill="${DARK.tile}"/></g>
  <g transform="translate(${x} ${y}) scale(${s})">${tileBody(DARK)}</g>
</svg>\n`;
}

const variants = [
  ["linkedin_cover.png", { bg: "#252525", shadow: "#000000", shadowOpacity: 0.55 }],
  ["linkedin_cover_light.png", { bg: "#F6F8F9", shadow: "#3a4654", shadowOpacity: 0.4 }],
];
for (const [name, opts] of variants) {
  const tmp = path.join(PUBLIC, name.replace(/\.png$/, ".svg"));
  fs.writeFileSync(tmp, coverSvg(opts));
  execFileSync("rsvg-convert", ["-w", String(W), "-h", String(H), tmp, "-o", path.join(PUBLIC, name)]);
  fs.rmSync(tmp);
  console.log("png  ✓ website/public/" + name + "  6336×1584");
}
console.log("\ndone.");
