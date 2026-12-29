# Deploying the connector

Five parts serve `mcp.brainmemory.ai`. Only the first changes with the code.

| Part | Where | Deployed by | When |
|---|---|---|---|
| The connector (Node service) | the server, `/opt/brain-connector`, systemd `brain-connector` | `VPS=user@host ./connector/deploy/deploy.sh` | every code change |
| The origin entry (nginx) | the server, `/etc/nginx/sites-available/mcp-origin` | by hand, from `nginx-mcp-origin.conf` | only when that file changes |
| The backup route (nginx) | the server, `/etc/nginx/sites-available/mcp.brainmemory.ai` | by hand, from `nginx-mcp.conf` | only when that file changes |
| The health address (nginx) | the server, `/etc/nginx/snippets/mcp-health-full.conf` | by hand, from `nginx-mcp-health-full.conf` | only when that file changes |
| The edge (Cloudflare Worker `mcp-edge`) | Cloudflare, account omelas.tech | `npx wrangler deploy` in `edge/` | only when `edge/` changes |

`deploy.sh` does not touch the origin entry or the Worker, and does not need to: a
normal release is still that one command.

## How a request travels

```
AI app → Cloudflare (nearest location) → Worker mcp-edge (runs in Frankfurt)
       → https://mcp-origin.brainmemory.ai (nginx, answers only Cloudflare)
       → connector on 127.0.0.1:8788
```

- The DNS record `mcp.brainmemory.ai` is **proxied**, and the Worker's route is
  `mcp.brainmemory.ai/*`. `mcp-origin.brainmemory.ai` is **DNS only**.
- The origin entry passes `Host: mcp.brainmemory.ai` to the connector, so sign-in
  metadata and tokens name the public host.
- It takes the caller's address from `CF-Connecting-IP`. Rate limits and logs see the
  real caller.
- The Worker logs nothing and has no workers.dev address.

Why it exists: apps such as Claude call from North America and open a new connection
for every call. That cost about 300 ms across the Atlantic. Now the caller connects to
a Cloudflare location next to it.

## When the server does not answer

The Worker answers for it (`edge/outage.js`), so an app can tell its user what is going on:

- **A tool call** comes back as a tool error with a text for the model: Brain Memory cannot
  be reached, most likely a restart, try again in a few minutes. A change that may have
  reached the server is reported as unknown, never as failed.
- **The handshake and the tool list** are answered from `edge/surface.json`, because many apps
  repeat them just before a call. Accounts with shared brains see only the personal tools then.
- **Sign-in pages** say it in words. `/token` answers 503, so apps keep their sign-in.
- **`/health` and `/health/full`** are left alone: the check from outside has to fail.

It steps in only at 502, 504, 520 to 526, 530 or a broken connection. Every other answer,
errors included, is passed on as it came.

If the machine is off, it says nothing, and Cloudflare waits about 20 seconds before it gives
up. After that the Worker waits 3 seconds for each next request, until the server answers
again. Every running copy of the Worker finds this out for itself, so during a short outage
some requests still wait the 20 seconds.

`edge/surface.json` is a copy of what the connector says. `test/edge-outage.test.ts` fails when
the tools or the instructions change. Then run `UPDATE_SNAPSHOT=1 npx tsx
test/edge-outage.test.ts` and, after the connector's release, deploy the Worker too.

## Changing the Worker

```
cd connector/deploy/edge
npx wrangler deploy        # signed in to the omelas.tech account
curl -sI https://mcp.brainmemory.ai/health | grep -i cf-placement   # expect remote-FRA
```

To go back: `npx wrangler deployments list`, then `npx wrangler rollback <version-id>`.

## Changing the origin entry

```
scp connector/deploy/nginx-mcp-origin.conf root@HOST:/etc/nginx/sites-available/mcp-origin
ssh root@HOST 'nginx -t && systemctl reload nginx'
```

Every deploy compares the server's copy with the repository's
(`check-origin-entry.sh`) and prints a warning when they differ. It changes nothing.

Reload only after `nginx -t` passes. The backup route is changed the same way, with
`nginx-mcp.conf` and `/etc/nginx/sites-available/mcp.brainmemory.ai`.

## The check from outside

Sentry (project `omelas/brain-cloud`, one uptime monitor) asks
`https://mcp.brainmemory.ai/health/full` every minute and sends an email after three
failures in a row, and again when it works. The address answers 200 only when the Worker,
nginx, the connector, the API and the database all work. `nginx-mcp-health-full.conf` says
which status code means what. Both nginx entries include it, so the check keeps working on
the backup route. Install the snippet before the entries: nginx refuses an entry whose
include is missing.

## Certificates

- `mcp-origin.brainmemory.ai` is renewed by certbot's nginx method, like the others.
- `mcp.brainmemory.ai` is used only by the backup route, but has to stay valid for the
  day it is needed. Let's Encrypt's check for it arrives through the Worker at the origin
  entry, where the nginx method does not put its answer. So certbot writes the answer to
  `/var/www/acme` (webroot method) and both nginx entries serve that folder.

To see that it still renews (changes nothing):

```
ssh root@HOST 'certbot renew --cert-name mcp.brainmemory.ai --dry-run'
```

On a new server, get the certificate before installing `nginx-mcp.conf`, then:

```
install -d /var/www/acme
certbot reconfigure --cert-name mcp.brainmemory.ai --authenticator webroot --webroot-path /var/www/acme
```

Cloudflare's address ranges are listed twice in the origin entry (`geo` and
`set_real_ip_from`) and once in the backup route. If Cloudflare adds a range
(https://www.cloudflare.com/ips/), requests from it get 403 until the origin entry has
it in both lists. Update all three together.

## Taking the edge out

Set the DNS record `mcp.brainmemory.ai` to **DNS only** in the Cloudflare dashboard.
Requests then reach the server directly, through the older nginx site
`mcp.brainmemory.ai` (`nginx-mcp.conf`), which is kept for this. Nothing else has to
change. Turn the proxy on again to go back.

## Things to keep true

- Cloudflare ends a response that sends nothing for about two minutes. An open
  `subscriptions/listen` stream gets a comment line every 30 s for that reason
  (`keepStreamAlive` in `src/lifecycle.ts`). A new response that can stay silent that
  long needs the same.
- The privacy page, the security page and the connector reference on the website say
  that connector requests travel through Cloudflare. Change them with the route.
- CrowdSec bans an address at the firewall. A caller that arrives through Cloudflare
  is not stopped by that; the connector's own rate limits still apply.

## Logs on the server

- `/var/log/nginx/mcp-edge-timed.log`: requests that came through Cloudflare.
- `/var/log/nginx/mcp-timed.log`: requests that reached the server directly.
- `journalctl -u brain-connector`: the connector.
