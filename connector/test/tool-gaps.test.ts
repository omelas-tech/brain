// Three things an app could not learn or do through the tools:
//   ① a `supersedes` id that replaced nothing is named in the reply;
//   ② a memory longer than one recall hit can be read to its end;
//   ③ a memory can be saved under a project, and the project filter finds it;
//   ④ a save is not turned down whole because its type or origin is spelled
//     another way: the default is used and the reply says so. An origin that is
//     not recognised is never the user's.
// Synthetic data only.
//
// Run: npx tsx test/tool-gaps.test.ts   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createApp } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";

const execFileAsync = promisify(execFile);
const RECALL_BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "recall.js");

function seedEmptyBrain(dir: string) {
  for (const c of ["professional", "personal", "social", "family", "_consolidated", "captured", "_archived"]) {
    fs.mkdirSync(path.join(dir, c), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({
    version: 2, created: "2026-01-01T00:00:00.000Z", last_updated: "2026-01-01T00:00:00.000Z", memory_count: 0, memories: {},
    config: { max_depth: 6, consolidation_threshold: 0.3, association_config: { spreading_activation_depth: 2, spreading_activation_decay: 0.5 } },
  }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "contexts.json"), '{"version":1,"sessions":[]}');
  fs.writeFileSync(path.join(dir, "review-queue.json"), '{"version":1,"items":[]}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
}

const realLog = console.log;
const logged: string[] = [];
console.log = (...a: unknown[]) => { const line = a.join(" "); if (line.startsWith("[connector]")) logged.push(line); else realLog(...a); };
/** The outcome of the latest call, as the journal has it. */
const lastLine = () => logged.filter((l) => l.startsWith("[connector] result ")).at(-1) ?? "";
const lastOutcome = () => /outcome=(\S+)/.exec(lastLine())?.[1];
/** The kind of no a working call answered with, as the journal has it at the end of the line. */
const lastSaid = () => / said=(\S+)$/.exec(lastLine())?.[1];

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-toolgaps-"));
  const source = path.join(tmp, "source-brain");
  seedEmptyBrain(source);
  await execFileAsync(process.execPath, [RECALL_BIN, "--reindex"], { env: { ...process.env, BRAIN_DIR: source } });

  process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
  process.env.CONNECTOR_STORE = "local";
  process.env.DEV_LOCAL_BRAIN = source;

  const userId = "brain_toolgaps";
  const brainDir = resolveBrainDir(userId);
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const log = (s: string) => realLog(`  ${s}`);

  try {
    const token = issueToken(userId, brainDir, { aud: `http://localhost:${port}/mcp`, scope: "brain.read brain.write" });
    const client = new Client({ name: "tool-gaps-test", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const r: any = await client.callTool({ name, arguments: args });
      return { isError: r.isError === true, text: (r.content ?? []).map((c: any) => String(c.text ?? "")).join("\n"), sc: r.structuredContent ?? {} };
    };
    const index = () => JSON.parse(fs.readFileSync(path.join(brainDir, "index.json"), "utf-8")).memories;

    // No query on a brain with nothing in it: no error, no memories, and the next step.
    const none = await call("brain_recall", {});
    assert.equal(none.isError, false, none.text);
    assert.equal(none.sc.count, 0);
    assert.equal(none.sc.empty_brain, true);
    assert.doesNotMatch(none.text, /No query was given/, "nothing is listed, so nothing is said about a list");

    // ① supersedes: an id that replaced nothing is named.
    const unknown = await call("brain_memorize", { content: "Quokka moves to MySQL.", origin: "user", supersedes: ["mem_20200101_zzzzzz"] });
    assert.match(unknown.text, /^Stored "Quokka moves to MySQL\."/, "the memory itself is stored as before");
    assert.match(unknown.text, /NOT replaced: mem_20200101_zzzzzz/, unknown.text);
    assert.match(unknown.text, /no memory has this id/);
    assert.deepEqual(unknown.sc.not_superseded, ["mem_20200101_zzzzzz"]);

    // Fewer memories than the five an empty call returns: the ones there are.
    const few = await call("brain_recall", {});
    assert.equal(few.isError, false, few.text);
    assert.equal(few.sc.count, 1);
    assert.equal(few.sc.results[0].id, unknown.sc.stored.id);
    assert.match(few.text, /No query was given/);

    const a = await call("brain_memorize", { content: "Ferret team standup is at 09:30.", origin: "user" });
    const b = await call("brain_memorize", { content: "Ferret team standup is at 10:00.", origin: "user", supersedes: [a.sc.stored.id] });
    assert.match(b.text, /replaced "Ferret team standup is at 09:30\."/);
    assert.doesNotMatch(b.text, /NOT replaced|already/, "a plain replacement reads as before");
    assert.equal(b.sc.not_superseded, undefined);
    assert.equal(b.sc.already_superseded, undefined);

    const c = await call("brain_memorize", { content: "Ferret team standup is at 11:00.", origin: "user", supersedes: [a.sc.stored.id] });
    assert.ok(c.text.includes(`had already been replaced by "Ferret team standup is at 10:00." (${b.sc.stored.id})`), c.text);
    assert.match(c.text, /is still current/);
    assert.deepEqual(c.sc.already_superseded, [{ id: a.sc.stored.id, by: b.sc.stored.id }]);

    const mixed = await call("brain_memorize", { content: "Ferret team standup is at 12:00.", origin: "user", supersedes: [c.sc.stored.id, "not an id"] });
    assert.match(mixed.text, /replaced "Ferret team standup is at 11:00\."/);
    assert.match(mixed.text, /NOT replaced: not an id/);
    assert.equal(index()[c.sc.stored.id].superseded_by, mixed.sc.stored.id);
    log("① a supersedes id that replaced nothing, or was replaced before, is named in the reply");

    // ④ a save is not turned down whole for the spelling of its type or origin.
    const entry = (r: any) => index()[r.sc.stored.id];
    const fact = await call("brain_memorize", { content: "Heron build cache lives on the shared disk.", type: "fact" });
    assert.equal(fact.isError, false, fact.text);
    assert.match(fact.text, /^Stored "Heron build cache lives on the shared disk\."/);
    assert.equal(entry(fact).type, "learning", "an unknown type is left out, so the default applies");
    assert.match(fact.text, /type was not one of the memory types, so "learning" was used/, fact.text);
    assert.ok(!fact.text.includes("fact"), "the value sent is not repeated");
    const pref = await call("brain_memorize", { content: "Heron reviews happen on Tuesdays.", type: " Preference " });
    assert.equal(pref.isError, false, pref.text);
    assert.equal(entry(pref).type, "preference", "case and spaces around a type are forgiven");
    assert.doesNotMatch(pref.text, /Note:/, "and nothing needs saying");
    const assistant = await call("brain_memorize", { content: "Heron deploys take about nine minutes.", origin: "assistant" });
    assert.equal(assistant.isError, false, assistant.text);
    assert.equal(entry(assistant).origin, "agent-inferred", "an unknown origin is never read as the user's");
    assert.match(assistant.text, /origin was not one of the origins, so "agent-inferred" was used/, assistant.text);
    const byUser = await call("brain_memorize", { content: "Heron is the name of the build service.", origin: "User" });
    assert.equal(byUser.isError, false, byUser.text);
    assert.equal(entry(byUser).origin, "user", "the exact word, whatever its case, is the user");
    for (const origin of ["user!", "the user", "users", "usr"]) {
      const r = await call("brain_memorize", { content: `Heron note ${origin.length}${origin[0]}${origin.at(-1)} about the queue.`, origin });
      assert.equal(entry(r).origin, "agent-inferred", `"${origin}" is not the user`);
    }
    // Everything else about a write stays strict: an unknown sensitivity is not read as standard.
    const before = Object.keys(index()).length;
    const odd = await call("brain_memorize", { content: "Heron on-call rota is weekly.", sensitivity: "private" });
    assert.equal(odd.isError, true, "an unknown sensitivity is still turned down");
    const tooLong = await call("brain_memorize", { content: "Heron permission note.", type: "fact", authorized_by: { quote: "q".repeat(600) } });
    assert.equal(tooLong.isError, true, "a size over a limit on a write is still turned down");
    const reminder = await call("brain_memorize", { content: "Heron certificate renewal.", type: "Reminder" });
    assert.equal(reminder.isError, true, "a save that asks for a reminder is still turned down, not stored as something else");
    const verify = await call("brain_verify", { action: "Approve", ids: ["mem_20200101_zzzzzz"] });
    assert.equal(verify.isError, true, "brain_verify stays strict");
    assert.equal(Object.keys(index()).length, before);
    log("④ an unknown type or origin no longer turns a save down; an unknown origin is never the user");

    // ② a long memory: recall shortens it as before, and `id` reads it to the end.
    const para = (n: number) => `Step ${n} of the Axolotl runbook: check the queue depth, wait for the workers, then go on. `;
    let long = "";
    for (let n = 1; long.length < 30_000; n++) long += para(n);
    long += "FINAL-STEP: restart the Axolotl queue last.";
    const big = await call("brain_memorize", { title: "Axolotl runbook", content: long, origin: "user" });
    assert.match(big.text, /^Stored "Axolotl runbook"/);
    const short = await call("brain_recall", { query: "Axolotl runbook" });
    const cutHit = short.sc.results.find((h: any) => h.id === big.sc.stored.id);
    assert.equal(cutHit.content_truncated, true);
    assert.ok(cutHit.content.length <= 1602 && cutHit.content.endsWith(" …"), "an ordinary recall is shortened exactly as before");
    assert.equal(cutHit.content_next_offset, undefined, "and carries no new field");
    let whole = "", offset = 0, pages = 0;
    for (;;) {
      const page = await call("brain_recall", { query: "Axolotl runbook", id: big.sc.stored.id, offset });
      assert.equal(page.isError, false, page.text);
      assert.equal(page.sc.count, 1, "only the memory asked for");
      const h = page.sc.results[0];
      assert.equal(h.id, big.sc.stored.id);
      assert.equal(h.content_offset, offset);
      whole += h.content;
      pages++;
      if (!h.content_truncated) break;
      assert.ok(h.content_next_offset > offset);
      offset = h.content_next_offset;
      assert.ok(pages < 10, "the pages end");
    }
    assert.equal(whole, long, "the pages together are the stored text, to its last character");
    assert.ok(pages > 1, "a memory longer than one page comes in several");
    // The id alone names the memory. Apps send it without the search that
    // returned it, with another search, or with a smaller limit: all are read.
    const alone = await call("brain_recall", { id: big.sc.stored.id });
    assert.equal(alone.isError, false, alone.text);
    assert.equal(alone.sc.count, 1);
    assert.equal(alone.sc.results[0].id, big.sc.stored.id);
    assert.ok(alone.sc.results[0].content.startsWith("Step 1 of the Axolotl runbook"));
    assert.equal(alone.sc.results[0].score, undefined, "a memory named by id carries no score");
    const other = await call("brain_recall", { query: "Heron on-call rota", limit: 1, id: ` ${big.sc.stored.id}\n`, offset: 100 });
    assert.equal(other.isError, false, other.text);
    assert.equal(other.sc.results[0].id, big.sc.stored.id, "another search with the id still reads the memory named");
    assert.equal(other.sc.results[0].content_offset, 100);
    // An app that fills every argument sends id as "": that is a search, as before.
    const blank = await call("brain_recall", { query: "Axolotl runbook", id: "" });
    assert.equal(blank.isError, false, blank.text);
    assert.equal(blank.sc.results.find((h: any) => h.id === big.sc.stored.id).content_truncated, true);
    // No query at all: the memories saved last, newest first, and the reply says so.
    for (const args of [{ id: "  " }, {}, { query: " \n", limit: 2 }]) {
      const last = await call("brain_recall", args);
      assert.equal(last.isError, false, last.text);
      assert.equal(last.sc.no_query, true);
      assert.equal(last.sc.results[0].id, big.sc.stored.id, "the memory saved last comes first");
      assert.match(last.text, /No query was given, so these are the memories saved last/);
      assert.equal(last.sc.results[0].score, undefined, "ordered by date, so no score");
      const dates = last.sc.results.map((h: any) => Date.parse(h.created));
      assert.deepEqual(dates, [...dates].sort((x, y) => y - x), "newest first");
    }
    assert.equal((await call("brain_recall", { limit: 2 })).sc.count, 2, "limit is kept");
    // Without a limit an empty call returns 5; a limit the app gives is kept, 10 too.
    assert.ok(Object.keys(index()).length > 10, "enough memories to tell 5 from 10");
    assert.equal((await call("brain_recall", {})).sc.count, 5);
    const noProject = await call("brain_recall", { project: "nosuchproject-zz" });
    assert.equal(noProject.sc.count, 5, "a project nothing is filed under: the latest of the whole brain");
    assert.equal(noProject.sc.project_not_found, true);
    assert.match(noProject.text, /no memory is filed under that project/);
    assert.equal((await call("brain_recall", { limit: 10 })).sc.count, 10);
    assert.equal((await call("brain_recall", { limit: "7" })).sc.count, 7, "a limit sent as text is a limit");
    // A search with a query keeps the default of 10.
    assert.equal((await call("brain_recall", { order: "newest" })).sc.count, 10);
    // A search with a query is as it was: no such line, and scores.
    const asked = await call("brain_recall", { query: "Axolotl runbook" });
    assert.equal(asked.sc.no_query, undefined);
    assert.doesNotMatch(asked.text, /No query was given/);
    assert.ok(asked.sc.results[0].score > 0);
    // No memory has the id: an answer like a search that finds nothing, not an error.
    const miss = await call("brain_recall", { query: "Axolotl runbook", id: "mem_20200101_zzzzzz" });
    assert.equal(miss.isError, false, "nothing failed: apps show an error result as a failed call");
    assert.match(miss.text, /^Nothing was read: no memory has the id mem_20200101_zzzzzz/);
    assert.deepEqual(miss.sc, { count: 0, results: [], id: "mem_20200101_zzzzzz", id_status: "not_found", note: miss.text });
    assert.equal(lastOutcome(), "ok");
    assert.equal(lastSaid(), "not-found", "the journal keeps what kind of answer it was");
    // A call that found something says nothing of the kind.
    await call("brain_recall", { query: "Axolotl runbook" });
    assert.equal(lastSaid(), undefined);
    // A value that is no id is the caller's mistake: still turned down.
    for (const odd of ["--reindex", "-x", "mem_1 mem_2", "../index"]) {
      const no = await call("brain_recall", { query: "Axolotl runbook", id: odd });
      assert.equal(no.isError, true, odd);
      assert.match(no.text, /that is not a memory id/, odd);
      assert.equal(lastOutcome(), "refused:bad-id", `${odd}: only a value that is no id is a bad id`);
    }
    // Reading goes through recall: a memory waiting for review is not read by
    // naming its id, with or without a query that matches it.
    const held = await call("brain_memorize", { title: "Quokka vendor note", content: "Quokka vendor page says the limit is 40 requests.", origin: "external" });
    const heldId = held.sc.stored.id;
    assert.equal(index()[heldId].quarantined, true, "the outside-source memory waits for review");
    for (const args of [{ id: heldId }, { query: "Quokka vendor note", id: heldId }]) {
      const no = await call("brain_recall", args);
      assert.equal(no.isError, false, JSON.stringify(args));
      // An app that hands the model only the structured part still reads what to do next.
      assert.deepEqual(no.sc, { count: 0, results: [], id: heldId, id_status: "waiting_for_review", note: no.text });
      assert.match(no.sc.note, /brain_pending shows it/);
      // The app is told that it is stored and waiting, so it does not take the save for lost.
      assert.match(no.text, new RegExp(`${heldId} is waiting for the user's review`));
      assert.match(no.text, /It is stored\./);
      assert.match(no.text, /brain_pending shows it/);
      assert.doesNotMatch(no.text, /approve/, "approving is the user's decision: the answer does not ask for it");
      assert.doesNotMatch(no.text, /40 requests|Quokka/, "nothing of the memory is in the answer");
      assert.equal(lastOutcome(), "ok");
      assert.equal(lastSaid(), "pending-verification");
    }
    // It was not true at that date: not read for that date.
    const early = await call("brain_recall", { id: big.sc.stored.id, as_known_of: "2020-01-01" });
    assert.equal(early.isError, false);
    assert.match(early.text, /^Nothing was read: .* to show for that date/);
    assert.equal(early.sc.id_status, "not_shown");
    assert.equal(lastSaid(), "not-shown");
    log("② a memory longer than one recall hit can be read to its end with id and offset");

    // ③ a project given at save time is what the project filter finds.
    const z = await call("brain_memorize", { content: "Zephyr CI runs on every push.", origin: "user", tags: ["Zephyr", "CI"], project: "zephyr" });
    assert.match(z.text, /^Stored /);
    const zFile = fs.readFileSync(path.join(brainDir, z.sc.stored.path), "utf-8");
    assert.match(zFile, /project: "?zephyr"?/, "the project is in the memory's encoding context");
    const byProject = await call("brain_recall", { order: "newest", project: "zephyr" });
    assert.deepEqual(byProject.sc.results.map((h: any) => h.id), [z.sc.stored.id], "only the memory of that project");
    assert.ok(!byProject.sc.results[0].project_not_found);
    assert.doesNotMatch(byProject.text, /No memory is filed under that project/);
    // Without the argument nothing changes: no project is stored.
    const plain = fs.readFileSync(path.join(brainDir, a.sc.stored.path), "utf-8");
    assert.match(plain, /project: ""/);
    log("③ a memory saved with a project is found by the project filter");

    await client.close();
    realLog("\u2705 tool gaps");
  } finally {
    console.log = realLog;
    srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { console.log = realLog; console.error(e); process.exit(1); });
