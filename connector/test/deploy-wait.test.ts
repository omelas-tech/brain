// The deploy script must not restart the connector while it holds a write whose
// upload the store put off: the working copies do not survive the restart. This
// runs the script it uses (deploy/wait-held-uploads.sh) against a health
// endpoint that reports what the connector would.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy", "wait-held-uploads.sh");

let answer: () => unknown = () => ({ status: "ok" });
let asked = 0;
const server = http.createServer((_req, res) => {
  asked++;
  const body = answer();
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
});

function run(url: string, max: number): Promise<{ code: number | null; out: string; ms: number }> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn("bash", [SCRIPT, url, String(max)], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    child.on("exit", (code) => resolve({ code, out, ms: Date.now() - t0 }));
  });
}

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}/health`;
  const log = (s: string) => console.log(`  ${s}`);
  try {
    // ① Nothing held: go on at once, and say nothing.
    answer = () => ({ status: "ok", uploads_held: { copies: 0, writes: 0, wait_ms: 0 } });
    let r = await run(url, 10);
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.ok(r.ms < 1500, `no wait (${r.ms}ms)`);
    log("① nothing held → goes on at once");

    // ② Held for a while (a 429 being waited out): wait, then go on.
    const freeAt = Date.now() + 2500;
    answer = () => {
      const left = freeAt - Date.now();
      return { status: "ok", uploads_held: left > 0 ? { copies: 1, writes: 2, wait_ms: left } : { copies: 0, writes: 0, wait_ms: 0 } };
    };
    r = await run(url, 20);
    assert.equal(r.code, 0, r.out);
    assert.ok(Date.now() >= freeAt, "it did not go on while the upload was held");
    assert.ok(r.ms < 8000, `and not much longer than the wait the connector gave (${r.ms}ms)`);
    assert.match(r.out, /2 write\(s\) in 1 working copy\/copies wait for an upload the store put off \(next try in 3s\): waiting, at most 20s/);
    assert.match(r.out, /the held uploads went through/);
    log(`② held for 2.5s → waited ${r.ms}ms, then went on`);

    // ③ Still held at the limit: exit 3, so the deploy can stop before it changes anything.
    answer = () => ({ status: "ok", uploads_held: { copies: 2, writes: 5, wait_ms: 60_000 } });
    r = await run(url, 3);
    assert.equal(r.code, 3, r.out);
    assert.ok(r.ms >= 3000 && r.ms < 7000, `gave up at the limit (${r.ms}ms)`);
    assert.match(r.out, /still held after \ds: 5 write\(s\) in 2 working copy\/copies/);
    log("③ still held at the limit → exit 3");

    // ④ Nothing to ask, or an answer without the count: never a reason to hold a deploy.
    answer = () => ({ status: "ok" }); // an older connector, or asked through the proxy
    assert.equal((await run(url, 5)).code, 0);
    answer = () => "not json";
    assert.equal((await run(url, 5)).code, 0);
    answer = () => ({ status: "ok", uploads_held: { copies: "x; rm -rf /", writes: null } });
    assert.equal((await run(url, 5)).code, 0, "values that are not numbers count as none");
    const closed = await run("http://127.0.0.1:1/health", 5); // the connector is not running
    assert.equal(closed.code, 0, closed.out);
    log("④ an older connector, a broken answer or no connector at all → goes on");

    assert.ok(asked >= 6);
    console.log("\n✅ DEPLOY WAIT: a deploy waits for uploads the store put off, and stops if they stay held.");
  } finally {
    server.close();
  }
}

main().then(() => process.exit(0), (e) => { console.error("\n❌ deploy-wait test failed:", e); process.exit(1); });
