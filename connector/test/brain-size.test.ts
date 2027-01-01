// A brain that is full: the size limit Brain Cloud names for an account.
//
// The store can only refuse an upload, and by then the person was told that the
// memory was saved. Pinned, with the real tools against a store that applies the
// same rule as Brain Cloud (brain-cloud: internal/service/brain_size.go):
//   ① the size is counted as the store counts it (one file tests both);
//   ② a store that names no limit, or one that has not started: nothing changes;
//   ③ a full brain: a save and a new reminder are turned down before anything is
//      written, and nothing that is answered as saved is missing from the store;
//   ④ recall, pin, finishing a reminder and forgetting work in a full brain, and
//      forgetting makes room;
//   ⑤ the save that crosses the limit is taken;
//   ⑥ room made elsewhere, or a larger plan, counts at the next save, and a
//      smaller plan from the next upload on;
//   ⑦ a 413 nobody saw coming: that reply says it is not synced, no later save is
//      called saved, and forgetting one gets the waiting memory into the store too.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { brainSize, countsTowardsSize, megabytes, sizeLimitIn } from "../src/brain-size.js";
import { createApp, pendingWriteCount } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-full-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = "0"; // every write uploads at once: pacing has its own test
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

// --- The store: one brain for each account, its token is the account's name ---
interface Account { archive: Buffer | null; version: number; memories: number; limit: number; from: number; told: boolean; slack: number }
const accounts: Record<string, Account> = {};
const sum = (a: Account) => (a.archive ? `v${a.version}` : null);
const fixtureDir = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures");

async function unpack(archive: Buffer): Promise<string> {
  const dir = fs.mkdtempSync(path.join(tmp, "x-"));
  const file = path.join(tmp, "x.tar.gz");
  fs.writeFileSync(file, archive);
  await tar.x({ file, cwd: dir });
  return dir;
}
const memoriesIn = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".md") && !f.startsWith("_archived")).length;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  if (!String(url).startsWith("http://cloud.test")) return realFetch(url, init);
  const a = accounts[String(init.headers.Authorization).replace("Bearer ", "")];
  const headers: Record<string, string> = a.told ? { "X-Brain-Size-Limit": String(a.limit), "X-Brain-Size-Limit-From": new Date(a.from).toISOString() } : {};
  if (String(url).endsWith("/api/brains")) return Response.json([{ id: "b1", name: "default", created_at: "2026-01-01T00:00:00Z", checksum: sum(a) }], { headers });
  if (init.method !== "PUT") return a.archive ? new Response(new Uint8Array(a.archive)) : new Response("{}", { status: 404 });
  const match = init.headers["If-Match"];
  if (match ? match !== `"${sum(a)}"` : a.archive !== null) return new Response("{}", { status: 412 });
  const body = Buffer.from(await ((init.body as FormData).get("brain") as Blob).arrayBuffer());
  const dir = await unpack(body);
  const holds = memoriesIn(dir);
  if (Date.now() >= a.from && brainSize(dir, () => true) > a.limit + a.slack && holds > a.memories) {
    return Response.json({ error: "this brain is full: …", code: "brain_full" }, { status: 413, headers });
  }
  Object.assign(a, { archive: body, version: a.version + 1, memories: holds });
  return Response.json({ checksum: sum(a) }, { headers });
}) as typeof fetch;

/** The text of every memory in the store that is not forgotten. */
async function inStore(a: Account): Promise<string> {
  const dir = await unpack(a.archive!);
  return (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".md") && !f.startsWith("_archived"))
    .map((f) => fs.readFileSync(path.join(dir, f), "utf-8")).join("\n");
}

const realNow = Date.now;
const later = (ms: number) => { const at = Date.now() - realNow() + ms; Date.now = () => realNow() + at; };
const realError = console.error, realLog = console.log;
console.error = () => {};
console.log = (...a: unknown[]) => { if (!String(a[0]).startsWith("[connector]")) realLog(...a); };
const log = (s: string) => realLog(`  ${s}`);
const KB = 1024;

