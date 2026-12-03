import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  BRAIN_TOOLS,
  memorizeVia,
  recallVia,
  renderBrainContext,
  runBrainTool,
  withBrainContext,
} from "../brain-openai.mjs";

const hit = (id, title) => ({ id, title, receipt: `◉ memory: "${title}" (decision, 2d)` });

describe("withBrainContext", () => {
  it("puts the recall block before the user message and keeps it out of history", () => {
    const { messages, history, recalled } = withBrainContext([], "how do we paginate?", {
      recall: () => [hit("m1", "Cursor pagination")],
    });
    assert.equal(recalled.length, 1);
    assert.deepEqual(messages.map((m) => m.role), ["system", "user"]);
    assert.match(messages[0].content, /Cursor pagination/);
    assert.deepEqual(history, [{ role: "user", content: "how do we paginate?" }]);
  });

  it("sends just the user message when nothing is recalled", () => {
    const { messages } = withBrainContext([{ role: "assistant", content: "hi" }], "q", { recall: () => [] });
    assert.deepEqual(messages.map((m) => m.role), ["assistant", "user"]);
  });

  it("drops the weakest matches to stay under the budget", () => {
    const many = Array.from({ length: 40 }, (_, i) => hit(`m${i}`, `Memory number ${i} with a long title`));
    const text = renderBrainContext(many, { budgetTokens: 200 });
    assert.ok(Math.ceil(text.length / 4) <= 200);
    assert.match(text, /m0\)/);
    assert.doesNotMatch(text, /m39\)/);
  });
});

describe("tools", () => {
  it("defines brain_recall and brain_memorize in OpenAI function format", () => {
    assert.deepEqual(BRAIN_TOOLS.map((t) => t.function.name), ["brain_recall", "brain_memorize"]);
    for (const t of BRAIN_TOOLS) assert.equal(t.type, "function");
  });

  it("runs a recall call and returns a tool message", () => {
    const out = runBrainTool(
      { id: "c1", function: { name: "brain_recall", arguments: '{"query":"deploys"}' } },
      { recall: () => [hit("m1", "Deploy on Fridays")] },
    );
    assert.equal(out.role, "tool");
    assert.equal(out.tool_call_id, "c1");
    assert.equal(JSON.parse(out.content)[0].id, "m1");
  });

  it("ignores tools that are not brain's and reports bad JSON", () => {
    assert.equal(runBrainTool({ id: "x", function: { name: "weather", arguments: "{}" } }), null);
    const bad = runBrainTool({ id: "y", function: { name: "brain_recall", arguments: "{" } });
    assert.match(bad.content, /not valid JSON/);
  });

  it("fails soft when the brain CLI is missing", () => {
    assert.deepEqual(recallVia("anything", { bin: "brain-does-not-exist" }), []);
    assert.match(memorizeVia({ content: "x" }, { bin: "brain-does-not-exist" }).error, /memorize failed/);
    assert.match(memorizeVia({ content: "  " }).error, /content is required/);
  });
});

describe("against the real CLI", () => {
  const BRAIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../bin/brain.js");
  it("memorizes, then recalls the same memory", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "brain-or-"));
    fs.mkdirSync(path.join(home, ".brain"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".brain", "index.json"),
      JSON.stringify({ version: "2.0", memory_count: 0, memories: {}, last_updated: new Date().toISOString() }),
    );
    const exec = (_bin, args, o) => {
      const env = { ...o.env, HOME: home, USERPROFILE: home };
      delete env.BRAIN_DIR;
      return execFileSync("node", [BRAIN, ...args], { ...o, env });
    };
    const stored = memorizeVia({ content: "We deploy the API on Fridays only.", type: "decision", origin: "user" }, { exec });
    assert.ok(stored.id, JSON.stringify(stored));
    const hits = recallVia("when do we deploy the API", { exec });
    assert.ok(hits.some((h) => h.id === stored.id), JSON.stringify(hits));
    fs.rmSync(home, { recursive: true, force: true });
  });
});
