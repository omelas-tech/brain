// A write that arrives while an upload is on the wire, when that upload ends in
// a conflict (another device pushed first). The connector then starts again
// from the store's brain and applies its waiting writes again: all of them,
// also the one that arrived during the upload.
// Synthetic data only; a fake in-process store at http://cloud.test.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import assert from "node:assert/strict";
const INTERVAL = 600;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "brain-conflict-write-"));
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
const { memorize } = await import("../src/write.js");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cloud = { archive: null as Buffer | null, checksum: null as string | null, version: 0, puts: 0, putDelay: 0, refused412: 0 };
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
async function laptopPush(title: string) {
  const other = fs.mkdtempSync(path.join(tmp, "laptop-"));
  const f = path.join(other, "in.tar.gz");
  fs.writeFileSync(f, cloud.archive!);
  await tar.x({ file: f, cwd: other });
  fs.rmSync(f);
  await memorize(other, { content: `Written on the laptop: ${title}.`, title, origin: "user" });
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
try {
  const user = "brain_conflictwrite";
  const dir = resolveBrainDir(user);
  const c = await connect(port, user);
  await save(c, "Seed");
  await sleep(INTERVAL + 100);
  await laptopPush("Laptop"); // another device pushes: this working copy is now outdated
  cloud.putDelay = 400;
  const p1 = save(c, "One"); // uploads at once; the store will answer 412
  await sleep(200); // ... while that upload is on the wire
  const r2 = await save(c, "Two"); // a second write (apps send several in a row)
  await p1;
  cloud.putDelay = 0;
  assert.equal(cloud.refused412, 1, "the first upload met a conflict");
  assert.match(text(r2), /Stored "Two"/);
  await sleep(INTERVAL * 3);

  assert.equal(pendingWriteCount(dir), 0, "nothing waits any more");
  assert.equal(hasUnsyncedWrite(dir), false);
  assert.deepEqual(await cloudTitles(), ["Laptop", "One", "Seed", "Two"], "the store holds every write");
  const local = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")).memories;
  assert.deepEqual(Object.values(local).map((m: any) => m.title).sort(), ["Laptop", "One", "Seed", "Two"]);
  const rec: any = await c.callTool({ name: "brain_recall", arguments: { query: "Fact about Two" } });
  assert.ok(rec.structuredContent.results.some((h: any) => h.title === "Two"), "the write made during the upload is recalled");
  await c.close();
  realLog("\u2705 a write made while an upload meets a conflict reaches the store");
} finally {
  console.error = realError; console.log = realLog;
  srv.close();
  globalThis.fetch = realFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
}
