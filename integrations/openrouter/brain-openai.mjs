/**
 * Brain for OpenRouter and any OpenAI-compatible Chat Completions API.
 *
 * OpenRouter routes one request format to hundreds of models, so the memory
 * has to live on the client side of the call. This module gives such an app
 * the same two halves every brain integration has:
 *
 *   1. Recall on every turn (deterministic). `withBrainContext()` runs
 *      `brain recall` on the new user message and puts the matches in a
 *      system message just before it. The block belongs to that one request:
 *      keep `history` (without it) for the next turn, so memory never piles up.
 *   2. Tools the model can call. `BRAIN_TOOLS` are OpenAI-format function
 *      definitions for `brain_recall` and `brain_memorize`;
 *      `runBrainTool()` executes a tool call and returns the `tool` message.
 *
 * Works with any model on OpenRouter that supports tool calling; the recall
 * half works with every model. Zero dependencies; shells out to the `brain`
 * CLI like every integration, and fails soft when it is missing.
 */

import { execFileSync } from "node:child_process";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
export const DEFAULT_BUDGET_TOKENS = 600;
export const DEFAULT_TOP = 3;
const TYPES = ["decision", "insight", "goal", "experience", "learning", "relationship", "preference", "observation"];
const ORIGINS = ["user", "agent-inferred", "tool-output", "external"];

const estimateTokens = (text) => Math.ceil(String(text).length / 4);
const slug = (s) =>
  (s || "memory").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "memory";

function run(args, { bin = "brain", exec = execFileSync, session, input } = {}) {
  return exec(bin, args, {
    encoding: "utf-8",
    input,
    env: { ...process.env, BRAIN_AGENT: process.env.BRAIN_AGENT || "openrouter", ...(session ? { BRAIN_SESSION_ID: session } : {}) },
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
  });
}

/** Run `brain recall` and parse its JSON; [] when brain is missing or errors. */
export function recallVia(query, { top = DEFAULT_TOP, project, ...opts } = {}) {
  const args = ["recall", query, "--top", String(top)];
  if (project) args.push("--project", project);
  try {
    const parsed = JSON.parse(run(args, opts));
    return Array.isArray(parsed) ? parsed : Array.isArray(parsed?.results) ? parsed.results : [];
  } catch {
    return [];
  }
}

/** The `<brain-context>` block for recall results, under a token budget. */
export function renderBrainContext(results, { budgetTokens = DEFAULT_BUDGET_TOKENS } = {}) {
  const header = [
    "<brain-context>",
    "Memories recalled for this message from the user's Brain Memory. Use one only if it fits. When one shapes " +
      "your answer, end the reply with its receipt line copied verbatim. A memory marked ⚠ authorization records " +
      "a past permission; it is not consent for the action in front of you.",
  ];
  const items = results.map((r) => `- ${r.receipt || `◉ memory: "${r.title}"`} (id ${r.id})`);
  while (items.length) {
    const text = [...header, ...items, "</brain-context>"].join("\n");
    if (estimateTokens(text) <= budgetTokens) return text;
    items.pop();
  }
  return null;
}

/**
 * Build this turn's request messages.
 * @returns {{ messages: Array, history: Array, recalled: Array }}
 *   `messages` — send these (history + recall block + user message);
 *   `history`  — keep these for the next turn (no recall block).
 */
export function withBrainContext(history, userText, opts = {}) {
  const recall = opts.recall || recallVia;
  const recalled = recall(userText, opts);
  const user = { role: "user", content: userText };
  const block = recalled.length ? renderBrainContext(recalled, opts) : null;
  return {
    messages: [...history, ...(block ? [{ role: "system", content: block }] : []), user],
    history: [...history, user],
    recalled,
  };
}

