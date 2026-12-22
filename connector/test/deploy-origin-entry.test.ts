// The nginx entry that Cloudflare delivers to (deploy/nginx-mcp-origin.conf) is
// installed on the server by hand, so the server's copy can drift from the
// repository's. A deploy runs deploy/check-origin-entry.sh to say so. Pinned:
//   ① the same bytes: silent, exit 0;
//   ② different bytes: a warning that names both files and how to install, exit 1;
//   ③ nothing installed: says so, exit 1;
//   ④ the repository's file missing (an old checkout): silent, exit 0;
//   ⑤ the deploy script runs it and a warning never stops the deploy.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEPLOY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy");
const SCRIPT = path.join(DEPLOY, "check-origin-entry.sh");

function run(expected: string, installed: string) {
  const r = spawnSync("bash", [SCRIPT, expected, installed], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-origin-"));
const repo = path.join(tmp, "repo.conf");
const live = path.join(tmp, "live.conf");
const real = fs.readFileSync(path.join(DEPLOY, "nginx-mcp-origin.conf"), "utf8");
fs.writeFileSync(repo, real);

// ① Same bytes.
fs.writeFileSync(live, real);
let r = run(repo, live);
assert.equal(r.code, 0, r.out);
assert.equal(r.out, "", "says nothing when they match");
console.log("  ① the same file: silent");

// ② One address range gone from the server's copy.
fs.writeFileSync(live, real.replace(/^.*173\.245\.48\.0\/20.*\n/m, ""));
assert.notEqual(fs.readFileSync(live, "utf8"), real, "the test changed the file");
r = run(repo, live);
assert.equal(r.code, 1);
assert.match(r.out, /differs/);
assert.ok(r.out.includes(repo) && r.out.includes(live), `names both files: ${r.out}`);
assert.match(r.out, /nginx -t/, "says how to install it");
console.log("  ② a different file: a warning with both names and how to install");

// ③ Nothing installed.
fs.rmSync(live);
r = run(repo, live);
assert.equal(r.code, 1);
assert.match(r.out, /not installed/);
console.log("  ③ nothing installed: says so");

// ④ An old checkout without the file has nothing to compare.
r = run(path.join(tmp, "absent.conf"), live);
assert.equal(r.code, 0, r.out);
assert.equal(r.out, "");
console.log("  ④ no file in the repository: silent");

// ⑤ The deploy script runs it, on the server's installed copy, and goes on after a warning.
const deploy = fs.readFileSync(path.join(DEPLOY, "deploy.sh"), "utf8");
const line = deploy.split("\n").find((l) => l.includes("check-origin-entry.sh"));
assert.ok(line, "deploy.sh runs the check");
assert.ok(line.includes("deploy/nginx-mcp-origin.conf") && line.includes("/etc/nginx/sites-available/mcp-origin"), line);
assert.match(line, /\|\| true\s*$/, "a warning does not stop the deploy");
console.log("  ⑤ deploy.sh runs it and goes on");

fs.rmSync(tmp, { recursive: true, force: true });
console.log("\n✅ ORIGIN ENTRY: a deploy says when the server's nginx entry differs from the repository's.");
