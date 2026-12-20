/**
 * Pi extension (integrations/pi/extension/index.js), driven through a stand-in
 * for Pi's ExtensionAPI. The hook scripts it runs are the real ones, as child
 * processes, against a throwaway brain.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import brainMemory from "../extension/index.js";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { initializeBrain } = require(path.join(ROOT, "src", "installer.js"));

let tmpBase;
let brainDir;
let env;

/** A stand-in for Pi: collects the handlers and fires events at them. */
function fakePi() {
  const handlers = new Map();
  return {
    on(name, handler) { handlers.set(name, handler); },
    names: () => [...handlers.keys()],
    fire: (name, event, ctx) => handlers.get(name)(event, ctx),
  };
}

function ctxFor(sessionId, { cwd = "/work/billing-service", branch = [] } = {}) {
  return {
    cwd,
    sessionManager: { getSessionId: () => sessionId, getSessionFile: () => `/sessions/${sessionId}.jsonl`, getBranch: () => branch },
  };
}

function load(options = {}) {
  const pi = fakePi();
  const warnings = [];
  brainMemory(pi, { env, node: process.execPath, warn: (m) => warnings.push(m), ...options });
  return { pi, warnings };
}

before(() => {
  tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "brain-pi-"));
  brainDir = path.join(tmpBase, ".brain");
  initializeBrain(tmpBase);
  env = { ...process.env, BRAIN_DIR: brainDir };
  for (const key of ["BRAIN_AGENT", "BRAIN_HOOKS_DIR", "BRAIN_SESSION_ID"]) delete env[key];
  execFileSync(process.execPath, [path.join(ROOT, "bin", "memorize.js")], {
    env,
    input: JSON.stringify({
      memories: [{
        title: "Invoice rounding uses banker's rounding",
        type: "decision",
        cognitive_type: "semantic",
        path: "professional/projects/billing-service/invoice-rounding.md",
        tags: ["billing-service", "invoice rounding"],
        salience: 0.7,
        confidence: 0.9,
        origin: "user",
        encoding_context: { project: "billing-service", topics: ["invoices"], task_type: "implementing" },
        content: "# Invoice rounding\n\nInvoice totals in the billing service are rounded with banker's rounding, to match the ledger export.",
      }],
    }),
    stdio: ["pipe", "pipe", "pipe"],
  });
});

after(() => {
  fs.rmSync(tmpBase, { recursive: true, force: true });
});

