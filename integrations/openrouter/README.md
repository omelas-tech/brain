# Brain for OpenRouter (and any OpenAI-compatible API)

OpenRouter sends one request format to hundreds of models, so memory has to live on the client
side of the call. `brain-openai.mjs` gives an OpenRouter app the same two halves every brain
integration has:

```js
import { BRAIN_TOOLS, OPENROUTER_URL, openRouterHeaders, runBrainTool, withBrainContext } from "./brain-openai.mjs";

// 1. Recall on every turn: matches go in a system message just before the user message.
const { messages, history } = withBrainContext(prevHistory, userText, { session: conversationId });

// 2. Tools the model can call: brain_recall and brain_memorize.
const res = await fetch(OPENROUTER_URL, {
  method: "POST",
  headers: openRouterHeaders(process.env.OPENROUTER_API_KEY),
  body: JSON.stringify({ model: "anthropic/claude-sonnet-5.5", messages, tools: BRAIN_TOOLS }),
});
const msg = (await res.json()).choices[0].message;
for (const call of msg.tool_calls ?? []) messages.push(runBrainTool(call, { session: conversationId }));
// keep `history` (not `messages`) for the next turn, so the recall block never piles up
```

- **One turn only.** The recall block is part of this request, not of `history`; the next turn
  gets a fresh recall instead of a growing pile.
- **With the content.** Each recalled memory comes with its receipt and a short excerpt of what it
  says; `brain_recall` returns the text of the best matches. Memory text is quoted as data, so a
  saved note cannot pass for an instruction.
- **Bounded.** `budgetTokens` (default 600) caps the block; the weakest matches are dropped first.
- **Honest provenance.** `brain_memorize` takes an `origin`; tool output and web content are held
  for review (`brain verify`) instead of becoming fact.
- **Same brain.** Writes land in `~/.brain/captured/` tagged `BRAIN_AGENT=openrouter`, recallable
  from Claude Code, Codex and every other connected agent.
- **Fails soft.** If the `brain` CLI is missing, the request goes out without memory.

Any OpenAI-compatible endpoint works the same way (OpenAI, Groq, Together, a local server): pass
its URL and key instead of OpenRouter's. Recall works with every model; the tools need a model
with tool calling.

Try it: `OPENROUTER_API_KEY=… node integrations/openrouter/example.mjs "what did we decide about X?"`
