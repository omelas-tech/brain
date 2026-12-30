#!/usr/bin/env node
// Refuses a release whose plugin code has not passed the "Full check" workflow
// (every Node version on Linux, Windows and macOS). Runs from `npm version` and
// `npm publish`. A passed run of an earlier commit counts when nothing but the
// version, the changelog, the website or the connector changed since.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { changedFiles, scopeOf } from "./ci-scope.mjs";

// What sync-plugin-version.mjs writes; package.json is compared without its version.
const VERSION_FILES = new Set([
  ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", ".codex-plugin/plugin.json",
  "integrations/cursor/.cursor-plugin/plugin.json", "integrations/antigravity/plugin/plugin.json",
  "server.json", "store/version.json",
]);

/** The changed paths that still need a full check. `samePackage`: package.json differs in its version only. */
export function uncheckedFiles(files, samePackage) {
  return files.filter((f) => scopeOf([f]).plugin && !VERSION_FILES.has(f) && !(f === "package.json" && samePackage));
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

function samePackageButVersion(base) {
  const read = (rev) => ({ ...JSON.parse(git("show", `${rev}:package.json`)), version: "" });
  return JSON.stringify(read(base)) === JSON.stringify(read("HEAD"));
}

function main() {
  if (process.env.BRAIN_RELEASE_WITHOUT_FULL_CHECK === "1") {
    console.error("BRAIN_RELEASE_WITHOUT_FULL_CHECK=1: releasing without a passed full check.");
    return 0;
  }
  let passed;
  try {
    passed = execFileSync("gh", ["run", "list", "--workflow", "full.yml", "--branch", "main", "--status", "success", "-L", "30", "--json", "headSha", "--jq", ".[].headSha"], { encoding: "utf8" })
      .split("\n").filter(Boolean);
  } catch {
    console.error("Could not ask GitHub (gh) for the full checks that passed.");
    passed = [];
  }
  for (const sha of passed) {
    try { git("merge-base", "--is-ancestor", sha, "HEAD"); } catch { continue; }
    const files = changedFiles(sha);
    if (files && uncheckedFiles(files, samePackageButVersion(sha)).length === 0) {
      console.log(`Full check passed on ${sha.slice(0, 7)}; no plugin code changed since.`);
      return 0;
    }
  }
  console.error(`Not released: this code has not passed the full check (all Node versions on Linux, Windows and macOS).
Push it to main, then:  gh workflow run full.yml --ref main   and try again when it has passed.
If GitHub has no Mac free, run it again. To release anyway: BRAIN_RELEASE_WITHOUT_FULL_CHECK=1`);
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
