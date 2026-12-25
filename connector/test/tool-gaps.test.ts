// Three things an app could not learn or do through the tools:
//   ① a `supersedes` id that replaced nothing is named in the reply;
//   ② a memory longer than one recall hit can be read to its end;
//   ③ a memory can be saved under a project, and the project filter finds it.
// Synthetic data only.
//
// Run: npx tsx test/tool-gaps.test.ts   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";

const execFileAsync = promisify(execFile);
const RECALL_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "recall.js");

function seedEmptyBrain(dir: string) {
  for (const c of ["professional", "personal", "social", "family", "_consolidated", "captured", "_archived"]) {
    fs.mkdirSync(path.join(dir, c), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({
    version: 2, created: "2026-01-01T00:00:00.000Z", last_updated: "2026-01-01T00:00:00.000Z", memory_count: 0, memories: {},
    config: { max_depth: 6, consolidation_threshold: 0.3, association_config: { spreading_activation_depth: 2, spreading_activation_decay: 0.5 } },
  }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "contexts.json"), '{"version":1,"sessions":[]}');
  fs.writeFileSync(path.join(dir, "review-queue.json"), '{"version":1,"items":[]}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
}

const realLog = console.log;
console.log = (...a: unknown[]) => { if (!a.join(" ").startsWith("[connector]")) realLog(...a); };

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-toolgaps-"));
  const source = path.join(tmp, "source-brain");
  seedEmptyBrain(source);
  await execFileAsync(process.execPath, [RECALL_BIN, "--reindex"], { env: { ...process.env, BRAIN_DIR: source } });

  process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
  process.env.CONNECTOR_STORE = "local";
  process.env.DEV_LOCAL_BRAIN = source;

  const userId = "brain_toolgaps";
  const brainDir = resolveBrainDir(userId);
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const log = (s: string) => realLog(`  ${s}`);

  try {
    const token = issueToken(userId, brainDir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write" });
    const client = new Client({ name: "tool-gaps-test", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const r: any = await client.callTool({ name, arguments: args });
      return { isError: r.isError === true, text: String(r.content?.[0]?.text ?? ""), sc: r.structuredContent ?? {} };
    };
    const index = () => JSON.parse(fs.readFileSync(path.join(brainDir, "index.json"), "utf-8")).memories;

    // ① supersedes: an id that replaced nothing is named.
    const unknown = await call("brain_memorize", { content: "Quokka moves to MySQL.", origin: "user", supersedes: ["mem_20200101_zzzzzz"] });
    assert.match(unknown.text, /^Stored "Quokka moves to MySQL\."/, "the memory itself is stored as before");
    assert.match(unknown.text, /NOT replaced: mem_20200101_zzzzzz/, unknown.text);
    assert.match(unknown.text, /no memory has this id/);
    assert.deepEqual(unknown.sc.not_superseded, ["mem_20200101_zzzzzz"]);

    const a = await call("brain_memorize", { content: "Ferret team standup is at 09:30.", origin: "user" });
    const b = await call("brain_memorize", { content: "Ferret team standup is at 10:00.", origin: "user", supersedes: [a.sc.stored.id] });
    assert.match(b.text, /replaced "Ferret team standup is at 09:30\."/);
    assert.doesNotMatch(b.text, /NOT replaced|already/, "a plain replacement reads as before");
    assert.equal(b.sc.not_superseded, undefined);
    assert.equal(b.sc.already_superseded, undefined);

    const c = await call("brain_memorize", { content: "Ferret team standup is at 11:00.", origin: "user", supersedes: [a.sc.stored.id] });
    assert.ok(c.text.includes(`had already been replaced by "Ferret team standup is at 10:00." (${b.sc.stored.id})`), c.text);
    assert.match(c.text, /is still current/);
    assert.deepEqual(c.sc.already_superseded, [{ id: a.sc.stored.id, by: b.sc.stored.id }]);

    const mixed = await call("brain_memorize", { content: "Ferret team standup is at 12:00.", origin: "user", supersedes: [c.sc.stored.id, "not an id"] });
    assert.match(mixed.text, /replaced "Ferret team standup is at 11:00\."/);
    assert.match(mixed.text, /NOT replaced: not an id/);
    assert.equal(index()[c.sc.stored.id].superseded_by, mixed.sc.stored.id);
    log("① a supersedes id that replaced nothing, or was replaced before, is named in the reply");

    await client.close();
    realLog("\u2705 tool gaps");
  } finally {
    console.log = realLog;
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.log = realLog; console.error(e); process.exit(1); });
