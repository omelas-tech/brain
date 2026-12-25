# brain-cloud plugin

The hosted Brain Memory MCP connector packaged as a plugin, for hosts that have no
local `~/.brain` (Claude.ai, ChatGPT desktop, mobile, or a Codex/Claude Code install
that prefers the cloud brain). It declares one remote MCP server —
`https://mcp.brainmemory.ai/mcp` — and nothing else; sign-in is the connector's own
OAuth 2.1 flow (Google, or email and password), so importing this plugin never grants access by itself.

Tools: `brain_recall`, `brain_review`, `brain_status`, `brain_pending`, `brain_use`,
`brain_memorize`, `brain_verify`, `brain_pin`, `brain_unpin`, `brain_forget`, `brain_remind`, plus the Memory Inspector resource where the connector has it switched on (`CONNECTOR_ENABLE_UI=1`). Same memories as the
local `brain` plugin when synced (`/brain:sync`). Source and deploy notes for the
connector itself live in `../../connector/`.

For the ChatGPT apps directory, use the package in `../chatgpt-plugin/` (the
agent-plugins format the OpenAI portal takes). ChatGPT marks apps that declare MCP
servers as *Desktop only* for workspace admins.
