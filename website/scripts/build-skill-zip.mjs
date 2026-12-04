// Packages the Claude skill for claude.ai, two ways, from one source
// (integrations/claude-skill):
//   brain-memory-plugin.zip  the plugin: the skill plus the hosted connector
//                            (Plugins page → Add → Upload plugin)
//   brain-memory-skill.zip   the skill alone, for the older Skills page
// In both, the folder is the archive's top-level entry, which is what claude.ai
// looks for. File times are pinned so a committed zip only changes when its
// contents do.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "../../integrations/claude-skill");
const outDir = path.resolve(here, "../public/downloads");
const pinned = new Date("2026-01-01T00:00:00Z");

function stage(root, files) {
  for (const [to, from] of files) {
    const dest = path.join(root, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(from, dest);
  }
  // Pin every entry's time, deepest first, so the archive is reproducible.
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      fs.utimesSync(p, pinned, pinned);
    }
  };
  walk(root);
  fs.utimesSync(root, pinned, pinned);
}

function zip(name, top, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "brain-skill-"));
  stage(path.join(tmp, top), files);
  const out = path.join(outDir, name);
  fs.mkdirSync(outDir, { recursive: true });
  fs.rmSync(out, { force: true });
  execFileSync("zip", ["-X", "-q", "-r", out, top], { cwd: tmp, env: { ...process.env, TZ: "UTC" } });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`${name} → ${path.relative(process.cwd(), out)}`);
}

const skill = path.join(src, "brain-memory/SKILL.md");
zip("brain-memory-skill.zip", "brain-memory", [["SKILL.md", skill]]);
zip("brain-memory-plugin.zip", "brain-memory", [
  [".claude-plugin/plugin.json", path.join(src, "plugin/.claude-plugin/plugin.json")],
  [".mcp.json", path.join(src, "plugin/.mcp.json")],
  ["skills/brain-memory/SKILL.md", skill],
]);
