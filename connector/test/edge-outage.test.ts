// The Worker in front of the connector (deploy/edge) answers for the server while
// the server gives no answer. Pinned:
//   ① what it says for the connector (deploy/edge/surface.json) is what the connector
//     says: handshake, instructions, tools, in both protocol eras;
//   ② while the server answers, request and response pass through untouched, errors
//     of the server's own (401, 429, 500, 503) included;
//   ③ while it does not, the official client still connects and lists the tools, and
//     a call comes back as a tool error that says why, in both eras;
//   ④ a change is only called "not carried out" when it never reached the server;
//   ⑤ the outside check still sees the outage, sign-in and token requests get an
//     answer an app can wait on, and a request without a token gets no tool list;
//   ⑥ when the Worker cannot make an answer, the caller gets what it got before;
//   ⑦ once Cloudflare could not reach the server, the next requests are told within
//     seconds; a slow answer is always waited for when that did not happen, and again
//     as soon as the server has answered once.
//
// After a change to the tools or the instructions: UPDATE_SNAPSHOT=1, then deploy the
// Worker as well (deploy/README.md).
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const EDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy", "edge");
const SURFACE = path.join(EDGE, "surface.json");
const MODERN = "2026-07-28";

// Production flags (deploy/brain-connector.service), and a brain that is not empty:
// an empty one adds a sentence to the instructions that is not true for everyone.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-edge-"));
const brain = path.join(tmp, "brain");
fs.mkdirSync(path.join(brain, "captured"), { recursive: true });
fs.writeFileSync(path.join(brain, "index.json"), JSON.stringify({
  version: 2, created: "2026-01-01T00:00:00.000Z", last_updated: "2026-01-01T00:00:00.000Z", memory_count: 1,
  memories: { mem_20260101_aaaaaa: { title: "Deploys go out on Tuesdays", path: "captured/a.md", type: "decision", created: "2026-01-01T00:00:00.000Z", strength: 0.8, tags: [] } }, config: {},
}));
fs.writeFileSync(path.join(brain, "captured", "a.md"), "---\nid: mem_20260101_aaaaaa\ntype: decision\n---\n\nDeploys go out on Tuesdays.\n");
fs.writeFileSync(path.join(brain, "associations.json"), '{"version":1,"edges":{}}');
Object.assign(process.env, { CONNECTOR_ENABLE_UI: "1", CONNECTOR_STORE: "local", CONNECTOR_BRAIN_BASE: path.join(tmp, "users"), DEV_LOCAL_BRAIN: brain });
delete process.env.CONNECTOR_ENABLE_SKILLS;

const { createApp, PROTOCOL_VERSIONS } = await import("../src/server.js");
const { issueToken } = await import("../src/auth.js");
const { resolveBrainDir } = await import("../src/oauth.js");

const srv = createApp().listen(0);
await new Promise((r) => srv.once("listening", r));
const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
const token = issueToken("edge_user", resolveBrainDir("edge_user"), { aud: `${base}/mcp`, scope: "brain.read brain.write" });

