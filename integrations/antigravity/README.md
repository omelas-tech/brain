# Brain Memory for Google Antigravity

Two ways to use Brain in Antigravity (app, IDE and CLI):

| Route | What you get | Where |
|-------|--------------|-------|
| **Plugin** | The hosted MCP connector (OAuth), an always-on rule and a skill. No local install. | [`plugin/`](plugin/) |
| **Local install** | Skills and the prompt section for a brain kept on this machine: `brain --antigravity`. Experimental. | [Installation](https://brainmemory.ai/docs/getting-started/installation/) |

## The plugin

Native Antigravity format (`plugin.json` with the `antigravity.google/schemas/v1` schema),
so it loads in every Antigravity version that has plugins. See its [README](plugin/README.md),
which is also what the Marketplace shows before install.

```bash
agy plugin validate --strict integrations/antigravity/plugin
agy plugin install integrations/antigravity/plugin
agy plugin list
```

Sign-in needs no client id in the file: the connector accepts dynamic client registration
with any `https://` redirect, which covers Antigravity's local callback
(`https://antigravity.google/oauth-callback`) and Remote Agents
(`https://antigravity.google.com/oauth/callback`).

The plugin has no hooks. Antigravity's hooks run local commands, and this plugin has no
local program: memory lives in Brain Cloud and the agent reaches it through MCP tools.

## Marketplace

Submitted to Google on 18 December 2026 through its partner intake form
([Build plugins](https://antigravity.google/docs/build-plugins/)); not listed yet. The submitted
version passed `agy plugin validate --strict` with zero findings on Antigravity CLI 1.6.0.
Run that check again before sending any update.

The version in `plugin.json` follows the brain-memory release (`npm version` updates it).

## Tests

```bash
npm run test:integrations:antigravity
```
