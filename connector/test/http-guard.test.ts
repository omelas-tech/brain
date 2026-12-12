// Security headers on every response, and the Origin check on /mcp.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import http from "node:http";

import { createApp } from "../src/server.js";

async function main() {
  process.env.CONNECTOR_ALLOWED_ORIGINS = "https://App.example.com/, https://two.example";
  const srv = createApp().listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  // node:http, not fetch: fetch may drop or rewrite Origin and Host.
  const send = (method: string, path: string, headers: Record<string, string> = {}) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, method, path, headers: { "content-type": "application/json", ...headers } }, (res) => { res.resume(); resolve(res); });
      r.on("error", reject);
      r.end(method === "POST" ? "{}" : undefined);
    });
  const https = { "x-forwarded-proto": "https" };

  try {
    for (const [method, path] of [["POST", "/mcp"], ["GET", "/mcp"], ["GET", "/.well-known/oauth-authorization-server"], ["GET", "/nope"]]) {
      const r = await send(method, path, https);
      assert.equal(r.headers["strict-transport-security"], "max-age=31536000", `${method} ${path}`);
      assert.equal(r.headers["x-content-type-options"], "nosniff");
      assert.ok(r.headers["referrer-policy"]);
      assert.equal(r.headers["x-powered-by"], undefined);
    }
    assert.equal((await send("GET", "/health")).headers["strict-transport-security"], undefined, "HSTS is never sent over http");
    console.log("  ① every response carries the security headers; HSTS only over https");

    // 401 = past the Origin check and on to authentication.
    const status = async (origin?: string, host?: string) =>
      (await send("POST", "/mcp", { ...(origin ? { origin } : {}), ...(host ? { host } : {}) })).statusCode;
    for (const ok of [undefined, "https://claude.ai", "https://chatgpt.com", "https://grok.com", "https://lovable.dev", "https://replit.com", "https://app.example.com", "https://two.example", "vscode-file://vscode-app"]) {
      assert.equal(await status(ok), 401, `allowed: ${ok}`);
    }
    for (const bad of ["https://evil.example", "https://claude.ai.evil.example", "http://claude.ai", "null"]) {
      assert.equal(await status(bad), 403, `refused: ${bad}`);
    }
    assert.equal(await status("http://rebound.example", "rebound.example"), 403, "an Origin matching Host proves nothing (DNS rebinding)");
    console.log("  ② unknown websites → 403; no Origin, known web clients and desktop apps pass");
    console.log("\n✅ HTTP guard: headers and Origin check.");
  } finally {
    srv.close();
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