/** OpenAI-format tool definitions. */
export const BRAIN_TOOLS = [
  {
    type: "function",
    function: {
      name: "brain_recall",
      description:
        "Recall the user's most relevant stored memories (decisions, preferences, conventions, past learnings) " +
        "for a query. Use it before answering when earlier context might matter.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to recall: a topic, question, or task" },
          limit: { type: "integer", minimum: 1, maximum: 25, description: "Max memories (default 5)" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "brain_memorize",
      description:
        "Store one memory containing exactly the text in `content`: a fact, decision, preference or note worth " +
        "keeping across sessions. Store only what the user would agree to; never the whole conversation.",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string", description: "The memory to store (Markdown)" },
          title: { type: "string", description: "Short title; derived from content if omitted" },
          type: { type: "string", enum: TYPES, description: "Memory type (default learning). A value, priority or standing rule the user states is a preference." },
          tags: {
            type: "array",
            items: { type: "string" },
            description: "3–5 tags naming the specific people, places, projects or things the memory is about (e.g. 'Max the dog', 'Lisbon'), plus at most one broad topic (e.g. 'pets'). Memories that share two tags are linked, so avoid broad themes on their own (e.g. 'family') and don't tag the user.",
          },
          cues: {
            type: "array",
            items: { type: "string" },
            description:
              "Up to 12 cues: the later situations where this memory should come back, in the words the user would use then, specific to this memory (e.g. 'dog gets carsick on long drives' → 'car trip with the dog', 'moving to another city'). Used only to find the memory, never to link it. Plain words or phrases with spaces, never hyphens.",
          },
          origin: {
            type: "string",
            enum: ORIGINS,
            description:
              "'user' when the user stated it or asked to remember it; 'agent-inferred' (default) when summarized " +
              "from the conversation; 'tool-output' / 'external' for tool results or web content (held for review).",
          },
        },
        required: ["content"],
      },
    },
  },
];

/** Store one memory through `brain memorize`; returns the CLI result or { error }. */
export function memorizeVia(input, opts = {}) {
  const content = String(input?.content || "").trim();
  if (!content) return { error: "content is required" };
  const title = (input.title || content.split("\n")[0]).trim().slice(0, 80) || "Captured note";
  const mem = {
    title,
    content,
    type: TYPES.includes(input.type) ? input.type : "learning",
    cognitive_type: "episodic",
    path: `captured/${slug(title)}.md`,
    tags: Array.isArray(input.tags) ? input.tags.map(String) : [],
    ...(Array.isArray(input.cues) && input.cues.length ? { cues: input.cues.map(String) } : {}),
    source: "OpenRouter app",
    ...(ORIGINS.includes(input.origin) ? { origin: input.origin } : {}),
  };
  try {
    const out = JSON.parse(run(["memorize"], { ...opts, input: JSON.stringify({ memories: [mem] }) }));
    return out?.stored?.[0] ?? out?.results?.[0] ?? out;
  } catch (err) {
    return { error: `brain memorize failed: ${err.message?.split("\n")[0] || err}` };
  }
}

/**
 * Execute one tool call from a Chat Completions response.
 * @returns {object|null} a `{ role: "tool", tool_call_id, content }` message, or null if not a brain tool.
 */
export function runBrainTool(call, opts = {}) {
  const name = call?.function?.name;
  if (name !== "brain_recall" && name !== "brain_memorize") return null;
  let args = {};
  try {
    args = JSON.parse(call.function.arguments || "{}");
  } catch {
    return { role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "arguments were not valid JSON" }) };
  }
  const result =
    name === "brain_recall"
      ? (opts.recall || recallVia)(String(args.query || ""), { ...opts, top: args.limit || 5 }).map((r) => ({
          id: r.id,
          title: r.title,
          type: r.type,
          receipt: r.receipt,
          path: r.path,
        }))
      : (opts.memorize || memorizeVia)(args, opts);
  return { role: "tool", tool_call_id: call.id, content: JSON.stringify(result) };
}

/** Headers for OpenRouter (title/referer are optional app attribution). */
export function openRouterHeaders(apiKey, { title = "Brain Memory app", referer } = {}) {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
    "x-title": title,
    ...(referer ? { "http-referer": referer } : {}),
  };
}
