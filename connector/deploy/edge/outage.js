// What mcp-edge answers while the connector's server gives no answer.
//
// Without this an AI app gets Cloudflare's bare error page, so the model cannot
// tell its user more than "the tool failed", and the user may reconnect or sign in
// again for nothing. The reply here is a normal tool result marked as an error, with
// a text the model can pass on.
//
// Many apps repeat the handshake or the tool list just before a call (measured on
// 29 Dec 2026: for about half the calls). If only the call were answered, those apps
// would never get as far as the call. So the handshake and the list are answered
// too, from surface.json: a copy of what the connector says, the same for every
// user, kept equal to the connector by test/edge-outage.test.ts.
//
// Nothing about a user is known here, and nothing is kept or logged. A token is not
// checked: whoever sends any token gets the same public texts.
import surface from "./surface.json" with { type: "json" };

const MODERN = "2026-07-28";
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const SERVER_KEY = "io.modelcontextprotocol/serverInfo";
const RETRY_AFTER = "60";
const MAX_COPY = 128 * 1024; // the connector refuses more than 100 KB
const MAX_BATCH = 8; //         and more messages than this (limits.ts)

/**
 * True when nobody behind Cloudflare answered: nginx has no connector to pass the
 * request to (502, 504), or Cloudflare has no server (520 to 526, 530). A 500, 503
 * or 429 is the server's own answer.
 */
export const noAnswer = (status) => status === 502 || status === 504 || (status >= 520 && status <= 526) || status === 530;

/** No connection was made, so the request cannot have been carried out. */
const neverArrived = (status) => [521, 523, 525, 526, 530].includes(status);

// A machine that is switched off does not refuse a connection, it says nothing, and
// Cloudflare waits about 20 seconds before it gives up (measured 29 Dec 2026). An app
// sends a handshake, a list and a call, one after the other. So once Cloudflare has
// said that it cannot reach the server, the next requests are still sent, but wait only
// a moment for an answer. The first answer from the server ends that. Asking the
// machine directly instead (a plain connection beside the request) was tried and does
// not work: 11 of 40 attempts at a healthy server got no reply.
const SHORT_WAIT = 3_000;
const REMEMBER = 60_000;
let unreachableAt = -Infinity;

/** Remember how a request to the server ended. Kept in this copy of the Worker only. */
export function note(status) {
  if ([521, 522, 523].includes(status)) unreachableAt = Date.now();
  else if (status !== undefined && !noAnswer(status)) unreachableAt = -Infinity;
}

/** The server's answer. While it is known to be unreachable: null if there is none within a moment. */
export async function firstOf(answered) {
  if (Date.now() - unreachableAt >= REMEMBER) return answered;
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, SHORT_WAIT, null); });
  try { return await Promise.race([answered, late]); } finally { clearTimeout(timer); }
}

const isMcp = (request) => new URL(request.url).pathname === "/mcp";

/** The text of a stream, or null when it is longer than MAX_COPY: then the rest is not kept either. */
async function readBounded(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "", size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_COPY) {
      reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * A copy of an MCP request, to read if the server does not answer: a body can be read
 * only once. Null when there is nothing to copy or it is too large. With a length, the
 * copy is read only when it is needed. Without one it is read along, so that it can stop
 * at the limit.
 */
export function copyForOutage(request) {
  if (request.method !== "POST" || !isMcp(request) || !request.body) return null;
  const length = request.headers.get("content-length");
  if (length !== null && !(Number(length) <= MAX_COPY)) return null;
  const { body } = request.clone();
  if (length === null) {
    const text = readBounded(body).catch(() => null);
    return { text: () => text, drop() {} };
  }
  return { text: () => readBounded(body).catch(() => null), drop: () => void body.cancel().catch(() => {}) };
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

const unavailable = (body) => json(503, body, { "retry-after": RETRY_AFTER });

const DOWN = "Brain Memory cannot be reached right now. Its server is most likely restarting, which usually takes a few minutes.";
const TELL = "Tell the user this in one line. Their sign-in and this connection need no change: do not suggest reconnecting or signing in again.";

const READS = new Set(surface.legacy.tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name));

/** What the model is told about one call. A change that may have got through is never called failed. */
export function callText(tool, status) {
  if (READS.has(tool)) return `${DOWN} Nothing was read, so do not answer as if the user had no memories. ${TELL} Try again in a few minutes.`;
  if (neverArrived(status)) return `${DOWN} This request was not carried out: nothing was saved or changed. ${TELL} Try it again in a few minutes.`;
  return `${DOWN} It is not known whether this request was carried out. ${TELL} In a few minutes, check with brain_recall or brain_status whether the change is there before repeating it.`;
}

function resultFor(message, modern, status) {
  switch (message.method) {
    case "initialize": {
      const { versions, ...rest } = surface.legacy.initialize;
      const asked = message.params?.protocolVersion;
      return { protocolVersion: versions.includes(asked) ? asked : versions[0], ...rest };
    }
    case "server/discover":
      return modern ? { ...surface.modern.discover, ttlMs: 0, cacheScope: "private" } : null;
    case "tools/list":
      // Not to be kept: an account can have more tools than these (shared brains).
      return modern ? { tools: surface.modern.tools, ttlMs: 0, cacheScope: "private" } : { tools: surface.legacy.tools };
    case "tools/call":
      return { content: [{ type: "text", text: callText(message.params?.name, status) }], isError: true };
    default:
      return null;
  }
}

function replyTo(message, headerVersion, status) {
  const modern = (message.params?._meta?.[VERSION_KEY] ?? headerVersion) === MODERN;
  const result = resultFor(message, modern, status);
  if (!result) return { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: DOWN } };
  if (modern) Object.assign(result, { resultType: "complete", _meta: { [SERVER_KEY]: surface.legacy.initialize.serverInfo } });
  return { jsonrpc: "2.0", id: message.id, result };
}

