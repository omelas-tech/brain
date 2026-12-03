#!/usr/bin/env node
/**
 * A minimal chat turn on OpenRouter with Brain Memory: recall before the
 * request, plus brain_recall / brain_memorize tools the model can call.
 *
 *   OPENROUTER_API_KEY=… node integrations/openrouter/example.mjs "remember that we deploy on Fridays"
 *
 * Model: BRAIN_OPENROUTER_MODEL (default anthropic/claude-sonnet-5.5); any
 * OpenRouter model with tool support works. Needs the `brain` CLI on PATH.
 * For another OpenAI-compatible endpoint set BRAIN_CHAT_URL.
 */

import { BRAIN_TOOLS, OPENROUTER_URL, openRouterHeaders, runBrainTool, withBrainContext } from "./brain-openai.mjs";

const url = process.env.BRAIN_CHAT_URL || OPENROUTER_URL;
const model = process.env.BRAIN_OPENROUTER_MODEL || "anthropic/claude-sonnet-5.5";
const question = process.argv.slice(2).join(" ") || "What do you remember about this project?";
const session = `openrouter-${Date.now()}`;

let { messages, recalled } = withBrainContext([], question, { session });
console.error(`brain: ${recalled.length} memor${recalled.length === 1 ? "y" : "ies"} recalled`);

for (let step = 0; step < 4; step++) {
  const res = await fetch(url, {
    method: "POST",
    headers: openRouterHeaders(process.env.OPENROUTER_API_KEY),
    body: JSON.stringify({ model, messages, tools: BRAIN_TOOLS }),
  });
  const body = await res.json();
  if (!res.ok) {
    console.error(JSON.stringify(body, null, 2));
    process.exit(1);
  }
  const msg = body.choices[0].message;
  messages = [...messages, msg];
  const calls = msg.tool_calls || [];
  if (!calls.length) {
    console.log(msg.content);
    break;
  }
  for (const call of calls) {
    const out = runBrainTool(call, { session });
    console.error(`brain: ran ${call.function.name}`);
    messages.push(out || { role: "tool", tool_call_id: call.id, content: '{"error":"unknown tool"}' });
  }
}
