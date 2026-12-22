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
// To take it out: set the DNS record mcp.brainmemory.ai back to "DNS only".
const ORIGIN = "mcp-origin.brainmemory.ai";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    url.hostname = ORIGIN;
    // "manual": a sign-in redirect belongs to the caller, not to this Worker.
    return fetch(new Request(url, request), { redirect: "manual" });
  },
};
