// Switching brains through the tools (brain_use), end to end against a store
// that holds several brains for one account. brain-choice.test.ts covers the
// store functions; this drives the server the way an app does. Proves:
//   • each brain shows its own memories and never another's, in both directions;
//   • a write goes to the brain in use when it was made, and switching uploads
//     it there first: afterwards each archive holds only its own memories;
//   • a brain that was never pushed to starts empty and takes its first write;
//   • a name is matched ignoring case, an unknown name lists what exists, and
//     switching to the brain already in use changes nothing;
//   • the choice is the account's, not the app's: a second app sees the switch;
//   • a write that runs while another call switches brains ends up in exactly
//     one brain and is not lost;
//   • a switch whose download fails says so, and does not report an empty brain;
//   • neither does choosing the brain in use after its working copy was purged.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp, pendingWriteCount } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";
import { getBrainChoice } from "../src/persist.js";
import { purgeBrain } from "../src/store.js";
import { memorize } from "../src/write.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-switch-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.CONNECTOR_REPULL_TTL_MS = "0";
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = "0"; // every write uploads at once: pacing has its own test
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

// The store: three brains of one account. "Work" and "Home" hold memories,
// "Fresh" was never pushed to.
interface StoredBrain { id: string; name: string; created_at: string; archive: Buffer | null; version: number }
const store: Record<string, StoredBrain> = {
  work: { id: "work", name: "Work", created_at: "2026-01-01T00:00:00.000Z", archive: null, version: 0 },
  home: { id: "home", name: "Home", created_at: "2026-02-01T00:00:00.000Z", archive: null, version: 0 },
  fresh: { id: "fresh", name: "Fresh", created_at: "2026-03-01T00:00:00.000Z", archive: null, version: 0 },
};
const checksum = (b: StoredBrain) => (b.archive ? `${b.id}-v${b.version}` : null);
const puts: string[] = [];
let failDownloadOf: string | null = null;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  const method = (init?.method ?? "GET").toUpperCase();
  if (u.endsWith("/api/brains")) {
    return Response.json(Object.values(store).map((b) => ({ id: b.id, name: b.name, created_at: b.created_at, checksum: checksum(b) })));
  }
  const id = u.match(/\/api\/brains\/([^/]+)\/sync$/)?.[1];
  const b = id ? store[id] : undefined;
  if (!b) return new Response('{"error":"not found"}', { status: 404 });
  if (method === "PUT") {
    const h = init.headers ?? {};
    const ifMatch = h["If-Match"] as string | undefined;
    const ok = ifMatch ? ifMatch === `"${checksum(b)}"` : b.archive === null;
    if (!ok) return new Response('{"error":"precondition failed"}', { status: 412 });
    b.archive = Buffer.from(await ((init.body as FormData).get("brain") as Blob).arrayBuffer());
    b.version++;
    puts.push(b.id);
    return Response.json({ checksum: checksum(b) });
  }
  if (failDownloadOf === b.id) return new Response('{"error":"unavailable"}', { status: 503 });
  if (!b.archive) return new Response('{"error":"brain archive not found"}', { status: 404 });
  return new Response(new Uint8Array(b.archive), { status: 200 });
}) as typeof fetch;

/** Put a brain with these memories into the store, as another device would. */
async function seed(id: string, titles: string[]) {
  const dir = fs.mkdtempSync(path.join(tmp, `seed-${id}-`));
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ version: "2.0", memory_count: 0, memories: {}, last_updated: new Date().toISOString() }));
  for (const t of titles) await memorize(dir, { content: `${t} belongs to the ${id} brain.`, title: t, origin: "user" });
  const file = path.join(tmp, `seed-${id}.tar.gz`);
  await tar.c({ gzip: true, file, cwd: dir, portable: true }, ["."]);
  store[id].archive = fs.readFileSync(file);
  store[id].version++;
}

