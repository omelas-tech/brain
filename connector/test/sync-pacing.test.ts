// Paced sync-back. Every write used to upload the whole brain at once, and the
// store allows a user 5 uploads a minute: a model saving a list of facts (one
// brain_memorize every few seconds) ran into 429s within a minute, and each reply
// told the user the memory was "NOT synced". This proves:
//   • a burst of writes goes up in one upload per pacing window, not one each,
//     and the reply says the memory is saved on the connector and when it reaches
//     Brain Cloud, not that it failed;
//   • a 429 is waited out for the store's Retry-After, with no upload on every
//     call in between, and the waiting writes then go up by themselves;
//   • if another device pushed while writes waited, the store's brain is pulled
//     and EVERY waiting write is applied again: nothing of either side is lost;
//   • past the daily write cap, a write is refused and nothing is saved;
//   • a brain switch that is refused because a write is still waiting leaves the
//     brain choice where it was, and goes through once the write is up.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp, loadDailyCounts, pendingWriteCount, purgeEndedSession, saveDailyCounts } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";
import { hasUnsyncedWrite } from "../src/store.js";
import { getBrainChoice, liveSessions } from "../src/persist.js";
import { memorize } from "../src/write.js";

const INTERVAL = 400;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-pace-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_REPULL_TTL_MS = "0";
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = String(INTERVAL);
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The store: one brain, a conditional PUT (If-Match / If-None-Match → 412), and a
// switch to answer the next uploads with 429.
const cloud = { archive: null as Buffer | null, checksum: null as string | null, version: 0, puts: 0, limited: 0, limitNext: 0, second: false, down: false, ended: "" };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (u.endsWith("/api/brains")) {
    return Response.json([
      { id: "b1", name: "First", created_at: "2026-01-01T00:00:00.000Z", checksum: cloud.checksum },
      // A second brain that was never pushed to, for the brain switch at the end.
      ...(cloud.second ? [{ id: "b2", name: "Second", created_at: "2026-02-01T00:00:00.000Z", checksum: null }] : []),
    ]);
  }
  if (method === "PUT") {
    if (cloud.down) return new Response('{"error":"unavailable"}', { status: 503 });
    if (cloud.ended && init.headers?.Authorization === `Bearer ${cloud.ended}`) return new Response('{"error":"token expired"}', { status: 401 });
    if (cloud.limitNext > 0) {
      cloud.limitNext--; cloud.limited++;
      return new Response('{"error":"too many requests"}', { status: 429, headers: { "Retry-After": "1" } });
    }
    const h = init.headers ?? {};
    const ifMatch = h["If-Match"] as string | undefined;
    const ok = ifMatch ? ifMatch === `"${cloud.checksum}"` : cloud.checksum === null;
    if (!ok) return new Response('{"error":"precondition failed"}', { status: 412 });
    const blob = (init.body as FormData).get("brain") as Blob;
    setCloud(Buffer.from(await blob.arrayBuffer()));
    cloud.puts++;
    return Response.json({ checksum: cloud.checksum });
  }
  if (!cloud.archive || u.includes("/api/brains/b2/")) return new Response('{"error":"brain archive not found"}', { status: 404 });
  return new Response(new Uint8Array(cloud.archive), { status: 200 });
}) as typeof fetch;

function setCloud(archive: Buffer) {
  cloud.archive = archive;
  cloud.checksum = `c${++cloud.version}`;
}

/** Titles of the memories in the store's archive. */
async function cloudTitles(): Promise<string[]> {
  if (!cloud.archive) return [];
  const dir = fs.mkdtempSync(path.join(tmp, "x-"));
  const file = path.join(dir, "b.tar.gz");
  fs.writeFileSync(file, cloud.archive);
  await tar.x({ file, cwd: dir });
  const idx = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
  return Object.values(idx.memories as Record<string, { title: string }>).map((m) => m.title).sort();
}

// Quiet the connector's own logs; keep them for assertions.
const logged: string[] = [];
const realError = console.error, realLog = console.log;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
console.log = (...a: unknown[]) => { const l = a.join(" "); if (l.startsWith("[connector]")) logged.push(l); else realLog(...a); };

