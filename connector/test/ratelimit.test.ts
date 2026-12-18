// Security regression: the open endpoints are per-IP rate limited. /register
// (unauthenticated dynamic client registration) allows 30 a minute, so the 31st
// request in a window must be rejected with 429, not accepted.
//
// And a limit that fires says so: one journal line per address per window, naming
// the limit and the calling app, so the capacity monitor can alert on it. The line
// carries nothing from the request: no address, no User-Agent text.

import assert from "node:assert/strict";

import { createApp } from "../src/server.js";

const logged: string[] = [];
const realLog = console.log;
console.log = (...a: unknown[]) => {
  const line = a.join(" ");
  if (line.startsWith("[connector]")) logged.push(line); else realLog(...a);
};

async function main() {
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  const base = `http://localhost:${port}`;

  try {
    const register = () => fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Cursor/1.0.0 secret-marker" },
      body: JSON.stringify({ redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] }),
    });

    let limited = 0, ok = 0;
    for (let i = 0; i < 33; i++) {
      const res = await register();
      if (res.status === 429) limited++;
      else if (res.status === 201) ok++;
    }
    assert.equal(ok, 30, "first 30 registrations succeed");
    assert.equal(limited, 3, "the rest are rate-limited (429)");
    realLog(`  /register → ${ok} ok, ${limited} rate-limited (429)`);

    const lines = logged.filter((l) => l.includes("rate-limited"));
    assert.deepEqual(lines, ["[connector] rate-limited register app=cursor"], "one line for the window, not one per refused request");
    assert.ok(!logged.some((l) => /secret-marker|127\.0\.0\.1|::1/.test(l)), "no User-Agent text or address in the journal");
    realLog("  three refusals → one journal line: limit name and app only");

    realLog("\n✅ RATE LIMIT: open DCR endpoint is throttled per IP, and says so once per window.");
  } finally {
    srv.close();
    console.log = realLog;
  }
}

main().catch((e) => { console.log = realLog; console.error("\n❌ rate limit test failed:", e); process.exit(1); });
