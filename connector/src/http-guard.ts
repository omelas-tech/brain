// Response headers every route gets, and the Origin check on /mcp.

import type { Request, Response, NextFunction } from "express";

/** Baseline security headers. A route may tighten them (the login pages do). */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Only over https (RFC 6797 §7.2). No includeSubDomains: a self-hoster's other
  // hosts are not ours to decide about.
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  next();
}

// Web apps that connect to the connector. They call from their servers, normally
// without an Origin header; listed in case one forwards its own.
const WEB_CLIENTS = [
  "https://claude.ai", "https://claude.com",
  "https://chatgpt.com", "https://chat.openai.com",
  "https://gemini.google.com",
  "https://www.perplexity.ai", "https://perplexity.ai",
  "https://grok.com", "https://lovable.dev", "https://replit.com",
];

/**
 * Refuse /mcp requests made by a website we don't know (the MCP transport spec's
 * Origin check). No Origin means not a browser page: allowed. So are non-web
 * schemes (vscode-file://, app://): desktop apps send those and no website can.
 * The connector's own host is deliberately not trusted: it comes from the Host
 * header, which matches Origin in exactly the DNS-rebinding case this is for.
 * CONNECTOR_ALLOWED_ORIGINS (comma-separated) adds to the list.
 */
export function checkOrigin() {
  const extra = (process.env.CONNECTOR_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  const allowed = new Set([...WEB_CLIENTS, ...extra].map((o) => o.toLowerCase()));
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.get("origin")?.toLowerCase();
    if (!origin || allowed.has(origin) || (origin !== "null" && !/^https?:/.test(origin))) return next();
    // Logged so a legitimate client we don't know about is easy to spot.
    console.warn(`[connector] refused /mcp request from origin ${JSON.stringify(origin.slice(0, 200))}`);
    res.status(403).json({ jsonrpc: "2.0", error: { code: -32600, message: "origin not allowed" }, id: null });
  };
}
