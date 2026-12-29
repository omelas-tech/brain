// An upload the store does not answer ends, and its writes are saved once.
//
// Node waits about five minutes for a silent server, and the next upload of the
// same brain waited behind it. An upload now has a time limit. The store may have
// taken it all the same: its next answer is then "changed since you pulled", and
// the waiting writes are applied again to a brain that has them. Pinned:
//   ① a silent store: the write says within the limit that it is not in the store
//      yet, other calls go on, and it is uploaded later;
//   ② the store had taken the upload: every memory is there once, with what was
//      written since, also when a second upload went unanswered;
//   ③ the same for a reminder, a pin and a replaced memory, and when the store
//      answered with an error after taking it, or broke off its answer half way;
//   ④ a change by another device in the meantime is still a conflict: nothing of
//      either side is lost;
//   ⑤ a large archive gets more time.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";

const LIMIT = 300, INTERVAL = 100;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-limit-"));
process.env.CONNECTOR_UPLOAD_TIMEOUT_MS = String(LIMIT);
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_REPULL_TTL_MS = "0";
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = String(INTERVAL);
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
const { createApp, pendingWriteCount } = await import("../src/server.js");
const { issueToken } = await import("../src/auth.js");
const { resolveBrainDir } = await import("../src/oauth.js");
const { uploadTimeoutMs } = await import("../src/limits.js");
const { memorize } = await import("../src/write.js");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What happens to the next uploads: is it taken, and what does the store answer? */
interface Next { taken: boolean; answer: "nothing" | "half" | 503 }
interface Kept { archive: Buffer | null; checksum: string | null; puts: number[]; next: Next[] }
const cloud = new Map<string, Kept>();
const of = (token: string) => { let k = cloud.get(token); if (!k) { k = { archive: null, checksum: null, puts: [], next: [] }; cloud.set(token, k); } return k; };
const keep = (k: Kept, archive: Buffer) => { k.archive = archive; k.checksum = crypto.createHash("sha256").update(archive).digest("hex"); };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  const k = of(String(init?.headers?.Authorization ?? "").replace("Bearer ", ""));
  if (u.endsWith("/api/brains")) return Response.json([{ id: "b1", name: "First", created_at: "2026-01-01T00:00:00.000Z", checksum: k.checksum }]);
  if ((init?.method ?? "GET").toUpperCase() !== "PUT") return k.archive ? new Response(new Uint8Array(k.archive)) : new Response("{}", { status: 404 });
  const next = k.next.shift();
  const body = Buffer.from(await ((init.body as FormData).get("brain") as Blob).arrayBuffer());
  const ifMatch = init.headers["If-Match"] as string | undefined;
  const conflict = ifMatch ? ifMatch !== `"${k.checksum}"` : k.checksum !== null;
  if (!conflict && next?.taken !== false) keep(k, body);
  if (next?.answer === "nothing") { k.puts.push(0); return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true })); }
  if (next?.answer === "half") { k.puts.push(-1); return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"check')); init.signal?.addEventListener("abort", () => c.error(init.signal.reason), { once: true }); } })); }
  if (next?.answer === 503) { k.puts.push(503); return new Response("{}", { status: 503 }); }
  k.puts.push(conflict ? 412 : 200);
  return conflict ? Response.json({ error: "precondition failed", current_checksum: k.checksum }, { status: 412 }) : Response.json({ checksum: k.checksum });
}) as typeof fetch;

async function unpack(k: Kept): Promise<string> {
  const dir = fs.mkdtempSync(path.join(tmp, "x-")), file = path.join(tmp, "b.tar.gz");
  fs.writeFileSync(file, k.archive!);
  await tar.x({ file, cwd: dir });
  return dir;
}
const titles = async (k: Kept) => Object.values(JSON.parse(fs.readFileSync(path.join(await unpack(k), "index.json"), "utf8")).memories as Record<string, { title: string }>).map((m) => m.title).sort();

const logged: string[] = [];
const realError = console.error, realLog = console.log;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
console.log = (...a: unknown[]) => { const l = a.join(" "); if (l.startsWith("[connector]")) logged.push(l); else realLog(...a); };
const log = (s: string) => realLog(`  ${s}`);

