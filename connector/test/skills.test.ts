// MCP skills extension (io.modelcontextprotocol/skills). Off by default; with
// CONNECTOR_ENABLE_SKILLS=1 the server declares the extension, lists the
// brain's publishable skills plus the built-in one, serves each file under
// skill:// with a manifest whose digests match the bytes, and withholds skills
// the core publish rules refuse.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { createApp } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";
import { SKILLS_EXTENSION } from "../src/skills.js";

function seedBrain(dir: string) {
  for (const c of ["captured", "_archived", "_skills/pg-migration", "_skills/web-recipe"]) fs.mkdirSync(path.join(dir, c), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({
    version: 2, created: "2026-01-01T00:00:00.000Z", last_updated: "2026-01-01T00:00:00.000Z", memory_count: 0, memories: {},
    config: { max_depth: 6, consolidation_threshold: 0.3, association_config: { spreading_activation_depth: 2, spreading_activation_decay: 0.5 } },
  }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
  const skill = (name: string, description: string, body: string) =>
    fs.writeFileSync(path.join(dir, "_skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\nstrength: 0.7\nuse_count: 4\n---\n\n${body}\n`);
  skill("pg-migration", "Add a Postgres migration", "# Steps\n\n1. Create the file.");
  skill("web-recipe", "Copied from a blog", "Do the thing.");
  fs.writeFileSync(path.join(dir, "skills-index.json"), JSON.stringify({ version: 1, skills: [
    { name: "pg-migration", description: "Add a Postgres migration", triggers: [], strength: 0.7, use_count: 4, fail_count: 0 },
    { name: "web-recipe", description: "Copied from a blog", triggers: [], strength: 0.6, use_count: 0, fail_count: 0, origin: "external" },
  ] }));
}

async function connect(userId: string) {
  const brainDir = resolveBrainDir(userId);
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const token = issueToken(userId, brainDir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read" });
  const client = new Client({ name: "skills-test", version: "0.0.1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return { client, close: async () => { await client.close(); srv.close(); } };
}

const Any = z.object({}).passthrough();
const sha = (text: string) => `sha256:${crypto.createHash("sha256").update(Buffer.from(text, "utf-8")).digest("hex")}`;

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-skills-"));
  const source = path.join(tmp, "source-brain");
  seedBrain(source);
  process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
  process.env.CONNECTOR_STORE = "local";
  process.env.DEV_LOCAL_BRAIN = source;

  // ① Flag off: no extension declared, skills/list is not a method.
  delete process.env.CONNECTOR_ENABLE_SKILLS;
  {
    const { client, close } = await connect("skills_off");
    try {
      assert.equal(client.getServerCapabilities()?.extensions, undefined);
      await assert.rejects(client.request({ method: "skills/list", params: {} } as any, Any));
    } finally { await close(); }
  }
  console.log("  ① flag off → no extension, skills/list unknown");

  // ② Flag on: list, get, read, with digests that match the served bytes.
  process.env.CONNECTOR_ENABLE_SKILLS = "1";
  {
    const { client, close } = await connect("skills_on");
    try {
      const caps = client.getServerCapabilities() as any;
      assert.deepEqual(caps.extensions[SKILLS_EXTENSION], {});
      assert.ok(caps.resources, "resources declared, as the extension requires");

      const list = (await client.request({ method: "skills/list", params: {} } as any, Any)) as any;
      const names = list.skills.map((s: any) => s.frontmatter.name);
      assert.deepEqual(names, ["using-brain-memory", "pg-migration"], "external-origin skill withheld");
      assert.equal(list.cacheScope, "private");
      assert.ok(list.ttlMs > 0);
      assert.equal(list.nextCursor, undefined);

      const entry = list.skills[1];
      assert.equal(entry.uri, "skill://pg-migration/SKILL.md");
      const got = (await client.request({ method: "skills/get", params: { uri: entry.uri } } as any, Any)) as any;
      assert.deepEqual(got.skill, entry);

      const read = await client.readResource({ uri: entry.uri });
      const file = read.contents[0] as any;
      assert.equal(file.mimeType, "text/markdown");
      assert.equal(entry.resources[0].digest, sha(file.text));
      assert.equal(entry.resources[0].size, Buffer.byteLength(file.text, "utf-8"));
      assert.ok(!/use_count|strength/.test(file.text), "volatile counters are not served");

      await assert.rejects(client.request({ method: "skills/get", params: { uri: "skill://web-recipe/SKILL.md" } } as any, Any));
      await assert.rejects(client.readResource({ uri: "skill://web-recipe/SKILL.md" }));
      await assert.rejects(client.request({ method: "skills/list", params: { cursor: "x" } } as any, Any));
    } finally { await close(); }
  }
  console.log("  ② flag on → list/get/read with matching sha256 manifests; withheld skill unreachable");

  delete process.env.CONNECTOR_ENABLE_SKILLS;
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\n✅ SKILLS: io.modelcontextprotocol/skills served from the brain, gated, digest-exact.");
}

main().catch((e) => { console.error(e); process.exit(1); });
