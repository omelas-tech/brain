/**
 * The Grok Build (Cursor) plugin's hooks: the hooks.json shape Grok Build
 * documents for plugins, the session-start reply (`additional_context`), the
 * session-end entry, fail-soft paths, and a run of the real scripts as child
 * processes against a throwaway brain. No Grok Build needed.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resetUnavailableWarnings } from "../hooks/lib/brain-exec.mjs";
import { AGENT_LABEL, handleSessionStart, parseHookInput, projectFromInput } from "../hooks/session-start.mjs";
import { handleSessionEnd } from "../hooks/session-end.mjs";

const plugin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.join(plugin, "..", "..");

function execMock(respond) {
  const calls = [];
  const impl = (file, args, opts, callback) => {
    calls.push({ file, args, opts });
    process.nextTick(() => respond(callback));
    return { stdin: { on() {}, write() {}, end() {} } };
  };
  return { calls, impl };
}

const PAYLOAD = {
  memory_count: 12,
  pinned: [{ id: "mem-1", title: "Ship on main", content: "Commit directly to main.", receipt: '◉ memory: "Ship on main" (decision, 2mo ago)' }],
  skills_index: [],
  context_recall: [{ id: "mem-2", title: "API pagination decision", type: "decision", score: 0.8, receipt: '◉ memory: "API pagination decision" (decision, 3d ago)' }],
  due_for_review: 0,
  low_confidence_alerts: [],
  budget: { max_injection_tokens: 1200 },
};
const INPUT = {
  session_id: "c-123", conversation_id: "c-123", hook_event_name: "sessionStart",
  workspace_roots: ["/home/u/code/my-proj/"], is_background_agent: false, composer_mode: "agent",
};
const WITH_BRAIN = { existsSync: () => true };

test("hooks.json follows the plugin hook format: version 1, relative commands that exist", () => {
  const config = JSON.parse(fs.readFileSync(path.join(plugin, "hooks", "hooks.json"), "utf8"));
  assert.equal(config.version, 1);
  assert.deepEqual(Object.keys(config.hooks), ["sessionStart", "sessionEnd"]);
  for (const entries of Object.values(config.hooks)) {
    assert.equal(entries.length, 1);
    const match = /^node \.\/(hooks\/[a-z-]+\.mjs)$/.exec(entries[0].command);
    assert.ok(match, entries[0].command);
    assert.ok(fs.existsSync(path.join(plugin, match[1])), `${match[1]} exists`);
    assert.ok(entries[0].timeout > 0 && entries[0].timeout <= 30, "timeout in seconds");
  }
});

test("lib/ is the Copilot plugin's lib/, byte for byte", () => {
  for (const file of fs.readdirSync(path.join(plugin, "hooks", "lib"))) {
    assert.equal(
      fs.readFileSync(path.join(plugin, "hooks", "lib", file), "utf8"),
      fs.readFileSync(path.join(repo, "integrations", "copilot", "plugin", "hooks", "lib", file), "utf8"),
      `${file} differs from integrations/copilot/plugin/hooks/lib/${file}`,
    );
  }
});

test("session start: runs brain session-start for the workspace and replies with additional_context", async () => {
  resetUnavailableWarnings();
  const { calls, impl } = execMock((callback) => callback(null, JSON.stringify(PAYLOAD), ""));
  const warnings = [];
  const output = await handleSessionStart(INPUT, {
    env: {}, homedir: "/fake/home", fsImpl: WITH_BRAIN, execFileImpl: impl, warn: (m) => warnings.push(m),
  });
  assert.deepEqual(calls[0].args, ["session-start", "--project", "my-proj"]);
  assert.equal(calls[0].opts.env.BRAIN_AGENT, AGENT_LABEL);
  assert.deepEqual(Object.keys(output), ["additional_context"]);
  assert.match(output.additional_context, /Ship on main/);
  assert.match(output.additional_context, /◉ memory: "API pagination decision" \(decision, 3d ago\)/);
  assert.deepEqual(warnings, []);
});

test("session start: an explicit BRAIN_AGENT wins, and the project falls back to CURSOR_PROJECT_DIR", async () => {
  const { calls, impl } = execMock((callback) => callback(null, JSON.stringify(PAYLOAD), ""));
  await handleSessionStart({}, {
    env: { BRAIN_AGENT: "custom", CURSOR_PROJECT_DIR: "/w/other-proj" }, homedir: "/h", fsImpl: WITH_BRAIN, execFileImpl: impl, warn: () => {},
  });
  assert.equal(calls[0].opts.env.BRAIN_AGENT, "custom");
  assert.deepEqual(calls[0].args, ["session-start", "--project", "other-proj"]);
  assert.equal(projectFromInput({ workspace_roots: [42, ""] }, {}, "/tmp/fallback"), "fallback");
  assert.deepEqual(parseHookInput("not json"), {});
});

test("session start: no brain, an empty brain, a missing binary and bad output all reply {}", async () => {
  resetUnavailableWarnings();
  let spawned = 0;
  const count = execMock((callback) => { spawned++; callback(null, "{}", ""); });
  assert.deepEqual(await handleSessionStart(INPUT, { env: {}, homedir: "/h", fsImpl: { existsSync: () => false }, execFileImpl: count.impl }), {});
  assert.equal(spawned, 0, "no brain: the CLI is not run");

  const empty = execMock((callback) => callback(null, JSON.stringify({ memory_count: 0, pinned: [], skills_index: [], context_recall: [] }), ""));
  assert.deepEqual(await handleSessionStart(INPUT, { env: {}, homedir: "/h", fsImpl: WITH_BRAIN, execFileImpl: empty.impl, warn: () => {} }), {});

  const warnings = [];
  const missing = execMock((callback) => callback(Object.assign(new Error("spawn brain ENOENT"), { code: "ENOENT" }), "", ""));
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await handleSessionStart(INPUT, { env: {}, homedir: "/h", fsImpl: WITH_BRAIN, execFileImpl: missing.impl, warn: (m) => warnings.push(m) }), {});
  }
  assert.equal(warnings.length, 1, "a missing brain binary is reported once");

  const junk = execMock((callback) => callback(null, "not json", ""));
  assert.deepEqual(await handleSessionStart(INPUT, { env: {}, homedir: "/h", fsImpl: WITH_BRAIN, execFileImpl: junk.impl, warn: () => {} }), {});
});

test("session end: appends one entry with the session id, project and start time", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-cursor-"));
  try {
    const now = new Date("2026-12-19T12:00:00.000Z");
    assert.deepEqual(handleSessionEnd({ ...INPUT, reason: "user_close", duration_ms: 60000 }, { env: { BRAIN_DIR: dir }, now }), {});
    const { sessions } = { sessions: JSON.parse(fs.readFileSync(path.join(dir, "contexts.json"), "utf8")) };
    const list = Array.isArray(sessions) ? sessions : sessions.sessions;
    assert.equal(list.length, 1);
    assert.match(list[0].session_id, /-c-123$/);
    assert.equal(list[0].project, "my-proj");
    assert.equal(list[0].started, "2026-12-19T11:59:00.000Z");
    assert.equal(list[0].ended, "2026-12-19T12:00:00.000Z");

    const gone = path.join(dir, "nope");
    assert.deepEqual(handleSessionEnd(INPUT, { env: { BRAIN_DIR: gone } }), {});
    assert.ok(!fs.existsSync(gone), "never creates a brain");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the scripts run as Grok Build runs them: from the plugin folder, JSON in, JSON out", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-cursor-e2e-"));
  try {
    const brain = path.join(repo, "bin", "brain.js");
    const env = { ...process.env, BRAIN_DIR: path.join(dir, "brain"), BRAIN_AGENT: "" };
    execFileSync(process.execPath, [brain, "init"], { env, stdio: "pipe" });
    execFileSync(process.execPath, [brain, "memorize"], {
      env, stdio: "pipe",
      input: JSON.stringify({ memories: [{
        title: "Orders service installs with pnpm", type: "decision", path: "professional/projects/my-proj",
        content: "The orders service installs packages with pnpm.", tags: ["pnpm"], origin: "user",
        encoding_context: { project: "my-proj" },
      }] }),
    });
    // A `brain` on PATH for the hook, as a global install provides.
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "brain"), `#!/bin/sh\nexec "${process.execPath}" "${brain}" "$@"\n`, { mode: 0o755 });
    const hookEnv = { ...env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const run = (script, input) => execFileSync(process.execPath, [`./hooks/${script}`], {
      cwd: plugin, env: hookEnv, input: JSON.stringify(input), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    });

    const started = JSON.parse(run("session-start.mjs", INPUT));
    assert.match(started.additional_context, /Orders service installs with pnpm/);
    assert.deepEqual(JSON.parse(run("session-end.mjs", { ...INPUT, reason: "completed", duration_ms: 1000 })), {});
    assert.match(fs.readFileSync(path.join(dir, "brain", "contexts.json"), "utf8"), /c-123/);
    assert.deepEqual(JSON.parse(execFileSync(process.execPath, ["./hooks/session-start.mjs"], {
      cwd: plugin, env: hookEnv, input: "garbage", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    })).additional_context !== undefined, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, { skip: process.platform === "win32" });
