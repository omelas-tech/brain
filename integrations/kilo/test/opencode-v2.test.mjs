/**
 * OpenCode 2 entrypoint (`setup(ctx)`) with a mocked plugin context: which
 * hooks are registered, notes carried as message metadata and added to the
 * outgoing request only, one session block per session, subagent exclusion,
 * session-boundary events, fail-soft registration, and the OpenCode 1 guard.
 */

import assert from "node:assert/strict";
import test from "node:test";

import descriptor from "../plugin/brain-memory.js";

const SESSION_START = {
  memory_count: 12,
  pinned: [{ id: "mem-1", title: "Ship on main", content: "No PRs.", receipt: '◉ memory: "Ship on main" (decision, 2mo ago)' }],
  skills_index: [],
  context_recall: [],
  budget: { max_injection_tokens: 1200 },
};
const RECALL = [{ id: "mem-9", title: "Use pnpm", excerpt: "Installs use pnpm.", receipt: '◉ memory: "Use pnpm" (decision, 3d ago)' }];

function makeContext({ sessions = {}, fsFiles = {}, events = [], options = {}, omit = [] } = {}) {
  const calls = [];
  const warnings = [];
  const hooks = {};
  const files = { ...fsFiles };
  const fsImpl = {
    existsSync: () => true,
    readFileSync: (file) => {
      const name = String(file).split("/").pop();
      if (!(name in files)) throw new Error("ENOENT");
      return files[name];
    },
    writeFileSync: (file, content) => { files[String(file).split("/").pop().replace(/\.\d+\.tmp$/, "")] = content; },
    renameSync: () => {},
  };
  const execFileImpl = (file, args, opts, callback) => {
    calls.push({ args, env: opts.env });
    process.nextTick(() => callback(null, JSON.stringify(args[0] === "recall" ? RECALL : SESSION_START), ""));
  };
  let signal;
  const ctx = {
    app: { version: "2.6.4" },
    location: { directory: "/home/u/code/my-proj", project: { id: "p1", directory: "/home/u/code/my-proj" } },
    options: { env: {}, homedir: "/fake/home", fsImpl, execFileImpl, warn: (message) => warnings.push(message), fileUrl: "/x/.opencode/plugins/brain-memory.js", ...options },
    session: {
      hook: async (name, callback) => { hooks[`session.${name}`] = callback; return { dispose: async () => {} }; },
      get: async ({ sessionID }) => {
        if (!(sessionID in sessions)) throw new Error("not found");
        return sessions[sessionID];
      },
    },
    shell: { hook: async (name, callback) => { hooks[`shell.${name}`] = callback; return { dispose: async () => {} }; } },
    event: {
      subscribe: (input) => {
        signal = input.signal;
        ctx.subscribedTypes = input.types;
        return (async function* () { for (const event of events) yield event; })();
      },
    },
  };
  for (const domain of omit) delete ctx[domain];
  return { ctx, hooks, calls, warnings, files, signal: () => signal };
}

