// A write that waits for its paced upload when the connector is told to stop.
// The connector runs as its own process and gets real signals; the store is a
// local HTTP server with one brain. Proves:
//   ① the waiting write is in the store when the process has exited, and the
//      reply it got said where it was: on the connector, in Brain Cloud within
//      seconds;
//   ② a store that answers the shutdown upload with 429 and a short Retry-After
//      is given that wait, once, and the write is uploaded;
//   ③ a Retry-After longer than the time shutdown has is not waited for and the
//      store is not asked again: the loss is in the journal as a count;
//   ④ a store that does not answer: the uploads end at their time limit, the
//      process exits, and the journal has the count, never a title or the text;
//   ⑤ a second signal ends it at once, with the count;
//   ⑥ a request that arrives after the signal is answered 503 and nothing of it
//      is written;
//   ⑦ nothing of a memory is written outside the working copies and the
//      temporary directory (both on a RAM disk in production): not to the
//      state directory, not to the home directory.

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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.join(HERE, "fixtures", "drain-child.mts");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bc-drain-"));
// What production keeps on a RAM disk, and what it keeps on a real one.
const ram = path.join(root, "ram"), disk = path.join(root, "disk"), scratch = path.join(root, "test-own");
const baseDir = path.join(ram, "run"), ramTmp = path.join(ram, "tmp");
const stateDir = path.join(disk, "state"), homeDir = path.join(disk, "home");
for (const d of [baseDir, ramTmp, stateDir, homeDir, scratch]) fs.mkdirSync(d, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INTERVAL = 4_000;
const MARK = "Zebrafinch"; // in every title and text saved here, and nowhere else

// ---- the store ---------------------------------------------------------------
const brain = { archive: null as Buffer | null, version: 0 };
const checksum = () => (brain.archive ? `v${brain.version}` : null);
// limit: answer the next PUTs with 429 and this Retry-After. hang: never answer a PUT.
const control = { limit: 0, retryAfter: 1, hang: false };
const puts: number[] = [];
const hung: http.ServerResponse[] = [];
const body = (req: http.IncomingMessage) => new Promise<Buffer>((resolve) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => resolve(Buffer.concat(c))); });
const storeServer = http.createServer(async (req, res) => {
  const json = (status: number, v: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(v)); };
  if (req.url === "/api/brains") return json(200, [{ id: "b1", name: "Only", created_at: "2026-01-01T00:00:00.000Z", checksum: checksum() }]);
  if (req.url !== "/api/brains/b1/sync") return json(404, { error: "not found" });
  if (req.method === "PUT") {
    const raw = await body(req);
    if (control.hang) { puts.push(0); hung.push(res); return; }
    if (control.limit > 0) { control.limit--; puts.push(429); return json(429, { error: "too many requests" }, { "Retry-After": String(control.retryAfter) }); }
    const ifMatch = req.headers["if-match"] as string | undefined;
    if (!(ifMatch ? ifMatch === `"${checksum()}"` : brain.archive === null)) { puts.push(412); return json(412, { error: "precondition failed" }); }
    const form = await new Response(raw, { headers: { "Content-Type": req.headers["content-type"] as string } }).formData();
    brain.archive = Buffer.from(await (form.get("brain") as Blob).arrayBuffer());
    brain.version++;
    puts.push(200);
    return json(200, { checksum: checksum() });
  }
  if (!brain.archive) return json(404, { error: "brain archive not found" });
  res.writeHead(200, { "Content-Type": "application/gzip" });
  res.end(brain.archive);
});
async function stored(): Promise<string[]> {
  if (!brain.archive) return [];
  const dir = fs.mkdtempSync(path.join(scratch, "x-"));
  const file = path.join(dir, "b.tar.gz");
  fs.writeFileSync(file, brain.archive);
  await tar.x({ file, cwd: dir });
  const idx = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
  return Object.values(idx.memories as Record<string, { title: string }>).map((m) => m.title).sort();
}