async function connect(port: number, userId: string, idToken = "tok") {
  const token = issueToken(userId, resolveBrainDir(userId), {
    aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken, brainId: "b1",
  });
  const client = new Client({ name: "pacing-test", version: "0.0.1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return client;
}

const save = (c: Client, title: string): Promise<any> =>
  c.callTool({ name: "brain_memorize", arguments: { content: `Fact about ${title}.`, title, origin: "user" } });

async function main() {
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const log = (s: string) => realLog(`  ${s}`);
  const user = "brain_pacer";
  const dir = resolveBrainDir(user);

  try {
    const c = await connect(port, user);

    // ① A burst: the first write uploads, the rest wait for one upload together.
    const first = await save(c, "Alpha");
    assert.match(first.content[0].text, /— synced/);
    const burst = [await save(c, "Bravo"), await save(c, "Charlie"), await save(c, "Delta")];
    for (const r of burst) {
      assert.match(r.content[0].text, /— saved on the connector, and it reaches Brain Cloud within \d+ seconds?$/);
      assert.doesNotMatch(r.content[0].text, /NOT synced/);
      assert.equal(r.structuredContent.synced, false);
    }
    assert.equal(cloud.puts, 1, "one upload so far");
    assert.equal(pendingWriteCount(dir), 3);
    assert.ok(hasUnsyncedWrite(dir), "waiting writes are protected from a re-pull");
    await sleep(INTERVAL + 300);
    assert.equal(cloud.puts, 2, "the three waiting writes went up in ONE upload");
    assert.equal(pendingWriteCount(dir), 0);
    assert.ok(!hasUnsyncedWrite(dir));
    assert.deepEqual(await cloudTitles(), ["Alpha", "Bravo", "Charlie", "Delta"]);
    log("① 4 writes → 2 uploads; the waiting replies say 'saved on the connector, reaches Brain Cloud within Ns', not 'NOT synced'");

    // ② The store answers 429: wait out its Retry-After, don't retry on every call.
    await sleep(INTERVAL + 50);
    cloud.limitNext = 1;
    logged.length = 0;
    const limited = await save(c, "Echo");
    assert.equal(cloud.limited, 1);
    assert.match(limited.content[0].text, /— saved on the connector, and it reaches Brain Cloud within 1 second$/);
    assert.ok(logged.some((l) => /sync-back rate-limited for brain_pacer: upload answered 429, next upload in 1s/.test(l)));
    const putsAt429 = cloud.puts;
    const health = async (headers: Record<string, string> = {}) => (await fetch(`http://localhost:${port}/health`, { headers })).json() as Promise<any>;
    const held = (await health()).uploads_held;
    assert.equal(held.copies, 1, "asked locally: one working copy holds a write the store put off");
    assert.equal(held.writes, 1);
    assert.ok(held.wait_ms > 0 && held.wait_ms <= 1000, `the wait is the store's Retry-After (${held.wait_ms}ms)`);
    assert.deepEqual(await health({ "X-Forwarded-For": "203.0.113.9", "X-Real-IP": "203.0.113.9" }), { status: "ok" }, "through the proxy the answer is unchanged");
    await c.callTool({ name: "brain_status", arguments: {} });
    await save(c, "Foxtrot");
    assert.equal(cloud.puts, putsAt429, "no upload while backing off");
    assert.equal(cloud.limited, 1, "and no extra refused uploads either");
    await sleep(1300);
    assert.equal(cloud.puts, putsAt429 + 1, "after Retry-After, one upload carries both waiting writes");
    assert.deepEqual((await health()).uploads_held, { copies: 0, writes: 0, wait_ms: 0 }, "nothing is held once it went up");
    assert.deepEqual(await cloudTitles(), ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"]);
    log("② 429 → wait 1s (Retry-After), no upload in between, then both writes in one upload; /health says so, to the machine only");

    // ③ Another device pushes while writes wait: pull its brain, apply ours again.
    await sleep(INTERVAL + 50);
    assert.match((await save(c, "Golf")).content[0].text, /— synced/);
    await save(c, "Hotel");
    await save(c, "India");
    assert.equal(pendingWriteCount(dir), 2);
    {
      const other = fs.mkdtempSync(path.join(tmp, "laptop-"));
      const f = path.join(other, "in.tar.gz");
      fs.writeFileSync(f, cloud.archive!);
      await tar.x({ file: f, cwd: other });
      fs.rmSync(f);
      await memorize(other, { content: "Written on the laptop.", title: "Laptop", origin: "user" });
      const out = path.join(tmp, "laptop.tar.gz");
      await tar.c({ gzip: true, file: out, cwd: other, portable: true }, ["."]);
      setCloud(fs.readFileSync(out));
    }
    logged.length = 0;
    await sleep(INTERVAL + 400);
    assert.equal(pendingWriteCount(dir), 0);
    assert.deepEqual(await cloudTitles(),
      ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Laptop"],
      "the laptop's memory AND both waiting writes are in the store");
    assert.ok(!logged.some((l) => /never reached the store/.test(l)), "re-applying is not reported as a loss");
    log("③ conflict while 2 writes waited → pulled the laptop's brain, re-applied both, uploaded");

    // ④ The daily cap: past it, nothing is saved.
    process.env.CONNECTOR_DAILY_WRITE_CAP = "2";
    const capped = await connect(port, "brain_capped");
    const count = async () => ((await capped.callTool({ name: "brain_status", arguments: {} })) as any).structuredContent.memory_count;
    const before = await count(); // the fake store has one brain, so this user starts from it
    await save(capped, "One");
    await sleep(INTERVAL + 50);
    await save(capped, "Two");
    let refused: any;
    try { refused = await save(capped, "Three"); } catch (e) { refused = { isError: true, content: [{ text: (e as Error).message }] }; }
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /Daily limit of 2 memory writes reached/);
    assert.ok(logged.some((l) => /daily write cap \(2\) reached for brain_capped/.test(l)));
    await sleep(INTERVAL + 300);
    assert.equal(await count(), before + 2, "the refused write was not saved");
    log("④ daily cap: the 3rd write of 2 allowed is refused, logged once, and not saved");

    // ④b A restart does not hand out a fresh day: the counts are kept in a file and read back.
    const countsDir = fs.mkdtempSync(path.join(os.tmpdir(), "daily-counts-"));
    const countsFile = path.join(countsDir, "daily-counts.json");
    const stateDirBefore = process.env.CONNECTOR_STATE_DIR;
    process.env.CONNECTOR_STATE_DIR = countsDir;
    try {
      saveDailyCounts(true);
      const today = new Date().toISOString().slice(0, 10);
      const kept = JSON.parse(fs.readFileSync(countsFile, "utf-8"));
      assert.equal(kept.day, today);
      assert.ok(kept.write.brain_capped >= 2, "the capped account's writes are in the file");
      assert.ok(loadDailyCounts() >= 1, "read back, as after a restart");
      let again: any;
      try { again = await save(capped, "Four"); } catch (e) { again = { isError: true, content: [{ text: (e as Error).message }] }; }
      assert.equal(again.isError, true, "still at the cap after the restart");
      assert.match(again.content[0].text, /Daily limit of 2 memory writes reached/);
      // Yesterday's file, or a broken one, counts for nothing.
      fs.writeFileSync(countsFile, JSON.stringify({ ...kept, day: "2000-01-01" }));
      assert.equal(loadDailyCounts(), 0, "a file from another day is ignored");
      await save(capped, "Five");
      fs.writeFileSync(countsFile, "{not json");
      assert.equal(loadDailyCounts(), 0, "an unreadable file starts from zero and does not throw");
      // Without a state folder nothing is written.
      fs.rmSync(countsFile);
      delete process.env.CONNECTOR_STATE_DIR;
      await save(capped, "Six");
      saveDailyCounts(true);
      assert.ok(!fs.existsSync(countsFile), "no state folder, no file");
    } finally {
      if (stateDirBefore === undefined) delete process.env.CONNECTOR_STATE_DIR; else process.env.CONNECTOR_STATE_DIR = stateDirBefore;
      fs.rmSync(countsDir, { recursive: true, force: true });
    }
    await sleep(INTERVAL + 300);
    log("④b daily cap: the counts are kept over a restart; another day's file or a broken one starts from zero");

    // ⑤ A brain switch while a write waits and the store answers 429. The switch
    //    is refused, and the choice must not be saved: it used to be, so the next
    //    pull moved the connection to the other brain after "Not switched".
    delete process.env.CONNECTOR_DAILY_WRITE_CAP;
    cloud.second = true;
    const switcher = await connect(port, "brain_switcher");
    const sdir = resolveBrainDir("brain_switcher");
    const use = (brain: string): Promise<any> => switcher.callTool({ name: "brain_use", arguments: { brain } });
    assert.match((await save(switcher, "Kilo")).content[0].text, /— synced/);
    await save(switcher, "Lima");
    assert.equal(pendingWriteCount(sdir), 1, "Lima waits for the next upload");
    cloud.limitNext = 1;
    logged.length = 0;
    const notSwitched = await use("Second");
    assert.equal(notSwitched.isError, true);
    assert.match(notSwitched.content[0].text, /^Not switched: recent memories are still uploading to the current brain\. Try again in 1s\./, "the wait the store gave (Retry-After: 1), not a guess");
    assert.equal(getBrainChoice("brain_switcher"), undefined, "a refused switch saves no choice");
    assert.ok(logged.some((l) => /result brain_use brain_switcher app=\S+ outcome=refused:upload-pending ms=\d+/.test(l)), "and the journal says why");
    const again = await use("Second");
    assert.equal(again.isError, true, "still waiting out the store's Retry-After");
    assert.equal(getBrainChoice("brain_switcher"), undefined);
    assert.equal(pendingWriteCount(sdir), 1, "the waiting write is kept");
    await sleep(1300);
    assert.equal(pendingWriteCount(sdir), 0, "after Retry-After the write went up by itself");
    assert.ok((await cloudTitles()).includes("Lima"), "into the brain it was written to");
    const switched = await use("Second");
    assert.ok(!switched.isError);
    assert.match(switched.content[0].text, /^Now using "Second"/);
    assert.equal(getBrainChoice("brain_switcher"), "b2", "a switch that happened is remembered");
    log("⑤ switch refused while a write waits out a 429: no choice saved; once uploaded, the switch goes through");

    // ⑥ The store is down: a write that arrives after a failed upload is not told
    //    that it reaches Brain Cloud within seconds.
    const outage = await connect(port, "brain_outage");
    assert.match((await save(outage, "Mike")).content[0].text, /— synced/);
    await sleep(INTERVAL + 50);
    cloud.down = true;
    assert.match((await save(outage, "November")).content[0].text, /NOT synced to Brain Cloud, kept on the connector only \(sync upload 503\)/);
    const during = (await save(outage, "Oscar")).content[0].text;
    assert.match(during, /NOT synced to Brain Cloud, kept on the connector only \(the last upload failed: sync upload 503; it is tried again in \d+s\)/, during);
    assert.doesNotMatch(during, /it reaches Brain Cloud within/);
    cloud.down = false;
    await sleep(INTERVAL + 50);
    await outage.callTool({ name: "brain_status", arguments: {} }); // any later call is a chance to upload
    assert.equal(pendingWriteCount(resolveBrainDir("brain_outage")), 0, "once the store is back, both go up");
    const after = (await save(outage, "Papa")).content[0].text;
    assert.doesNotMatch(after, /NOT synced/, "and the next write reads as before");
    log("⑥ store down: the next write says the last upload failed and when it is tried again, not 'reaches Brain Cloud within'");

    // ⑦ A write waits after a failed upload, and the store token of the sign-in
    //    that wrote it runs out. A call from the renewed sign-in uploads it.
    const hourOne = await connect(port, "brain_hourly", "store-token-hour-1");
    const hdir = resolveBrainDir("brain_hourly");
    assert.match((await save(hourOne, "Quebec")).content[0].text, /— synced/);
    await sleep(INTERVAL + 50);
    cloud.down = true;
    assert.match((await save(hourOne, "Romeo")).content[0].text, /NOT synced/);
    cloud.down = false;
    cloud.ended = "store-token-hour-1";
    await sleep(INTERVAL + 50);
    const hourTwo = await connect(port, "brain_hourly", "store-token-hour-2");
    await hourTwo.callTool({ name: "brain_status", arguments: {} });
    assert.equal(pendingWriteCount(hdir), 0, "the waiting write went up with the live sign-in's store token");
    assert.ok(!hasUnsyncedWrite(hdir));
    assert.ok((await cloudTitles()).includes("Romeo"));
    cloud.ended = "";
    log("⑦ the store token of the writing sign-in ran out: a call from the renewed sign-in uploads what waited");

    // ⑧ Session end while a write waits out the pacing interval: it is uploaded
    //    before the working copy is removed.
    const leaving = await connect(port, "brain_leaving");
    const ldir = resolveBrainDir("brain_leaving");
    assert.match((await save(leaving, "Sierra")).content[0].text, /— synced/);
    assert.match((await save(leaving, "Tango")).content[0].text, /it reaches Brain Cloud within/);
    assert.equal(pendingWriteCount(ldir), 1);
    for (const s of liveSessions()) if (s.brainDir === ldir) s.exp = Date.now() - 1; // the token's hour is over
    logged.length = 0;
    await purgeEndedSession(ldir);
    assert.ok((await cloudTitles()).includes("Tango"), "the waiting write reached the store");
    assert.ok(!fs.existsSync(ldir), "and the working copy is gone");
    assert.ok(!logged.some((l) => /never reached the store|dropped \d+ waiting write/.test(l)), "nothing is reported lost");
    await sleep(INTERVAL + 100);
    assert.ok(!logged.some((l) => /dropped \d+ waiting write/.test(l)), "and no later upload finds the copy missing");
    log("⑧ session end with a write still waiting: uploaded first, then the working copy is removed");

    await c.close();
    await hourOne.close();
    await hourTwo.close();
    await outage.close();
    await capped.close();
    await switcher.close();
    realLog("\n✅ SYNC PACING: bursts share uploads, 429s are waited out, conflicts re-apply every waiting write, daily cap holds, a refused switch changes nothing.");
  } finally {
    console.error = realError;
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