const promptEvent = (sessionID, text, metadata) => ({
  sessionID, messageID: `msg-${text.length}`, prompt: { text, files: [] }, delivery: "steer", ...(metadata ? { metadata } : {}),
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test("descriptor carries both entrypoints: server (Kilo, OpenCode 1) and setup (OpenCode 2)", () => {
  assert.equal(descriptor.id, "brain-memory");
  assert.equal(typeof descriptor.server, "function");
  assert.equal(typeof descriptor.setup, "function");
});

test("setup registers the prompt, context and shell hooks and returns a cleanup that ends the event stream", async () => {
  const { ctx, hooks, signal, warnings } = makeContext();
  const cleanup = await descriptor.setup(ctx);
  assert.deepEqual(Object.keys(hooks).sort(), ["session.context", "session.prompt", "shell.create.before"]);
  assert.equal(typeof cleanup, "function");
  assert.equal(signal().aborted, false);
  cleanup();
  assert.equal(signal().aborted, true);
  assert.deepEqual(warnings, []);
});

test("first prompt: session block and recall go into metadata, the user's text is untouched", async () => {
  const { ctx, hooks, calls } = makeContext({ sessions: { "ses-1": { id: "ses-1" } } });
  await descriptor.setup(ctx);
  const event = promptEvent("ses-1", "Which package manager does this project use?", { source: "cli" });
  await hooks["session.prompt"](event);

  assert.equal(event.prompt.text, "Which package manager does this project use?");
  assert.equal(event.metadata.source, "cli", "existing metadata is kept");
  const { notes } = event.metadata.brain_memory;
  assert.equal(notes.length, 2);
  assert.match(notes[0], /Brain memory — session context/);
  assert.match(notes[1], /Brain recall for this message/);
  assert.deepEqual(calls[0].args, ["session-start", "--project", "my-proj"]);
  assert.deepEqual(calls[1].args.slice(0, 2), ["recall", "Which package manager does this project use?"]);
  assert.equal(calls[1].env.BRAIN_AGENT, "opencode");
  assert.equal(calls[1].env.BRAIN_SESSION_ID, "ses-1");
});

test("second prompt of the same session gets recall only", async () => {
  const { ctx, hooks } = makeContext({ sessions: { "ses-1": { id: "ses-1" } } });
  await descriptor.setup(ctx);
  await hooks["session.prompt"](promptEvent("ses-1", "Which package manager does this project use?"));
  const second = promptEvent("ses-1", "And for the release build step?");
  await hooks["session.prompt"](second);
  assert.equal(second.metadata.brain_memory.notes.length, 1);
  assert.match(second.metadata.brain_memory.notes[0], /Brain recall for this message/);
});

test("a short acknowledgement after the first prompt stores no metadata", async () => {
  const { ctx, hooks } = makeContext({ sessions: { "ses-1": { id: "ses-1" } } });
  await descriptor.setup(ctx);
  await hooks["session.prompt"](promptEvent("ses-1", "Which package manager does this project use?"));
  const ack = promptEvent("ses-1", "ok");
  await hooks["session.prompt"](ack);
  assert.equal(ack.metadata, undefined);
});

test("a session an earlier process already recorded does not get the session block again", async () => {
  const recorded = JSON.stringify([{ session_id: "20261219203245-ses-1", started: "2026-12-19T20:32:45.000Z" }]);
  const { ctx, hooks, calls } = makeContext({ sessions: { "ses-1": { id: "ses-1" } }, fsFiles: { "contexts.json": recorded } });
  await descriptor.setup(ctx);
  const event = promptEvent("ses-1", "And for the release build step?");
  await hooks["session.prompt"](event);
  assert.equal(calls.some((call) => call.args[0] === "session-start"), false);
  assert.equal(event.metadata.brain_memory.notes.length, 1);
});

test("subagent sessions get nothing", async () => {
  const { ctx, hooks, calls } = makeContext({ sessions: { child: { id: "child", parentID: "ses-1" } } });
  await descriptor.setup(ctx);
  const event = promptEvent("child", "Search the repository for the build script");
  await hooks["session.prompt"](event);
  assert.equal(event.metadata, undefined);
  assert.equal(calls.length, 0);
});

test("context hook adds stored notes after that message's own text, in the request only", async () => {
  const { ctx, hooks } = makeContext();
  await descriptor.setup(ctx);
  const first = { id: "m1", role: "user", content: [{ type: "text", text: "question one" }], metadata: { brain_memory: { notes: ["NOTE-A", "NOTE-B"] } } };
  const reply = { id: "m2", role: "assistant", content: [{ type: "text", text: "answer" }], metadata: { brain_memory: { notes: ["NOT-FOR-ASSISTANT"] } } };
  const plain = { id: "m3", role: "user", content: [{ type: "text", text: "question two" }] };
  const event = { sessionID: "ses-1", agent: "build", system: [], messages: [first, reply, plain], tools: {}, options: {} };
  hooks["session.context"](event);

  assert.deepEqual(event.messages[0].content.map((part) => part.text), ["question one", "\n\nNOTE-A", "\n\nNOTE-B"]);
  assert.equal(first.content.length, 1, "the stored message object is not mutated");
  assert.equal(event.messages[1], reply);
  assert.equal(event.messages[2], plain);
  assert.equal(event.system.length, 0, "nothing goes into the system prompt");
});

test("context hook ignores malformed metadata and never throws", async () => {
  const { ctx, hooks, warnings } = makeContext();
  await descriptor.setup(ctx);
  const event = {
    messages: [
      null,
      { role: "user", content: "a string" , metadata: { brain_memory: { notes: ["x"] } } },
      { role: "user", content: [{ type: "text", text: "q" }], metadata: { brain_memory: { notes: [1, "", null, { a: 1 }] } } },
      { role: "user", content: [{ type: "text", text: "q" }], metadata: { brain_memory: "nope" } },
    ],
  };
  hooks["session.context"](event);
  hooks["session.context"](null);
  hooks["session.context"]({});
  assert.equal(event.messages[2].content.length, 1);
  assert.deepEqual(warnings, []);
});

test("shell hook labels agent shell commands with BRAIN_AGENT=opencode and respects an existing label", async () => {
  const { ctx, hooks } = makeContext();
  await descriptor.setup(ctx);
  const event = { command: "ls", cwd: "/x", timeout: 1, shell: "sh", env: {} };
  hooks["shell.create.before"](event);
  assert.equal(event.env.BRAIN_AGENT, "opencode");
  const preset = { env: { BRAIN_AGENT: "custom" } };
  hooks["shell.create.before"](preset);
  assert.equal(preset.env.BRAIN_AGENT, "custom");
  hooks["shell.create.before"]({});
});

test("turn-end events record one boundary per top-level session and skip subagents", async () => {
  const events = [
    { type: "session.execution.succeeded", data: { sessionID: "ses-1" } },
    { type: "session.execution.succeeded", data: { sessionID: "child" } },
    { type: "session.execution.failed", data: { sessionID: "ses-1" } },
    { type: "session.text.delta", data: { sessionID: "ses-2" } },
    { type: "session.deleted", data: { sessionID: "ses-3" } },
  ];
  const { ctx, files } = makeContext({ events, sessions: { "ses-1": { id: "ses-1" }, child: { id: "child", parentID: "ses-1" } } });
  await descriptor.setup(ctx);
  await settle();
  assert.ok(ctx.subscribedTypes.includes("session.execution.succeeded"));
  const sessions = JSON.parse(files["contexts.json"]);
  assert.deepEqual(sessions.map((entry) => entry.session_id.replace(/^\d+-/, "")), ["ses-1", "ses-3"]);
  assert.equal(sessions[0].project, "my-proj");
});

test("a boundary written after a restart keeps the recorded session id and start time", async () => {
  const recorded = JSON.stringify([{ session_id: "20261219203245-ses-1", started: "2026-12-19T20:32:45.000Z", ended: "2026-12-19T20:32:46.000Z" }]);
  const { ctx, files } = makeContext({
    events: [{ type: "session.execution.succeeded", data: { sessionID: "ses-1" } }],
    sessions: { "ses-1": { id: "ses-1" } },
    fsFiles: { "contexts.json": recorded },
  });
  await descriptor.setup(ctx);
  await settle();
  const sessions = JSON.parse(files["contexts.json"]);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].session_id, "20261219203245-ses-1");
  assert.equal(sessions[0].started, "2026-12-19T20:32:45.000Z");
  assert.notEqual(sessions[0].ended, "2026-12-19T20:32:46.000Z");
});

