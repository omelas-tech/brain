// The first write, and what happens when a write does not reach the store.
//
// A new user connects to an empty brain. Nothing used to tell them, or the model,
// what to do next, so most never stored anything. And when an upload failed, the
// only trace was a few words in one tool reply. This proves:
//   • the server instructions ask the model to offer to remember durable things;
//   • the server instructions say the brain is empty when it is at connect time,
//     so the model brings it up without first calling a tool;
//   • brain_status and brain_recall say so when the brain is empty, and stop
//     saying so once it is not;
//   • each tool call is logged by name and brain id, never with content;
//   • a failed upload is stated in the reply AND logged, and the next call
//     retries it;
//   • an account with no brain in the store gets told, not a silent "Stored";
//   • a request body that is not JSON gets a 400 and one log line, not a stack trace.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp, EMPTY_BRAIN_HINT, EMPTY_BRAIN_INSTRUCTION } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-first-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_REPULL_TTL_MS = "0";
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = "0"; // pacing has its own test (sync-pacing.test.ts)
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

// The store: one never-pushed brain for "tok-new", no brain at all for "tok-none".
const cloud = { checksum: null as string | null, putOk: true, puts: 0 };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  const method = (init?.method ?? "GET").toUpperCase();
  const bearer = String(init?.headers?.Authorization ?? "");
  if (u.endsWith("/api/brains")) {
    const brains = bearer.endsWith("tok-none") ? [] : [{ id: "b1", created_at: "2026-01-01T00:00:00.000Z", checksum: cloud.checksum }];
    return { ok: true, status: 200, json: async () => brains } as any;
  }
  if (method === "PUT") {
    cloud.puts++;
    if (!cloud.putOk) return { ok: false, status: 500, json: async () => ({}) } as any;
    cloud.checksum = `c${cloud.puts}`;
    return { ok: true, status: 200, json: async () => ({ checksum: cloud.checksum }) } as any;
  }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) } as any; // nothing pushed yet
}) as typeof fetch;

// Capture what the connector logs.
const logged: string[] = [];
const realError = console.error;
const realWarn = console.warn;
const realLog = console.log;
console.log = (...a: unknown[]) => {
  const line = a.join(" ");
  if (line.startsWith("[connector]")) logged.push(line); else realLog(...a);
};
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
console.warn = (...a: unknown[]) => { logged.push(a.join(" ")); };

async function connect(port: number, userId: string, storeToken: string) {
  const token = issueToken(userId, resolveBrainDir(userId), {
    aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: storeToken,
  });
  const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "first-write-test", version: "0.0.1" });
  await client.connect(transport);
  return client;
}

