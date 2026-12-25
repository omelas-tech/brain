// Several writes wait for the paced upload when another device pushes first. The
// connector then starts again from the store's brain and applies them again:
//   ① a memory saved and then pinned is pinned in the store, although it got a
//     new id on the fresh copy;
//   ② a write that cannot be applied again (the other device archived the memory
//     it names) is said in the journal, and the writes after it still arrive;
//   ③ when the store's brain cannot be pulled, the writes stay and arrive later.
// Synthetic data only; a fake in-process store at http://cloud.test.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import assert from "node:assert/strict";
const INTERVAL = 600;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "brain-conflict-replay-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_REPULL_TTL_MS = "0";
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = String(INTERVAL);
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

const { createApp, pendingWriteCount } = await import("../src/server.js");
const { issueToken } = await import("../src/auth.js");
const { resolveBrainDir } = await import("../src/oauth.js");
const { hasUnsyncedWrite } = await import("../src/store.js");
const { memorize, forget } = await import("../src/write.js");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cloud = { archive: null as Buffer | null, checksum: null as string | null, version: 0, puts: 0, putDelay: 0, refused412: 0, failGets: 0 };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (u.endsWith("/api/brains")) return Response.json([{ id: "b1", name: "First", created_at: "2026-01-01T00:00:00.000Z", checksum: cloud.checksum }]);
  if (method === "PUT") {
    const blob = (init.body as FormData).get("brain") as Blob;
    const body = Buffer.from(await blob.arrayBuffer());
    if (cloud.putDelay) await sleep(cloud.putDelay); // an upload takes time on the wire
    const ifMatch = (init.headers ?? {})["If-Match"] as string | undefined;
    const ok = ifMatch ? ifMatch === `"${cloud.checksum}"` : cloud.checksum === null;
    if (!ok) { cloud.refused412++; return new Response('{"error":"precondition failed"}', { status: 412 }); }
    setCloud(body);
    cloud.puts++;
    return Response.json({ checksum: cloud.checksum });
  }
  if (!cloud.archive) return new Response("{}", { status: 404 });
  if (cloud.failGets > 0) { cloud.failGets--; return new Response("{}", { status: 503 }); }
  return new Response(new Uint8Array(cloud.archive), { status: 200 });
}) as typeof fetch;
function setCloud(a: Buffer) { cloud.archive = a; cloud.checksum = `c${++cloud.version}`; }
async function cloudMemories(): Promise<Record<string, { title: string; pinned?: boolean }>> {
  if (!cloud.archive) return {};
  const dir = fs.mkdtempSync(path.join(tmp, "x-"));
  const file = path.join(dir, "b.tar.gz");
  fs.writeFileSync(file, cloud.archive);
  await tar.x({ file, cwd: dir });
  return JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")).memories;
}
const cloudTitles = async () => Object.values(await cloudMemories()).map((m) => m.title).sort();
/** Another device: pull the store's brain, add one memory, push. */
async function laptopPush(title: string, also?: (dir: string) => Promise<unknown>) {
  const other = fs.mkdtempSync(path.join(tmp, "laptop-"));
  const f = path.join(other, "in.tar.gz");
  fs.writeFileSync(f, cloud.archive!);
  await tar.x({ file: f, cwd: other });
  fs.rmSync(f);
  await memorize(other, { content: `Written on the laptop: ${title}.`, title, origin: "user" });
  if (also) await also(other);
  const out = path.join(tmp, `laptop-${title}.tar.gz`);
  await tar.c({ gzip: true, file: out, cwd: other, portable: true }, ["."]);
  setCloud(fs.readFileSync(out));
}

const logged: string[] = [];
const realError = console.error, realLog = console.log;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
console.log = (...a: unknown[]) => { const l = a.join(" "); if (l.startsWith("[connector]")) logged.push(l); else realLog(...a); };

