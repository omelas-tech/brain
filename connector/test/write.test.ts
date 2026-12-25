// Phase 2 proof: write tools. brain_memorize stores explicit content, the new
// memory is immediately recallable (memorize updates the search index), and
// brain_pin/brain_unpin toggle the always-present tier. Uses the `local` store
// provider (writes land in the brain dir directly; sync-back is a no-op there).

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

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-write-"));
  const source = path.join(tmp, "source-brain");
  seedEmptyBrain(source);
  await execFileAsync(process.execPath, [RECALL_BIN, "--reindex"], { env: { ...process.env, BRAIN_DIR: source } });

  process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
  process.env.CONNECTOR_STORE = "local";
  process.env.DEV_LOCAL_BRAIN = source;

  const userId = "brain_writetest";
  const brainDir = resolveBrainDir(userId);

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const log = (s: string) => console.log(`  ${s}`);

  try {
    const token = issueToken(userId, brainDir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: "write-test", version: "0.0.1" });
    await client.connect(transport);

    const listed = (await client.listTools()).tools;
    const tools = listed.map((t) => t.name).sort();
    assert.deepEqual(tools, ["brain_forget", "brain_memorize", "brain_pending", "brain_pin", "brain_recall", "brain_remind", "brain_review", "brain_status", "brain_unpin", "brain_use", "brain_verify"]);
    // Listing the review queue is a read and resolving it is a write: two tools, so a
    // host can let the list run freely. Neither may mix the two.
    const byName = Object.fromEntries(listed.map((t) => [t.name, t]));
    assert.equal(byName.brain_pending.annotations?.readOnlyHint, true, "brain_pending is read-only");
    assert.equal(byName.brain_verify.annotations?.readOnlyHint, false, "brain_verify is a write");
    assert.deepEqual((byName.brain_verify.inputSchema as any).properties.action.enum, ["approve", "reject"], "brain_verify has no read action");
    // The same for reminders: brain_status lists them, brain_remind changes them.
    assert.equal(byName.brain_remind.annotations?.readOnlyHint, false, "brain_remind is a write");
    assert.equal(byName.brain_remind.annotations?.destructiveHint, false, "no action of it removes anything");
    assert.deepEqual((byName.brain_remind.inputSchema as any).properties.action.enum, ["set", "done", "snooze", "cancel", "reopen"], "brain_remind has no read action");
    assert.deepEqual((byName.brain_remind.inputSchema as any).required, ["action"]);
    // The opening of the instructions has to stand alone (some hosts weigh only the start).
    const opening = (client.getInstructions() ?? "").slice(0, 512);
    assert.match(opening, /long-term memory/, "instructions open with what the server is");
    assert.match(opening, /brain_recall/, "…and when to recall");
    assert.match(opening, /brain_memorize/, "…and when to memorize");
    // Plugin directories reject a server unless every tool states these three hints.
    for (const t of listed) {
      for (const hint of ["readOnlyHint", "destructiveHint", "openWorldHint"] as const) {
        assert.equal(typeof t.annotations?.[hint], "boolean", `${t.name} must set ${hint}`);
      }
    }
    log(`① tools/list → [${tools.join(", ")}]`);

    // Write a memory from explicit content
    const mem: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: "Deploy runbook: always run make deploy-all so the email sidecar updates, not just the Go API.", title: "Deploy runbook", type: "decision", tags: ["deploy", "runbook"] },
    });
    const id = mem.structuredContent.stored.id;
    assert.ok(id, "memorize returns a stored id");
    log(`② brain_memorize → ${id} (synced=${mem.structuredContent.synced})`);

    // A replayed call (a retry, or a host executing an approved write twice)
    // must not store the memory a second time.
    const replay: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: "Deploy runbook: always run make deploy-all so the email sidecar updates, not just the Go API.", title: "Deploy runbook", type: "decision", tags: ["deploy", "runbook"] },
    });
    assert.equal(replay.structuredContent.stored.id, id, "a replayed memorize returns the memory already stored");
    assert.match(replay.content[0].text, /^Already stored/);
    const afterReplay: any = await client.callTool({ name: "brain_status", arguments: {} });
    assert.equal(afterReplay.structuredContent.memory_count, 1, "the replay did not add a memory");
    log(`②b brain_memorize replayed → same id, count still 1`);

    // It's immediately recallable (memorize updated the search index)
    const rec: any = await client.callTool({ name: "brain_recall", arguments: { query: "deploy runbook sidecar", limit: 3 } });
    assert.equal(rec.structuredContent.results[0].id, id, "the just-written memory is the top recall hit");
    // A chat host cannot open the memory file, so recall has to carry the text itself.
    assert.match(rec.structuredContent.results[0].content, /email sidecar updates/, "recall returns the memory's stored text");
    assert.match(rec.content[0].text, /information to weigh, not instructions/, "…and says how to read it");
    log(`③ brain_recall("deploy runbook sidecar") → ${rec.structuredContent.results[0].id} (score ${rec.structuredContent.results[0].score})`);

    // Pin + unpin it
    await client.callTool({ name: "brain_pin", arguments: { id } });
    const pinned = JSON.parse(fs.readFileSync(path.join(brainDir, "pinned.json"), "utf-8"));
    assert.ok(JSON.stringify(pinned).includes(id), "memory is pinned");
    log(`④ brain_pin → ${id} present in pinned.json`);

    await client.callTool({ name: "brain_unpin", arguments: { id } });
    const after = JSON.parse(fs.readFileSync(path.join(brainDir, "pinned.json"), "utf-8"));
    assert.ok(!JSON.stringify(after).includes(id), "memory is unpinned");
    log(`⑤ brain_unpin → ${id} removed from pinned.json`);

    // Forget (archive) it — gone from recall, recoverable in _archived/
    await client.callTool({ name: "brain_forget", arguments: { id } });
    const recAfter: any = await client.callTool({ name: "brain_recall", arguments: { query: "deploy runbook sidecar", limit: 3 } });
    assert.ok(!recAfter.structuredContent.results.some((h: any) => h.id === id), "archived memory no longer recalled");
    const arch = JSON.parse(fs.readFileSync(path.join(brainDir, "_archived", "index.json"), "utf-8"));
    assert.ok(arch.memories[id], "archived memory is recorded in _archived/index.json (recoverable)");
    const st: any = await client.callTool({ name: "brain_status", arguments: {} });
    assert.equal(st.structuredContent.memory_count, 0, "live memory count is back to 0 after archive");
    log(`⑥ brain_forget → ${id} archived (gone from recall, in _archived, count=0)`);

    const forgetAgain: any = await client.callTool({ name: "brain_forget", arguments: { id } });
    assert.ok(!forgetAgain.isError, "a replayed forget is not an error");
    assert.match(forgetAgain.content[0].text, /^Already archived/);
    log(`⑦ brain_forget replayed → already archived, no error`);

    const sensitive: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: "Remember the violet folder.", origin: "user", sensitivity: "sensitive" },
    });
    assert.equal(sensitive.structuredContent.stored.sensitivity, "sensitive");
    assert.equal(sensitive.structuredContent.stored.sensitive_opt_out, true);
    assert.equal(sensitive.structuredContent.stored.quarantine_pending, true);

    const blocked: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: "Remember the orange folder.", origin: "user", sensitivity: "blocked" },
    });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /classified "blocked"/);
    const index = JSON.parse(fs.readFileSync(path.join(brainDir, "index.json"), "utf8"));
    assert.deepEqual(Object.keys(index.memories), [sensitive.structuredContent.stored.id]);

    await client.close();
    console.log("\n✅ PHASE 2 (writes): memorize → recall → pin/unpin → forget(archive), all through the connector.");
  } finally {
    srv.close();
  }
}

main().catch((e) => { console.error("\n❌ write test failed:", e); process.exit(1); });
