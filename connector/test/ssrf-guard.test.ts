// The private-address guard on the connector's outbound fetches (client
// metadata documents and jwks_uri), both chosen by unauthenticated callers.
// Reported privately on 2026-12-05 (ucsurf): IPv4-mapped IPv6 in hex form and
// IPv6 transition prefixes passed the guard, and the connection was not pinned
// to the checked address.
//
// ① every private / transition spelling is refused, whatever its form
// ② ordinary public addresses still pass
// ③ an IP literal is refused before any connection is attempted
// ④ a hostname is checked by the lookup the socket itself uses, so the check
//   and the connection see the same answer (no DNS rebinding window)
// ⑤ the fetch names itself: sites behind some firewalls answer 403 to a request
//   without a User-Agent, and their users could then never sign in
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import https from "node:https";

import { privateAddress, guardedLookup, fetchPublicJson } from "../src/clients.js";

const refused = [
  // the reported bypasses
  "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001::1",
  // other spellings of loopback / mapped / private
  "::ffff:127.0.0.1", "::FFFF:7F00:0001", "0:0:0:0:0:ffff:7f00:1", "::ffff:0:7f00:1", "::127.0.0.1",
  "::1", "::", "0:0:0:0:0:0:0:1", "fe80::1", "fe80::1%eth0", "fd00::1", "fc00::1", "ff02::1", "2001:db8::1",
  // IPv4
  "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1",
  "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.0.1", "192.0.2.1", "198.51.100.1", "203.0.113.1",
  // not an address at all
  "not-an-ip", "",
];
const allowed = ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2001:4860:4860::8888", "2a00:1450:4001::200e"];

console.log("  ① private and transition addresses are refused in every spelling");
for (const ip of refused) assert.equal(privateAddress(ip), true, `${JSON.stringify(ip)} must be refused`);

console.log("  ② public addresses pass");
for (const ip of allowed) assert.equal(privateAddress(ip), false, `${ip} must be allowed`);

console.log("  ③ a private IP literal is refused before connecting");
for (const url of ["https://[::ffff:7f00:1]/client.json", "https://[64:ff9b::a9fe:a9fe]/x", "https://127.0.0.1/x"]) {
  await assert.rejects(fetchPublicJson(url), /non-public/, url);
}
await assert.rejects(fetchPublicJson("http://example.com/x"), /only https/);

console.log("  ④ hostnames are checked by the socket's own lookup");
const lookupErr = await new Promise<NodeJS.ErrnoException | null>((r) => guardedLookup("localhost", { all: true }, (e) => r(e)));
assert.equal(lookupErr?.code, "ENONPUBLIC", "localhost must be refused by the lookup");
// Through the real fetch path: refused by the guard, not by a connection attempt
// (port 1 would otherwise give ECONNREFUSED).
await assert.rejects(fetchPublicJson("https://localhost:1/client.json"), /non-public/);

console.log("  ⑤ the fetch sends a User-Agent");
const realGet = https.get;
let sent: Record<string, string> | undefined;
https.get = ((_url: unknown, options: { headers?: Record<string, string> }) => {
  sent = options.headers;
  throw new Error("stopped before connecting");
}) as unknown as typeof https.get;
try {
  await assert.rejects(fetchPublicJson("https://example.com/client.json"), /stopped before connecting/);
} finally {
  https.get = realGet;
}
assert.equal(sent?.["user-agent"], "BrainMemory-Connector");
assert.equal(sent?.accept, "application/json");

console.log("✓ ssrf guard tests passed");
