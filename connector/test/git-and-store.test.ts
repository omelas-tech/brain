// One person, three places, two kinds of sync: an app on the MCP server (the real
// connector in front of the real reference store), a laptop that syncs with the
// store and with a Git repository, and a second computer that only has the Git
// repository. What happens in one place has to reach the other two.
//
// Proves ① a memory stored through MCP reaches the Git-only computer, and `brain
// recall` finds it there, ② `brain memorize --sync` there reaches MCP, with its
// pin, ③ a memory forgotten through MCP is archived on both computers, and
// nothing that was only on one of them is lost, ④ a memory erased for good on
// the Git-only computer leaves the laptop, the store with its restore points,
// the MCP server's own copy, and every commit of the Git repository, ⑤ the next
// write through MCP does not bring its text back anywhere, and all three places
// hold the same memories, with no file that no index lists.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-git-store-"));
process.env.CONNECTOR_BRAIN_BASE = path.join(work, "copies");
process.env.CONNECTOR_REPULL_TTL_MS = "1"; // every call looks for a newer brain
process.env.CONNECTOR_SYNC_MIN_INTERVAL_MS = "0"; // and uploads each write at once
for (const k of ["NODE_ENV", "CONNECTOR_DEV_AUTH", "CONNECTOR_STORE", "DEV_LOCAL_BRAIN"]) delete process.env[k];

const { createApp } = await import("../src/server.js");
const { initOAuthState } = await import("../src/persist.js");

const require = createRequire(import.meta.url);
const { startReferenceStore, client: storeClient } = require("../../store/conformance/helpers.js");
const cloud = require("../../src/cloud-sync.js");
const git = require("../../src/git-sync.js");

const log = (s: string) => console.log(`  ${s}`);
const redirectUri = "https://claude.ai/api/mcp/auth_callback";
const SECRET = "the vault code is kingfisher";

/** Sign in the way an app does, with the store's token. */
async function signIn(base: string, storeToken: string): Promise<Client> {
  const post = async (url: string, body: object) => (await fetch(`${base}${url}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  })).json() as Promise<any>;
  const { client_id } = await post("/register", { redirect_uris: [redirectUri], client_name: "Test client" });
  const verifier = crypto.randomBytes(32).toString("base64url");
  const page = await (await fetch(`${base}/authorize?${new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirectUri, state: "s",
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    resource: `${base}/mcp`, scope: "brain.read brain.write",
  })}`)).text();
  const login_id = /login_id: "(login_[^"]+)"/.exec(page)![1];
  const { redirect } = await post("/authorize/complete", { login_id, store_token: storeToken });
  const token: any = await (await fetch(`${base}/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code", code: new URL(redirect).searchParams.get("code")!, redirect_uri: redirectUri,
      client_id, code_verifier: verifier, resource: `${base}/mcp`,
    }).toString(),
  })).json();
  const c = new Client({ name: "git-and-store-test", version: "0.0.1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token.access_token}` } },
  }));
  return c;
}

