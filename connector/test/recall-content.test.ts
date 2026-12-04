// Recall over the connector carries each memory's stored text, because a chat
// host cannot open the file the way a CLI agent does. The text must come only
// from the memory's own file inside the brain, and must stay bounded.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { attachContent } from "../src/engine.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-content-"));
const brain = path.join(tmp, ".brain");
fs.mkdirSync(path.join(brain, "professional"), { recursive: true });

const mem = (id: string, body: string) => `---\nid: ${id}\ntype: decision\n---\n${body}\n`;
fs.writeFileSync(path.join(brain, "professional", "db.md"), mem("mem_a", "Chose Postgres over MongoDB: relational integrity and mature tooling."));
fs.writeFileSync(path.join(brain, "professional", "long.md"), mem("mem_long", "x".repeat(5000)));
fs.writeFileSync(path.join(brain, "professional", "quoted.md"), `---\nid: "mem_q"\n---\nQuoted id body.\n`);
fs.writeFileSync(path.join(tmp, "outside.md"), mem("mem_out", "outside the brain"));
fs.symlinkSync(path.join(tmp, "outside.md"), path.join(brain, "professional", "link.md"));

try {
  const [a] = attachContent(brain, [{ id: "mem_a", path: "professional/db.md" }]);
  assert.match(String(a.content), /relational integrity and mature tooling/, "body is attached, frontmatter is not");
  assert.ok(!String(a.content).includes("type: decision"));
  console.log("  ① the memory's own text is attached");

  // Several index entries naming one file (a damaged brain): only the owner gets the text.
  const shared = attachContent(brain, [{ id: "mem_other", path: "professional/db.md" }, { id: "mem_a", path: "professional/db.md" }]);
  assert.equal(shared[0].content, undefined, "a hit never receives another memory's text");
  assert.ok(shared[1].content);
  console.log("  ② an entry pointing at another memory's file gets no text");

  for (const p of ["../outside.md", path.join(tmp, "outside.md"), "professional/link.md", "professional", "professional/missing.md"]) {
    const [h] = attachContent(brain, [{ id: "mem_out", path: p }]);
    assert.equal(h.content, undefined, `no text for ${p}`);
  }
  console.log("  ③ paths outside the brain, symlinks out, directories and missing files yield nothing");

  const [long] = attachContent(brain, [{ id: "mem_long", path: "professional/long.md" }]);
  assert.ok(String(long.content).length < 1700 && long.content_truncated === true, "a long body is cut and marked");
  const many = attachContent(brain, Array.from({ length: 25 }, () => ({ id: "mem_long", path: "professional/long.md" })));
  const total = many.reduce((n, h) => n + String(h.content ?? "").length, 0);
  assert.ok(total <= 12100, `reply stays bounded (${total})`);
  assert.equal(many[24].content, undefined, "hits past the budget keep their title alone");
  console.log(`  ④ long bodies are shortened; 25 long hits total ${total} characters`);

  assert.equal(attachContent(brain, [{ id: "mem_q", path: "professional/quoted.md" }])[0].content, "Quoted id body.");
  assert.deepEqual(attachContent(path.join(tmp, "nope"), [{ id: "x", path: "a.md" }]), [{ id: "x", path: "a.md" }]);
  console.log("\n✅ RECALL CONTENT: text comes only from the memory's own file, inside the brain, within a cap.");
} catch (e) {
  console.error("\n❌ recall-content test failed:", e);
  process.exitCode = 1;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