async function main() {
  // ①
  const rule = JSON.parse(fs.readFileSync(path.join(fixtureDir, "brain-size.json"), "utf-8"));
  const counted = path.join(tmp, "counted");
  for (const f of rule.files) {
    assert.equal(countsTowardsSize(f.name), f.counts, f.name);
    fs.mkdirSync(path.dirname(path.join(counted, f.name)), { recursive: true });
    fs.writeFileSync(path.join(counted, f.name), "x".repeat(f.bytes));
  }
  assert.equal(brainSize(counted, () => true), rule.content_bytes);
  assert.deepEqual([megabytes(20 << 20), megabytes((20 << 20) - 1), megabytes(17196647)], ["20 MB", "19.9 MB", "16.4 MB"]);
  const named = (h: Record<string, string>) => sizeLimitIn(new Headers(h));
  assert.deepEqual(named({ "X-Brain-Size-Limit": "20971520", "X-Brain-Size-Limit-From": "2027-02-15T00:00:00Z" }), { bytes: 20971520, from: Date.UTC(2027, 1, 15) });
  for (const h of [{}, { "X-Brain-Size-Limit": "20971520" }, { "X-Brain-Size-Limit": "a lot", "X-Brain-Size-Limit-From": "2027-02-15T00:00:00Z" }, { "X-Brain-Size-Limit": "-1", "X-Brain-Size-Limit-From": "2027-02-15T00:00:00Z" }, { "X-Brain-Size-Limit": "5", "X-Brain-Size-Limit-From": "soon" }] as Record<string, string>[]) assert.equal(named(h), null);
  assert.equal(sizeLimitIn(undefined), null);
  log("① counted as the store counts it");

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const person = async (name: string, over: Partial<Account> = {}) => {
    const a = accounts[name] = { archive: null, version: 0, memories: 0, limit: 60 * KB, from: 0, told: true, slack: 20 * KB, ...over };
    const dir = resolveBrainDir(`brain_${name}`);
    const token = issueToken(`brain_${name}`, dir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: name, brainId: "b1" });
    const client = new Client({ name: "full-test", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const r: any = await client.callTool({ name: tool, arguments: args });
      return { refused: r.isError === true, text: r.content[0].text as string, data: r.structuredContent };
    };
    let n = 0;
    const save = async (word: string, kb = 10) => {
      const r = await call("brain_memorize", { title: `${word} note`, content: `${word} ${Array.from({ length: kb * 128 }, () => `w${(n++).toString(36).padStart(6, "0")}`).join(" ")}`, origin: "user" });
      return { ...r, id: r.data?.id ?? /mem_[0-9a-z_]+/.exec(r.text)?.[0] };
    };
    return { a, dir, call, save };
  };

  try {
    // ②
    for (const [name, over] of [["nolimit", { told: false, from: Infinity }], ["announced", { from: realNow() + 86_400_000 }]] as const) {
      const p = await person(name, over as Partial<Account>);
      for (let i = 0; i < 9; i++) {
        const r = await p.save(`word${i}`);
        assert.ok(!r.refused && r.text.includes("— synced"), `${name} ${i}: ${r.text}`);
      }
      assert.equal(p.a.memories, 9);
    }
    log("② no limit, or one that has not started: every save goes through");

    // ③ ⑤
    const full = await person("full");
    const saved: string[] = [];
    const ids: string[] = [];
    let turnedDown = "";
    for (let i = 0; i < 12 && !turnedDown; i++) {
      const r = await full.save(`fullword${i}`);
      if (r.refused) turnedDown = r.text;
      else { saved.push(`fullword${i}`); ids.push(r.id); assert.ok(r.text.includes("— synced"), r.text); }
    }
    const size = brainSize(full.dir, () => true);
    assert.ok(size >= full.a.limit && size < full.a.limit + full.a.slack, "the save that crosses the limit is taken, the next one is not");
    log(`⑤ the save that crosses the limit is taken (${saved.length} saved)`);
    assert.match(turnedDown, /^Nothing was saved: this brain is full\. It holds .* uncompressed\./);
    const before = { files: memoriesIn(full.dir), version: full.a.version };
    const reminder = await full.call("brain_remind", { action: "set", title: "Water the plants" });
    assert.ok(reminder.refused && /^No reminder was set: this brain is full/.test(reminder.text), reminder.text);
    assert.deepEqual({ files: memoriesIn(full.dir), version: full.a.version }, before, "nothing was written or uploaded");
    assert.equal(pendingWriteCount(full.dir), 0);
    const held = await inStore(full.a);
    for (const w of saved) assert.ok(held.includes(w), `${w} was answered as saved and is not in the store`);
    log("③ full: a save and a reminder are turned down before anything is written; the store has everything that was answered as saved");

    // ④
    assert.ok((await full.call("brain_recall", { query: "fullword0" })).text.includes("fullword0"));
    assert.ok(!(await full.call("brain_pin", { id: ids[1] })).refused);
    for (const id of ids.slice(2, 4)) assert.ok(!(await full.call("brain_forget", { id })).refused);
    const again = await full.save("afterforget");
    assert.ok(!again.refused && again.text.includes("— synced"), again.text);
    assert.ok((await inStore(full.a)).includes("afterforget"));
    log("④ recall, pin and forget work in a full brain, and forgetting makes room");

    // ⑥
    const grown = await person("grown", { slack: 60 * KB });
    while (!(await grown.save("g")).refused) { /* until it is full */ }
    grown.a.told = false; grown.a.from = Infinity; // the plan changed
    later(11_000);
    const more = await grown.save("largerplan");
    assert.ok(!more.refused && more.text.includes("— synced"), more.text);
    log("⑥ a larger plan counts at the next save");
    grown.a.told = true; grown.a.from = 0; // and back: the answer to an upload tells, before the store would refuse one
    await grown.save("lastone");
    const back = await grown.save("toomuch");
    assert.ok(back.refused && back.text.startsWith("Nothing was saved: this brain is full"), back.text);
    log("⑥ a smaller plan is known from the next upload on");

    // ⑦
    const late = await person("late", { told: false, limit: 40 * KB, slack: 0 });
    let first: Awaited<ReturnType<typeof late.save>>;
    const lateIds: string[] = [];
    do { first = await late.save(`late${lateIds.length}x`); lateIds.push(first.id); } while (first.text.includes("— synced"));
    assert.ok(!first.refused && first.text.includes("NOT synced to Brain Cloud, kept on the connector only (this brain is full)"), first.text);
    const waiting = `late${lateIds.length - 1}x`;
    for (let i = 0; i < 3; i++) {
      const r = await late.save(`never${i}`);
      assert.ok(r.refused && r.text.startsWith("Nothing was saved: the store did not take the last upload"), r.text);
    }
    assert.ok(!(await inStore(late.a)).includes(waiting));
    later(600_000); // past the wait after a failed upload
    assert.ok(!(await late.call("brain_forget", { id: lateIds[0] })).refused);
    for (let i = 0; i < 100 && pendingWriteCount(late.dir) > 0; i++) { later(60_000); await late.call("brain_status"); }
    const now = await inStore(late.a);
    assert.ok(now.includes(waiting) && !now.includes("late0x "), "forgetting one gets the waiting memory into the store");
    for (const id of lateIds.slice(1, 3)) assert.ok(!(await late.call("brain_forget", { id })).refused);
    const open = await late.save("roomagain");
    assert.ok(!open.refused && open.text.includes("— synced"), open.text);
    log("⑦ after a 413 nothing more is called saved, and the waiting memory reaches the store once there is room");
  } finally {
    srv.closeAllConnections?.();
    srv.close();
    Date.now = realNow;
    globalThis.fetch = realFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  realLog("\n✅ a full brain: nothing is called saved that is not\n");
  process.exit(0);
}
main().catch((e) => { realError(e); process.exit(1); });
