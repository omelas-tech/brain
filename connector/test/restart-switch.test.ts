// Brain switching across a restart of the connector, as separate processes with
// real signals. The store is a local HTTP server holding three brains of one
// account. Proves:
//   • the chosen brain and the sign-in survive a restart: the next process
//     serves the chosen brain, not the account's oldest;
//   • a write still waiting for its upload when the process is told to stop is
//     uploaded to the brain it was made in before the process exits;
//   • a switch in flight when the process is told to stop finishes and is
//     answered, and the next process serves the brain that was switched to;
//   • a stop while the store holds an upload off (429) still loses that write:
//     pinned as the known limit, with what is promised instead: /health reports
//     it held, so a deploy waits, and the journal names what was lost;
//   • a working copy left on disk by the previous process (a host that does not
//     clear the directory, unlike the systemd unit) is not served as if it were
//     known: the brain is loaded again, and nothing of it reaches another brain.

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as tar from "tar";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { memorize } from "../src/write.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "fixtures", "switch-child.mts");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-rswitch-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INTERVAL = 3_000;

// ---- the store ---------------------------------------------------------------
interface StoredBrain { id: string; name: string; created_at: string; archive: Buffer | null; version: number }
const store: Record<string, StoredBrain> = {
  empty: { id: "empty", name: "Empty", created_at: "2026-01-01T00:00:00.000Z", archive: null, version: 0 }, // the oldest, never pushed to
  work: { id: "work", name: "Work", created_at: "2026-02-01T00:00:00.000Z", archive: null, version: 0 },
  home: { id: "home", name: "Home", created_at: "2026-03-01T00:00:00.000Z", archive: null, version: 0 },
};
const checksum = (b: StoredBrain) => (b.archive ? `${b.id}-v${b.version}` : null);
const control = { slowDownloadOf: null as string | null, slowMs: 0, limitPuts: 0 };
const requests: string[] = [];

const body = (req: http.IncomingMessage) => new Promise<Buffer>((resolve) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => resolve(Buffer.concat(c))); });
const storeServer = http.createServer(async (req, res) => {
  const json = (status: number, v: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(v)); };
  const url = req.url ?? "";
  if (url === "/api/brains") return json(200, Object.values(store).map((b) => ({ id: b.id, name: b.name, created_at: b.created_at, checksum: checksum(b) })));
  const b = store[url.match(/^\/api\/brains\/([^/]+)\/sync$/)?.[1] ?? ""];
  if (!b) return json(404, { error: "not found" });
  if (req.method === "PUT") {
    const raw = await body(req);
    if (control.limitPuts > 0) { control.limitPuts--; requests.push(`PUT ${b.id} 429`); return json(429, { error: "too many requests" }, { "Retry-After": "60" }); }
    const ifMatch = req.headers["if-match"] as string | undefined;
    const ok = ifMatch ? ifMatch === `"${checksum(b)}"` : b.archive === null;
    if (!ok) { requests.push(`PUT ${b.id} 412`); return json(412, { error: "precondition failed" }); }
    // The archive is the one file part of the multipart body.
    const form = await new Response(raw, { headers: { "Content-Type": req.headers["content-type"] as string } }).formData();
    b.archive = Buffer.from(await (form.get("brain") as Blob).arrayBuffer());
    b.version++;
    requests.push(`PUT ${b.id} 200`);
    return json(200, { checksum: checksum(b) });
  }
  if (control.slowDownloadOf === b.id) await sleep(control.slowMs);
  if (!b.archive) return json(404, { error: "brain archive not found" });
  requests.push(`GET ${b.id} 200`);
  res.writeHead(200, { "Content-Type": "application/gzip" });
  res.end(b.archive);
});

async function seed(id: string, titles: string[]) {
  const dir = fs.mkdtempSync(path.join(tmp, `seed-${id}-`));
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ version: "2.0", memory_count: 0, memories: {}, last_updated: new Date().toISOString() }));
  for (const t of titles) await memorize(dir, { content: `${t} belongs to the ${id} brain.`, title: t, origin: "user" });
  const file = path.join(tmp, `seed-${id}.tar.gz`);
  await tar.c({ gzip: true, file, cwd: dir, portable: true }, ["."]);
  store[id].archive = fs.readFileSync(file);
  store[id].version++;
}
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

// ---- the connector, as a process ----------------------------------------------
const stateDir = path.join(tmp, "state");
const baseDir = path.join(tmp, "run");
const USER = "brain_restarter";
let port = 0, storePort = 0;

