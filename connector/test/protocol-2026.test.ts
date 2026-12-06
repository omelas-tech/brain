// MCP 2026-07-28 support, next to the 2025 protocols the directory clients use.
//   ① A 2026-07-28 client negotiates that revision through server/discover and
//     gets the server instructions.
//   ② tools/list is publicly cacheable (same for every user, no user data), uses
//     the SDK's own schema form, and lists the same tools as a 2025 client sees.
//   ③ Tool calls work and stay private-scoped; the write scope is still enforced.
//   ④ Skills (when enabled) are private-scoped: they are per-user.
//   ⑤ A default (2025) client still negotiates a 2025 revision.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";
import { CACHE_SCOPE_KEY } from "../src/result.js";

function seedBrain(dir: string) {
  for (const c of ["captured", "_archived", "_skills/pg-migration"]) fs.mkdirSync(path.join(dir, c), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({
    version: 2, created: "2026-01-01T00:00:00.000Z", last_updated: "2026-01-01T00:00:00.000Z", memory_count: 0, memories: {},
    config: { max_depth: 6, consolidation_threshold: 0.3, association_config: { spreading_activation_depth: 2, spreading_activation_decay: 0.5 } },
  }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
  fs.writeFileSync(path.join(dir, "_skills", "pg-migration", "SKILL.md"),
    "---\nname: pg-migration\ndescription: \"Add a Postgres migration\"\n---\n\n# Steps\n\n1. Create the file.\n");
  fs.writeFileSync(path.join(dir, "skills-index.json"), JSON.stringify({ version: 1, skills: [
    { name: "pg-migration", description: "Add a Postgres migration", triggers: [], strength: 0.7, use_count: 1, fail_count: 0 },
  ] }));
}

async function connect(userId: string, scope: string, modern: boolean) {
  const brainDir = resolveBrainDir(userId);
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const token = issueToken(userId, brainDir, { aud: `http://localhost:${port}/mcp`, scope });
  const client = new Client(
    { name: "protocol-2026-test", version: "0.0.1" },
    modern ? { versionNegotiation: { mode: "auto" } } : {},
  );
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return { client, close: async () => { await client.close(); srv.close(); } };
}

const Any = z.object({}).passthrough();

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-2026-"));
  const source = path.join(tmp, "source-brain");
  seedBrain(source);
  process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
  process.env.CONNECTOR_STORE = "local";
  process.env.DEV_LOCAL_BRAIN = source;
  process.env.CONNECTOR_ENABLE_UI = "1";
  process.env.CONNECTOR_ENABLE_SKILLS = "1";

  let legacyTools: string[] = [];
  {
    const { client, close } = await connect("proto_legacy", "brain.read", false);
    try {
      const v = client.getNegotiatedProtocolVersion();
      assert.ok(v && v.startsWith("2025-"), `default client stays on a 2025 revision (got ${v})`);
      const tools = (await client.listTools()).tools;
      legacyTools = tools.map((t) => t.name).sort();
      assert.deepEqual(tools[0].execution, { taskSupport: "forbidden" }, "2025 clients keep the reviewed execution field");
    } finally { await close(); }
  }
  console.log("  ⑤ default client → 2025 revision, reviewed tool surface");

  {
    const { client, close } = await connect("proto_modern", "brain.read brain.write", true);
    try {
      assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
      assert.match(client.getInstructions() ?? "", /Brain Memory is the user's long-term memory/);
      console.log("  ① 2026-07-28 negotiated through server/discover, instructions served");

      const list: any = await client.request({ method: "tools/list", params: {} } as any, Any);
      assert.equal(list.cacheScope, "public");
      assert.equal(list.ttlMs, 600_000);
      assert.deepEqual(list.tools.map((t: any) => t.name).sort(), legacyTools, "same tools in both eras");
      const recallTool = list.tools.find((t: any) => t.name === "brain_recall");
      assert.equal(recallTool.execution, undefined, "no 2025 task field on 2026-07-28");
      assert.notEqual(recallTool.inputSchema.$schema, "http://json-schema.org/draft-07/schema#");
      assert.ok(recallTool.inputSchema.properties.query, "recall schema still describes its fields");
      console.log("  ② tools/list public + cacheable, SDK schema form, same tools as 2025");

      const recall: any = await client.callTool({ name: "brain_recall", arguments: { query: "anything" } });
      assert.ok(!recall.isError, JSON.stringify(recall));
      assert.equal(recall._meta?.[CACHE_SCOPE_KEY], "private");
      const stored: any = await client.callTool({ name: "brain_memorize", arguments: { content: "Deploys go out Tuesdays.", origin: "user" } });
      assert.ok(!stored.isError, JSON.stringify(stored));
      console.log("  ③ tool calls work and stay private-scoped");

      const skills: any = await client.request({ method: "skills/list", params: {} } as any, Any);
      assert.ok(skills.skills.some((s: any) => s.frontmatter.name === "pg-migration"));
      assert.equal(skills.cacheScope, "private", "skills are per-user");
      console.log("  ④ skills/list private-scoped on 2026-07-28");
    } finally { await close(); }
  }

  {
    const { client, close } = await connect("proto_modern_ro", "brain.read", true);
    try {
      const denied: any = await client.callTool({ name: "brain_memorize", arguments: { content: "nope", origin: "user" } });
      assert.equal(denied.isError, true);
      assert.match(denied.content[0].text, /brain\.write/);
    } finally { await close(); }
  }
  console.log("  ③ read-only token refused for writes on 2026-07-28");

  console.log("\n✅ PROTOCOL 2026-07-28: discover, public tool-list caching, private memory and skills, 2025 clients unchanged.");
}

main().catch((e) => {
  console.error("\n❌ protocol-2026 test failed:", e);
  process.exit(1);
});