async function main() {
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const log = (s: string) => console.log(`  ${s}`);

  try {
    const client = await connect(port, "brain_newuser", "tok-new");

    const instructions = client.getInstructions() ?? "";
    assert.match(instructions, /offer in one short line to remember it/);
    assert.match(instructions, /store it only after they agree/, "offering is not consent: the user still decides");
    assert.ok(instructions.includes(EMPTY_BRAIN_INSTRUCTION), "an empty brain is named in the instructions");
    assert.ok(instructions.indexOf(EMPTY_BRAIN_INSTRUCTION) < 500, "the empty-brain note follows the opening, not the end of the text");
    assert.ok(instructions.startsWith("Brain Memory is the user's long-term memory"), "what the server is still comes first");
    assert.match(EMPTY_BRAIN_INSTRUCTION, /remember that/, "the user is told how to save");
    assert.match(EMPTY_BRAIN_HINT, /remember that/, "the tool hint tells the user how to save too");
    log("① instructions: offer to remember durable things, store only on agreement; brain is empty");

    const st: any = await client.callTool({ name: "brain_status", arguments: {} });
    assert.equal(st.structuredContent.memory_count, 0);
    assert.equal(st.structuredContent.next_step, EMPTY_BRAIN_HINT);
    const rec: any = await client.callTool({ name: "brain_recall", arguments: { query: "anything at all" } });
    assert.equal(rec.structuredContent.empty_brain, true);
    assert.ok(rec.content[0].text.includes(EMPTY_BRAIN_HINT));
    log("② empty brain: brain_status and brain_recall both give the next step");

    const mem: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: "The team deploys on Tuesdays after the standup.", title: "Deploy day", origin: "user" },
    });
    assert.equal(mem.structuredContent.synced, true);
    assert.match(mem.content[0].text, /— synced/);
    assert.doesNotMatch(mem.content[0].text, /password or a key/);
    // Text that looks like a credential is stored, and the model is told to say so.
    const key = `AKIA${"IOSFODNN7EXAMPLE"}`;
    const leaked: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: `The deploy account uses ${key}.`, title: "Deploy account", origin: "user" },
    });
    assert.match(leaked.content[0].text, /^Stored "Deploy account".* — This looks like it holds a password or a key\..*Tell the user/);
    assert.ok(!leaked.content[0].text.includes(key), "the answer does not repeat it");
    const st2: any = await client.callTool({ name: "brain_status", arguments: {} });
    assert.equal(st2.structuredContent.next_step, undefined);
    const miss: any = await client.callTool({ name: "brain_recall", arguments: { query: "zebra quartz xylophone" } });
    assert.equal(miss.structuredContent.empty_brain, undefined, "no match in a non-empty brain is not an empty brain");
    const again = await connect(port, "brain_newuser", "tok-new");
    assert.ok(!(again.getInstructions() ?? "").includes(EMPTY_BRAIN_INSTRUCTION), "a brain with memories is not called empty");
    await again.close();
    assert.ok(logged.some((l) => l === "[connector] tool brain_memorize brain_newuser"), "tool calls are logged by name and brain id");
    assert.ok(!logged.some((l) => l.includes("Tuesdays")), "never with memory content");
    log("③ first memory stored and synced; the hint is gone, from tools and from instructions");

    // The store starts failing: the reply says so, the journal says so.
    cloud.putOk = false;
    logged.length = 0;
    const lost: any = await client.callTool({
      name: "brain_memorize",
      arguments: { content: "Staging lives in the eu-west region.", title: "Staging region", origin: "user" },
    });
    assert.equal(lost.structuredContent.synced, false);
    assert.match(lost.content[0].text, /NOT synced to Brain Cloud.*sync upload 500/);
    assert.ok(logged.some((l) => /sync-back failed for brain_newuser: upload answered 500/.test(l)), "a failed upload is logged");
    assert.ok(!logged.some((l) => l.includes("tok-new") || l.includes("eu-west")), "no token or memory content in the log");
    log("④ failed upload: stated in the reply and logged, without token or content");

    // The store recovers: the next call of any kind pushes the waiting write.
    cloud.putOk = true;
    const before = cloud.puts;
    await client.callTool({ name: "brain_status", arguments: {} });
    assert.equal(cloud.puts, before + 1, "the unsynced write is retried on the next call");
    await client.callTool({ name: "brain_status", arguments: {} });
    assert.equal(cloud.puts, before + 1, "and not again once it has landed");
    log("⑤ the waiting write is pushed by the next call, once");

    // Signed in, but the account has no brain in the store.
    logged.length = 0;
    const orphan = await connect(port, "brain_nobrain", "tok-none");
    const nowhere: any = await orphan.callTool({
      name: "brain_memorize",
      arguments: { content: "Prefers tabs over spaces.", title: "Indentation", origin: "user" },
    });
    assert.equal(nowhere.structuredContent.synced, false);
    assert.match(nowhere.content[0].text, /NOT synced.*no brain in Brain Cloud/);
    assert.ok(logged.some((l) => /sync-back skipped for brain_nobrain/.test(l)));
    log("⑥ account without a brain: the write is reported as not synced, and logged");

    // The same on a self-hosted connector: no Google account, no app to be sent to.
    process.env.CONNECTOR_IDP = "static";
    try {
      const own = await connect(port, "brain_nobrain_selfhost", "tok-none");
      const told: any = await own.callTool({
        name: "brain_memorize",
        arguments: { content: "Prefers spaces over tabs.", title: "Indentation again", origin: "user" },
      });
      assert.match(told.content[0].text, /NOT synced.*this account has no brain in the store — run `brain cloud push` with the brain CLI/);
      const st: any = await own.callTool({ name: "brain_status", arguments: {} });
      assert.match(st.structuredContent.note, /^This account has no brain in the store yet\. .*`brain cloud push`/);
      for (const text of [told.content[0].text, st.structuredContent.note]) assert.doesNotMatch(text, /Google|Brain Cloud app/);
      await own.close();
    } finally { delete process.env.CONNECTOR_IDP; }
    log("⑦ self-hosted, account without a brain: sent to `brain cloud push`, not to a Google account or an app");

    // A body that is not JSON.
    logged.length = 0;
    const bad = await realFetch(`http://localhost:${port}/mcp`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "not-json",
    });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error.code, -32700);
    assert.equal(logged.length, 1, "one log line");
    assert.ok(!/SyntaxError|\n\s+at /.test(logged[0]), "and no stack trace");
    log("⑦ non-JSON body → 400 parse error, one log line");

    console.log("\n✅ FIRST WRITE: empty-brain next step, visible sync failures with retry, quiet handling of malformed bodies.");
  } finally {
    console.error = realError;
    console.warn = realWarn;
    console.log = realLog;
    globalThis.fetch = realFetch;
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error = realError;
  console.error(e);
  process.exit(1);
});