// ---- the connector, as a process ----------------------------------------------
let port = 0, storePort = 0;
interface Proc { child: ChildProcess; out: string[]; exited: Promise<number | null>; token: string }
async function start(env: Record<string, string> = {}): Promise<Proc> {
  fs.rmSync(baseDir, { recursive: true, force: true }); // as systemd clears the RuntimeDirectory
  const out: string[] = [];
  const child = spawn(process.execPath, ["--import", "tsx", CHILD], {
    cwd: path.resolve(HERE, ".."),
    env: {
      ...process.env, PORT: String(port), NODE_ENV: "test", HOME: homeDir, TMPDIR: ramTmp,
      BRAIN_CLOUD_API_URL: `http://127.0.0.1:${storePort}`, CONNECTOR_STORE: "", DEV_LOCAL_BRAIN: "",
      CONNECTOR_STATE_DIR: stateDir, CONNECTOR_STATE_KEY: "c".repeat(64), CONNECTOR_BRAIN_BASE: baseDir,
      CONNECTOR_REPULL_TTL_MS: "0", CONNECTOR_SYNC_MIN_INTERVAL_MS: String(INTERVAL),
      CONNECTOR_SHUTDOWN_GRACE_MS: "", CONNECTOR_SHUTDOWN_UPLOAD_MS: "",
      ISSUE_FOR: "brain_drainer", ISSUE_BRAIN: "b1", ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let token = "";
  const listening = new Promise<void>((resolve) => {
    child.stdout!.on("data", (d: Buffer) => {
      for (const line of String(d).split("\n")) {
        if (!line) continue;
        const t = /^TOKEN (\S+)$/.exec(line);
        if (t) token = t[1]; else out.push(line);
        if (line === "listening") resolve();
      }
    });
    child.stderr!.on("data", (d) => { for (const line of String(d).split("\n")) if (line) out.push(line); });
  });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  await Promise.race([listening, exited.then((c) => { throw new Error(`the connector exited ${c} before listening:\n${out.join("\n")}`); })]);
  return { child, out, exited, token };
}
async function connect(token: string) {
  const client = new Client({ name: "shutdown-drain-test", version: "0.0.1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return client;
}
const text = (r: any) => String(r.content?.[0]?.text ?? "");
const save = async (c: Client, title: string) => text(await c.callTool({ name: "brain_memorize", arguments: { content: `${title} is a fact.`, title, origin: "user" } }));
const WAITING = /— saved on the connector, and it reaches Brain Cloud within \d+ seconds?$/;
const LOST_ONE = /shutdown: 1 write\(s\) in 1 working copy were NOT uploaded and are lost with this process/;

/** One write uploaded and one waiting for its paced upload; the client is closed. */
async function withWaitingWrite(n: number, env: Record<string, string> = {}): Promise<Proc> {
  const p = await start(env);
  const c = await connect(p.token);
  assert.match(await save(c, `${MARK} first ${n}`), /— synced$/);
  const reply = await save(c, `${MARK} waiting ${n}`);
  assert.match(reply, WAITING, "the reply says where the memory is, and when it reaches Brain Cloud");
  assert.doesNotMatch(reply, /NOT synced|— synced/);
  assert.ok(!(await stored()).includes(`${MARK} waiting ${n}`), "it is not in the store yet");
  await c.close();
  puts.length = 0;
  return p;
}

/** Every file under `dir`, as paths. */
function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

async function main() {
  await new Promise<void>((r) => storeServer.listen(0, "127.0.0.1", r));
  storePort = (storeServer.address() as net.AddressInfo).port;
  { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); port = (s.address() as net.AddressInfo).port; await new Promise((r) => s.close(r)); }
  const log = (s: string) => console.log(`  ${s}`);
  const procs: Proc[] = [];
  const said: string[] = [];

  try {
    // ① The plain case.
    let p = await withWaitingWrite(1); procs.push(p);
    const stateBefore = files(stateDir).map((f) => path.relative(stateDir, f)).sort();
    p.child.kill("SIGTERM");
    assert.equal(await p.exited, 0, p.out.join("\n"));
    assert.ok((await stored()).includes(`${MARK} waiting 1`), "the waiting write is in the store after the exit");
    assert.deepEqual(puts, [200], "one upload");
    assert.ok(p.out.some((l) => /shutdown: uploaded waiting writes for 1 of 1 working copy/.test(l)), p.out.join("\n"));
    // The one file shutdown may add holds today's write counts per account: numbers, nothing of a memory.
    const added = files(stateDir).map((f) => path.relative(stateDir, f)).filter((f) => !stateBefore.includes(f));
    assert.deepEqual(added, ["daily-counts.json"], "shutdown adds only the daily counts to the state directory");
    const counts = fs.readFileSync(path.join(stateDir, "daily-counts.json"), "utf-8");
    assert.ok(!counts.includes(MARK), "the daily counts hold nothing of a memory");
    assert.deepEqual(Object.values(JSON.parse(counts).write), [2], "the two writes of the one account are counted");
    said.push(...p.out);
    log("① stop with a write waiting → it is in the store when the process has exited; the reply had said 'saved on the connector, reaches Brain Cloud within Ns'");

    // ② 429 with a short Retry-After at the shutdown upload: waited for, once.
    p = await withWaitingWrite(2); procs.push(p);
    control.limit = 1; control.retryAfter = 2;
    let at = Date.now();
    p.child.kill("SIGTERM");
    assert.equal(await p.exited, 0, p.out.join("\n"));
    assert.deepEqual(puts, [429, 200], "asked again once, after the wait");
    assert.ok(Date.now() - at >= 2_000, "not before the store's Retry-After");
    assert.ok((await stored()).includes(`${MARK} waiting 2`));
    said.push(...p.out);
    log("② the store answers 429, Retry-After 2s → waited, uploaded, exit 0");

    // ③ A Retry-After that does not fit: not waited for, and the store is not asked again.
    p = await withWaitingWrite(3); procs.push(p);
    control.limit = 99; control.retryAfter = 60;
    at = Date.now();
    p.child.kill("SIGTERM");
    assert.equal(await p.exited, 0, p.out.join("\n"));
    control.limit = 0;
    assert.deepEqual(puts, [429], "one upload, refused; no second one inside the wait the store asked for");
    assert.ok(Date.now() - at < 6_000, `did not sit out the time limit (${Date.now() - at}ms)`);
    assert.ok(p.out.some((l) => LOST_ONE.test(l)), p.out.join("\n"));
    assert.ok(!(await stored()).includes(`${MARK} waiting 3`));
    said.push(...p.out);
    log("③ Retry-After 60s does not fit → no second upload; the journal names 1 write lost");

    // ④ The store does not answer: the time limit ends the uploads. ⑥ meanwhile, a late request.
    p = await withWaitingWrite(4, { CONNECTOR_SHUTDOWN_UPLOAD_MS: "2500" }); procs.push(p);
    control.hang = true;
    // A connection opened before the signal, whose request arrives after it.
    const late = net.connect(port, "127.0.0.1");
    await new Promise((r) => late.once("connect", r));
    const lateBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "brain_memorize", arguments: { content: `${MARK} late is a fact.`, title: `${MARK} late`, origin: "user" } } });
    late.write(`POST /mcp HTTP/1.1\r\nHost: localhost:${port}\r\nAuthorization: Bearer ${p.token}\r\n`);
    await sleep(100);
    at = Date.now();
    p.child.kill("SIGTERM");
    await sleep(500);
    let answer = "";
    late.on("data", (d) => { answer += String(d); });
    const lateClosed = new Promise((r) => late.once("close", r));
    late.write(`Content-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: ${Buffer.byteLength(lateBody)}\r\n\r\n${lateBody}`);
    await lateClosed;
    assert.match(answer, /^HTTP\/1\.1 503 /, `a request after the signal is refused: ${answer.slice(0, 200)}`);
    assert.match(answer, /\r\nRetry-After: 2\r\n/i);
    assert.match(answer, /\r\nConnection: close\r\n/i);
    assert.match(answer, /\{"error":"restarting"\}$/);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/health`), "and no new connection is taken");
    assert.equal(await p.exited, 0, p.out.join("\n"));
    const took = Date.now() - at;
    assert.ok(took >= 2_000 && took < 7_000, `ended by the time limit of 2.5s (${took}ms)`);
    assert.ok(p.out.some((l) => /shutdown: the time limit for uploads was reached/.test(l)), p.out.join("\n"));
    assert.ok(p.out.some((l) => LOST_ONE.test(l)), "the count covers the waiting write only: the late request wrote nothing\n" + p.out.join("\n"));
    assert.ok(!files(baseDir).some((f) => fs.readFileSync(f).includes(`${MARK} late`)), "the refused request left nothing in the working copy");
    said.push(...p.out);
    for (const r of hung.splice(0)) r.destroy();
    control.hang = false;
    log("④ the store does not answer → the uploads end at their time limit, exit 0, the journal names 1 write lost");
    log("⑥ a request after the signal → 503, Retry-After, connection closed; nothing of it written");

    // ⑤ A second signal ends it at once.
    p = await withWaitingWrite(5); procs.push(p);
    control.hang = true;
    p.child.kill("SIGTERM");
    await sleep(700);
    assert.equal(p.child.exitCode, null, "still uploading");
    at = Date.now();
    p.child.kill("SIGTERM");
    assert.equal(await p.exited, 1);
    assert.ok(Date.now() - at < 1_500, "at once");
    assert.ok(p.out.some((l) => LOST_ONE.test(l)), p.out.join("\n"));
    said.push(...p.out);
    for (const r of hung.splice(0)) r.destroy();
    control.hang = false;
    log("⑤ a second signal → exit at once, the journal names 1 write lost");

    // The journal has counts, never what was saved.
    assert.ok(said.length > 10);
    assert.ok(!said.some((l) => l.includes(MARK)), `no title or text in the output:\n${said.filter((l) => l.includes(MARK)).join("\n")}`);

    // ⑦ Nothing of a memory outside the RAM directories.
    const onDisk = files(disk);
    assert.ok(onDisk.length > 0, "the state directory is in use");
    const leaked = onDisk.filter((f) => fs.readFileSync(f).includes(MARK));
    assert.deepEqual(leaked, [], "no memory title or text on the persistent side");
    assert.deepEqual(files(homeDir), [], "nothing in the home directory");
    log(`⑦ ${onDisk.length} file(s) on the persistent side (sign-in state), none holds a memory; the home directory is empty`);

    console.log("\n✅ SHUTDOWN DRAIN: a waiting write is uploaded before the exit, within a time limit, and what is lost is counted.");
  } finally {
    for (const p of procs) if (p.child.exitCode === null) p.child.kill("SIGKILL");
    for (const r of hung) r.destroy();
    storeServer.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (e) => { console.error("\n❌ shutdown-drain test failed:", e); process.exit(1); });
