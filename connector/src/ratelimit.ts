// Minimal in-memory fixed-window rate limiter (no dependency).
//
// The connector's OAuth + MCP endpoints were previously unthrottled, so anyone
// could flood /register (open DCR), /authorize, /token, or /mcp. This caps
// per-IP request rate and self-prunes so the limiter's own map stays bounded.
// `app.set("trust proxy", "loopback")` means req.ip is the real client IP behind
// the local reverse proxy.
//
// A limit that fires says so in the journal, once per key per window:
//   [connector] rate-limited <name> app=<app>
// A host such as Cursor sends every user from a few addresses, so a per-IP limit
// can turn away real people; without this line the only trace was a 429 in the
// nginx log. The capacity monitor counts these lines. The line names the limit
// and the calling app, never the address, the account or the request.

import type { Request, Response, NextFunction } from "express";

import { clientApp } from "./activity.js";

export function rateLimit(opts: { name: string; windowMs: number; max: number; key?: (req: Request) => string }) {
  const hits = new Map<string, { count: number; reset: number; logged?: boolean }>();
  const keyOf = opts.key ?? ((req: Request) => req.ip || "unknown");
  let lastSweep = 0;

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();

    // Amortized O(n)-once-per-window cleanup so unique IPs don't accumulate.
    if (now - lastSweep > opts.windowMs) {
      for (const [k, e] of hits) if (e.reset <= now) hits.delete(k);
      lastSweep = now;
    }

    const k = keyOf(req);
    let e = hits.get(k);
    if (!e || e.reset <= now) { e = { count: 0, reset: now + opts.windowMs }; hits.set(k, e); }
    e.count++;
    if (e.count > opts.max) {
      if (!e.logged) {
        e.logged = true;
        console.log(`[connector] rate-limited ${opts.name} app=${clientApp(req.headers["user-agent"])}`);
      }
      res.set("Retry-After", String(Math.ceil((e.reset - now) / 1000))).status(429).json({ error: "rate_limited" });
      return;
    }
    next();
  };
}