/** Titles of the memories in a brain's archive in the store. */
async function stored(id: string): Promise<string[]> {
  const b = store[id];
  if (!b.archive) return [];
  const dir = fs.mkdtempSync(path.join(tmp, "x-"));
  const file = path.join(dir, "b.tar.gz");
  fs.writeFileSync(file, b.archive);
  await tar.x({ file, cwd: dir });
  const idx = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
  return Object.values(idx.memories as Record<string, { title: string }>).map((m) => m.title).sort();
}

const logged: string[] = [];
const realError = console.error, realLog = console.log;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
console.log = (...a: unknown[]) => { const l = a.join(" "); if (l.startsWith("[connector]")) logged.push(l); else realLog(...a); };

async function main() {
  await seed("work", ["Quarterly roadmap", "Deploy checklist"]);
  await seed("home", ["Sourdough starter"]);

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const log = (s: string) => realLog(`  ${s}`);
  const user = "brain_switcher";
  const dir = resolveBrainDir(user);

  const connect = async (agent: string, profile?: "gemini") => {
    const token = issueToken(user, dir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write", idToken: "tok", brainId: "work", profile });
    const client = new Client({ name: "switch-test", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}`, "User-Agent": agent } },
    }));
    return client;
  };
  const call = (c: Client, name: string, args: Record<string, unknown> = {}): Promise<any> => c.callTool({ name, arguments: args });
  const use = (c: Client, brain: string) => call(c, "brain_use", { brain });
  const save = (c: Client, title: string) => call(c, "brain_memorize", { content: `${title} is a fact.`, title, origin: "user" });
  const titles = async (c: Client, query: string): Promise<string[]> =>
    ((await call(c, "brain_recall", { query, all: true })).structuredContent.results as { title: string }[]).map((h) => h.title).sort();
  const active = async (c: Client) => {
    const s = (await call(c, "brain_status")).structuredContent;
    return { name: (s.brains as { name: string; active: boolean }[]).filter((b) => b.active).map((b) => b.name).join(","), count: s.memory_count as number };
  };
  const EVERY = "roadmap checklist sourdough starter quarterly deploy fact";

  try {
    const cursor = await connect("Cursor/1.0.0");

    // ① No choice: the oldest brain, with its own memories only.
    assert.deepEqual(await active(cursor), { name: "Work", count: 2 });
    assert.deepEqual(await titles(cursor, EVERY), ["Deploy checklist", "Quarterly roadmap"]);
    log("① no choice → the oldest brain (Work), its 2 memories");

    // ② Switch by name, any case: the other brain's memories, none of the first's.
    const toHome = await use(cursor, "hOmE");
    assert.ok(!toHome.isError);
    assert.match(toHome.content[0].text, /^Now using "Home" \(1 memories\)\./);
    assert.equal(toHome.structuredContent.changed, true);
    assert.equal(getBrainChoice(user), "home");
    assert.deepEqual(await active(cursor), { name: "Home", count: 1 });
    assert.deepEqual(await titles(cursor, EVERY), ["Sourdough starter"]);
    log("② switch by name (any case) → Home: its 1 memory, nothing of Work");

    // ③ Same brain again: nothing changes. An unknown name: what exists is listed.
    const sameAgain = await use(cursor, "home");
    assert.match(sameAgain.content[0].text, /^Already using "Home" \(1 memories\)\./);
    assert.equal(sameAgain.structuredContent.changed, false);
    const unknown = await use(cursor, "Garage");
    // An answer, not an error: nothing failed. So it says itself that nothing was switched.
    assert.ok(!unknown.isError);
    assert.equal(unknown.content[0].text, 'No brain named "Garage". This account has: "Work", "Home", "Fresh". Nothing was switched: "Home" is still in use.');
    assert.equal(unknown.structuredContent.changed, false);
    assert.equal(unknown.structuredContent.no_such_brain, true);
    assert.equal(unknown.structuredContent.note, unknown.content[0].text, "the sentence is in the structured part too");
    assert.equal(unknown.structuredContent.active.name, "Home");
    assert.deepEqual(unknown.structuredContent.brains.map((b: any) => b.name), ["Work", "Home", "Fresh"]);
    assert.equal(getBrainChoice(user), "home", "an unknown name changes nothing");
    assert.deepEqual(await active(cursor), { name: "Home", count: 1 });
    log("③ the brain in use again → 'Already using'; an unknown name lists the brains and changes nothing");

    // ④ A write lands in the brain in use, and a switch does not carry it along.
    puts.length = 0;
    assert.match((await save(cursor, "Tomato seedlings")).content[0].text, /— synced/);
    assert.ok(!(await use(cursor, "work")).isError);
    assert.match((await save(cursor, "Hiring plan")).content[0].text, /— synced/);
    assert.deepEqual(puts, ["home", "work"]);
    assert.deepEqual(await stored("home"), ["Sourdough starter", "Tomato seedlings"]);
    assert.deepEqual(await stored("work"), ["Deploy checklist", "Hiring plan", "Quarterly roadmap"]);
    assert.deepEqual(await titles(cursor, EVERY + " tomato seedlings hiring plan"), ["Deploy checklist", "Hiring plan", "Quarterly roadmap"]);
    log("④ a write in Home, a switch, a write in Work → each archive holds only its own");

    // ⑤ A brain never pushed to: empty, and it takes its first write.
    const toFresh = await use(cursor, "Fresh");
    assert.match(toFresh.content[0].text, /^Now using "Fresh" \(0 memories\)\./);
    assert.deepEqual(await titles(cursor, EVERY), []);
    assert.match((await save(cursor, "First note")).content[0].text, /— synced/);
    assert.deepEqual(await stored("fresh"), ["First note"]);
    assert.deepEqual(await stored("work"), ["Deploy checklist", "Hiring plan", "Quarterly roadmap"], "Work is untouched");
    log("⑤ a brain never pushed to → empty, takes its first write, the others untouched");

    // ⑥ The choice belongs to the account. A second app of the same user is on
    //    the same brain after the switch, and its writes go there.
    const claude = await connect("Claude-User");
    assert.deepEqual(await active(claude), { name: "Fresh", count: 1 });
    assert.ok(!(await use(cursor, "Home")).isError);
    // Its first call after the switch says so: the reply comes from another brain
    // than the one this app last used.
    const told = await call(claude, "brain_status");
    assert.deepEqual({ name: told.structuredContent.brains.find((b: any) => b.active).name, count: told.structuredContent.memory_count }, { name: "Home", count: 2 }, "the other app follows the switch");
    const sw = told.structuredContent.brain_switched;
    assert.deepEqual({ to: sw.to, from: sw.from, in_app: sw.in_app }, { to: "Home", from: "Fresh", in_app: "Cursor" });
    assert.match(sw.note, /^Note: the brain in use changed since this app last used Brain\. This account was switched from "Fresh" to "Home" in Cursor less than a minute ago\. The brain in use is the account's, so every connected app follows a switch\. This reply comes from "Home"\. brain_use "Fresh" switches back, for every app\. Tell the user in one line\.$/);
    assert.equal(told.content.at(-1).text, sw.note, "also as text, for an app that reads only that");
    // Said once: the next calls carry nothing, and a write goes through.
    assert.equal((await call(claude, "brain_status")).structuredContent.brain_switched, undefined);
    assert.match((await save(claude, "Compost bin")).content[0].text, /— synced/);
    assert.deepEqual(await stored("home"), ["Compost bin", "Sourdough starter", "Tomato seedlings"]);
    assert.deepEqual(await stored("fresh"), ["First note"]);
    // The app that switched is told what its switch means, and is never told back.
    const mine = await use(cursor, "Fresh");
    assert.match(mine.content[0].text, /^Now using "Fresh" \(1 memories\)\. Every app connected to this account uses "Fresh" from now on\. Each says so at its next use, and holds its first change until the user confirms the brain\.$/);
    assert.equal(mine.structuredContent.applies_to, "every app connected to this account");
    assert.equal((await call(cursor, "brain_status")).structuredContent.brain_switched, undefined);
    log("⑥ a second app of the same account follows the switch, and its first reply says which brain it now comes from, once");

    // ⑥b When that first call would write, nothing is written: the user chooses.
    logged.length = 0;
    const heldSave = await save(claude, "Rain barrel");
    assert.equal(heldSave.isError, true);
    assert.match(heldSave.content[0].text, /^Nothing was changed: the brain in use is not the one this app last used\. This account was switched from "Home" to "Fresh" in Cursor less than a minute ago\. The brain in use is the account's, so every connected app follows a switch\. This call would have gone to "Fresh"\. The same call again goes there\. brain_use "Home" first switches back, for every app\. Ask the user which brain they want before repeating the call\.$/);
    for (const b of ["work", "home", "fresh"]) assert.ok(!(await stored(b)).includes("Rain barrel"), `nothing was written to ${b}`);
    assert.ok(logged.some((l) => /result brain_memorize \S+ app=claude outcome=refused:brain-switched/.test(l)), logged.filter((l) => /result/.test(l)).join(" | "));
    // Choice one: the brain it was in. brain_use is the answer, so the save then goes there.
    assert.ok(!(await use(claude, "Home")).isError);
    assert.match((await save(claude, "Rain barrel")).content[0].text, /— synced/);
    assert.ok((await stored("home")).includes("Rain barrel"));
    assert.ok(!(await stored("fresh")).includes("Rain barrel"));
    // Choice two: the brain now in use. The same call again, after being told once.
    assert.ok(!(await use(cursor, "Fresh")).isError);
    assert.equal((await save(claude, "Bird bath")).isError, true, "held once");
    assert.match((await save(claude, "Bird bath")).content[0].text, /— synced/);
    assert.ok((await stored("fresh")).includes("Bird bath"));
    // A sign-in made after the switch was never on the other brain: it is told nothing.
    const late = await connect("codex-mcp-client/1.0");
    assert.equal((await call(late, "brain_status")).structuredContent.brain_switched, undefined);
    assert.match((await save(late, "Late note")).content[0].text, /— (synced|saved)/);
    await late.close();
    for (let i = 0; i < 200 && pendingWriteCount(dir) > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(!(await use(cursor, "Home")).isError);
    await call(claude, "brain_status");
    // Gemini's policy allows no instruction inside a result: the same facts, no request.
    const gemini = await connect("Google-Gemini", "gemini");
    assert.ok(!(await use(cursor, "Work")).isError);
    const gNote = (await call(gemini, "brain_recall", { query: EVERY })).structuredContent.brain_switched.note as string;
    assert.match(gNote, /^Note: the brain in use changed .* This reply comes from "Work"\. brain_use "Home" switches back, for every app\.$/);
    assert.ok(!(await use(cursor, "Home")).isError);
    const gHeld = await save(gemini, "Gemini note");
    assert.equal(gHeld.isError, true);
    assert.match(gHeld.content[0].text, /^Nothing was changed: .* brain_use "Work" first switches back, for every app\.$/);
    for (const text of [gNote, gHeld.content[0].text]) assert.doesNotMatch(text, /Tell the user|Ask the user/);
    await gemini.close();
    log("⑥b a first call that would write is held with nothing written; the user picks: brain_use back, or the same call again");

    // ⑦ A write and a switch at the same moment. The write must end up in exactly
    //    one brain, and the reply must not say it is stored when it is not.
    //    The write starts a little before, with, or a little after the switch.
    const later = <T>(ms: number, fn: () => Promise<T>) => new Promise<T>((res, rej) => setTimeout(() => fn().then(res, rej), ms));
    const raced = { saved: 0, held: 0 };
    for (let round = 0; round < 12; round++) {
      const title = `Racing note ${round}`;
      const target = round % 2 === 0 ? "Work" : "Home";
      const lead = [0, 5, 15, 30][round % 4];
      const writeFirst = round % 3 !== 0;
      await call(cursor, "brain_status"); // told about the last round's switch: this round starts clean
      const [w, s] = await Promise.all([
        later(writeFirst ? 0 : lead, () => save(cursor, title)),
        later(writeFirst ? lead : 0, () => use(claude, target)),
      ]);
      assert.ok(!s.isError, `the switch goes through: ${s.content?.[0]?.text}`);
      for (let i = 0; i < 100 && pendingWriteCount(dir) > 0; i++) await new Promise((r) => setTimeout(r, 20));
      const inWork = (await stored("work")).includes(title), inHome = (await stored("home")).includes(title);
      if (w.isError) {
        // The switch came first: the write is held and said so, and is nowhere.
        assert.match(w.content[0].text, /^Nothing was changed: the brain in use is not the one this app last used\./, `${title}: ${w.content?.[0]?.text}`);
        assert.ok(!inWork && !inHome, `${title} was held, so it is in no brain (work=${inWork} home=${inHome})`);
        raced.held++;
      } else {
        assert.match(w.content[0].text, /— synced/, `${title} is saved and uploaded: ${w.content?.[0]?.text}`);
        assert.ok(inWork !== inHome, `${title} is in exactly one brain (work=${inWork} home=${inHome})`);
        raced.saved++;
      }
    }
    // Three writes and a switch together: every write is somewhere, once.
    {
      const batch = ["Batch note A", "Batch note B", "Batch note C"];
      await call(cursor, "brain_status");
      const replies = await Promise.all([...batch.map((t) => save(cursor, t)), use(claude, "Fresh")]);
      assert.ok(!replies[3].isError, replies[3].content?.[0]?.text);
      for (let i = 0; i < 100 && pendingWriteCount(dir) > 0; i++) await new Promise((r) => setTimeout(r, 20));
      const everywhere = [...await stored("work"), ...await stored("home"), ...await stored("fresh")];
      batch.forEach((t, i) => {
        const n = everywhere.filter((x) => x === t).length;
        if (replies[i].isError) {
          assert.match(replies[i].content[0].text, /^Nothing was changed:/);
          assert.equal(n, 0, `${t} was held, so it is stored nowhere`);
        } else {
          assert.equal(n, 1, `${t} is stored once`);
        }
      });
    }
    assert.ok(!logged.some((l) => /never reached the store|purged before upload/.test(l)), "no write was thrown away with a working copy");
    assert.equal(raced.saved + raced.held, 12);
    log(`⑦ a write racing another app's switch is either saved in exactly one brain (${raced.saved}) or held with nothing written (${raced.held}); never lost, never doubled (12 timings, then 3 writes at once)`);

    // ⑧ The download fails during a switch. The caller is told; it is not shown
    //    an empty brain as if that were the brain it asked for.
    await use(cursor, "Home");
    failDownloadOf = "work";
    const failed = await use(cursor, "Work");
    failDownloadOf = null;
    assert.equal(failed.isError, true, `a switch whose download failed is an error, got: ${failed.content?.[0]?.text}`);
    assert.doesNotMatch(failed.content[0].text, /0 memories/);
    const afterFail = await active(cursor);
    assert.ok(afterFail.count > 0, "the next call serves a real brain, not an empty stand-in");
    assert.equal(afterFail.name, "Work", "the brain that was asked for, once the store answers");
    log("⑧ a failed download during a switch is reported; the next call serves the brain that was asked for");

    // ⑨ The working copy was removed while idle. Asking for the brain already
    //    chosen loads it; it does not report an empty brain.
    purgeBrain(dir);
    const reloaded = await use(cursor, "Work");
    assert.ok(!reloaded.isError);
    assert.match(reloaded.content[0].text, new RegExp(`"Work" \\(${afterFail.count} memories\\)\\.`));
    log("⑨ after the idle purge, choosing the brain in use again loads it with its memories");

    await cursor.close();
    await claude.close();
    realLog("\n✅ BRAIN SWITCH: each brain keeps its own memories, writes go where they were made, the choice is the account's.");
  } finally {
    console.error = realError;
    console.log = realLog;
    globalThis.fetch = realFetch;
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (e) => {
  console.error = realError;
  console.error(e);
  process.exit(1);
});
