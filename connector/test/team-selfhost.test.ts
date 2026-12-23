// Shared brains, self-hosted: the connector's team tools against the reference
// store (../store), with an organisation's identity provider deciding who the
// user is. A mock issuer stands in for it; the store and its rules are real.
//
//   ① a store user with a static token, and a person who has not switched team
//     memory on, see the reviewed surface and nothing else
//   ② switched on at the store's Team page: three more tools, and team_status
//     lists the person's shared brains
//   ③ team_suggest reaches only the person's own inbox, and returns a link to
//     the store's Team page; a teammate's tools see nothing
//   ④ the same ID token the connector holds cannot share: only the page can
//   ⑤ once shared on the page, a teammate's team_recall quotes it with its author
//   ⑥ a removed member's tools get nothing more
//   ⑦ sharing without review: on by the page only, marked, held on a
//     contradiction, and erased for everyone's tools
//   ⑧ the tool's advice reaches the person's inbox, and an entry of a trusted
//     source reaches a teammate's tools with where it came from
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { startSharedBrainsStore, client: storeClient } = require("../../store/conformance/helpers.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REVIEWED = JSON.parse(fs.readFileSync(path.join(HERE, "fixtures", "mcp-surface.json"), "utf-8"));
const s = await startSharedBrainsStore();

process.env.CONNECTOR_ENABLE_UI = "1";
delete process.env.CONNECTOR_ENABLE_SKILLS;
process.env.CONNECTOR_STORE = "none"; // personal brains stay local to the test
process.env.CONNECTOR_BRAIN_BASE = fs.mkdtempSync(path.join(os.tmpdir(), "bc-team-selfhost-"));
process.env.CONNECTOR_TEAM_TOOLS = "1";
process.env.BRAIN_CLOUD_API_URL = s.url;
process.env.BRAIN_DASHBOARD_URL = "https://app.example.test";
process.env.BRAIN_TEAM_PAGE_URL = `${s.url}/team`;

const { createApp } = await import("../src/server.js");
const { issueToken } = await import("../src/auth.js");
const { resolveBrainUserId, resolveBrainDir } = await import("../src/oauth.js");
const { teamInternals } = await import("../src/team.js");

const srv = createApp().listen(0);
await new Promise((r) => srv.once("listening", r));
const base = `http://localhost:${(srv.address() as any).port}`;
const ok = (m: string) => console.log(`  ✓ ${m}`);

/** A connection of the connector holding this bearer for the store. */
function connection(name: string, storeBearer: string) {
  const userId = resolveBrainUserId(name);
  return issueToken(userId, resolveBrainDir(userId), { scope: "brain.read brain.write", aud: `${base}/mcp`, idToken: storeBearer });
}
async function raw(token: string, method: string, params: object) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json",
      accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, text);
  return text.startsWith("{") ? JSON.parse(text) : JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join(""));
}
const tools = async (t: string) => (await raw(t, "tools/list", {})).result.tools as any[];
async function tool(t: string, name: string, args: object = {}) {
  const r = await raw(t, "tools/call", { name, arguments: args });
  const result = r.result ?? { isError: true, content: [{ text: r.error.message }] };
  return { error: !!result.isError, text: result.content[0].text as string, data: result.structuredContent as any };
}
const same = (a: any, b: any, m: string) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);
const fine = (res: any) => { assert.ok(res.status >= 200 && res.status < 300, JSON.stringify(res.data)); return res.data; };

const mina = { tools: connection("mina", s.people.a.agentToken), page: storeClient(s.url, s.people.a.personToken), agent: storeClient(s.url, s.people.a.agentToken) };
const leo = { tools: connection("leo", s.people.b.agentToken), page: storeClient(s.url, s.people.b.personToken) };

