// mcp-edge: carries requests for mcp.brainmemory.ai to the connector's server.
//
// Why: apps such as Claude call the connector from servers in North America and
// open a new connection for every call. A new HTTPS connection costs about three
// round trips, and across the Atlantic that was about 300 ms of each call. With
// this Worker the caller makes its connection to a Cloudflare location next to
// it (about 10 ms away), and the request crosses the ocean once.
//
// It runs in Frankfurt (wrangler.jsonc: placement), next to the server, and
// forwards every request unchanged to mcp-origin.brainmemory.ai, an nginx entry
// that answers only Cloudflare and serves the connector under its public name
// (nginx-mcp-origin.conf). It logs nothing and keeps nothing.
//
// When the server gives no answer (it restarts, or is down), the Worker answers
// in its place and says so (outage.js). An answer from the server is never changed.
//
// To take it out: set the DNS record mcp.brainmemory.ai back to "DNS only".
import { answerForServer, copyForOutage, firstOf, noAnswer, note } from "./outage.js";

const ORIGIN = "mcp-origin.brainmemory.ai";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    url.hostname = ORIGIN;
    const copy = copyForOutage(request);
    // "manual": a sign-in redirect belongs to the caller, not to this Worker.
    const pending = fetch(new Request(url, request), { redirect: "manual" });
    // null: the connection broke.
    const answered = pending.catch(() => null);
    ctx.waitUntil(answered.then((r) => note(r?.status)));
    const response = await firstOf(answered);
    if (response && !noAnswer(response.status)) {
      copy?.drop();
      return response;
    }
    const answer = await answerForServer(request, copy, response?.status).catch(() => null);
    if (!answer) return response ?? pending; // what the caller got before
    return answer;
  },
};
