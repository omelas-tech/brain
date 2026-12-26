// The outcome line for each tool call (src/activity.ts). Proves:
//   • a call that works, one the tool refuses, one that throws and one that never
//     reaches its tool each log exactly one line saying so, with the calling app;
//   • a refused request logs why (no key, expired, revoked, unknown), never the key;
//   • the caller gets the same result as before;
//   • nothing from the query, the arguments, the error or the User-Agent is logged.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { clientApp, clientLabel, failureKind, observed, refusedBecause, saveRefused } from "../src/activity.js";
import { EngineBusyError } from "../src/limits.js";
import { createApp } from "../src/server.js";
import { issueToken, sweepExpiredTokens, TOKEN_TTL_MS } from "../src/auth.js";
import { createRefreshGrant, lookupGrant, revokeFamily, revokeSession, rotateGrant, sweepGrants } from "../src/persist.js";
import { resolveBrainDir } from "../src/oauth.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-activity-"));
process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url);
  if (!u.startsWith("http://cloud.test")) return realFetch(url, init);
  if (u.endsWith("/api/brains")) {
    return { ok: true, status: 200, json: async () => [{ id: "b1", created_at: "2026-01-01T00:00:00.000Z", checksum: null }] } as any;
  }
  return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) } as any;
}) as typeof fetch;

const logged: string[] = [];
const realLog = console.log;
console.log = (...a: unknown[]) => {
  const line = a.join(" ");
  if (line.startsWith("[connector]")) logged.push(line); else realLog(...a);
};

const results = () => logged.filter((l) => l.startsWith("[connector] result "));

