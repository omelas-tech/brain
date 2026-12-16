# Brain Memory for ChatGPT

The ChatGPT app package for the hosted Brain Memory connector
(`https://mcp.brainmemory.ai/mcp`), in the [agent-plugins](https://agent-plugins.org)
format the OpenAI platform portal accepts.

| File | What it is |
|------|-----------|
| `plugin.json` | Listing: name, descriptions, URLs, starter prompts, brand, review test cases |
| `mcp.json` | The remote MCP server and its OAuth: Client ID Metadata Document client, `brain.read` + `brain.write` |
| `assets/logo.png` | 512px app tile, rendered from the brand master: `rsvg-convert -w 512 -h 512 website/public/icon.svg -o integrations/chatgpt-plugin/assets/logo.png` (run at the repo root; re-run when the icon changes) |

## Build the upload

Zip the three entries **at the folder root** (no enclosing directory):

```bash
cd integrations/chatgpt-plugin
zip -r ../../brain-memory-chatgpt.zip plugin.json mcp.json assets -x '.*'
```

Upload it in the OpenAI platform portal under **Apps**. For a new version, bump
`version` in `plugin.json` and use **Upload new version**.

## What the connector must do for ChatGPT

ChatGPT connects as a **Client ID Metadata Document** client (its `client_id` is an
https URL) and authenticates at the token endpoint with **`private_key_jwt`**
(RFC 7523, RS256). The connector supports both, and accepts `private_key_jwt` clients
that register dynamically. `connector/test/cimd.test.ts` runs that flow end to end.

Domain verification: the portal issues a token. Set it as `OPENAI_APPS_CHALLENGE` in the
connector's environment, and the connector serves it at
`https://mcp.brainmemory.ai/.well-known/openai-apps-challenge`.

## Before submitting

- `review.demo_recording_url` points at a walkthrough recorded on the reviewer account. Record a new one when the flow changes.
- Reviewers sign in with Google, so they need a dedicated Google account with no 2-step
  verification that holds a small synthetic brain. The test cases expect that brain's data
  (the `acme-api` demo project). Put the credentials only in the portal, never in this package.
- ChatGPT marks apps that declare MCP servers as *Desktop only* for workspace admins.
  Users can also add the connector by URL in Developer Mode without this package.
