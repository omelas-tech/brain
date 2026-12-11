// /mcp is rate limited per account, not per IP, for requests with a live token.
// Hosts such as Perplexity send all their users' traffic from a few egress IPs; a
// per-IP limit alone would make every one of those users share one budget.
//
// Checks, all from one IP (localhost), with small limits set through the env:
//   ① one account over its limit gets 429 (with Retry-After) …
//   ② … while another account on the same IP is still served;
//   ③ the per-IP backstop still caps authenticated traffic from one address;
//   ④ requests without a live token keep their own per-IP limit, and a forged
//      token is counted there, not given a fresh per-account budget.

import assert from "node:assert/strict";

process.env.CONNECTOR_MCP_RATE_PER_USER = "5";
process.env.CONNECTOR_MCP_RATE_PER_IP_AUTHED = "12";
process.env.CONNECTOR_MCP_RATE_PER_IP_ANON = "5";

const { createApp } = await import("../src/server.js");
const { issueToken } = await import("../src/auth.js");

async function main() {
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const base = `http://localhost:${port}`;
  const aud = `${base}/mcp`;

  const call = (token?: string) => fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  const statuses = async (n: number, token?: string) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await call(token)).status);
    return out;
  };

  try {
    const a = issueToken("user_a", "/tmp/rl-a", { aud });
    const b = issueToken("user_b", "/tmp/rl-b", { aud });
    const c = issueToken("user_c", "/tmp/rl-c", { aud });

    // ① Account A: 5 served, the 6th refused with Retry-After.
    const sa = await statuses(5, a);
    assert.ok(sa.every((s) => s !== 429), `A's first 5 are served (got ${sa})`);
    const over = await call(a);
    assert.equal(over.status, 429, "A's 6th request is rate-limited");
    assert.ok(Number(over.headers.get("retry-after")) > 0, "429 carries Retry-After");

    // ② Account B, same IP, still has its own budget.
    const sb = await statuses(5, b);
    assert.ok(sb.every((s) => s !== 429), `B is served while A is limited (got ${sb})`);

    // ③ Per-IP backstop: 11 authenticated requests so far; the 12th passes, the 13th is refused.
    const sc = await statuses(2, c);
    assert.notEqual(sc[0], 429, "12th authenticated request from the IP is served");
    assert.equal(sc[1], 429, "13th authenticated request from the IP hits the per-IP backstop");

    // ④ No token / forged token: separate per-IP limit of 5, unaffected by the authenticated traffic.
    const anon = [...await statuses(3), ...await statuses(2, "at_forged"), (await call("at_forged")).status];
    assert.deepEqual(anon.slice(0, 5), [401, 401, 401, 401, 401], `first 5 unauthenticated get 401 (got ${anon})`);
    assert.equal(anon[5], 429, "6th unauthenticated request (forged token) is rate-limited per IP");

    console.log(`  A ${[...sa, 429]} · B ${sb} · C ${sc} · anon ${anon}`);
    console.log("\n✅ RATE LIMIT (per account): accounts sharing an IP keep separate budgets; per-IP backstop and anonymous limit hold.");
  } finally {
    srv.close();
  }
}

main().catch((e) => { console.error("\n❌ per-account rate limit test failed:", e); process.exit(1); });
