/**
 * The npm package `opencode-brain-memory`, tested as it is published: the
 * package is packed, unpacked into a temp folder and imported by its name
 * from there, the way OpenCode's own install resolves it.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(here, "../plugin");
const sourceFile = path.resolve(here, "../../kilo/plugin/brain-memory.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-brain-memory-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const packed = JSON.parse(
  execFileSync("npm", ["pack", "--json", "--pack-destination", tmp], { cwd: packageDir, encoding: "utf8" }),
)[0];
const installed = path.join(tmp, "node_modules", "opencode-brain-memory");
fs.mkdirSync(installed, { recursive: true });
execFileSync("tar", ["xzf", path.join(tmp, packed.filename), "-C", installed, "--strip-components=1"]);

const manifest = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
const entry = (subpath) => pathToFileURL(path.join(installed, manifest.exports[subpath])).href;
const plugin = (await import(entry("."))).default;

const quiet = () => ({ env: {}, homedir: "/fake/home", fsImpl: { existsSync: () => false }, warn: () => {}, registry: {} });

test("the tarball holds the entry, the plugin, the readme and nothing else", () => {
  assert.deepEqual(packed.files.map((file) => file.path).sort(), ["README.md", "brain-memory.js", "index.js", "package.json"]);
  assert.equal(manifest.name, "opencode-brain-memory");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.dependencies, undefined, "no dependencies to install");
});

test("the packed plugin is the shared plugin file, byte for byte", () => {
  assert.equal(fs.readFileSync(path.join(installed, "brain-memory.js"), "utf8"), fs.readFileSync(sourceFile, "utf8"));
});

test("packing leaves no copy behind in the repository", () => {
  assert.equal(fs.existsSync(path.join(packageDir, "brain-memory.js")), false);
});

test("the default export is the only export and carries both interfaces", async () => {
  const module = await import(entry("."));
  assert.deepEqual(Object.keys(module), ["default"]);
  assert.equal(plugin.id, "brain-memory");
  assert.equal(typeof plugin.server, "function");
  assert.equal(typeof plugin.setup, "function");
  assert.equal((await import(entry("./server"))).default, plugin, "./server is the same entry");
});

test("OpenCode 1: server returns the hooks and labels commands as opencode", async () => {
  const hooks = await plugin.server({ worktree: "/x/proj" }, quiet());
  assert.deepEqual(Object.keys(hooks).sort(), ["chat.message", "event", "shell.env"]);
  const output = { env: {} };
  await hooks["shell.env"]({ cwd: "/x/proj" }, output);
  assert.equal(output.env.BRAIN_AGENT, "opencode", "the package cache path does not decide the host");
});

test("OpenCode 1: server works with no options, and setup stays out of its way", async () => {
  assert.equal(typeof (await plugin.server({ worktree: "/x/proj" })) , "object");
  assert.deepEqual(await plugin.setup({ worktree: "/x/proj", client: {} }), {});
  assert.deepEqual(await plugin.setup(), {});
});

test("OpenCode 2: setup registers its hooks on a context it does not copy", async () => {
  const registered = [];
  let shellHook;
  class Context {
    constructor() {
      this.options = quiet();
      this.location = { directory: "/x/proj" };
      this.session = { hook: async (name) => { registered.push(`session.${name}`); return { dispose: async () => {} }; }, get: async () => ({}) };
      this.event = { subscribe: () => (async function* () {})() };
    }
    get shell() {
      return { hook: async (name, callback) => { registered.push(`shell.${name}`); shellHook = callback; return { dispose: async () => {} }; } };
    }
  }
  const ctx = new Context();
  const cleanup = await plugin.setup(ctx);
  assert.equal(typeof cleanup, "function");
  assert.ok(registered.includes("shell.create.before"), "a getter on the context's class is still reached");
  assert.ok(registered.some((name) => name.startsWith("session.")));
  const event = { env: {} };
  shellHook(event);
  assert.equal(event.env.BRAIN_AGENT, "opencode");
  assert.equal(ctx.options.host, undefined, "the host's own options object is left as it was");
  cleanup();
});

test("a copied file next to the package: the second copy does nothing and says so once", async () => {
  const copied = (await import(pathToFileURL(sourceFile).href)).default;
  const registry = {};
  const warnings = [];
  const options = () => ({ ...quiet(), registry, warn: (message) => warnings.push(message) });

  const first = await plugin.server({ worktree: "/x/proj" }, options());
  assert.equal(typeof first["chat.message"], "function");
  assert.deepEqual(await copied.server({ worktree: "/x/proj" }, options()), {});
  assert.deepEqual(await copied.server({ worktree: "/x/proj" }, options()), {});
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /installed twice/);

  // The copy that came first keeps working when its host starts it again.
  assert.equal(typeof (await plugin.server({ worktree: "/x/proj" }, options()))["chat.message"], "function");
});
