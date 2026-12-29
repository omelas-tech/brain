// One upload at a time, and none repeated.
//
// Calls that an app sends together each noticed a waiting write and waited for the
// upload that had just started. When it had answered, each of them started one of
// its own: seconds after an upload that worked, or against a store that had just
// asked to wait. That used up the 5 uploads a minute a store allows. Pinned:
//   ① calls that waited for an upload the store refused do not ask it again;
//   ② a write that arrives during an upload goes up after the pacing interval, not
//      at once by each call that waited;
//   ③ what must be in the store before going on still gets there: a brain switch, a
//      shutdown and the end of a sign-in upload what a running upload does not hold,
//      and try once more themselves when it failed.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import crypto from "node:crypto";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp, flushAllPending, pendingWriteCount, purgeEndedSession } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";
import { liveSessions } from "../src/persist.js";
import { pushWaitMs } from "../src/store.js";

const INTERVAL = 500;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-once-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_REPULL_TTL_MS = "0";
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = String(INTERVAL);
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The store: one brain for each user (its token names it), conditional uploads, and
// a list of what the next uploads get instead of being taken.
type Next = "429" | "503" | { hold: Promise<unknown>; refuse?: boolean };
interface Kept { archive: Buffer | null; checksum: string | null; puts: Array<{ at: number; status: number }>; next: Next[] }
const cloud = new Map<string, Kept>();
const of = (token: string) => { let k = cloud.get(token); if (!k) { k = { archive: null, checksum: null, puts: [], next: [] }; cloud.set(token, k); } return k; };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  const k = of(String(init?.headers?.Authorization ?? "").replace("Bearer ", ""));
  if (u.endsWith("/api/brains")) return Response.json([{ id: "b1", name: "First", created_at: "2026-01-01T00:00:00.000Z", checksum: k.checksum },
    { id: "b2", name: "Second", created_at: "2026-02-01T00:00:00.000Z", checksum: null }]);
  if ((init?.method ?? "GET").toUpperCase() !== "PUT") {
    if (!k.archive || u.includes("/b2/")) return new Response('{"error":"brain archive not found"}', { status: 404 });
    return new Response(new Uint8Array(k.archive), { status: 200 });
  }
  const put = { at: Date.now(), status: 0 };
  k.puts.push(put);
  const body = Buffer.from(await ((init.body as FormData).get("brain") as Blob).arrayBuffer());
  const next = k.next.shift();
  if (typeof next === "object") await next.hold;
  if (next === "429" || (typeof next === "object" && next.refuse)) { put.status = 429; return new Response("{}", { status: 429, headers: { "Retry-After": "1" } }); }
  if (next === "503") { put.status = 503; return new Response("{}", { status: 503 }); }
  const ifMatch = init.headers["If-Match"] as string | undefined;
  if (ifMatch ? ifMatch !== `"${k.checksum}"` : k.checksum !== null) {
    put.status = 412;
    return Response.json({ error: "precondition failed", current_checksum: k.checksum }, { status: 412 });
  }
  k.archive = body;
  k.checksum = crypto.createHash("sha256").update(body).digest("hex"); // as both stores do
  put.status = 200;
  return Response.json({ checksum: k.checksum });
}) as typeof fetch;

