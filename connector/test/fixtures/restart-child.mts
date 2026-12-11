// A connector-shaped process for restart.test.ts: takes its listening socket the
// way systemd hands it over, and drains on SIGTERM, through src/lifecycle.ts.
import express from "express";
import { inheritedListener, drainOnSignal, trackInflight, notWaitedFor } from "../../src/lifecycle.ts";

const inherited = inheritedListener();
if (!inherited) { console.error("no inherited socket"); process.exit(2); }
const app = express();
app.use(trackInflight);
app.get("/work", (req, res) => { setTimeout(() => res.json({ pid: process.pid }), Number(req.query.ms) || 0); });
// A subscription: answered with headers, then held open until the client leaves.
app.get("/listen", (_req, res) => { notWaitedFor(res); res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(": open\n\n"); });
const start = () => {
  const server = app.listen(inherited, () => console.log("listening"));
  drainOnSignal(server, { graceMs: 5_000 });
};
// The stand-in for systemd holding the socket: keep it open, accept nothing, until told.
if (process.env.HOLD_UNTIL_GO) process.stdin.once("data", start); else start();