async function main() {
  const ref = await startReferenceStore();
  process.env.CONNECTOR_IDP = "static";
  process.env.BRAIN_CLOUD_API_URL = ref.url;
  initOAuthState({ dir: path.join(work, "state"), key: crypto.randomBytes(32).toString("hex") });
  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;

  const laptop = path.join(work, "laptop"), desktop = path.join(work, "desktop"), remote = path.join(work, "remote.git");
  const brain = (dir: string, args: string[], input?: object) => JSON.parse(execFileSync(
    process.execPath, [path.resolve("..", "bin", "brain.js"), ...args],
    { env: { ...process.env, HOME: work, BRAIN_DIR: dir }, input: input ? JSON.stringify(input) : "", encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] },
  ));
  const readJSON = (dir: string, file: string) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf-8"));
  const titles = (dir: string, file = "index.json") => Object.values<any>(readJSON(dir, file).memories).map((m) => m.title).sort();
  const idOf = (dir: string, title: string) => Object.entries<any>(readJSON(dir, "index.json").memories).find(([, m]) => m.title === title)![0];
  const memory = (title: string, content: string) => ({ memories: [{
    title, content, type: "decision", path: `professional/${title.toLowerCase().replace(/\W+/g, "-")}.md`, origin: "user",
  }] });
  const push = (dir: string) => { const r = git.push(dir); assert.equal(r.pushed, true, r.message); return r; };
  const pull = (dir: string) => { const r = git.pull(dir); assert.equal(r.pulled, true, r.message); return r; };
  /** The laptop stands between the two: Git, store, Git. */
  const laptopSyncs = async () => {
    pull(laptop);
    await cloud.sync(laptop);
    const r = git.push(laptop);
    assert.ok(r.pushed || /^Nothing/.test(r.message), r.message);
  };
  /** Files under a folder that hold the text, Git's own compressed objects aside. */
  const holding = (dir: string, text: string): string[] => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
    .filter((f) => { const b = fs.readFileSync(f); return b.includes(text) || (b[0] === 0x1f && b[1] === 0x8b && gunzipSync(b).includes(text)); });
  const gitHolds = (cwd: string, text: string) => {
    const list = execFileSync("git", ["rev-list", "--objects", "--no-object-names", "--all"], { cwd });
    return execFileSync("git", ["cat-file", "--batch"], { cwd, input: list, maxBuffer: 1 << 28 }).includes(text);
  };

  try {
    await storeClient(ref.url, ref.token).json("POST", "/api/brains", { name: "default" });
    const app = await signIn(base, ref.token);
    const tool = async (name: string, args: object) => {
      const r: any = await app.callTool({ name, arguments: args as any });
      assert.ok(!r.isError, JSON.stringify(r.content));
      return r.structuredContent;
    };
    const found = async (query: string) => (await tool("brain_recall", { query, limit: 10 })).results?.map((m: any) => m.title) ?? [];

    // ① MCP → store → laptop → Git → the second computer
    for (const [title, content] of [["Caddy in front", "We run the store behind Caddy."], ["Vault code", `Note: ${SECRET}.`], ["Old plan", "We wanted to use Heroku."]]) {
      assert.equal((await tool("brain_memorize", { title, content, origin: "user" })).synced, true);
    }
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    await cloud.loginWithToken(laptop, ref.url, ref.token);
    await cloud.sync(laptop);
    fs.mkdirSync(desktop);
    for (const dir of [laptop, desktop]) git.writeSyncConfig(dir, { type: "git", remote, branch: "main", encrypt: false });
    push(laptop);
    pull(desktop);
    assert.deepEqual(titles(desktop), ["Caddy in front", "Old plan", "Vault code"]);
    assert.equal(brain(desktop, ["recall", "Caddy"])[0].title, "Caddy in front");
    log("① stored through MCP: found by `brain recall` on a computer that only has the Git repository");

    // ② the second computer → Git → laptop → store → MCP
    const stored = brain(desktop, ["memorize", "--sync"], memory("Desktop note", "Backups run at night."));
    assert.deepEqual(stored.sync, { method: "git", success: true });
    brain(desktop, ["pin", idOf(desktop, "Desktop note")]);
    push(desktop);
    await laptopSyncs();
    assert.ok((await found("backups at night")).includes("Desktop note"));
    assert.ok(readJSON(laptop, "pinned.json").pins.some((p: any) => p.id === idOf(laptop, "Desktop note")), "its pin came along");
    log("② `brain memorize --sync` on that computer: found through MCP, pin included");

    // ③ forgotten through MCP, while both computers have something of their own
    brain(laptop, ["memorize"], memory("Only on the laptop", "Port 8080 is taken."));
    brain(desktop, ["memorize"], memory("Only on the desktop", "The printer is on floor two."));
    await tool("brain_forget", { id: idOf(desktop, "Old plan") });
    assert.equal(git.push(desktop).pushed, false, "the laptop pushed in the meantime, so a pull comes first");
    pull(desktop);
    push(desktop);
    await laptopSyncs();
    pull(desktop);
    const all = ["Caddy in front", "Desktop note", "Only on the desktop", "Only on the laptop", "Vault code"];
    for (const dir of [laptop, desktop]) {
      assert.deepEqual(titles(dir), all);
      assert.deepEqual(titles(dir, "_archived/index.json"), ["Old plan"]);
    }
    assert.ok(!(await found("Heroku")).includes("Old plan"));
    log("③ forgotten through MCP: archived on both computers, and nothing of their own is lost");

    // ④ erased for good on the computer that has never talked to the store
    assert.ok((await found("vault code")).includes("Vault code"));
    assert.ok(holding(ref.dataDir, SECRET).length > 0, "the search sees it while it is there");
    assert.ok(gitHolds(remote, SECRET));
    const secretId = idOf(desktop, "Vault code");
    const index = readJSON(desktop, "index.json");
    fs.rmSync(path.join(desktop, index.memories[secretId].path));
    delete index.memories[secretId];
    index.memory_count--;
    fs.writeFileSync(path.join(desktop, "index.json"), JSON.stringify(index));
    assert.match(brain(desktop, ["audit", "--erase", secretId]).git_history, /next Git push/);
    assert.equal(push(desktop).history, "replaced");
    await laptopSyncs();
    assert.ok(!(await found("vault code kingfisher")).includes("Vault code"));
    assert.ok(!gitHolds(remote, SECRET), "no commit in the repository");
    for (const dir of [laptop, desktop]) {
      assert.deepEqual(holding(dir, SECRET), []);
      assert.ok(!gitHolds(path.join(dir, ".sync", "repo"), SECRET));
    }
    assert.deepEqual(holding(process.env.CONNECTOR_BRAIN_BASE!, SECRET), [], "the MCP server's copy");
    assert.deepEqual(holding(ref.dataDir, SECRET), [], "the store, restore points included");
    log("④ erased for good there: gone from the laptop, the store, the MCP server and every commit");

    // ⑤ and on it goes
    await tool("brain_memorize", { title: "After the erase", content: "MCP still writes.", origin: "user" });
    await laptopSyncs();
    pull(desktop);
    const end = ["After the erase", "Caddy in front", "Desktop note", "Only on the desktop", "Only on the laptop"];
    for (const dir of [laptop, desktop]) assert.deepEqual(titles(dir), end);
    assert.equal((await tool("brain_status", {})).memory_count, end.length);
    for (const dir of [ref.dataDir, laptop, desktop, process.env.CONNECTOR_BRAIN_BASE!]) assert.deepEqual(holding(dir, SECRET), []);
    assert.ok(!gitHolds(remote, SECRET));
    for (const dir of [laptop, desktop]) {
      const listed = Object.values<any>(readJSON(dir, "index.json").memories).map((m) => m.path);
      const notes = ["captured", "professional"].flatMap((top) => (fs.existsSync(path.join(dir, top)) ? fs.readdirSync(path.join(dir, top), { recursive: true }) as string[] : [])
        .filter((f) => f.endsWith(".md")).map((f) => `${top}/${f.split(path.sep).join("/")}`));
      assert.deepEqual(notes.sort(), listed.sort());
    }
    log("⑤ the next write through MCP brings nothing back, and all three hold the same memories");

    console.log("\n✅ GIT + STORE: one brain over MCP, a laptop with both syncs and a computer with Git only.");
  } finally {
    srv.close();
    (srv as any).closeAllConnections?.();
    await ref.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
