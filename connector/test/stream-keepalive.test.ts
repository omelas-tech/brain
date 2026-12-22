// A held subscription stream stays alive through a proxy that ends quiet responses.
//
// A client's subscriptions/listen request is answered with an event stream that
// stays open and, most of the time, carries nothing. A proxy in front of the
// connector ends a response that sends no bytes for a while (Cloudflare: about two
// minutes). Pinned:
//   ① an open listen stream gets a comment line at the set interval, and every
//      event on it still parses;
//   ② a request that is not a subscription gets no such line;
//   ③ nothing is written before the headers, to a response that is not an event
//      stream, or after the response closed;
//   ④ an interval of 0 turns it off.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import { resolveBrainDir } from "../src/oauth.js";
import { keepStreamAlive } from "../src/lifecycle.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ENVELOPE = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };

function seedBrain(dir: string) {
  for (const c of ["captured", "_archived"]) fs.mkdirSync(path.join(dir, c), { recursive: true });
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({
    version: 2, created: "2026-01-01T00:00:00.000Z", last_updated: "2026-01-01T00:00:00.000Z", memory_count: 0, memories: {},
    config: { max_depth: 6, consolidation_threshold: 0.3, association_config: { spreading_activation_depth: 2, spreading_activation_decay: 0.5 } },
  }));
  fs.writeFileSync(path.join(dir, "associations.json"), '{"version":1,"edges":{}}');
  fs.writeFileSync(path.join(dir, "_archived", "index.json"), '{"version":1,"archived_count":0,"memories":{}}');
}

/** POST one 2026-07-28 request and collect what arrives in `forMs`, then leave. */
function post(port: number, token: string, method: string, params: object, forMs: number): Promise<{ type: string; body: string; ended: boolean }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "localhost", port, path: "/mcp", method: "POST", agent: false,
      headers: {
        authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28", "mcp-method": method,
      },
    }, (res) => {
      let body = ""; let ended = false;
      res.on("data", (c) => { body += c; });
      res.on("end", () => { ended = true; });
      setTimeout(() => { resolve({ type: String(res.headers["content-type"]), body, ended }); req.destroy(); }, forMs);
    });
    req.on("error", reject);
    req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { _meta: ENVELOPE, ...params } }));
  });
}

/** A stand-in response: records writes, and can be closed. */
function fakeResponse(type: string | undefined, headersSent = true) {
  const res = new EventEmitter() as EventEmitter & { writes: string[]; headersSent: boolean; writableEnded: boolean; destroyed: boolean; getHeader(n: string): unknown; write(s: string): boolean };
  res.writes = []; res.headersSent = headersSent; res.writableEnded = false; res.destroyed = false;
  res.getHeader = () => type;
  res.write = (s) => { res.writes.push(s); return true; };
  return res;
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-keepalive-"));
  const source = path.join(tmp, "source-brain");
  seedBrain(source);
  process.env.CONNECTOR_BRAIN_BASE = path.join(tmp, "users");
  process.env.CONNECTOR_STORE = "local";
  process.env.DEV_LOCAL_BRAIN = source;
  process.env.CONNECTOR_STREAM_KEEPALIVE_MS = "100";

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const token = issueToken("u_keepalive", resolveBrainDir("u_keepalive"), { aud: `http://localhost:${port}/mcp`, scope: "brain.read" });

  try {
    // ① The held stream gets comment lines, and its events still parse.
    const held = await post(port, token, "subscriptions/listen", { notifications: { toolsListChanged: true } }, 650);
    assert.match(held.type, /text\/event-stream/, "a subscription is answered with an event stream");
    assert.equal(held.ended, false, "the stream stays open");
    const blocks = held.body.split("\n\n").filter((b) => b !== "");
    const comments = blocks.filter((b) => b.startsWith(":"));
    const events = blocks.filter((b) => !b.startsWith(":"));
    assert.ok(comments.length >= 3, `a comment line arrives every 100ms (got ${comments.length} in 650ms)`);
    assert.ok(events.length >= 1, "the acknowledgement is still there");
    for (const e of events) {
      const data = e.split("\n").find((l) => l.startsWith("data: "));
      assert.ok(data, `an event keeps its data line: ${JSON.stringify(e)}`);
      assert.equal(JSON.parse(data.slice(6)).jsonrpc, "2.0", "and its data still parses");
    }
    console.log(`  ① an open subscription got ${comments.length} comment lines in 650ms; its ${events.length} event(s) still parse`);

    // ② A request that is not a subscription gets none.
    const listed = await post(port, token, "tools/list", {}, 450);
    assert.ok(!listed.body.includes(": keepalive"), "no comment line on an ordinary request");
    assert.ok(listed.body.includes("brain_recall"), "and it was answered");
    console.log("  ② an ordinary request got no comment line");
  } finally {
    srv.close();
  }

  // ③ Never before the headers, never on another kind of response, never after close.
  const early = fakeResponse("text/event-stream", false);
  keepStreamAlive(early as any, 20);
  const json = fakeResponse("application/json");
  keepStreamAlive(json as any, 20);
  const open = fakeResponse("text/event-stream; charset=utf-8");
  keepStreamAlive(open as any, 20);
  await sleep(110);
  assert.equal(early.writes.length, 0, "nothing before the headers are sent");
  assert.equal(json.writes.length, 0, "nothing on a response that is not an event stream");
  assert.ok(open.writes.length >= 3 && open.writes.every((w) => w === ": keepalive\n\n"), "a comment line and nothing else");
  open.emit("close");
  const atClose = open.writes.length;
  await sleep(90);
  assert.equal(open.writes.length, atClose, "nothing after the response closed");
  console.log("  ③ nothing before the headers, on a JSON response, or after the close");

  // ④ 0 turns it off.
  const off = fakeResponse("text/event-stream");
  keepStreamAlive(off as any, 0);
  await sleep(60);
  assert.equal(off.writes.length, 0, "an interval of 0 writes nothing");
  console.log("  ④ an interval of 0 turns it off");

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("\nstream-keepalive: all checks passed");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