interface Proc { child: ChildProcess; out: string[]; exited: Promise<number | null>; token: string | null }
async function start(issue: boolean): Promise<Proc> {
  const out: string[] = [];
  const child = spawn(process.execPath, ["--import", "tsx", CHILD], {
    cwd: path.resolve(HERE, ".."),
    env: {
      ...process.env, PORT: String(port), NODE_ENV: "test",
      BRAIN_CLOUD_API_URL: `http://127.0.0.1:${storePort}`, CONNECTOR_STORE: "", DEV_LOCAL_BRAIN: "",
      CONNECTOR_STATE_DIR: stateDir, CONNECTOR_STATE_KEY: "b".repeat(64), CONNECTOR_BRAIN_BASE: baseDir,
      CONNECTOR_REPULL_TTL_MS: "0", CONNECTOR_SYNC_MIN_INTERVAL_MS: String(INTERVAL),
      ...(issue ? { ISSUE_FOR: USER, ISSUE_BRAIN: "empty" } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let token: string | null = null;
  const listening = new Promise<void>((resolve) => {
    const onData = (d: Buffer) => {
      for (const line of String(d).split("\n")) {
        if (!line) continue;
        const t = /^TOKEN (\S+)$/.exec(line);
        if (t) token = t[1]; else out.push(line);
        if (line === "listening") resolve();
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (d) => { for (const line of String(d).split("\n")) if (line) out.push(line); });
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  await Promise.race([listening, exited.then((c) => { throw new Error(`the connector exited ${c} before listening:\n${out.join("\n")}`); })]);
  return { child, out, exited, token };
}
/** Stop it the way systemd does, and clear the working copies the way its RuntimeDirectory is cleared. */
async function stop(p: Proc, opts: { clearRun?: boolean } = {}): Promise<number | null> {
  p.child.kill("SIGTERM");
  const code = await p.exited;
  if (opts.clearRun !== false) fs.rmSync(baseDir, { recursive: true, force: true });
  return code;
}

async function connect(token: string, agent = "Cursor/1.0.0") {
  const client = new Client({ name: "restart-switch-test", version: "0.0.1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}`, "User-Agent": agent } },
  }));
  return client;
}
const call = (c: Client, name: string, args: Record<string, unknown> = {}): Promise<any> => c.callTool({ name, arguments: args });
const use = (c: Client, brain: string) => call(c, "brain_use", { brain });
const save = (c: Client, title: string) => call(c, "brain_memorize", { content: `${title} is a fact.`, title, origin: "user" });
const text = (r: any) => String(r.content?.[0]?.text ?? "");
const active = async (c: Client) => {
  const s = (await call(c, "brain_status")).structuredContent;
  return { name: (s.brains as { name: string; active: boolean }[]).filter((b) => b.active).map((b) => b.name).join(","), count: s.memory_count as number };
};
const titles = async (c: Client): Promise<string[]> =>
  ((await call(c, "brain_recall", { query: "fact belongs brain roadmap checklist sourdough garden fence shed gauge", all: true })).structuredContent.results as { title: string }[]).map((h) => h.title).sort();

async function main() {
  await seed("work", ["Quarterly roadmap", "Deploy checklist"]);
  await seed("home", ["Sourdough starter"]);
  await new Promise<void>((r) => storeServer.listen(0, "127.0.0.1", r));
  storePort = (storeServer.address() as net.AddressInfo).port;
  { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); port = (s.address() as net.AddressInfo).port; await new Promise((r) => s.close(r)); }
  const log = (s: string) => console.log(`  ${s}`);
  const procs: Proc[] = [];

  try {
    // ① Choose a brain, write, and leave one write waiting; then stop the process.
    let p = await start(true); procs.push(p);
    const token = p.token!;
    assert.ok(token, "signed in");
    let c = await connect(token);
    assert.deepEqual(await active(c), { name: "Empty", count: 0 }, "no choice yet: the oldest brain");
    assert.ok(!(await use(c, "Home")).isError);
    assert.match(text(await save(c, "Garden plan")), /— synced/);
    assert.match(text(await save(c, "Fence repair")), /— saved on the connector, and it reaches Brain Cloud within \d+ seconds?$/);
    assert.deepEqual(await stored("home"), ["Garden plan", "Sourdough starter"], "Fence repair has not been uploaded yet");
    await c.close();
    assert.equal(await stop(p), 0, "a clean exit");
    assert.ok(p.out.some((l) => /shutdown: uploaded waiting writes for 1 of 1 working copy/.test(l)), p.out.join("\n"));
    assert.deepEqual(await stored("home"), ["Fence repair", "Garden plan", "Sourdough starter"]);
    assert.deepEqual(await stored("work"), ["Deploy checklist", "Quarterly roadmap"]);
    assert.deepEqual(await stored("empty"), []);
    log("① stop with a write waiting → uploaded to the brain it was made in before the exit; the others untouched");

    // ② The next process: same sign-in, the chosen brain, its memories.
    p = await start(false); procs.push(p);
    c = await connect(token);
    assert.deepEqual(await active(c), { name: "Home", count: 3 }, "the choice survived; not the oldest brain");
    assert.deepEqual(await titles(c), ["Fence repair", "Garden plan", "Sourdough starter"]);
    log("② after the restart the same sign-in serves the chosen brain (Home) with all 3 memories");

    // ③ Stop the process while a switch is in flight (its download is slow), with a write waiting.
    await sleep(INTERVAL + 100);
    assert.match(text(await save(c, "Shed key")), /— synced/);
    assert.match(text(await save(c, "Rain gauge")), /— saved on the connector, and it reaches Brain Cloud within/);
    control.slowDownloadOf = "work"; control.slowMs = 1_500;
    const switching = use(c, "Work");
    await sleep(400);
    p.child.kill("SIGTERM");
    const answered = await switching;
    control.slowDownloadOf = null;
    assert.ok(!answered.isError, `the switch in flight was answered: ${text(answered)}`);
    assert.match(text(answered), /^Now using "Work" \(2 memories\)\./);
    assert.equal(await p.exited, 0);
    fs.rmSync(baseDir, { recursive: true, force: true });
    assert.deepEqual(await stored("home"), ["Fence repair", "Garden plan", "Rain gauge", "Sourdough starter", "Shed key"].sort(), "the waiting write went to Home before the switch");
    assert.deepEqual(await stored("work"), ["Deploy checklist", "Quarterly roadmap"]);
    await c.close().catch(() => undefined);
    p = await start(false); procs.push(p);
    c = await connect(token);
    assert.deepEqual(await active(c), { name: "Work", count: 2 });
    assert.deepEqual(await titles(c), ["Deploy checklist", "Quarterly roadmap"]);
    log("③ stop during a switch → the switch finished and was answered; the waiting write is in Home; the next process serves Work");

    // ④ A host that does not clear the working copies on restart. The copy on
    //    disk is Home's; the sign-in was made when the account's brain was Empty.
    assert.ok(!(await use(c, "Home")).isError);
    assert.equal((await active(c)).count, 5);
    await c.close();
    assert.equal(await stop(p, { clearRun: false }), 0);
    assert.ok(fs.existsSync(path.join(baseDir, USER, ".brain", "index.json")), "the working copy is still on disk");
    p = await start(false); procs.push(p);
    c = await connect(token);
    const leftover = await active(c);
    assert.deepEqual(leftover, { name: "Home", count: 5 }, "the brain in use is named as the one whose memories are served");
    assert.ok(p.out.some((l) => /working copy of brain_restarter was left by an earlier run: loading the brain again/.test(l)), "and the journal says the copy was not trusted");
    requests.length = 0;
    assert.ok(!(await save(c, "Bird feeder")).isError);
    for (let i = 0; i < 40 && !requests.some((r) => r.startsWith("PUT")); i++) await sleep(100);
    await sleep(300);
    assert.deepEqual(await stored("empty"), [], `nothing of Home was uploaded into another brain (${requests.join(", ")})`);
    assert.deepEqual(await stored("work"), ["Deploy checklist", "Quarterly roadmap"]);
    assert.ok((await stored("home")).includes("Bird feeder"), `the write is in Home (${requests.join(", ")})`);
    assert.equal((await stored("home")).length, 6);
    await c.close();
    assert.equal(await stop(p), 0);
    log("④ a working copy left on disk by the previous process: the right brain is named, and a write goes only to it");

    // ⑤ The known limit, pinned: a stop while the store holds an upload off (429)
    //    cannot save that write. What is promised instead: /health said it was
    //    held (the deploy script waits on that), and the journal names the loss.
    p = await start(false); procs.push(p);
    c = await connect(token);
    assert.match(text(await save(c, "Compost bin")), /— synced/);
    assert.match(text(await save(c, "Water butt")), /— saved on the connector, and it reaches Brain Cloud within/);
    control.limitPuts = 99; // the store keeps answering 429, as inside its one-minute window
    const refused = await use(c, "Work");
    assert.match(text(refused), /^Not switched: recent memories are still uploading to the current brain\. Try again in 60s\./);
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json() as any;
    assert.equal(health.uploads_held.copies, 1, "the deploy script would have waited");
    assert.equal(health.uploads_held.writes, 1);
    assert.ok(health.uploads_held.wait_ms > 50_000 && health.uploads_held.wait_ms <= 60_000, `the store's Retry-After (${health.uploads_held.wait_ms}ms)`);
    await c.close();
    assert.equal(await stop(p), 0);
    control.limitPuts = 0;
    assert.ok(p.out.some((l) => /shutdown: 1 write\(s\) in 1 working copy were NOT uploaded and are lost with this process/.test(l)), p.out.join("\n"));
    assert.ok(!(await stored("home")).includes("Water butt"), "the write did not reach the store");
    assert.ok((await stored("home")).includes("Compost bin"));
    log("⑤ stop while the store holds an upload off: /health reported it held, and the journal names the 1 write lost");

    console.log("\n✅ RESTART + SWITCH: the choice, the sign-in and every write survive a restart, also one in the middle of a switch.");
  } finally {
    for (const p of procs) if (p.child.exitCode === null) p.child.kill("SIGKILL");
    storeServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (e) => { console.error("\n❌ restart-switch test failed:", e); process.exit(1); });
