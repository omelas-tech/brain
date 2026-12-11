// The engine runs in pooled, long-lived worker processes instead of one Node
// process per call. These tests pin what that must not change: results match the
// one-process-per-call path exactly, a worker serving two users' brains in turn
// never mixes them up, errors still surface, workers are reused, and a call past
// the deadline is killed.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const log = (s: string) => console.log(`  ${s}`);
const HERE = path.dirname(fileURLToPath(import.meta.url));

function freshBrain(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-conn-pool-"));
  fs.mkdirSync(path.join(dir, "_archived"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ version: "2.0", memory_count: 0, memories: {} }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
  return dir;
}

async function main() {
  const { memorize } = await import("../src/write.js");
  const { recall, review, enginePoolSize, warmEngine } = await import("../src/engine.js");

  // 0. A worker can be started ahead of the first call, once.
  assert.equal(enginePoolSize(), 0);
  warmEngine();
  warmEngine();
  assert.equal(enginePoolSize(), 1, "one warm worker, not one per call");
  log("⓪ warmEngine starts a single worker ahead of the first call");

  const alice = freshBrain();
  const bob = freshBrain();
  await memorize(alice, { content: "Alice deploys the billing service to Fly.io.", title: "Alice deploy target", type: "decision", origin: "user" });
  await memorize(bob, { content: "Bob deploys the billing service to Render.", title: "Bob deploy target", type: "decision", origin: "user" });

  // 1. Alternating users through the pool never mixes brains.
  for (let i = 0; i < 20; i++) {
    const [a, b] = await Promise.all([recall(alice, "billing deploy"), recall(bob, "billing deploy")]);
    assert.ok(a.length > 0 && a.every((h) => /Alice/.test(String(h.title))), `alice got ${JSON.stringify(a.map((h) => h.title))}`);
    assert.ok(b.length > 0 && b.every((h) => /Bob/.test(String(h.title))), `bob got ${JSON.stringify(b.map((h) => h.title))}`);
  }
  assert.ok(enginePoolSize() >= 1 && enginePoolSize() <= 8, `pool size ${enginePoolSize()}`);
  log(`① 40 interleaved recalls over two brains, never mixed; ${enginePoolSize()} worker(s) reused`);

  // 1b. The same worker, one user after the other. Promise.all above may hand the
  // two users to different workers; awaiting each call returns the worker to the
  // idle list before the next checkout, so these jobs all run in one process. A
  // query made of the other user's words must still find nothing of theirs, in
  // recall and in review: module-level state in the engine would show up here.
  const { attachContent } = await import("../src/engine.js");
  const aliceIds = new Set((await recall(alice, "billing deploy")).map((h) => h.id));
  const bobIds = new Set((await recall(bob, "billing deploy")).map((h) => h.id));
  for (let i = 0; i < 10; i++) {
    const before = enginePoolSize();
    const a = attachContent(alice, await recall(alice, "Render Bob"));
    const b = attachContent(bob, await recall(bob, "Fly.io Alice"));
    const ra = JSON.stringify(await review(alice));
    const rb = JSON.stringify(await review(bob));
    assert.equal(enginePoolSize(), before, "sequential calls reuse the same worker");
    assert.ok(a.every((h) => aliceIds.has(h.id) && !/Bob|Render/.test(JSON.stringify(h))), `alice saw ${JSON.stringify(a)}`);
    assert.ok(b.every((h) => bobIds.has(h.id) && !/Alice|Fly\.io/.test(JSON.stringify(h))), `bob saw ${JSON.stringify(b)}`);
    for (const id of bobIds) assert.ok(!ra.includes(String(id)), "alice's review names a memory of bob's");
    for (const id of aliceIds) assert.ok(!rb.includes(String(id)), "bob's review names a memory of alice's");
  }
  log("①b one worker, users in turn: each one's words, recall and review never reach the other's brain");

  // 2. Same ranking as the one-process-per-call path.
  const pooled = await recall(alice, "billing deploy");
  const spawned = JSON.parse(execFileSync(process.execPath, [path.resolve(HERE, "..", "..", "bin", "recall.js"), "billing deploy", "--top", "10"], {
    env: { ...process.env, BRAIN_DIR: alice },
  }).toString());
  const key = (h: any) => `${h.id}:${h.score}`;
  assert.deepEqual(pooled.map(key), spawned.map(key));
  log("② pooled recall matches the spawned CLI exactly");

  // 3. Engine errors still reject, and the worker survives them.
  await assert.rejects(recall(alice, "x", { asOf: "not-a-date" }), /Invalid --as-of/);
  const missing = path.join(os.tmpdir(), "brain-conn-pool-missing-" + process.pid);
  await assert.rejects(recall(missing, "x"), /not initialized/);
  assert.ok((await recall(alice, "billing")).length > 0);
  assert.ok(typeof (await review(bob)) === "object");
  log("③ engine errors reject with their message; the next call still works");

  // 4. A call past the deadline is killed (separate process: the deadline is read at load).
  const out = execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { recall } = await import(${JSON.stringify(path.resolve(HERE, "..", "src", "engine.ts"))});
    try { await recall(${JSON.stringify(alice)}, "billing"); console.log("finished"); }
    catch (e) { console.log(String(e.message)); }
  `], { env: { ...process.env, CONNECTOR_ENGINE_TIMEOUT_MS: "1" }, cwd: path.resolve(HERE, "..") }).toString();
  assert.match(out, /timed out/);
  log("④ a call past the deadline is killed");

  for (const d of [alice, bob]) fs.rmSync(d, { recursive: true, force: true });
  console.log("✓ engine pool tests passed");
}

main().catch((e) => { console.error(e); process.exit(1); });