const srv = createApp().listen(0);
await new Promise((r) => srv.once("listening", r));
const port = (srv.address() as import("node:net").AddressInfo).port;
async function person(name: string) {
  const user = `brain_${name}`, dir = resolveBrainDir(user), k = of(`tok-${name}`);
  const token = issueToken(user, dir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: `tok-${name}`, brainId: "b1" });
  const c = new Client({ name: "limit-test", version: "0.0.1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const save = async (title: string): Promise<string> => ((await c.callTool({ name: "brain_memorize", arguments: { content: `Fact about ${title}.`, title, origin: "user" } })) as any).content[0].text;
  const call = (name: string, args: object): Promise<any> => c.callTool({ name, arguments: { ...args } });
  const look = () => call("brain_status", {});
  assert.match(await save("Alpha"), /— synced/);
  await sleep(INTERVAL + 40);
  k.puts.length = 0; logged.length = 0;
  return { dir, k, save, look, call };
}

try {
  // ①
  const a = await person("silent");
  a.k.next.push({ taken: false, answer: "nothing" });
  const t = Date.now();
  assert.match(await a.save("Bravo"), /NOT synced to Brain Cloud, kept on the connector only \(store timed out\)/);
  assert.ok(Date.now() - t < LIMIT + 1500, `answered in ${Date.now() - t}ms`);
  await a.look(); // the next call is a chance to upload
  assert.deepEqual(a.k.puts, [0, 200]);
  assert.deepEqual(await titles(a.k), ["Alpha", "Bravo"]);
  assert.equal(pendingWriteCount(a.dir), 0);
  log("① a silent store: the write is answered within the limit and uploaded later");

  // ②
  const b = await person("taken");
  b.k.next.push({ taken: true, answer: "nothing" });
  assert.match(await b.save("Bravo"), /NOT synced/);
  assert.deepEqual(await titles(b.k), ["Alpha", "Bravo"], "it had arrived");
  b.k.next.push({ taken: true, answer: "nothing" });
  // The next write first tries the upload that waits, which is not answered either, and then its own.
  assert.match(await b.save("Charlie"), /— synced/);
  assert.deepEqual(b.k.puts.slice(0, 2), [0, 0]);
  assert.deepEqual(await titles(b.k), ["Alpha", "Bravo", "Charlie"], "each memory once");
  assert.equal(pendingWriteCount(b.dir), 0);
  await sleep(INTERVAL + 40);
  assert.match(await b.save("Delta"), /— synced/, "and the next write goes up as always");
  assert.equal(b.k.puts.at(-1), 200);
  log("② an upload that arrived without an answer: nothing is saved twice");

  // ③
  for (const answer of [503, "half"] as const) {
    const c = await person(`answer-${answer}`);
    c.k.next.push({ taken: true, answer });
    assert.match(await c.save("Bravo"), /NOT synced/);
    await sleep(INTERVAL + 40);
    await c.look();
    assert.deepEqual(await titles(c.k), ["Alpha", "Bravo"], `answer ${answer}: each memory once`);
    assert.deepEqual(c.k.puts.slice(1), [412, 200]);
  }
  const w = await person("kinds");
  const [alpha] = Object.keys(JSON.parse(fs.readFileSync(path.join(w.dir, "index.json"), "utf8")).memories);
  for (const [name, args] of [["brain_remind", { action: "set", title: "Call the dentist", due: "2027-03-01" }], ["brain_pin", { id: alpha }],
    ["brain_memorize", { content: "The newer fact.", title: "Newer", supersedes: [alpha], origin: "user" }]] as const) {
    w.k.next.push({ taken: true, answer: 503 });
    assert.match((await w.call(name, args)).content[0].text, /NOT synced|not .*synced|kept on the connector/i, name);
    await sleep(INTERVAL + 40);
    await w.look();
    await sleep(INTERVAL + 40);
  }
  assert.deepEqual(await titles(w.k), ["Alpha", "Call the dentist", "Newer"], "one of each");
  assert.ok(!logged.some((l) => /is lost/.test(l)), "and none is reported lost");
  log("③ the same after an error, or an answer that breaks off");

  // ④
  const d = await person("conflict");
  d.k.next.push({ taken: false, answer: "nothing" });
  assert.match(await d.save("Bravo"), /NOT synced/);
  const laptop = await unpack(d.k);
  await memorize(laptop, { content: "Written on the laptop.", title: "Laptop", origin: "user" });
  const out = path.join(tmp, "laptop.tar.gz");
  await tar.c({ gzip: true, file: out, cwd: laptop, portable: true }, ["."]);
  keep(d.k, fs.readFileSync(out));
  await d.look();
  assert.deepEqual(await titles(d.k), ["Alpha", "Bravo", "Laptop"]);
  log("④ another device's change is still a conflict, and both sides are kept");

  // ⑤
  assert.equal(uploadTimeoutMs(0), LIMIT);
  assert.equal(uploadTimeoutMs(100e6) - LIMIT, 400_000);
  log("⑤ a large archive gets more time");
  console.log("\n✅ UPLOAD TIME LIMIT: a silent store holds nobody up, and nothing is saved twice.");
} catch (e) {
  realError("\n❌ upload time limit test failed:", e);
  process.exitCode = 1;
} finally {
  srv.close();
  globalThis.fetch = realFetch;
  console.error = realError; console.log = realLog;
  fs.rmSync(tmp, { recursive: true, force: true });
  setTimeout(() => process.exit(), 200).unref();
}