async function answerMcp(request, copy, status) {
  // The connector says this to every other verb, too.
  if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { allow: "POST" });
  const failed = unavailable({ jsonrpc: "2.0", id: null, error: { code: -32603, message: DOWN } });
  // Without a token the right answer is the connector's own invitation to sign in.
  if (!copy || !/^bearer\s+\S/i.test(request.headers.get("authorization") ?? "")) return failed;
  let body = null;
  try { body = JSON.parse(await copy.text()); } catch { /* not JSON: refused below */ }
  const messages = Array.isArray(body) ? body : [body];
  if (!messages.length || messages.length > MAX_BATCH || !messages.every((m) => m && typeof m === "object" && typeof m.method === "string")) return failed;
  // A connection that asked for the team tools alone must not get the personal ones.
  const teamOnly = request.headers.get("x-brain-tools")?.trim().toLowerCase() === "team";
  if (teamOnly && messages.some((m) => m.method !== "tools/call")) return failed;
  const asked = messages.filter((m) => m.id !== undefined && m.id !== null);
  if (!asked.length) return new Response(null, { status: 202 });
  const replies = asked.map((m) => replyTo(m, request.headers.get("mcp-protocol-version"), status));
  const out = Array.isArray(body) ? replies : replies[0];
  return replies.every((r) => r.error) ? unavailable(out) : json(200, out);
}

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Brain Memory is restarting</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F6F8F9;color:#0E1418;font:16px/1.5 "Space Grotesk",system-ui,sans-serif}
main{box-sizing:border-box;width:min(440px,calc(100% - 32px));padding:32px;background:#fff;border:1px solid #DDE3E7;border-radius:2px}
h1{margin:0 0 12px;font-size:22px;line-height:1.25}p{margin:0 0 12px}p:last-child{margin:0}
</style></head><body><main>
<h1>Brain Memory can't be reached right now</h1>
<p>The server is most likely restarting. That usually takes a few minutes.</p>
<p>You are not signed in yet. Go back to your AI app in a few minutes and connect again.</p>
</main></body></html>`;

/**
 * The answer in place of the server's, or null to pass on what Cloudflare got.
 * @param {Request} request the caller's request
 * @param {{ text(): Promise<string | null> } | null} copy from copyForOutage()
 * @param {number | undefined} status Cloudflare's or nginx's, undefined when the connection broke or never came about
 */
export async function answerForServer(request, copy, status) {
  const { pathname } = new URL(request.url);
  // The check from outside (Sentry) has to see the outage.
  if (pathname === "/health" || pathname.startsWith("/health/")) return null;
  if (pathname === "/mcp") return answerMcp(request, copy, status);
  if ((request.headers.get("accept") ?? "").includes("text/html")) {
    return new Response(PAGE, { status: 503, headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": RETRY_AFTER,
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    } });
  }
  // As the connector says it when its own store is away: the app keeps its sign-in.
  return unavailable({ error: "temporarily_unavailable", error_description: DOWN });
}
