// Uploads are packed at a lighter gzip level: faster, and a little larger.
//
// A store counts the compressed size against the account's limit. Pinned:
//   ① what is uploaded unpacks to the same bytes as before, without local state;
//   ② a brain that fits the limit only at the default level still gets there: the
//      413 is answered with one more upload, and later uploads go up at once;
//   ③ a brain that does not fit at all is refused as before, after that one more
//      try, and the write stays marked as not uploaded;
//   ④ no other answer (429, 412, 503) is met with a second upload;
//   ⑤ once the working copy is gone, the lighter level is tried again.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import * as tar from "tar";

import { hasUnsyncedWrite, purgeBrain, pushWaitMs, syncBack } from "../src/store.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bc-size-"));
process.env.BRAIN_CLOUD_API_URL = "http://cloud.test";
delete process.env.CONNECTOR_STORE;
delete process.env.DEV_LOCAL_BRAIN;

let limit = Infinity;
let answer: number | null = null; // answer every upload with this status
let refuseFirst = false; // the first upload gets a 429, and only after a second one has been sent
let uploads: Buffer[] = [];
let version = 0;
const count = (): number => uploads.length;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init?: any) => {
  assert.equal(String(url), "http://cloud.test/api/brains/b1/sync");
  assert.equal(init.method, "PUT");
  const body = Buffer.from(await ((init.body as FormData).get("brain") as Blob).arrayBuffer());
  uploads.push(body);
  if (refuseFirst && uploads.length === 1) {
    for (let i = 0; i < 500 && count() < 2; i++) await new Promise((r) => setTimeout(r, 10));
    return new Response("{}", { status: 429, headers: { "Retry-After": "60" } });
  }
  if (answer) return new Response("{}", { status: answer, headers: { "Retry-After": "60" } });
  if (body.length > limit) return new Response('{"error":"storage quota exceeded"}', { status: 413 });
  return Response.json({ checksum: `c${++version}` });
}) as typeof fetch;
const realError = console.error;
const logged: string[] = [];
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
const log = (s: string) => console.log(`  ${s}`);

/** A brain with enough real text for the two levels to differ. */
function brain(user: string): string {
  const dir = path.join(tmp, user, ".brain");
  fs.mkdirSync(path.join(dir, "professional"), { recursive: true });
  for (const s of [".sync", ".cloud", ".local"]) { fs.mkdirSync(path.join(dir, s)); fs.writeFileSync(path.join(dir, s, "secret"), "local only"); }
  fs.writeFileSync(path.join(dir, "index.json"), '{"memories":{}}');
  const text = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf-8");
  for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(dir, "professional", `n${i}.md`), text.slice(i * 2000, i * 2000 + 6000));
  // One date for all, or two brains made in different seconds pack to different sizes.
  for (const p of [...fs.readdirSync(path.join(dir, "professional")).map((f) => path.join("professional", f)), "professional", "index.json", "."]) fs.utimesSync(path.join(dir, p), 1e9, 1e9);
  return dir;
}
/** The archive as it was packed before: gzip's default level. */
async function packedBefore(dir: string): Promise<Buffer> {
  const file = path.join(tmp, "before.tar.gz");
  await tar.c({ gzip: true, file, cwd: dir, portable: true, filter: (p) => ![".sync", ".cloud", ".local"].includes(p.replace(/^\.\//, "").split("/")[0]) }, ["."]);
  return fs.readFileSync(file);
}
const push = async (brainDir: string) => { uploads = []; return syncBack({ brainDir, brainId: "b1", idToken: "tok" }); };

async function main() {
  try {
    // ①
    const a = brain("brain_a");
    const before = await packedBefore(a);
    assert.deepEqual(await push(a), { pushed: true });
    assert.equal(uploads.length, 1);
    const light = uploads[0];
    assert.ok(gunzipSync(light).equals(gunzipSync(before)), "both levels unpack to the same bytes");
    assert.ok(light.length > before.length && light.length < before.length * 1.12, `a little larger: ${before.length} → ${light.length}`);
    fs.writeFileSync(path.join(tmp, "light.tar.gz"), light);
    const names = execFileSync("tar", ["-tzf", path.join(tmp, "light.tar.gz")], { encoding: "utf-8" });
    assert.ok(names.includes("professional/n39.md") && !names.includes("secret"), "the system's tar reads it, and no local state is in it");
    log(`① the same bytes inside, ${((light.length / before.length - 1) * 100).toFixed(1)}% larger outside`);

    // ② just enough room for the default level
    const b = brain("brain_b");
    limit = before.length;
    assert.deepEqual(await push(b), { pushed: true }, "the write reached the store");
    assert.equal(uploads.length, 2, "one more upload after the 413");
    assert.ok(uploads[1].equals(before), "exactly what was uploaded before this change");
    assert.ok(!hasUnsyncedWrite(b));
    assert.deepEqual(await push(b), { pushed: true });
    assert.equal(uploads.length, 1, "from then on at the default level at once");
    assert.equal(logged.length, 0, "and nothing in the journal looks like a failure");
    log("② a brain that fits only at the default level is uploaded, with one extra upload the first time");

    // ③ no room at all
    const c = brain("brain_c");
    limit = 100;
    assert.deepEqual(await push(c), { pushed: false, error: "sync upload 413" });
    assert.equal(uploads.length, 2);
    assert.ok(hasUnsyncedWrite(c), "the write is still marked as not uploaded");
    assert.deepEqual(logged.splice(0), ["[connector] sync-back failed for brain_c: upload answered 413"], "one line, as before");
    assert.deepEqual(await push(c), { pushed: false, error: "sync upload 413" });
    assert.equal(uploads.length, 1, "no extra upload the next time");
    logged.length = 0;
    log("③ a brain that does not fit is refused as before");

    // ④ other answers
    limit = Infinity;
    for (const status of [429, 412, 503]) {
      const d = brain(`brain_${status}`);
      answer = status;
      const r = await push(d);
      assert.equal(r.pushed, false);
      assert.equal(uploads.length, 1, `${status}: one upload`);
      assert.equal(r.conflict ?? false, status === 412);
      if (status === 429) assert.ok(pushWaitMs(d) > 55_000, "the wait the store asked for");
      answer = null;
    }
    // Two first uploads of one copy at once, the first refused: the other must not lose the wait.
    const e = brain("brain_two");
    refuseFirst = true;
    uploads = [];
    const two = await Promise.all([0, 1].map(() => syncBack({ brainDir: e, brainId: "b1", idToken: "tok" })));
    refuseFirst = false;
    assert.equal(count(), 2);
    assert.deepEqual(two.map((r) => r.pushed).sort(), [false, true]);
    assert.ok(pushWaitMs(e, { ignoreInterval: true }) > 55_000, "the wait is kept");
    log("④ 429, 412 and 503 are not met with a second upload, and the wait a 429 asks for is kept");

    // ⑤
    purgeBrain(b);
    const again = brain("brain_b");
    assert.deepEqual(await push(again), { pushed: true });
    assert.ok(uploads.length === 1 && uploads[0].length > before.length, "a new working copy starts at the lighter level");
    log("⑤ a new working copy starts at the lighter level again");

    console.log("\n✅ UPLOAD SIZE: packed faster, and nobody's brain is refused for it.");
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => { realError("\n❌ upload size test failed:", e); process.exit(1); });