async function main() {
  assert.equal(clientApp("openai-mcp/1.0.0"), "chatgpt");
  assert.equal(clientApp("openai-mcp/1.0.0 (Codex)"), "codex");
  assert.equal(clientApp("codex-mcp-client/0.160.0"), "codex");
  assert.equal(clientApp("Claude-User"), "claude");
  assert.equal(clientApp("claude-code/3.0.0 (cli)"), "claude-code");
  assert.equal(clientApp("anything", "gemini"), "gemini");
  assert.equal(clientApp("Cursor/1.0.0"), "cursor");
  assert.equal(clientApp("antigravity-client/2.42.0"), "antigravity");
  assert.equal(clientApp("antigravity-client/1.6.0"), "antigravity");
  assert.equal(clientApp("evil\noutcome=ok"), "other");
  assert.equal(clientApp(undefined), "other");
  // Pi sends Node's own User-Agent; the client it signs in as tells it apart.
  assert.equal(clientApp("undici", undefined, "https://pi.dev/oauth/client.json"), "pi");
  assert.equal(clientApp("undici", undefined, "https://pi.dev.evil.example/oauth/client.json"), "other");
  assert.equal(clientApp("undici"), "other");
  // The registered name, as a label that cannot break the line.
  assert.equal(clientLabel("My Agent  v2!"), "my-agent-v2");
  assert.equal(clientLabel("x\noutcome=ok app=cursor"), "x-outcome-ok-app-cursor");
  assert.equal(clientLabel(undefined, "https://tools.example/oauth/client.json"), "tools.example");
  assert.equal(clientLabel(undefined, "mcp_abc123"), "unnamed");
  assert.equal(clientLabel(""), "unnamed");
  console.log("  ① the app comes from a fixed list, never from the header text");

  assert.equal(failureKind(new EngineBusyError()), "busy");
  assert.equal(failureKind(new Error("recall.js timed out after 30000 ms")), "timeout");
  assert.equal(failureKind(new Error("sync download 503")), "store");
  assert.equal(failureKind(new Error("recall.js exited 1: secret query")), "engine");
  const seen: string[] = [];
  const boom = new Error("secret query");
  const failing = observed("t", async () => { throw boom; }, (tool, outcome) => { seen.push(`${tool} ${outcome}`); });
  await assert.rejects(failing(), (e) => e === boom, "the original error passes through");
  assert.deepEqual(seen, ["t error:engine"]);
  // The engine turning a call down for a date it cannot read is the caller's
  // input, not an engine fault. The value it quotes never decides the word.
  const badDate = (flag: string, value: string) => Object.assign(new Error(`Command failed: recall.js\n{"error":"Invalid ${flag} value: ${JSON.stringify(value)}"}`), {
    stderr: `{"error":"Invalid ${flag} value: ${JSON.stringify(value)} — expected an ISO date (e.g. 2026-03-01)"}\n`,
  });
  assert.equal(failureKind(badDate("--as-of", "next march")), "input.as_of");
  assert.equal(failureKind(badDate("--as-known-of", "timed out")), "input.as_known_of", "not read as a timeout");
  assert.equal(failureKind(Object.assign(new Error("Command failed: recall.js"), { stderr: "TypeError: Invalid --as-of value" })), "engine", "only the engine's own refusal counts");
  // The engine refusing a memory id says which refusal; the id never decides the word.
  // (The tools that take an id answer these themselves: test/id-refusal.test.ts.)
  assert.equal(failureKind(new Error("Memory not found: mem_timed out")), "not-found");
  assert.equal(failureKind(new Error("Memory is pending verification — approve it first: brain verify approve mem_1")), "pending-verification");
  assert.equal(failureKind(new Error("Memory grants the agent a permission and is not backed by the user — only ...: mem_1")), "unbacked-permission");
  assert.equal(failureKind(new Error("pin.js exited 1: Memory not found: x")), "engine", "only at the start of the engine's own message");
  // A save turned down on purpose, told from a fault by how the engine's message starts.
  assert.ok(saveRefused(new Error('Refused: content classified "blocked" (declared by caller) — ... — memory: "x"')));
  assert.ok(saveRefused(new Error('Invalid valid_until: "soon" — expected an ISO date or timestamp — memory: "x"')));
  assert.ok(!saveRefused(new Error('memorize.js exited 1: Invalid valid_until: "soon"')), "only at the start of the engine's own message");
  assert.ok(!saveRefused(new Error("Corrupt index.json in ~/.brain/ — Unexpected token")), "a brain that cannot be read is a fault");
  assert.ok(!saveRefused(undefined));
  // A tool can say why it refuses, in fixed words; without that, plain "refused".
  const marked = observed("t", async () => refusedBecause({ isError: true }, "zebra-reason"), (tool, outcome) => { seen.push(`${tool} ${outcome}`); });
  const plain = observed("t", async () => ({ isError: true }), (tool, outcome) => { seen.push(`${tool} ${outcome}`); });
  assert.deepEqual(await marked(), { isError: true }, "the caller's result carries nothing extra");
  await plain();
  assert.deepEqual(seen.slice(1), ["t refused:zebra-reason", "t refused"]);
  console.log("  ② a thrown error is logged as one fixed word and still reaches the caller; a bad date is input, a refusal can say why");

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const connect = async (scope: string) => {
    const token = issueToken("brain_act", resolveBrainDir("brain_act"), { aud: `http://localhost:${port}/mcp`, scope, idToken: "tok" });
    const client = new Client({ name: "activity-test", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}`, "User-Agent": "openai-mcp/1.0.0" } },
    }));
    return client;
  };
  const settle = async () => { for (let i = 0; i < 100 && !results().length; i++) await new Promise((r) => setTimeout(r, 20)); };

  try {
    const client = await connect("brain.read");

    logged.length = 0;
    const ok: any = await client.callTool({ name: "brain_recall", arguments: { query: "zebra-question" } });
    assert.ok(!ok.isError);
    await settle();
    assert.equal(results().length, 1);
    assert.match(results()[0], /^\[connector\] result brain_recall brain_act app=chatgpt outcome=ok ms=\d+ wait=\d+ engine=\d+ rest=\d+$/);
    const part = (name: string) => Number(new RegExp(` ${name}=(\\d+)`).exec(results()[0])![1]);
    assert.ok(part("engine") > 0, "the engine's own time is in the line");
    assert.ok(Math.abs(part("wait") + part("engine") + part("rest") - part("ms")) <= 2, `the parts add up to ms: ${results()[0]}`);
    assert.equal([...results()[0].matchAll(/ms=(\d+)/g)].length, 1, "a reader looking for ms= finds the total and nothing else");
    console.log("  ③ a working recall: outcome=ok, with app, duration and its parts");

    // A query with no words used to reach the engine, come back as its
    // command-line usage text, and be logged as an engine error; later it was
    // refused. Now it is answered with the memories saved last.
    for (const q of ["", "   \n"]) {
      logged.length = 0;
      const empty: any = await client.callTool({ name: "brain_recall", arguments: { query: q } });
      assert.ok(!empty.isError, "an empty query is answered");
      assert.equal(empty.structuredContent.no_query, true);
      assert.doesNotMatch(empty.content[0].text, /Usage|Command failed/);
      await settle();
      assert.equal(results().length, 1);
      assert.match(results()[0], /brain_recall brain_act app=chatgpt outcome=ok ms=\d+ /);
    }
    // A query that looks like one of the engine's options is searched for, not run.
    for (const q of ["--reindex", "--context", "--zebra-flag", "--all --top"]) {
      logged.length = 0;
      const dashed: any = await client.callTool({ name: "brain_recall", arguments: { query: q } });
      assert.ok(!dashed.isError, `${q} is a query`);
      assert.deepEqual(dashed.structuredContent.results, [], `${q}: searched, nothing stored to match`);
      await settle();
      assert.match(results()[0], /brain_recall brain_act app=chatgpt outcome=ok ms=\d+ wait=\d+ engine=\d+ rest=\d+$/);
    }
    // A date the engine cannot read: still an error for the caller, logged as input.
    logged.length = 0;
    const dated: any = await client.callTool({ name: "brain_recall", arguments: { query: "zebra-question", as_of: "zebra-date" } })
      .catch((e) => ({ isError: true, e }));
    assert.ok(dated.isError);
    await settle();
    assert.match(results()[0], /brain_recall brain_act app=chatgpt outcome=error:input\.as_of ms=\d+ wait=\d+ engine=\d+ rest=\d+$/);
    assert.ok(!logged.some((l) => l.includes("zebra")), "and the value is not logged");
    console.log("  ③a an empty query is refused in plain words; a query starting with -- is searched; a bad date is logged as input");

    logged.length = 0;
    const refused: any = await client.callTool({ name: "brain_memorize", arguments: { title: "zebra-title", content: "zebra-content", type: "learning" } });
    assert.ok(refused.isError, "no write scope");
    await settle();
    assert.equal(results().length, 1);
    assert.match(results()[0], /brain_memorize brain_act app=chatgpt outcome=refused ms=\d+$/);
    console.log("  ④ a call the tool refuses: outcome=refused");

    logged.length = 0;
    const invalid: any = await client.callTool({ name: "brain_memorize", arguments: { title: "zebra-title", content: "zebra-content", type: "learning", authorized_by: { quote: "zebra-quote ".repeat(50) } } })
      .catch((e) => ({ isError: true, e }));
    assert.ok(invalid.isError, "the quote is longer than the schema allows, and a tool that writes adjusts nothing");
    await settle();
    assert.equal(results().length, 1);
    assert.match(results()[0], /brain_memorize brain_act app=chatgpt outcome=rejected:authorized_by\.too_big\(600>500\) ms=0$/);
    assert.ok(!logged.some((l) => l.includes(" adjusted ")), "nothing was adjusted");
    console.log("  ⑤ arguments the schema refuses: outcome=rejected, naming the argument, the problem and the sizes");

    // A read-only tool does not refuse a call for going over a limit: it runs it
    // inside the limit and says so, to the model and in the journal (src/lenient.ts).
    logged.length = 0;
    const phrasings = Array.from({ length: 12 }, (_, i) => (i === 2 ? "zebra-long ".repeat(70) : `zebra-phrase-${i}`));
    const over: any = await client.callTool({ name: "brain_recall", arguments: { query: "zebra-question", also: phrasings, limit: 500 } });
    assert.ok(!over.isError, "over the limits, and still answered");
    await settle();
    assert.match(results()[0], /brain_recall brain_act app=chatgpt outcome=ok ms=\d+ wait=\d+ engine=\d+ rest=\d+$/);
    const adjustedLine = logged.find((l) => l.startsWith("[connector] adjusted "));
    assert.match(adjustedLine ?? "", /^\[connector\] adjusted brain_recall brain_act app=chatgpt what=\S+$/);
    assert.deepEqual(new Set(adjustedLine!.split("what=")[1].split(",")), new Set(["also.items:12>8", "also.length:770>500", "limit.value:500>25"]));
    const note = over.content.at(-1).text as string;
    assert.match(note, /^Note: this call went over a limit/);
    for (const part of ["also: used the first 8 of 12 entries", "also: an entry of 770 characters was cut to 500", "limit: 500 is above the most allowed, used 25"]) {
      assert.ok(note.includes(part), `the model is told: ${part}`);
    }
    assert.ok(!/zebra/.test(note) && !logged.some((l) => /zebra-(long|phrase|question)/.test(l)), "sizes only: no value in the note or the journal");

    logged.length = 0;
    const text: any = await client.callTool({ name: "brain_recall", arguments: { query: "zebra-question", limit: "100" } });
    assert.ok(!text.isError);
    await settle();
    assert.match(logged.find((l) => l.includes(" adjusted ")) ?? "", /what=limit\.text-number,limit\.value:100>25$/, "a number sent as text is read, then brought into range");

    logged.length = 0;
    const inside: any = await client.callTool({ name: "brain_recall", arguments: { query: "zebra-question", also: ["zebra-a", "zebra-b"], limit: 25 } });
    await settle();
    assert.ok(!inside.isError && !logged.some((l) => l.includes(" adjusted ")), "a call inside the limits is not touched");
    assert.ok(!inside.content.some((c: any) => /^Note: this call/.test(c.text)), "and gets no note");

    logged.length = 0;
    const mixed: any = await client.callTool({ name: "brain_recall", arguments: { query: 7, limit: 500 } })
      .catch((e) => ({ isError: true, e }));
    assert.ok(mixed.isError, "one problem that is not a size: the whole call is refused, nothing half-adjusted");
    await settle();
    assert.match(results()[0], /outcome=rejected:query\.invalid_type\(number\),limit\.too_big\(500>25\) ms=0$/);
    assert.ok(!logged.some((l) => l.includes(" adjusted ")));
    console.log("  ⑤a a read-only call over a limit runs inside it; the result and the journal say what changed, in sizes only");

    logged.length = 0;
    const two: any = await client.callTool({ name: "brain_recall", arguments: { query: 7, limit: "zebra-limit", zebra_extra: "zebra-value" } })
      .catch((e) => ({ isError: true, e }));
    assert.ok(two.isError);
    await settle();
    assert.match(results()[0], /outcome=rejected:query\.invalid_type\(number\),limit\.invalid_type\(text\) ms=0$/, "each argument at fault, by our name for it, with the kind of thing that arrived");

    // Only other phrasings: the first of them is the query.
    logged.length = 0;
    const noQuery: any = await client.callTool({ name: "brain_recall", arguments: { also: ["zebra-a"] } });
    assert.ok(!noQuery.isError);
    assert.equal(noQuery.structuredContent.no_query, undefined, "a search, not the latest memories");
    await settle();
    assert.match(results()[0], /outcome=ok ms=\d+ /);
    for (const [args, kind] of [[{ query: null }, "null"], [{ query: ["zebra-a"] }, "list"], [{ query: { zebra: "zebra-value" } }, "object"]] as const) {
      logged.length = 0;
      const wrong: any = await client.callTool({ name: "brain_recall", arguments: args as any }).catch((e) => ({ isError: true, e }));
      assert.ok(wrong.isError);
      await settle();
      assert.ok(results()[0].endsWith(`outcome=rejected:query.invalid_type(${kind}) ms=0`), `a ${kind} query is named as one: ${results()[0]}`);
      assert.ok(!logged.some((l) => l.includes("zebra")), "and nothing of what was sent is logged");
    }

    logged.length = 0;
    const missing: any = await client.callTool({ name: "brain_zebra_tool", arguments: { query: "zebra-question" } })
      .catch((e) => ({ isError: true, e }));
    assert.ok(missing.isError);
    await settle();
    assert.match(results()[0], /result brain_zebra_tool brain_act app=chatgpt outcome=rejected:unknown-tool ms=0$/);
    assert.ok(!logged.some((l) => /zebra-(question|limit|value)|zebra_extra/.test(l)), "no argument value and no name the caller made up");
    console.log("  ⑤b two bad arguments are both named; an unknown tool says so; no value is logged");

    assert.ok(!logged.some((l) => /zebra-(question|title|content|limit|value)|zebra_extra/.test(l)), "no query or content in the log");
    await client.close();

    const knock = async (authorization?: string) => {
      logged.length = 0;
      const res = await fetch(`http://localhost:${port}/mcp`, {
        method: "POST", body: "{}",
        headers: { "Content-Type": "application/json", "User-Agent": "Cursor/1.0.0", ...(authorization ? { Authorization: authorization } : {}) },
      });
      assert.equal(res.status, 401);
      const challenge = res.headers.get("www-authenticate") ?? "";
      assert.ok(challenge.startsWith(`Bearer resource_metadata="http://localhost:${port}/.well-known/oauth-protected-resource"`));
      if (authorization?.startsWith("Bearer ")) {
        assert.match(challenge, /error="invalid_token"/);
        assert.deepEqual(await res.json(), { error: "invalid_token" });
      } else {
        // RFC 6750 §3.1: discovery is a challenge, not a rejected access token.
        assert.doesNotMatch(challenge, /error(?:_description)?=/);
        assert.equal(await res.text(), "");
      }
      const lines = logged.filter((l) => l.startsWith("[connector] refused "));
      assert.equal(lines.length, 1);
      return lines[0].replace("[connector] refused ", "");
    };
    const mint = () => issueToken("brain_act", resolveBrainDir("brain_act"), { aud: `http://localhost:${port}/mcp` });
    assert.equal(await knock(), "no-key app=cursor");
    assert.equal(await knock("Basic zebra"), "not-a-bearer-key app=cursor");
    assert.equal(await knock("Bearer at_zebra"), "unknown-key app=cursor");
    const revoked = mint();
    revokeSession(revoked);
    assert.equal(await knock(`Bearer ${revoked}`), "revoked brain_act app=cursor");
    const old = mint();
    sweepExpiredTokens(Date.now() + TOKEN_TTL_MS + 1000);
    assert.equal(await knock(`Bearer ${old}`), "expired brain_act app=cursor", "still explained after the sweep removed it");
    assert.equal(await knock(`Bearer ${revoked}`), "revoked brain_act app=cursor");
    console.log("  ⑥ a refused request logs why, and never the key");

    // ⑦ An access token runs out every hour while its login lives on: only a login that is over may say so.
    const safe = "Your sign-in ended. Reconnect Brain Memory. Your memories are safe.";
    const short = "Your sign-in ended. Reconnect Brain Memory.";
    const aud = `http://localhost:${port}/mcp`;
    const login = (familyId: string, exp = Date.now() + 86_400_000) => {
      const rt = createRefreshGrant({ familyId, clientId: "c", userId: "brain_act", scope: "brain.read", aud, exp, createdAt: Date.now(), lastUsedAt: Date.now() });
      return { rt, at: issueToken("brain_act", resolveBrainDir("brain_act"), { aud, familyId }) };
    };
    const told = async (token: string) => {
      const res = await fetch(aud, { method: "POST", body: "{}", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
      assert.equal(res.status, 401);
      const header = /error="invalid_token", error_description="([^"]*)"$/.exec(res.headers.get("www-authenticate") ?? "")?.[1];
      const body: any = await res.json();
      assert.equal(body.error, "invalid_token");
      assert.equal(body.error_description, header === "invalid token" ? undefined : header, "header and body agree");
      return header;
    };
    const live = login("fam-live"), closed = login("fam-over"), gone = login("fam-gone"), rotated = login("fam-rotated");
    const ranOut = login("fam-ran-out", Date.now() + 1500);
    rotateGrant(lookupGrant(rotated.rt)!.hash, { ...lookupGrant(rotated.rt)!.grant });
    revokeFamily("fam-over");
    revokeFamily("fam-gone", { accountGone: true });
    const noLogin = mint();
    sweepExpiredTokens(Date.now() + TOKEN_TTL_MS + 1000);
    assert.equal(await told(live.at), "invalid token", "the hourly renewal is not an ended sign-in");
    assert.equal(await told(rotated.at), "invalid token", "nor is one whose renewal key was exchanged");
    assert.equal(await told(closed.at), safe);
    assert.equal(await told(gone.at), short, "no promise about memories when the account is gone");
    assert.equal(await told(noLogin), "invalid token", "a token without a login says nothing about one");
    assert.equal(await told("at_zebra"), "invalid token", "nor does one we do not know");
    await new Promise((r) => setTimeout(r, 1600));
    assert.equal(await told(ranOut.at), safe, "a login that ran out unused");
    sweepGrants();
    assert.equal(await told(ranOut.at), short, "once the login is forgotten we no longer know about the account");
    for (const text of [safe, short]) assert.match(text, /^[\x20\x21\x23-\x5B\x5D-\x7E]+$/, "RFC 6750/6749: plain ASCII, no quotes");
    console.log("  ⑦ only an ended sign-in says so; the hourly renewal does not");
    console.log("\n✅ ACTIVITY: every tool call logs its app, outcome and duration, and no content.");
  } finally {
    srv.close();
    globalThis.fetch = realFetch;
    console.log = realLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
