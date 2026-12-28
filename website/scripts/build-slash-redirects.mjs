// Appends one permanent redirect per page to out/_redirects: /docs/x -> /docs/x/.
//
// Every page is exported as <path>/index.html and linked with a trailing slash.
// Cloudflare answers the address without the slash with a temporary redirect
// (307), which tells a search engine to keep the old address. A rule here
// answers first, with a 301. Runs after `next build`.
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../out", import.meta.url));
const file = join(out, "_redirects");
const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
const taken = new Set(existing.split("\n").map((l) => l.trim().split(/\s+/)[0]).filter((s) => s.startsWith("/")));

const pages = [];
const walk = (dir, path) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith("_") || e.name === "404") continue;
    const p = `${path}/${e.name}`;
    if (existsSync(join(dir, e.name, "index.html")) && !taken.has(p)) pages.push(p);
    walk(join(dir, e.name), p);
  }
};
walk(out, "");
pages.sort();

appendFileSync(file, `${existing.endsWith("\n") ? "" : "\n"}\n# Added by scripts/build-slash-redirects.mjs: the address without the slash moves for good.\n${pages.map((p) => `${p} ${p}/ 301`).join("\n")}\n`);
console.log(`slash redirects: ${pages.length}`);