async function connect(port: number, userId: string) {
  const token = issueToken(userId, resolveBrainDir(userId), { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: "tok", brainId: "b1" });
  const client = new Client({ name: "proof", version: "0.0.1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const save = (c: any, title: string): Promise<any> => c.callTool({ name: "brain_memorize", arguments: { content: `Fact about ${title}.`, title, origin: "user" } });
const text = (r: any) => r.content.map((x: any) => x.text).join(" | ");

const srv = createApp().listen(0);
await new Promise((r) => srv.once("listening", r));
const port = (srv.address() as import("node:net").AddressInfo).port;
const byTitle = async (title: string) => Object.entries(await cloudMemories()).find(([, m]) => m.title === title);
try {
  // ① save, pin what was just saved, save again: all wait; another device pushes first.
  {
    const user = "brain_replay_one";
    const dir = resolveBrainDir(user);
    const c = await connect(port, user);
    await save(c, "Seed"); // uploaded at once; the next writes wait out the interval
    const pref = await save(c, "Preference");
    const told = pref.structuredContent.stored.id as string;
    const pinned: any = await c.callTool({ name: "brain_pin", arguments: { id: told } });
    assert.match(text(pinned), /^Pinned /);
    await save(c, "Later");
    assert.equal(pendingWriteCount(dir), 3, "three writes wait for the paced upload");
    await laptopPush("Laptop");
    await sleep(INTERVAL * 4);
    assert.equal(pendingWriteCount(dir), 0, "nothing waits any more");
    assert.equal(hasUnsyncedWrite(dir), false);
    assert.deepEqual(await cloudTitles(), ["Laptop", "Later", "Preference", "Seed"], "the store holds every write");
    const [, stored] = (await byTitle("Preference"))!;
    assert.equal(stored.pinned, true, "the memory saved and then pinned is pinned in the store");
    assert.ok(!logged.some((l) => /error|lost/.test(l)), `nothing was lost: ${logged.join(" / ")}`);
    await c.close();
    realLog("  \u2713 a memory saved and then pinned is pinned after a conflict, and the write after it arrives");
  }

  // ② a waiting write names a memory the other device archived: said, and the rest goes on.
  {
    cloud.archive = null; cloud.checksum = null;
    logged.length = 0;
    const user = "brain_replay_two";
    const dir = resolveBrainDir(user);
    const c = await connect(port, user);
    const gone = (await save(c, "Gone")).structuredContent.stored.id as string;
    await sleep(INTERVAL + 100);
    await save(c, "Kept"); // uploaded at once
    const pinned: any = await c.callTool({ name: "brain_pin", arguments: { id: gone } });
    assert.match(text(pinned), /^Pinned /);
    await save(c, "After");
    assert.equal(pendingWriteCount(dir), 2);
    await laptopPush("Laptop", (other) => forget(other, gone));
    await sleep(INTERVAL * 4);
    assert.equal(pendingWriteCount(dir), 0, "the queue is not stranded by the write that could not be applied");
    assert.equal(hasUnsyncedWrite(dir), false);
    assert.deepEqual(await cloudTitles(), ["After", "Kept", "Laptop"], "the write after the lost one is in the store");
    const lost = logged.filter((l) => l.includes("could not be applied again after a conflict and is lost"));
    assert.equal(lost.length, 1, `the lost write is in the journal: ${logged.join(" / ")}`);
    assert.match(lost[0], /: not-found$/);
    assert.ok(!lost[0].includes(gone), "the journal line does not carry the memory id");
    await c.close();
    realLog("  \u2713 a write that cannot be applied again is in the journal; the writes after it reach the store");
  }

  // ③ the store's brain cannot be pulled after the conflict: the writes stay, and arrive on the retry.
  {
    cloud.archive = null; cloud.checksum = null;
    logged.length = 0;
    const user = "brain_replay_three";
    const dir = resolveBrainDir(user);
    const c = await connect(port, user);
    await save(c, "Seed");
    await save(c, "Waiting");
    assert.equal(pendingWriteCount(dir), 1);
    await laptopPush("Laptop");
    cloud.failGets = 1;
    await sleep(INTERVAL * 2);
    assert.equal(pendingWriteCount(dir), 1, "the write still waits: it was not dropped");
    assert.ok(logged.some((l) => l.includes("kept: the store's brain could not be pulled after a conflict")), logged.join(" / "));
    assert.deepEqual(await cloudTitles(), ["Laptop", "Seed"]);
    // The retry is scheduled (30 s in production); run it now.
    const { flushPending } = await import("../src/server.js");
    const again = await flushPending(dir);
    assert.equal(again.pushed, true);
    assert.equal(pendingWriteCount(dir), 0);
    assert.deepEqual(await cloudTitles(), ["Laptop", "Seed", "Waiting"], "the write reached the store on the retry");
    await c.close();
    realLog("  \u2713 a failed pull after a conflict keeps the waiting writes for the retry");
  }
  realLog("\u2705 waiting writes survive a conflict: applied again in order, a lost one is said, none strands the rest");
} finally {
  console.error = realError; console.log = realLog;
  srv.close();
  globalThis.fetch = realFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
}