try {
  // ① nobody who is not using team memory sees a difference
  same(await tools(connection("cli", s.cliToken)), REVIEWED.tools, "a static store token: the reviewed tools");
  same(await tools(mina.tools), REVIEWED.tools, "team memory switched off: the reviewed tools");
  ok("① a static-token user, and a person who has not switched it on, see the reviewed surface");

  // ② switched on at the Team page
  for (const p of [mina, leo]) fine(await p.page.json("PUT", "/api/team/settings", { enabled: true, suggest_mode: "ask" }));
  const brainId = fine(await mina.page.json("POST", "/api/team/brains", { name: "Studio" })).id;
  const invite = fine(await mina.page.json("POST", `/api/team/brains/${brainId}/invites`, { email: s.people.b.email, role: "reader" })).token;
  fine(await leo.page.json("POST", "/api/team/invites/accept", { token: invite }));
  teamInternals.reset();

  const list = await tools(mina.tools);
  same(list.filter((t) => !t.name.startsWith("team_")), REVIEWED.tools, "personal tools unchanged");
  assert.deepEqual(list.map((t) => t.name).filter((n) => n.startsWith("team_")).sort(), ["team_recall", "team_status", "team_suggest"]);
  const status = await tool(mina.tools, "team_status");
  assert.match(status.text, /"Studio": owner, 2 members/);
  assert.equal(status.data.team_page, `${s.url}/team`);
  ok("② switched on: three team tools, and team_status lists the shared brain");

  // ③ a suggestion reaches the person's own inbox and nobody else
  const text = "Release notes are written by whoever merges the last change, before the tag.";
  const suggested = await tool(mina.tools, "team_suggest", { title: "Who writes release notes", text });
  assert.equal(suggested.error, false, suggested.text);
  const inbox = fine(await mina.page.json("GET", "/api/team/inbox")).suggestions;
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].text, text);
  assert.equal(suggested.data.review_at, `${s.url}/team#s-${inbox[0].id}`, "the link opens the store's Team page at this suggestion");
  assert.match((await tool(leo.tools, "team_recall", { query: "release notes" })).text, /no entries yet/);
  assert.equal(fine(await leo.page.json("GET", "/api/team/inbox")).suggestions.length, 0);
  const secret = await tool(mina.tools, "team_suggest", { title: "Deploy key", text: "The deploy key is AKIAIOSFODNN7EXAMPLE, ask before using it." });
  assert.match(secret.text, /password, key or token/);
  assert.equal(fine(await mina.page.json("GET", "/api/team/inbox")).suggestions.length, 1, "a credential never reaches the store");
  ok("③ team_suggest: the person's own inbox only, with a link to the Team page; a credential is refused");

  // ④ what the connector holds cannot share
  const share = { review: inbox[0].review, kind: "new" };
  const byTool = await mina.agent.json("POST", `/api/team/suggestions/${inbox[0].id}/share`, share);
  assert.equal(byTool.status, 403);
  assert.equal(byTool.data.code, "person_only");
  assert.match((await tool(leo.tools, "team_recall", { query: "release notes" })).text, /no entries yet/);
  ok("④ the token an AI tool holds is refused on the route that shares");

  // ⑤ shared by the person on the page → a teammate's tools can quote it
  fine(await mina.page.json("POST", `/api/team/suggestions/${inbox[0].id}/share`, share));
  const recalled = await tool(leo.tools, "team_recall", { query: "who writes the release notes" });
  assert.equal(recalled.error, false, recalled.text);
  assert.ok(recalled.text.includes(text), recalled.text);
  assert.match(recalled.text, /"Who writes release notes" — Mina, /);
  const refused = await tool(leo.tools, "team_suggest", { title: "Tags", text: "Tags are cut on Thursdays." });
  assert.match(refused.text, /read this shared brain but not add/);
  ok("⑤ once shared on the page, a teammate's team_recall quotes it with its author; a reader cannot suggest");

  // ⑦ (before the membership ends) sharing without review, switched on by the person on the page
  const direct = { title: "Office plants", text: "Water is given on Mondays by whoever arrives first.", needs_review: false };
  assert.match((await tool(mina.tools, "team_suggest", direct)).text, /nobody else can see it/);
  fine(await mina.page.json("PUT", `/api/team/brains/${brainId}/auto-share`, { allowed: true }));
  fine(await mina.page.json("PUT", `/api/team/brains/${brainId}/auto-share/mine`, { on: true }));
  assert.equal((await mina.agent.json("PUT", `/api/team/brains/${brainId}/auto-share/mine`, { on: true })).data.code, "person_only");
  teamInternals.reset();
  const at = await tool(mina.tools, "team_suggest", { ...direct, title: "Meeting rooms", text: "Booked through the calendar, never by a note on the door." });
  assert.equal(at.data.status, "shared", at.text);
  assert.equal(at.data.review_at, `${s.url}/team#/brain/${brainId}`);
  assert.match((await tool(leo.tools, "team_recall", { query: "meeting rooms" })).text, /Mina's AI tool, not reviewed by a person/);
  const clash = await tool(mina.tools, "team_suggest", { ...direct, title: "Meeting rooms", text: "Booked by a note on the door, never through the calendar." });
  assert.match(clash.text, /resembles an entry/);
  assert.deepEqual(fine(await mina.page.json("POST", `/api/team/brains/${brainId}/auto-shared/erase`, { since: "2020-01-01T00:00:00Z" })), { erased: 1 });
  assert.ok(!(await tool(leo.tools, "team_recall", { query: "meeting rooms" })).text.includes("calendar"));
  ok("⑦ without review: shared at once and marked, a contradiction still waits, and erasing reaches a teammate's tools");

  // ⑧ advice for the person, and a source the owner added on the page
  const advised = await tool(mina.tools, "team_suggest", { title: "Lamp", text: "The lamp in the hall is broken.", needs_review: false, recommend: "dont_share", why: "Nobody has to know." });
  assert.match(advised.text, /you did not advise sharing it/);
  const waiting = fine(await mina.page.json("GET", "/api/team/inbox")).suggestions.find((x: any) => x.title === "Lamp");
  assert.deepEqual([waiting.advice, waiting.advice_reason], ["dont_share", "Nobody has to know."]);
  assert.equal((await mina.agent.json("POST", `/api/team/brains/${brainId}/sources`, { name: "Status page" })).data.code, "person_only");
  const { key } = fine(await mina.page.json("POST", `/api/team/brains/${brainId}/sources`, { name: "Status page" }));
  const status2 = storeClient(s.url, key);
  fine(await status2.json("POST", "/api/team/source/entries", { ref: "acme", title: "Acme", text: "Waiting for a signature." }));
  fine(await status2.json("POST", "/api/team/source/entries", { ref: "acme", title: "Acme", text: "Signed on Monday." }));
  const acme = (await tool(leo.tools, "team_recall", { query: "Acme" })).text;
  assert.match(acme, /from Status page, an automatic source, not reviewed by a person/);
  assert.ok(acme.includes("> Signed on Monday.") && !acme.includes("Waiting for"), acme);
  fine(await status2.json("POST", "/api/team/source/entries/remove", { ref: "acme" }));
  assert.ok(!(await tool(leo.tools, "team_recall", { query: "Acme" })).text.includes("Signed"));
  assert.ok((await raw(connection("source", key), "tools/list", {})).result.tools.every((t: any) => !t.name.startsWith("team_")), "a source's key opens no team tool");
  ok("⑧ advice reaches the inbox; a source's latest text reaches a teammate's tools, marked, until it is removed");

  // ⑥ membership ends → nothing more, not even from the copy the connector held
  const leoId = fine(await mina.page.json("GET", `/api/team/brains/${brainId}`)).people.find((p: any) => p.name === "Leo").user_id;
  fine(await mina.page.json("DELETE", `/api/team/brains/${brainId}/members/${leoId}`));
  const gone = await tool(leo.tools, "team_recall", { query: "release notes" });
  assert.ok(!gone.text.includes(text), gone.text);
  ok("⑥ a removed member's tools get nothing more");

  console.log("\n✅ team tools against a self-hosted store");
} finally {
  srv.close();
  srv.closeAllConnections?.();
  await s.close();
}
process.exit(0);
