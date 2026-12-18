// A store that stops answering must not hold a tool call for minutes, and a brain
// that could not be loaded must never be shown as an empty one.
//
// Node's fetch waits about five minutes for a silent server. Each store request
// now has a deadline (CONNECTOR_STORE_TIMEOUT_MS, 150 ms here). Proves:
//   ① no working copy + the list hangs → the tool call fails fast with a
//      "try again" error, and no empty brain is created;
//   ② the next call, with the store back, loads the real brain;
//   ③ a working copy + the list hangs on a refresh → served from the copy, in time;
//   ④ a download whose body stalls halfway is given up on, and the copy is untouched;
//   ⑤ sign-in during an outage still completes on an empty stand-in, but a tool
//      call is refused while the store is down and gets the real brain once it is back;
//   ⑥ the activity log files the failure as "timeout" or "store";
//   ⑦ through a real MCP client: the app gets a tool error it can read, quickly,
//      and the journal says outcome=error:timeout.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.CONNECTOR_STORE_TIMEOUT_MS = "150";
process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-store-timeout-users-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

const { ensureUserBrain } = await import("../src/store.js");
const { StoreUnavailableError } = await import("../src/limits.js");
const { failureKind } = await import("../src/activity.js");
const { createApp } = await import("../src/server.js");
const { issueToken } = await import("../src/auth.js");
const { resolveBrainDir } = await import("../src/oauth.js");
const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-store-timeout-"));
const realFetch = globalThis.fetch;
const realError = console.error;
const realLog = console.log;
const errors: string[] = [];
const logged: string[] = [];
console.error = (...a: unknown[]) => { errors.push(a.join(" ")); };
console.log = (...a: unknown[]) => { const l = a.join(" "); if (l.startsWith("[connector]")) logged.push(l); else realLog(...a); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});

async function brainTarGz(memoryCount: number): Promise<Buffer> {
  const tar = await import("tar");
  const src = fs.mkdtempSync(path.join(tmp, "src-"));
  fs.mkdirSync(path.join(src, "professional"), { recursive: true });
  const memories: Record<string, unknown> = {};
  for (let i = 1; i <= memoryCount; i++) {
    memories[`mem_${i}`] = { path: `professional/m${i}.md`, title: `M${i}`, type: "learning", strength: 0.7, tags: ["m"], related: [] };
    fs.writeFileSync(path.join(src, "professional", `m${i}.md`), `---\nid: mem_${i}\n---\n# M${i}\nbody\n`);
  }
  fs.writeFileSync(path.join(src, "index.json"), JSON.stringify({ version: 2, memory_count: memoryCount, memories }));
  fs.writeFileSync(path.join(src, "associations.json"), '{"version":1,"edges":{}}');
  const file = path.join(tmp, `bundle-${memoryCount}.tar.gz`);
  await tar.c({ gzip: true, file, cwd: src, portable: true }, ["."]);
  return fs.readFileSync(file);
}

type Mode = "ok" | "list-hangs" | "body-stalls" | "list-500";
const cloud: { mode: Mode; checksum: string; bundle: Buffer } = { mode: "ok", checksum: "c1", bundle: Buffer.alloc(0) };
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  if (u.endsWith("/api/brains")) {
    if (cloud.mode === "list-hangs") return never();
    if (cloud.mode === "list-500") return { ok: false, status: 500, json: async () => ({}) } as any;
    return { ok: true, status: 200, json: async () => [{ id: "b1", created_at: "2026-01-01T00:00:00.000Z", checksum: cloud.checksum }] } as any;
  }
  if (/\/api\/brains\/[^/]+\/sync$/.test(u)) {
    if (cloud.mode === "body-stalls") {
      // Headers arrive, half the archive arrives, then nothing.
      const half = cloud.bundle.subarray(0, Math.floor(cloud.bundle.byteLength / 2));
      const body = { async *[Symbol.asyncIterator]() { yield half; await never(); } };
      return { ok: true, status: 200, headers: new Headers(), body } as any;
    }
    return { ok: true, status: 200, arrayBuffer: async () => cloud.bundle } as any;
  }
  throw new Error(`unexpected fetch ${u}`);
}) as typeof fetch;

/** Run `work`, failing the test if it takes longer than `maxMs`. */
async function within<T>(maxMs: number, work: () => Promise<T>): Promise<{ value?: T; error?: unknown; ms: number }> {
  const t0 = performance.now();
  const out = await Promise.race([
    work().then((value) => ({ value }), (error) => ({ error })),
    sleep(maxMs).then(() => { throw new Error(`still waiting after ${maxMs} ms: no deadline was applied`); }),
  ]);
  return { ...out, ms: Math.round(performance.now() - t0) };
}