test("a missing domain warns once for that hook and leaves the others registered", async () => {
  const { ctx, hooks, warnings } = makeContext({ omit: ["shell"] });
  await descriptor.setup(ctx);
  assert.equal(typeof hooks["session.prompt"], "function");
  assert.equal(typeof hooks["session.context"], "function");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /shell hook not registered/);
});

test("a missing brain binary warns once and stores nothing", async () => {
  const { ctx, hooks, warnings } = makeContext({
    sessions: { "ses-1": { id: "ses-1" } },
    options: { execFileImpl: (file, args, opts, callback) => process.nextTick(() => callback(Object.assign(new Error("nope"), { code: "ENOENT" }), "", "")) },
  });
  await descriptor.setup(ctx);
  const event = promptEvent("ses-1", "Which package manager does this project use?");
  await hooks["session.prompt"](event);
  await hooks["session.prompt"](promptEvent("ses-1", "And for the release build step?"));
  assert.equal(event.metadata, undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /brain CLI not found/);
});

test("called with an OpenCode 1 plugin input, setup registers nothing and returns empty hooks", async () => {
  const warnings = [];
  const result = await descriptor.setup({ directory: "/x/proj", worktree: "/x/proj", client: {}, project: {} }, { warn: (m) => warnings.push(m) });
  assert.deepEqual(result, {});
  assert.deepEqual(await descriptor.setup(), {});
  assert.deepEqual(warnings, []);
});
