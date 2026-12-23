// Breadth over the connector: chat hosts write with no project and ask broad
// questions, so the features built for that must reach this surface.
//   1. A restated fact (new words, new tags, no project) is proposed as a
//      possible replacement of the old one when it is written.
//   2. brain_recall `also`: other phrasings find what the question's words miss.
//   3. brain_recall `all`: every match above the floor, not the top `limit`.
//   4. Every hit carries `created`.
//   5. `order`, `from` and `to` go by it, for "what did I last do on X".
//
// Run: npx tsx test/recall-breadth.test.ts   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { recall } from "../src/engine.js";
import { memorize } from "../src/write.js";

function freshBrain(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-conn-breadth-"));
  fs.mkdirSync(path.join(dir, "_archived"), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ version: "2.0", memory_count: 0, memories: {} }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
  return dir;
}

async function main() {
  const brainDir = freshBrain();
  try {
    const old = await memorize(brainDir, {
      title: "Wells Fargo mortgage pre-approval is $350,000", type: "learning", origin: "user",
      content: "Got pre-approved by Wells Fargo for a $350,000 mortgage.", tags: ["mortgage"],
    });
    const updated = await memorize(brainDir, {
      title: "Wells Fargo raised the home loan pre-approval to $400,000", type: "learning", origin: "user",
      content: "Wells Fargo updated the pre-approval: the home loan limit is now $400,000.", tags: ["home-loan"],
    });
    assert.deepEqual((updated.potential_conflicts ?? []).map((c: any) => c.id), [old.id], JSON.stringify(updated));
    console.log("  ① a restated fact with other tags and no project is proposed as a replacement");

    for (const [title, content] of [
      ["Dermatologist appointment about a rash", "Saw Dr. Patel, the dermatologist, about a rash."],
      ["ENT specialist for sinus trouble", "Visited the ENT specialist for chronic sinus trouble."],
    ]) await memorize(brainDir, { title, content, type: "experience", origin: "user", tags: ["health"] });
    const plain = await recall(brainDir, "doctors I visited");
    assert.ok(!plain.some((h) => /Dermatologist/.test(String(h.title))));
    const wide = await recall(brainDir, "doctors I visited", { also: ["dermatologist", "ENT specialist"] });
    assert.ok(wide.some((h) => /Dermatologist/.test(String(h.title))) && wide.some((h) => /ENT/.test(String(h.title))));
    console.log("  ② `also` phrasings find memories the question's own words miss");

    for (let i = 0; i < 12; i++) {
      await memorize(brainDir, {
        title: `Bike expense ${i}: part ${i}`, content: `Spent money on bike part number ${i}.`,
        type: "experience", origin: "user", tags: [`p${i}`],
      });
    }
    assert.equal((await recall(brainDir, "bike expenses", { top: 10 })).length, 10);
    const every = await recall(brainDir, "bike expenses", { top: 10, all: true });
    assert.equal(every.filter((h) => /Bike expense/.test(String(h.title))).length, 12);
    console.log("  ③ `all` returns every match instead of the top `limit`");

    const saved = JSON.parse(fs.readFileSync(path.join(brainDir, "index.json"), "utf-8")).memories;
    for (const hits of [every, await recall(brainDir, "bike expenses", { top: 10 })]) {
      assert.ok(hits.every((h) => h.created && h.created === saved[String(h.id)].created));
    }
    console.log("  ④ every hit says when it was saved");

    for (const n of [1, 2, 3]) {
      await memorize(brainDir, {
        title: `Kestrel note ${n}`, content: n === 3 ? "Uploaded to both stores." : "Hero art.",
        type: "learning", origin: "user", project: "kestrel-game", tags: [`k${n}`],
      });
      await new Promise((r) => setTimeout(r, 5));
    }
    const latest = await recall(brainDir, "", { order: "newest", project: "Kestrel Game", top: 2 });
    assert.deepEqual(latest.map((h) => h.title), ["Kestrel note 3", "Kestrel note 2"]);
    assert.equal(latest[0].total_matches, 3);
    assert.deepEqual((await recall(brainDir, "hero art", { order: "newest", project: "kestrel-game" })).map((h) => h.title), ["Kestrel note 2", "Kestrel note 1"]);
    assert.deepEqual((await recall(brainDir, "", { order: "oldest", project: "kestrel-game", top: 1 })).map((h) => h.title), ["Kestrel note 1"]);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await recall(brainDir, "", { project: "kestrel-game", from: today, to: today })).length, 3);
    assert.equal((await recall(brainDir, "", { project: "kestrel-game", to: "2020-01-01" })).length, 0);
    console.log("  ⑤ by save date: a project newest or oldest first, a topic in it, a day");

    console.log("\n✅ RECALL BREADTH: restated facts are proposed, phrasings merge, whole sets come back.");
  } finally {
    fs.rmSync(brainDir, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error("\n❌ recall-breadth test failed:", e); process.exitCode = 1; });