async function main() {
  cloud.bundle = await brainTarGz(3);
  const dir = path.join(tmp, "u1", ".brain");
  const tool = (extra: Record<string, unknown> = {}) => ensureUserBrain({ userId: "u1", brainDir: dir, idToken: "tok", requireBrain: true, ...extra });

  // ① No working copy, the list never answers.
  cloud.mode = "list-hangs";
  const r1 = await within(2000, () => tool());
  assert.ok(r1.error instanceof StoreUnavailableError, `fails with a store error (got ${String(r1.error ?? "a result")})`);
  assert.equal((r1.error as InstanceType<typeof StoreUnavailableError>).timedOut, true);
  assert.match((r1.error as Error).message, /Try again/);
  assert.ok(!/cloud\.test|tok|brains list/.test((r1.error as Error).message), "the message carries no detail of the failure");
  assert.equal(fs.existsSync(path.join(dir, "index.json")), false, "no empty brain was created");
  assert.ok(errors.some((l) => l === "[connector] brain not loaded for u1: store timed out"), "one journal line, naming the owner only");
  console.log(`  ① store silent, no working copy → "try again" after ${r1.ms} ms, no empty brain`);

  // ② The store is back: the same call loads the real brain.
  cloud.mode = "ok";
  const r2 = await within(5000, () => tool());
  assert.equal(r2.value?.memoryCount, 3, "the real brain is loaded");
  assert.equal(r2.value?.source, "brain-cloud");
  console.log("  ② store back → the real brain (3 memories)");

  // ③ A refresh that hangs is served from the working copy.
  cloud.mode = "list-hangs";
  await sleep(5);
  const r3 = await within(2000, () => tool({ ttlMs: 1 }));
  assert.equal(r3.value?.memoryCount, 3, "served from the working copy");
  assert.match(r3.value?.source ?? "", /failed: store timed out/);
  console.log(`  ③ refresh hangs → served from the working copy after ${r3.ms} ms`);

  // ④ The cloud brain changed, but its download stalls halfway.
  cloud.mode = "body-stalls";
  cloud.checksum = "c2";
  cloud.bundle = await brainTarGz(5);
  await sleep(5);
  const r4 = await within(2000, () => tool({ ttlMs: 1 }));
  assert.equal(r4.value?.memoryCount, 3, "a half download changes nothing");
  assert.match(r4.value?.source ?? "", /failed: store timed out/);
  cloud.mode = "ok";
  await sleep(5);
  const r4b = await within(5000, () => tool({ ttlMs: 1 }));
  assert.equal(r4b.value?.memoryCount, 5, "the next refresh gets the new brain");
  console.log(`  ④ download stalls halfway → copy untouched after ${r4.ms} ms; next refresh gets the new brain`);

  // ⑤ Sign-in during an outage, then tool calls.
  const dir2 = path.join(tmp, "u2", ".brain");
  cloud.mode = "list-500";
  const login = await ensureUserBrain({ userId: "u2", brainDir: dir2, idToken: "tok", refresh: true });
  assert.match(login.source, /failed: brains list 500/);
  assert.equal(login.memoryCount, 0, "sign-in goes on with an empty stand-in");
  const tool2 = () => ensureUserBrain({ userId: "u2", brainDir: dir2, idToken: "tok", requireBrain: true, ttlMs: 120_000 });
  const down = await within(2000, tool2);
  assert.ok(down.error instanceof StoreUnavailableError, "a tool call is refused, not answered from the stand-in");
  assert.equal((down.error as InstanceType<typeof StoreUnavailableError>).timedOut, false);
  cloud.mode = "ok";
  const up = await within(5000, tool2);
  assert.equal(up.value?.memoryCount, 5, "the stand-in is replaced by the real brain, without waiting for the TTL");
  console.log("  ⑤ sign-in during an outage → tool call refused while down, real brain once back");

  // ⑥ How the activity log files it.
  assert.equal(failureKind(new StoreUnavailableError(true)), "timeout");
  assert.equal(failureKind(new StoreUnavailableError(false)), "store");
  console.log("  ⑥ activity log: timeout / store");

  // ⑦ The same failure, as an app sees it.
  cloud.mode = "list-hangs";
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  try {
    const token = issueToken("brain_slow", resolveBrainDir("brain_slow"), { aud: `http://localhost:${port}/mcp`, scope: "brain.read", idToken: "tok" });
    const client = new Client({ name: "store-timeout-test", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}`, "User-Agent": "openai-mcp/1.0.0" } },
    }));
    logged.length = 0;
    const r7 = await within(3000, () => client.callTool({ name: "brain_recall", arguments: { query: "anything" } }) as Promise<any>);
    assert.ok(r7.value?.isError, `the call comes back as a tool error (got ${JSON.stringify(r7.value ?? String(r7.error)).slice(0, 200)})`);
    const text = (r7.value.content ?? []).map((c: any) => c.text ?? "").join(" ");
    assert.match(text, /could not be loaded.*Try again/s, "the app can tell the user what happened");
    assert.ok(!/\[\]|"count": ?0|empty/i.test(text), "not an empty result");
    for (let i = 0; i < 100 && !logged.some((l) => l.includes("] result ")); i++) await sleep(20);
    assert.ok(logged.some((l) => /result brain_recall brain_slow app=chatgpt outcome=error:timeout ms=\d+$/.test(l)), `journal: ${logged.join(" | ")}`);
    await client.close();
    console.log(`  ⑦ through an MCP client: tool error with "try again" after ${r7.ms} ms, journal says error:timeout`);
  } finally {
    srv.close();
  }

  console.log("\n✅ STORE DEADLINE: a silent store fails fast, and an unloaded brain is never shown as empty.");
}

main()
  .catch((e) => { realError("\n❌ store timeout test failed:", e); process.exitCode = 1; })
  .finally(() => { globalThis.fetch = realFetch; console.error = realError; console.log = realLog; fs.rmSync(process.env.CONNECTOR_BRAIN_BASE!, { recursive: true, force: true }); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(process.exitCode ?? 0); });