async function titles(k: Kept): Promise<string[]> {
  if (!k.archive) return [];
  const dir = fs.mkdtempSync(path.join(tmp, "x-"));
  fs.writeFileSync(path.join(dir, "b.tar.gz"), k.archive);
  await tar.x({ file: path.join(dir, "b.tar.gz"), cwd: dir });
  return Object.values(JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")).memories as Record<string, { title: string }>).map((m) => m.title).sort();
}

const logged: string[] = [];
const realError = console.error, realLog = console.log;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
console.log = (...a: unknown[]) => { const l = a.join(" "); if (l.startsWith("[connector]")) logged.push(l); else realLog(...a); };
const log = (s: string) => realLog(`  ${s}`);

async function main() {
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const person = async (name: string) => {
    const user = `brain_${name}`, dir = resolveBrainDir(user), k = of(`tok-${name}`);
    const token = issueToken(user, dir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: `tok-${name}`, brainId: "b1" });
    const c = new Client({ name: "once-test", version: "0.0.1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    const save = (title: string): Promise<any> => c.callTool({ name: "brain_memorize", arguments: { content: `Fact about ${title}.`, title, origin: "user" } });
    const look = (): Promise<any> => c.callTool({ name: "brain_status", arguments: {} });
    /** A write that waits although an upload is allowed now: its upload failed a moment ago. */
    const waiting = async (title: string) => {
      k.next.push("503");
      assert.match((await save(title)).content[0].text, /NOT synced/);
      await sleep(INTERVAL + 60);
      assert.equal(pendingWriteCount(dir), 1);
      assert.equal(pushWaitMs(dir), 0);
      k.puts.length = 0;
    };
    return { dir, k, c, save, look, waiting };
  };

  try {
    // ① four calls together, and the store refuses
    const a = await person("refused");
    await a.save("Alpha");
    await sleep(INTERVAL + 60);
    await a.waiting("Bravo");
    a.k.next.push("429", "429", "429", "429");
    await Promise.all([a.look(), a.look(), a.look(), a.look()]);
    assert.equal(a.k.puts.length, 1, "asked once, not once by each call");
    a.k.next.length = 0;
    await sleep(1000 + INTERVAL);
    assert.deepEqual(a.k.puts.map((x) => x.status), [429, 200], "then once more, after the wait the store asked for");
    assert.deepEqual(await titles(a.k), ["Alpha", "Bravo"]);
    await sleep(INTERVAL + 60);
    await a.waiting("Charlie");
    a.k.next.push({ hold: sleep(100), refuse: true });
    const first = a.look();
    while (a.k.puts.every((x) => x.at === 0)) await sleep(5);
    const notSwitched = await a.c.callTool({ name: "brain_use", arguments: { brain: "Second" } }) as any;
    await first;
    assert.match(notSwitched.content[0].text, /^Not switched: .* Try again in 1s\.$/);
    assert.equal(a.k.puts.length, 1, "a brain switch that waited for the refused upload does not ask again either");
    assert.equal(pendingWriteCount(a.dir), 1, "and the write is kept");
    log("① four calls and a store that says wait: one upload, and one after the wait");

    // ② four calls together, and a write arrives while the upload is on its way
    const b = await person("arrives");
    await b.save("Alpha");
    await sleep(INTERVAL + 60);
    await b.waiting("Bravo");
    let release!: () => void;
    b.k.next.push({ hold: new Promise<void>((r) => { release = r; }) });
    const calls = [b.look(), b.look(), b.look(), b.look()];
    while (b.k.puts.length === 0) await sleep(5);
    await b.save("Charlie");
    release();
    await Promise.all(calls);
    assert.equal(b.k.puts.length, 1, "nobody repeats the upload that just worked");
    assert.equal(pendingWriteCount(b.dir), 1);
    await sleep(INTERVAL + 300);
    assert.equal(b.k.puts.length, 2);
    assert.ok(b.k.puts[1].at - b.k.puts[0].at >= INTERVAL - 5, `the next one keeps the interval (${b.k.puts[1].at - b.k.puts[0].at}ms)`);
    assert.deepEqual(await titles(b.k), ["Alpha", "Bravo", "Charlie"]);
    log("② a write that arrives during an upload goes up after the interval, once");

    // ③ a switch, a shutdown and the end of a sign-in need everything in the store
    const c = await person("switches");
    await c.save("Alpha");
    await sleep(INTERVAL + 60);
    await c.waiting("Bravo");
    c.k.next.push({ hold: sleep(120) });
    const running = c.look();
    while (c.k.puts.length === 0) await sleep(5);
    await c.save("Charlie");
    const switched = await c.c.callTool({ name: "brain_use", arguments: { brain: "Second" } }) as any;
    await running;
    assert.match(switched.content[0].text, /^Now using "Second"/);
    assert.deepEqual(await titles(c.k), ["Alpha", "Bravo", "Charlie"], "the write the running upload did not hold is in the brain it was made in");

    for (const [name, end] of [["shuts", () => flushAllPending({ budgetMs: 5000 })], ["leaves", null]] as const) {
      const d = await person(name);
      await d.save("Alpha");
      await sleep(INTERVAL + 60);
      await d.waiting("Bravo");
      let fail!: () => void;
      const failed = new Promise<void>((_, reject) => { fail = () => reject(new Error("connection lost")); });
      failed.catch(() => undefined);
      d.k.next.push({ hold: failed });
      const busy = d.look();
      while (d.k.puts.length === 0) await sleep(5);
      if (!end) for (const s of liveSessions()) if (s.brainDir === d.dir) s.exp = Date.now() - 1;
      const ending = end ? end() : purgeEndedSession(d.dir);
      await sleep(20);
      fail();
      await Promise.all([busy, ending]);
      assert.deepEqual(await titles(d.k), ["Alpha", "Bravo"], `${name}: the running upload failed, and it tried once more itself`);
      assert.equal(d.k.puts.length, 2);
    }
    assert.ok(!logged.some((l) => /NOT uploaded|never reached the store|dropped/.test(l)), "nothing is reported lost");
    log("③ a switch, a shutdown and the end of a sign-in still get every write into the store");
  } catch (e) {
    realError("\n❌ upload once test failed:", e);
    process.exitCode = 1;
  } finally {
    srv.close();
    globalThis.fetch = realFetch;
    console.error = realError; console.log = realLog;
    fs.rmSync(tmp, { recursive: true, force: true });
    setTimeout(() => process.exit(), 200).unref();
  }
}
main();