describe("Pi extension", () => {
  it("registers the three events and nothing else", () => {
    const { pi } = load();
    assert.deepEqual(pi.names().sort(), ["agent_end", "before_agent_start", "session_shutdown"]);
  });

  it("does nothing when handed something that is not Pi's API", () => {
    assert.equal(brainMemory(undefined), undefined);
    assert.equal(brainMemory({}), undefined);
  });

  it("first prompt: the session block and the matching memory, as one hidden message", async () => {
    const { pi, warnings } = load();
    const result = await pi.fire(
      "before_agent_start",
      { messageType: "user", prompt: "How does invoice rounding work in the billing service?" },
      ctxFor("sess-first"),
    );
    assert.deepEqual(warnings, []);
    assert.equal(result.message.customType, "brain-memory");
    assert.equal(result.message.display, false);
    assert.deepEqual(result.message.details, { sessionStart: true });
    const text = result.message.content;
    assert.match(text, /<brain-session-context>/);
    assert.match(text, /◉ Brain active — 1 memories/);
    assert.match(text, /project: "billing-service"/);
    assert.match(text, /\/skill:brain-memorize/, "Pi's own way of naming skills");
    assert.match(text, /<brain-context>/);
    assert.match(text, /◉ memory: "Invoice rounding uses banker's rounding"/);
    assert.ok(text.indexOf("<brain-session-context>") < text.indexOf("<brain-context>"), "session block first");
  });

  it("later prompts: recall only, and nothing at all for an unrelated prompt", async () => {
    const { pi } = load();
    const ctx = ctxFor("sess-later");
    await pi.fire("before_agent_start", { messageType: "user", prompt: "hello there, good morning to you" }, ctx);

    const related = await pi.fire(
      "before_agent_start", { messageType: "user", prompt: "Remind me about invoice rounding in billing" }, ctx);
    assert.doesNotMatch(related.message.content, /<brain-session-context>/);
    assert.match(related.message.content, /Invoice rounding uses banker's rounding/);
    assert.deepEqual(related.message.details, { sessionStart: false });

    const unrelated = await pi.fire(
      "before_agent_start", { messageType: "user", prompt: "What is the capital city of Australia?" }, ctx);
    assert.equal(unrelated, undefined);
  });

  it("a resumed session that already holds the block does not get it again", async () => {
    const { pi } = load();
    const branch = [
      { type: "message" },
      { type: "custom_message", customType: "brain-memory", content: "<brain-session-context>…", display: false },
    ];
    const result = await pi.fire(
      "before_agent_start",
      { messageType: "user", prompt: "What is the capital city of Australia?" },
      ctxFor("sess-resumed", { branch }),
    );
    assert.equal(result, undefined);
  });

  it("a run another extension started adds nothing", async () => {
    const { pi } = load();
    const result = await pi.fire(
      "before_agent_start", { messageType: "custom", message: { customType: "other" } }, ctxFor("sess-custom"));
    assert.equal(result, undefined);
  });

  it("a reply citing a memory brain never showed is reported on the next prompt", async () => {
    const { pi } = load();
    const ctx = ctxFor("sess-cite");
    await pi.fire("before_agent_start", { messageType: "user", prompt: "What is the capital city of Australia?" }, ctx);
    await pi.fire("agent_end", {
      messages: [
        { role: "user", content: "What is the capital city of Australia?" },
        { role: "assistant", content: [{ type: "text", text: "Canberra.\n\n◉ memory: \"A memory that does not exist\" (decision, 2d ago)" }] },
      ],
    }, ctx);
    const next = await pi.fire(
      "before_agent_start", { messageType: "user", prompt: "Remind me about invoice rounding in billing" }, ctx);
    assert.match(next.message.content, /<brain-citation-check>/);
    assert.match(next.message.content, /A memory that does not exist/);
  });

  it("a reply without receipts starts no process", async () => {
    let spawned = 0;
    const { pi } = load({ spawnImpl: () => { spawned++; throw new Error("should not run"); } });
    await pi.fire("agent_end", { messages: [{ role: "assistant", content: "Plain answer." }] }, ctxFor("sess-plain"));
    assert.equal(spawned, 0);
  });

  it("session end: one boundary record, none for a reload or a session nothing was said in", async () => {
    const { pi } = load();
    const read = () => JSON.parse(fs.readFileSync(path.join(brainDir, "contexts.json"), "utf8")).sessions
      .filter((s) => s.session_id.endsWith("-sess-end"));
    const ctx = ctxFor("sess-end");

    await pi.fire("session_shutdown", { reason: "quit" }, ctx);
    assert.equal(read().length, 0, "no prompt was sent in it");

    await pi.fire("before_agent_start", { messageType: "user", prompt: "What is the capital city of Australia?" }, ctx);
    await pi.fire("session_shutdown", { reason: "reload" }, ctx);
    assert.equal(read().length, 0, "a reload keeps the session");

    await pi.fire("session_shutdown", { reason: "quit" }, ctx);
    const entries = read();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].project, "billing-service");
  });

  it("memories the agent stores from Pi's shell are labelled pi", () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, "bin", "memorize.js")], {
      env: { ...env, PI_SESSION_ID: "sess-label", CLAUDECODE: "", CLAUDE_CODE_ENTRYPOINT: "", CODEX_HOME: "", CODEX_SANDBOX: "", GEMINI_CLI: "", GEMINI_CLI_VERSION: "", OPENCODE: "", OPENCODE_BIN: "" },
      input: JSON.stringify({ memories: [{
        title: "Stored from Pi", type: "observation", cognitive_type: "episodic",
        path: "professional/projects/billing-service/stored-from-pi.md", tags: ["billing-service"],
        origin: "agent-inferred", content: "# Stored from Pi\n\nA note written while testing the Pi extension.",
      }] }),
      encoding: "utf8",
    });
    const stored = JSON.parse(out).stored[0];
    const file = fs.readFileSync(path.join(brainDir, stored.path), "utf8");
    assert.match(file, /agent: "?pi"?/);
  });

  it("offers the package's own brain command only when none is installed", () => {
    const empty = path.join(tmpBase, "empty-bin");
    fs.mkdirSync(empty, { recursive: true });
    const none = { ...env, PATH: empty };
    load({ env: none });
    assert.equal(none.PATH, [empty, path.join(ROOT, "bin")].join(path.delimiter), "added last, so an installed brain wins");

    const withBrain = path.join(tmpBase, "has-brain");
    fs.mkdirSync(withBrain, { recursive: true });
    fs.writeFileSync(path.join(withBrain, process.platform === "win32" ? "brain.cmd" : "brain"), "");
    const have = { ...env, PATH: withBrain };
    load({ env: have });
    assert.equal(have.PATH, withBrain);
  });

  it("the package manifest points Pi at files the package ships", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    assert.ok(pkg.keywords.includes("pi-package"), "eligible for Pi's package gallery");
    const shipped = (file) => pkg.files.some((entry) => `${file}/`.startsWith(entry.replace(/\/?$/, "/")));
    for (const entry of [...pkg.pi.extensions, ...pkg.pi.skills]) {
      const file = entry.replace(/^\.\//, "");
      assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} exists`);
      assert.ok(shipped(file), `${file} is in "files"`);
    }
    assert.ok(fs.existsSync(path.join(ROOT, pkg.pi.skills[0], "SKILL.md")));
    // The extension reaches the hooks and the CLI from inside the package.
    for (const entry of ["hooks/", "bin/"]) assert.ok(pkg.files.includes(entry));
  });

  it("fails soft: no package, a hook that never answers, a hook that prints garbage", async () => {
    const event = { messageType: "user", prompt: "Remind me about invoice rounding in billing" };

    const missing = load({ hooksDir: path.join(tmpBase, "nowhere"), env: { ...env, BRAIN_HOOKS_DIR: path.join(tmpBase, "nowhere") } });
    // The repository's own hooks folder is still found from the file's location.
    assert.ok(await missing.pi.fire("before_agent_start", event, ctxFor("sess-soft-1")));

    const hanging = () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stdin = Object.assign(new EventEmitter(), { end() {} });
      child.kill = () => {};
      return child;
    };
    const slow = load({ spawnImpl: hanging, timeouts: { "session-start": 20, "prompt-recall": 20 } });
    assert.equal(await slow.pi.fire("before_agent_start", event, ctxFor("sess-soft-2")), undefined);
    assert.equal(slow.warnings.length, 2);
    assert.match(slow.warnings[0], /session-start skipped \(timed out/);

    const garbage = () => {
      const child = hanging();
      setImmediate(() => { child.stdout.emit("data", Buffer.from("not json")); child.emit("close", 0); });
      return child;
    };
    const bad = load({ spawnImpl: garbage });
    assert.equal(await bad.pi.fire("before_agent_start", event, ctxFor("sess-soft-3")), undefined);

    const thrower = load({ spawnImpl: () => { throw new Error("spawn ENOENT"); } });
    assert.equal(await thrower.pi.fire("before_agent_start", event, ctxFor("sess-soft-4")), undefined);
    assert.match(thrower.warnings[0], /spawn ENOENT/);
  });

  it("an installed copy finds the package through brain-root.json", async () => {
    const dest = path.join(tmpBase, "agent", "extensions", "brain-memory");
    fs.mkdirSync(dest, { recursive: true });
    for (const file of ["index.js", "package.json"]) {
      fs.copyFileSync(path.join(ROOT, "integrations", "pi", "extension", file), path.join(dest, file));
    }
    fs.writeFileSync(path.join(dest, "brain-root.json"), JSON.stringify({ root: ROOT }));
    const installed = (await import(pathToFileURL(path.join(dest, "index.js")).href)).default;
    const pi = fakePi();
    const warnings = [];
    installed(pi, { env, node: process.execPath, warn: (m) => warnings.push(m) });
    const result = await pi.fire(
      "before_agent_start", { messageType: "user", prompt: "Remind me about invoice rounding in billing" }, ctxFor("sess-installed"));
    assert.deepEqual(warnings, []);
    assert.match(result.message.content, /<brain-session-context>/);

    // Without the file, and away from the repository, there is no package to run: one warning, no error.
    fs.rmSync(path.join(dest, "brain-root.json"));
    const lost = (await import(`${pathToFileURL(path.join(dest, "index.js")).href}?lost`)).default;
    const pi2 = fakePi();
    const warnings2 = [];
    lost(pi2, { env, warn: (m) => warnings2.push(m) });
    const ctx = ctxFor("sess-lost");
    assert.equal(await pi2.fire("before_agent_start", { messageType: "user", prompt: "Remind me about invoice rounding" }, ctx), undefined);
    await pi2.fire("before_agent_start", { messageType: "user", prompt: "Remind me about invoice rounding" }, ctx);
    assert.equal(warnings2.length, 1);
    assert.match(warnings2[0], /brain --pi/);
  });
});