const envelope = {
  "io.modelcontextprotocol/protocolVersion": MODERN,
  "io.modelcontextprotocol/clientInfo": { name: "edge-test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};
const parse = (text: string) => JSON.parse(text.startsWith("{") || text.startsWith("[") ? text
  : text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join(""));

/** What the connector itself answers. */
async function connector(method: string, params: any, modern: boolean) {
  const res = await realFetch(`${base}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
      "mcp-protocol-version": modern ? MODERN : "2025-06-18", ...(modern ? { "mcp-method": method } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: modern ? { ...params, _meta: envelope } : params }),
  });
  const said = parse(await res.text());
  assert.ok(said.result, `${method}: ${JSON.stringify(said.error)}`);
  return said.result;
}

const realFetch = globalThis.fetch;
const hello = (protocolVersion: string) => ({ protocolVersion, capabilities: {}, clientInfo: { name: "edge-test", version: "1" } });

try {
  // ① The saved copy.
  const versions = PROTOCOL_VERSIONS.filter((v: string) => v !== MODERN);
  const { protocolVersion: _v, ...init } = await connector("initialize", hello("2025-06-18"), false);
  const { ttlMs: _t, cacheScope: _c, resultType: _r, _meta: _m, ...discover } = await connector("server/discover", {}, true);
  const now = {
    legacy: { initialize: { versions, ...init }, tools: (await connector("tools/list", {}, false)).tools },
    modern: { discover, tools: (await connector("tools/list", {}, true)).tools },
  };
  assert.ok(!/brain is empty: they have just connected/.test(init.instructions), "the instructions are the ones for everyone");
  if (process.env.UPDATE_SNAPSHOT === "1") fs.writeFileSync(SURFACE, JSON.stringify(now, null, 1) + "\n");
  assert.deepEqual(JSON.parse(fs.readFileSync(SURFACE, "utf8")), now,
    "The Worker's copy of the tools or instructions is not what the connector says. If the change is intended: UPDATE_SNAPSHOT=1, and deploy the Worker too.");
  console.log(`  ① the saved copy is what the connector says (${now.legacy.tools.length} tools, both eras)`);

  // The Worker, with the server behind it replaced by `server`.
  const { default: worker } = await import(path.join(EDGE, "worker.js"));
  const { noAnswer } = await import(path.join(EDGE, "outage.js"));
  let server: (r: Request) => Promise<Response> | Response;
  let arrived: Request[] = [];
  const through = async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    // A request from the network mostly carries its length; one built here does not.
    if (typeof init.body === "string" && !headers.has("x-no-length")) headers.set("content-length", String(Buffer.byteLength(init.body)));
    globalThis.fetch = (async (r: Request) => { arrived.push(r); return server(r); }) as typeof fetch;
    try { return await worker.fetch(new Request(url, { ...init, headers }), {}, { waitUntil() {} }) as Response; }
    finally { globalThis.fetch = realFetch; }
  };
  const PUBLIC = "https://mcp.brainmemory.ai";
  const post = (body: unknown, headers: Record<string, string> = {}) => through(`${PUBLIC}/mcp`, {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { authorization: "Bearer some-token", "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
  });
  const call = (name: string, id: number | string = 7) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { query: "x" } } });

  // ② The server answers.
  for (const status of [200, 202, 302, 400, 401, 403, 404, 405, 429, 500, 501, 503]) {
    const theirs = new Response(status === 202 ? null : `body ${status}`, { status, headers: { "x-from": "server", "www-authenticate": "Bearer x" } });
    server = () => theirs;
    arrived = [];
    const body = JSON.stringify(call("brain_memorize"));
    const got = await post(body, { "x-any": "1" });
    assert.equal(got, theirs, `${status}: the server's own response object, untouched`);
    if (status !== 202) assert.equal(await got.text(), `body ${status}`);
    assert.equal(arrived.length, 1, "sent once");
    assert.equal(new URL(arrived[0].url).hostname, "mcp-origin.brainmemory.ai");
    assert.equal(new URL(arrived[0].url).pathname, "/mcp");
    assert.equal(arrived[0].method, "POST");
    assert.equal(arrived[0].headers.get("authorization"), "Bearer some-token");
    assert.equal(arrived[0].headers.get("x-any"), "1");
    assert.equal(await arrived[0].text(), body, "the body arrives whole");
  }
  console.log("  ② while the server answers, nothing changes in either direction");

  // ③ The server does not answer: the official client, both eras, every way of being down.
  const ways: [string, () => Response][] = [
    ...[502, 504, 520, 521, 522, 523, 524, 525, 526, 530].map((s): [string, () => Response] => [String(s), () => new Response("<html>error</html>", { status: s })]),
    ["broken connection", () => { throw new Error("Network connection lost."); }],
  ];
  for (const [way, down] of ways) for (const modern of [false, true]) {
    server = down;
    const errors: Error[] = [];
    const client = new Client({ name: "edge-test", version: "1" }, modern ? { versionNegotiation: { mode: "auto" } } : {});
    client.onerror = (e) => { errors.push(e); };
    await client.connect(new StreamableHTTPClientTransport(new URL(`${PUBLIC}/mcp`), {
      requestInit: { headers: { Authorization: "Bearer some-token" } },
      fetch: (url, init) => through(String(url), init),
    }));
    try {
      assert.equal(client.getNegotiatedProtocolVersion(), modern ? MODERN : versions[0], way);
      assert.deepEqual((await client.listTools()).tools.map((t) => t.name), now.legacy.tools.map((t: any) => t.name), way);
      const read: any = await client.callTool({ name: "brain_recall", arguments: { query: "deploys" } });
      assert.equal(read.isError, true);
      assert.match(read.content[0].text, /cannot be reached right now.*restarting.*Nothing was read/s);
      assert.match(read.content[0].text, /do not suggest reconnecting/);
      assert.deepEqual(errors, [], `${way}: the client complains of nothing`);
    } finally { await client.close(); }
  }
  for (const v of versions) {
    server = ways[0][1];
    const said = parse(await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: hello(v) })).text());
    assert.deepEqual(said.result, await connector("initialize", hello(v), false), `initialize ${v}: the connector's own answer`);
  }
  console.log(`  ③ while it does not (${ways.length} ways), the client connects, lists the tools and is told why a call fails`);

  // ④ Changes.
  const writes = now.legacy.tools.filter((t: any) => t.annotations.readOnlyHint !== true).map((t: any) => t.name);
  assert.ok(writes.includes("brain_memorize") && writes.includes("brain_forget"));
  for (const name of [...writes, "a_tool_added_later"]) for (const [way, down] of ways) {
    server = down;
    const text = parse(await (await post(call(name))).text()).result.content[0].text;
    const never = ["521", "523", "525", "526", "530"].includes(way);
    assert.equal(/was not carried out/.test(text), never, `${name} ${way}`);
    assert.equal(/not known whether.*before repeating/s.test(text), !never, `${name} ${way}`);
  }
  console.log("  ④ a change that may have reached the server is reported as unknown, not as failed");

  // ⑤ The rest.
  server = () => new Response("cloudflare", { status: 521 });
  for (const p of ["/health", "/health/full"]) assert.equal((await through(PUBLIC + p)).status, 521, `${p} still fails for the check from outside`);
  let r = await through(`${PUBLIC}/token`, { method: "POST", body: "grant_type=refresh_token", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" } });
  assert.equal(r.status, 503);
  assert.equal(((await r.json()) as any).error, "temporarily_unavailable", "not invalid_grant: the app keeps its sign-in");
  assert.ok(r.headers.get("retry-after"));
  r = await through(`${PUBLIC}/authorize?client_id=x`, { headers: { accept: "text/html,*/*" } });
  assert.equal(r.status, 503);
  assert.match(r.headers.get("content-type")!, /text\/html/);
  assert.match(await r.text(), /can't be reached right now/);
  assert.equal((await through(`${PUBLIC}/.well-known/oauth-protected-resource`)).status, 503);
  for (const headers of [{ authorization: "" }, { authorization: "Bearer " }, { authorization: "Basic abc" }]) {
    r = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
    assert.equal(r.status, 503, "no token, no answer in the connector's name");
    assert.ok(!(await r.text()).includes("brain_recall"));
  }
  assert.equal((await through(`${PUBLIC}/mcp`, { headers: { authorization: "Bearer t" } })).status, 405, "GET: as the connector says it");
  r = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(r.status, 202);
  assert.equal(await r.text(), "");
  r = await post({ jsonrpc: "2.0", id: "abc", method: "resources/list" });
  assert.equal(r.status, 503);
  const refused: any = await r.json();
  assert.equal(refused.id, "abc");
  assert.match(refused.error.message, /restarting/);
  const batch = parse(await (await post([call("brain_status", 1), { jsonrpc: "2.0", method: "notifications/cancelled" }, call("brain_pin", "two")])).text());
  assert.deepEqual(batch.map((m: any) => [m.id, m.result.isError]), [[1, true], ["two", true]]);
  assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { "x-brain-tools": "Team" })).status, 503, "a team-only connection is not given the personal tools");
  assert.equal((await post(call("brain_recall"), { "x-brain-tools": "team" })).status, 200);
  for (const body of ["not json", "null", "[]", "[1]", '{"id":1}', JSON.stringify(Array(9).fill(call("brain_recall")))]) assert.equal((await post(body)).status, 503, body.slice(0, 20));
  const big = await post({ ...call("brain_memorize"), pad: "x".repeat(200_000) });
  assert.equal(big.status, 503, "larger than the connector takes: not copied");
  // An app may leave the length out: same answers, same limit.
  assert.equal(parse(await (await post(call("brain_recall"), { "x-no-length": "1" })).text()).result.isError, true, "no length given");
  assert.equal((await post({ ...call("brain_memorize"), pad: "x".repeat(200_000) }, { "x-no-length": "1" })).status, 503, "no length given, too large");
  assert.ok(noAnswer(521) && !noAnswer(503) && !noAnswer(500) && !noAnswer(429) && !noAnswer(200));
  console.log("  ⑤ the outside check still fails; sign-in, tokens and requests without a token get an answer to wait on");

  // ⑥ No answer can be made.
  const theirs = new Response("cloudflare", { status: 522 });
  server = () => theirs;
  const real = globalThis.Response;
  const breaking = async (run: () => Promise<Response>) => {
    globalThis.Response = class { constructor() { throw new Error("broken"); } } as any;
    try { return await run(); } finally { globalThis.Response = real; }
  };
  assert.equal(await breaking(() => post(call("brain_recall"))), theirs, "the caller gets what Cloudflare got");
  server = () => { throw new Error("Network connection lost."); };
  await assert.rejects(breaking(() => post(call("brain_recall"))), /Network connection lost/);
  console.log("  ⑥ when no answer can be made, everything is as it was");

  // ⑦ Real times: Cloudflare's 20 seconds are 3.5 here, longer than the short wait of 3.
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const timed = async (run: Promise<Response>): Promise<[Response, number]> => { const t = Date.now(); const v = await run; return [v, Date.now() - t]; };
  const slow = new Response("slow");
  const slowly = async () => { await wait(3_500); return slow; };
  const off = async () => { await wait(3_500); return new Response("cloudflare", { status: 522 }); };
  server = () => new Response("quick");
  await post(call("brain_recall"));
  server = slowly;
  assert.equal(await post(call("brain_recall")), slow, "nothing wrong before: a slow answer is waited for");
  for (const one of [() => new Response("", { status: 502 }), () => new Response("", { status: 524 }), () => { throw new Error("Network connection lost."); }]) {
    server = one;
    await post(call("brain_recall"));
  }
  server = slowly;
  assert.equal(await post(call("brain_recall")), slow, "one call that broke off is not an unreachable server");
  server = off;
  let [res, ms] = await timed(post(call("brain_recall")));
  assert.equal(parse(await res.text()).result.isError, true);
  assert.ok(ms >= 3_400, `the first one waits for Cloudflare (${ms} ms)`);
  [res, ms] = await timed(post(call("brain_memorize")));
  assert.match(parse(await res.text()).result.content[0].text, /not known whether/);
  assert.ok(ms > 2_800 && ms < 3_400, `the next one is told after 3 s (${ms} ms)`);
  assert.equal((await through(`${PUBLIC}/health/full`)).status, 522, "the outside check gets Cloudflare's own answer, however long it takes");
  server = () => new Response("quick");
  assert.equal(await (await post(call("brain_recall"))).text(), "quick", "back: the first answer counts at once");
  server = slowly;
  assert.equal(await post(call("brain_recall")), slow, "and slow answers are waited for again");
  console.log("  ⑦ after a request that could not reach the server the next ones are told in 3 seconds; otherwise every answer is waited for");
} finally {
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("edge-outage: ok");
process.exit(0);
