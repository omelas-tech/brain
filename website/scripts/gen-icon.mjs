// Writes every Brain Memory icon asset from the canonical mark in
// brand-mark.mjs and rasterizes the PNGs (website, plugin, brand kit,
// Brain Cloud panel, Omelas product card).
// Run: node website/scripts/gen-icon.mjs   (needs rsvg-convert)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DARK, LIGHT, tileSvg, markSvg } from "./brand-mark.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = path.resolve(ROOT, "..", "brain-cloud");
const OMELAS = path.resolve(ROOT, "..", "omelas");
const rel = (abs) => path.relative(path.resolve(ROOT, ".."), abs);

const write = (abs, content) => {
  if (!fs.existsSync(path.dirname(abs))) return;
  fs.writeFileSync(abs, content);
  console.log("svg  ✓", rel(abs));
};
const raster = (src, abs, px) => {
  if (!fs.existsSync(path.dirname(abs))) return;
  const tmp = abs + ".src.svg";
  fs.writeFileSync(tmp, src);
  execFileSync("rsvg-convert", ["-w", String(px), "-h", String(px), tmp, "-o", abs]);
  fs.unlinkSync(tmp);
  console.log("png  ✓", rel(abs), px + "px");
};

// ---- website + plugin ----
write(path.join(ROOT, "website/public/icon.svg"), tileSvg(1024));
write(path.join(ROOT, "website/public/favicon.svg"), tileSvg(32, DARK, 4));
write(path.join(ROOT, "website/public/icon-mark.svg"), markSvg(1024));
write(path.join(ROOT, "assets/icon.svg"), tileSvg(1024));
raster(tileSvg(1024), path.join(ROOT, "website/public/icon.png"), 1024);
raster(tileSvg(32, DARK, 4), path.join(ROOT, "website/public/favicon-32.png"), 32);
raster(tileSvg(16, DARK, 5), path.join(ROOT, "website/public/favicon-16.png"), 16);
raster(tileSvg(1024), path.join(ROOT, "assets/icon.png"), 1024);

// ---- brand kit ----
const BRAND = path.join(ROOT, "assets/brand");
write(path.join(BRAND, "icon-dark.svg"), tileSvg(1024, DARK));
write(path.join(BRAND, "icon-light.svg"), tileSvg(1024, LIGHT));
write(path.join(BRAND, "mark-dark.svg"), markSvg(1024, DARK));
write(path.join(BRAND, "mark-light.svg"), markSvg(1024, LIGHT));
for (const px of [1024, 512, 256, 128, 64]) {
  const w = px <= 64 ? 4 : 3;
  raster(tileSvg(px, DARK, w), path.join(BRAND, `png/icon-dark-${px}.png`), px);
  raster(tileSvg(px, LIGHT, w), path.join(BRAND, `png/icon-light-${px}.png`), px);
}
raster(markSvg(1024, DARK), path.join(BRAND, "png/mark-dark-1024.png"), 1024);
raster(markSvg(1024, LIGHT), path.join(BRAND, "png/mark-light-1024.png"), 1024);

// ---- Brain Cloud panel (app.brainmemory.work) ----
write(path.join(CLOUD, "web/public/favicon.svg"), tileSvg(32, DARK, 4));
write(path.join(CLOUD, "web/public/brain-icon.svg"), tileSvg(256));
raster(tileSvg(32, DARK, 4), path.join(CLOUD, "web/public/favicon-32.png"), 32);
raster(tileSvg(16, DARK, 5), path.join(CLOUD, "web/public/favicon-16.png"), 16);

// ---- Omelas product card ----
raster(tileSvg(1024), path.join(OMELAS, "public/brain_icon.png"), 1024);

console.log("\ndone.");
