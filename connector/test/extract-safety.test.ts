// Security regression: the brain bundle extractor must NOT let a malicious
// archive escape the destination. The bundle round-trips through brain-cloud as
// an opaque blob, so a hostile user could plant a symlink member pointing at an
// absolute path outside their brain dir, then a follow-up entry that writes
// THROUGH it (the classic tar symlink-traversal). The connector runs co-located
// with brain-cloud, so an escape = cross-user tampering or stealing cloud secrets.
//
// extractBrainTar must: (a) extract normal files, (b) drop symlink/hardlink
// members entirely, (c) never create or write through an out-of-tree path.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as tar from "tar";
import zlib from "node:zlib";

/** A ustar archive with exactly these paths, however hostile. */
function rawTar(files: Array<[string, string]>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of files) {
    const body = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(body.length.toString(8).padStart(11, "0") + "\0", 124);
    h.write("00000000000\0", 136);
    h.write("        ", 148); // checksum field counts as spaces while summing
    h.write("0", 156); h.write("ustar\0" + "00", 257);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

import { extractBrainTar } from "../src/store.js";

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bc-extract-"));
  const secret = path.join(work, "secret");          // OUTSIDE the brain dir
  fs.mkdirSync(secret, { recursive: true });
  fs.writeFileSync(path.join(secret, "keep.txt"), "do-not-touch");

  // Build a hostile archive (preservePaths keeps the absolute symlink target).
  const src = path.join(work, "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(src, "note.md"), "# legit memory\n");
  fs.symlinkSync(secret, path.join(src, "escape"));  // escape -> /abs/secret
  const archive = path.join(work, "evil.tar.gz");
  await tar.c({ gzip: true, file: archive, cwd: src, preservePaths: true }, ["note.md", "escape"]);

  // Sanity: the archive really does contain the symlink member we want dropped.
  let sawSymlink = false;
  await tar.t({ file: archive, onentry: (e) => { if (e.type === "SymbolicLink") sawSymlink = true; } });
  assert.ok(sawSymlink, "test archive must contain a symlink member");

  // Extract through the hardened path.
  const dest = path.join(work, "brain");
  fs.mkdirSync(dest, { recursive: true });
  await extractBrainTar(archive, dest);

  // (a) the legit file landed
  assert.ok(fs.existsSync(path.join(dest, "note.md")), "normal file extracted");
  // (b) the symlink member was dropped — nothing named "escape" exists
  assert.ok(!fs.existsSync(path.join(dest, "escape")), "symlink member must be dropped");
  assert.ok(!fs.lstatSync(path.join(dest, "escape"), { throwIfNoEntry: false }), "no symlink left behind");
  // (c) the out-of-tree secret is untouched and intact
  assert.equal(fs.readFileSync(path.join(secret, "keep.txt"), "utf-8"), "do-not-touch", "out-of-tree dir untouched");

  console.log("  extractBrainTar: legit file kept, symlink member dropped, no escape");

  // Hostile paths, written as raw headers (no tool will create these for us):
  // a ".." climb, an absolute path, and a climb hidden mid-path.
  const outside = path.join(work, "outside.txt");
  const hostile = path.join(work, "paths.tar.gz");
  fs.writeFileSync(hostile, zlib.gzipSync(rawTar([
    ["../outside.txt", "climbed"],
    ["a/../../outside.txt", "climbed"],
    [outside, "absolute"],
    ["ok/inside.md", "fine"],
  ])));
  const dest2 = path.join(work, "brain2");
  fs.mkdirSync(dest2, { recursive: true });
  await extractBrainTar(hostile, dest2);
  assert.ok(!fs.existsSync(outside), "no entry may land outside the brain dir");
  assert.equal(fs.readFileSync(path.join(dest2, "ok", "inside.md"), "utf-8"), "fine", "the plain entry is written");
  // An absolute path is taken relative to the brain dir, like the extractor before it.
  assert.equal(fs.readFileSync(path.join(dest2, outside), "utf-8"), "absolute");
  assert.deepEqual(fs.readdirSync(work).filter((f) => f === "outside.txt"), []);
  console.log("  '..' entries skipped, absolute path confined to the brain dir");

  // Links already in the working copy, where an entry wants a file and a directory:
  // each is replaced, and nothing is written through it.
  const dest3 = path.join(work, "brain3");
  fs.mkdirSync(dest3, { recursive: true });
  fs.symlinkSync(path.join(secret, "keep.txt"), path.join(dest3, "note.md")); // file slot -> secret file
  fs.symlinkSync(secret, path.join(dest3, "dir"));                            // dir slot  -> secret dir
  const over = path.join(work, "over.tar.gz");
  fs.writeFileSync(over, zlib.gzipSync(rawTar([["note.md", "new note"], ["dir/planted.md", "planted"]])));
  await extractBrainTar(over, dest3);
  assert.equal(fs.readFileSync(path.join(secret, "keep.txt"), "utf-8"), "do-not-touch", "not written through a file link");
  assert.deepEqual(fs.readdirSync(secret), ["keep.txt"], "not written through a directory link");
  assert.ok(fs.lstatSync(path.join(dest3, "note.md")).isFile() && fs.lstatSync(path.join(dest3, "dir")).isDirectory());
  assert.equal(fs.readFileSync(path.join(dest3, "dir", "planted.md"), "utf-8"), "planted");
  console.log("  links in the working copy are replaced, never followed");

  // Same bytes and modification times as node-tar's own extractor.
  const plainSrc = path.join(work, "plain");
  fs.mkdirSync(path.join(plainSrc, "professional", "deep"), { recursive: true });
  fs.writeFileSync(path.join(plainSrc, "index.json"), "{}");
  fs.writeFileSync(path.join(plainSrc, "professional", "deep", "m.md"), "# memory\n".repeat(5000));
  fs.writeFileSync(path.join(plainSrc, "empty.md"), "");
  fs.utimesSync(path.join(plainSrc, "index.json"), 1_700_000_000, 1_700_000_000);
  const plain = path.join(work, "plain.tar.gz");
  await tar.c({ gzip: true, file: plain, cwd: plainSrc, portable: true }, ["."]);
  const mine = path.join(work, "mine"), theirs = path.join(work, "theirs");
  fs.mkdirSync(mine); fs.mkdirSync(theirs);
  await extractBrainTar(plain, mine);
  await tar.x({ file: plain, cwd: theirs });
  for (const rel of ["index.json", "empty.md", path.join("professional", "deep", "m.md")]) {
    assert.deepEqual(fs.readFileSync(path.join(mine, rel)), fs.readFileSync(path.join(theirs, rel)), `${rel}: same bytes`);
    assert.equal(Math.floor(fs.statSync(path.join(mine, rel)).mtimeMs / 1000), Math.floor(fs.statSync(path.join(theirs, rel)).mtimeMs / 1000), `${rel}: same mtime`);
  }
  console.log("  same bytes and modification times as node-tar's extractor");

  fs.rmSync(work, { recursive: true, force: true });
  console.log("\n✅ EXTRACT SAFETY: malicious symlink bundle cannot escape the brain dir.");
}

main().catch((e) => { console.error("\n❌ extract safety test failed:", e); process.exit(1); });
