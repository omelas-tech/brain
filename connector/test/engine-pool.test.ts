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

  // 5. Writes run in the same pooled workers: no process is started per write,
  // and one worker writing for two users in turn keeps their brains apart.
  const { pin, unpin, forget, verifyList } = await import("../src/write.js");
  const filesOf = (d: string) => Object.values(JSON.parse(fs.readFileSync(path.join(d, "index.json"), "utf-8")).memories).map((m: any) => m.title).sort();
  const workersBefore = enginePoolSize();
  for (let i = 0; i < 5; i++) {
    const a = await memorize(alice, { content: `Alice note ${i}.`, title: `Alice note ${i}`, origin: "user" });
    const b = await memorize(bob, { content: `Bob note ${i}.`, title: `Bob note ${i}`, origin: "user" });
    assert.ok(a?.id && b?.id, "each write returns the stored memory");
    assert.equal(enginePoolSize(), workersBefore, "writes reuse the idle worker");
  }
  assert.ok(filesOf(alice).every((t) => /Alice/.test(t)) && filesOf(alice).length === 6, `alice has ${filesOf(alice)}`);
  assert.ok(filesOf(bob).every((t) => /Bob/.test(t)) && filesOf(bob).length === 6, `bob has ${filesOf(bob)}`);
  assert.ok((await recall(alice, "Alice note 3")).some((h) => h.title === "Alice note 3"), "a pooled write is recallable at once");
  log("⑤ ten writes for two users through one worker, never mixed, no process per write");

  // 5b. The other write commands, and the same answers as one process per call.
  const target = (await recall(alice, "Alice note 1")).find((h) => h.title === "Alice note 1")!;
  assert.equal((await pin(alice, target.id)).pinned, true);
  assert.equal((await unpin(alice, target.id)).pinned, false);
  assert.ok(Array.isArray((await verifyList(alice)).pending));
  assert.ok((await forget(alice, target.id)).archived ?? true);
  const spawnMode = (code: string) => execFileSync(process.execPath, ["--import", "tsx", "-e", code], {
    env: { ...process.env, CONNECTOR_ENGINE_MODE: "spawn" }, cwd: path.resolve(HERE, ".."),
  }).toString().trim();
  const failures: Array<[string, () => Promise<unknown>, string]> = [
    ["pin of an unknown id", () => pin(alice, "mem_nope"), `w.pin(${JSON.stringify(alice)}, "mem_nope")`],
    ["forget of an unknown id", () => forget(alice, "mem_nope"), `w.forget(${JSON.stringify(alice)}, "mem_nope")`],
    ["memorize into a missing brain", () => memorize(missing, { content: "x" }), `w.memorize(${JSON.stringify(missing)}, { content: "x" })`],
  ];
  for (const [what, pooledCall, spawnedCall] of failures) {
    const pooledMsg = await pooledCall().then(() => "resolved", (e) => String(e.message));
    const spawnedMsg = spawnMode(`
      const w = await import(${JSON.stringify(path.resolve(HERE, "..", "src", "write.ts"))});
      console.log(await ${spawnedCall}.then(() => "resolved", (e) => String(e.message)));`);
    assert.notEqual(pooledMsg, "resolved", what);
    assert.equal(pooledMsg, spawnedMsg, what);
  }
  log("⑤b pin, unpin, verify and forget run pooled; failures read the same as one process per call");

  // 6. A write that stops while holding the brain's lock must give it back. The
  // worker lives on, so nothing else would: the lock file would block every other
  // process for minutes, and this worker would write on without holding it.
  const lock = path.join(fs.realpathSync(bob), ".local", "write.lock");
  const assoc = path.join(bob, "associations.json");
  const goodAssoc = fs.readFileSync(assoc, "utf-8");
  fs.writeFileSync(assoc, "{ not json");
  await assert.rejects(memorize(bob, { content: "never stored", title: "Bob never", origin: "user" }), /Corrupt associations/);
  assert.ok(!fs.existsSync(lock), "the failed write left its lock behind");
  fs.writeFileSync(assoc, goodAssoc);
  const started = Date.now();
  execFileSync(process.execPath, [path.resolve(HERE, "..", "..", "bin", "memorize.js")], {
    env: { ...process.env, BRAIN_DIR: bob },
    input: JSON.stringify({ memories: [{ title: "Bob from the CLI", type: "learning", cognitive_type: "semantic", path: "captured/bob-cli.md", tags: [], content: "Bob from another process.", origin: "user" }] }),
  });
  assert.ok(Date.now() - started < 10_000, "another process had to wait for the lock");
  await memorize(bob, { content: "Bob after the failure.", title: "Bob after", origin: "user" });
  assert.ok(!fs.existsSync(lock));
  assert.ok(filesOf(bob).includes("Bob from the CLI") && filesOf(bob).includes("Bob after") && !filesOf(bob).includes("Bob never"));
  log("⑥ a write that fails while holding the lock releases it; other processes write at once");

  // 7. Several writes to one brain at once land in different workers, which then
  // contend for the brain's lock. None may be lost, and the index must match the
  // files on disk.
  const carol = freshBrain();
  const consistent = (d: string) => {
    const idx = JSON.parse(fs.readFileSync(path.join(d, "index.json"), "utf-8"));
    const entries = Object.values(idx.memories) as any[];
    assert.equal(idx.memory_count, entries.length, "memory_count matches the index");
    for (const m of entries) assert.ok(fs.existsSync(path.join(d, m.path)), `missing file ${m.path}`);
    return entries.map((m) => m.title).sort();
  };
  const burst = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    memorize(carol, { content: `Carol parallel ${i}.`, title: `Carol parallel ${i}`, tags: ["burst"], origin: "user" })));
  assert.equal(new Set(burst.map((r) => r.id)).size, 12, "twelve distinct memories");
  assert.equal(consistent(carol).length, 12, "a parallel write was lost");
  log("⑦ twelve simultaneous writes to one brain: all stored, index and files agree");

  // 7b. Mixed load: writes, pins, recalls and reviews for three brains at once.
  const brains = { alice, bob, carol };
  const before = { alice: consistent(alice).length, bob: consistent(bob).length, carol: consistent(carol).length };
  const ops: Promise<unknown>[] = [];
  for (let i = 0; i < 10; i++) {
    for (const [name, dir] of Object.entries(brains)) {
      ops.push(memorize(dir, { content: `${name} mixed ${i}.`, title: `${name} mixed ${i}`, tags: ["shared-tag", "mixed"], origin: "user" }));
      ops.push(recall(dir, "mixed"));
      if (i % 3 === 0) ops.push(review(dir));
    }
    await Promise.all(ops.splice(0)); // per round: stays inside the per-brain queue
  }
  for (const [name, dir] of Object.entries(brains)) {
    const titles = consistent(dir);
    assert.equal(titles.length, (before as any)[name] + 10, `${name} lost or gained a memory`);
    const own = fs.readFileSync(path.join(dir, "index.json"), "utf-8") + fs.readFileSync(path.join(dir, "associations.json"), "utf-8");
    for (const other of Object.keys(brains).filter((n) => n !== name)) {
      assert.ok(!own.includes(`${other} mixed`), `${name}'s brain names a memory of ${other}'s`);
      for (const id of Object.keys(JSON.parse(fs.readFileSync(path.join((brains as any)[other], "index.json"), "utf-8")).memories)) {
        assert.ok(!own.includes(id), `${name}'s index or links carry an id of ${other}'s`);
      }
    }
  }
  log("⑦b 30 writes with recalls and reviews across three brains: counts exact, no id or title crosses over");

  // 8. Large input travels to the worker whole.
  const big = "Paragraph of a long note. ".repeat(40_000); // about 1 MB
  const stored = await memorize(carol, { content: big, title: "Carol long note", origin: "user" });
  const bigFile = fs.readFileSync(path.join(carol, JSON.parse(fs.readFileSync(path.join(carol, "index.json"), "utf-8")).memories[stored.id].path), "utf-8");
  assert.ok(bigFile.includes(big.trim()), "the long note was cut or changed on the way");
  log("⑧ a 1 MB memory reaches the worker and the file whole");

  // 9. A write killed at its deadline dies holding the lock. The lock names a
  // process that no longer exists, so the next writer takes it over at once.
  const killed = execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const w = await import(${JSON.stringify(path.resolve(HERE, "..", "src", "write.ts"))});
    const r = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => w.memorize(${JSON.stringify(carol)}, { content: "deadline " + i, title: "Deadline " + i, origin: "user" })));
    console.log(r.map((x) => x.status === "rejected" ? String(x.reason.message) : "stored").join("|"));
  `], { env: { ...process.env, CONNECTOR_ENGINE_TIMEOUT_MS: "3" }, cwd: path.resolve(HERE, "..") }).toString();
  assert.match(killed, /timed out/, `no write hit the deadline: ${killed}`);
  const t0 = Date.now();
  await memorize(carol, { content: "Carol after the kills.", title: "Carol after kills", origin: "user" });
  assert.ok(Date.now() - t0 < 10_000, "the brain stayed locked after a killed write");
  assert.ok(consistent(carol).includes("Carol after kills"));
  log("⑨ writes killed at the deadline do not leave the brain locked or its index broken");

  // 10. A worker is retired after its job limit; writes carry on in a fresh one.
  for (let i = 0; i < 520; i++) await unpin(alice, "mem_nope").catch(() => {});
  await memorize(alice, { content: "Alice after recycling.", title: "Alice after recycling", origin: "user" });
  assert.ok(consistent(alice).includes("Alice after recycling"));
  log("⑩ 520 jobs through one worker: it is replaced and writes continue");

  // 11. A memory is labelled with the app it was saved from. One worker serves
  // every app in turn, so the label of one write must not carry over to the next.
  const agentOf = (stored: any) => /^  agent: "([^"]*)"$/m.exec(fs.readFileSync(path.join(alice, stored.path), "utf-8"))?.[1];
  const fromCursor = await memorize(alice, { content: "Saved from Cursor.", title: "Saved from Cursor", origin: "user", agent: "cursor" });
  const unnamed = await memorize(alice, { content: "Saved by an unnamed app.", title: "Saved by an unnamed app", origin: "user", agent: "other" });
  const fromChatgpt = await memorize(alice, { content: "Saved from ChatGPT.", title: "Saved from ChatGPT", origin: "user", agent: "chatgpt" });
  const invalid = await memorize(alice, { content: "A label that is not a label.", title: "Not a label", origin: "user", agent: 'x"\n  evil: true' });
  assert.equal(agentOf(fromCursor), "cursor");
  assert.equal(agentOf(fromChatgpt), "chatgpt");
  assert.ok(!["cursor", "chatgpt"].includes(agentOf(unnamed)!), `an unnamed app took the last one's label: ${agentOf(unnamed)}`);
  assert.equal(agentOf(invalid), agentOf(unnamed), "a malformed label is dropped");
  log("⑪ memories carry the app they were saved from; the label does not leak between writes");

  for (const d of [alice, bob, carol]) fs.rmSync(d, { recursive: true, force: true });
  console.log("✓ engine pool tests passed");
}

main().catch((e) => { console.error(e); process.exit(1); });
