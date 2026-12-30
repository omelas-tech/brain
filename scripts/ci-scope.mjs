#!/usr/bin/env node
// Which checks a change needs. Used by .github/workflows/ci.yml, and by
// require-full-check.mjs before a release.
//
//   node scripts/ci-scope.mjs <base-commit>   # prints name=value lines for $GITHUB_OUTPUT
//
// Without a base commit that git knows, everything runs. A path no rule below
// names counts as plugin code, so a new folder is tested until someone says otherwise.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Not shipped and not read by the connector: one quick test run is enough.
const QUICK = /^(website|docs|tasks|pitch|benchmark|evals|assets)\/|^[^/]+\.md$/;

/** The checks for a list of changed paths; null (unknown) means everything. */
export function scopeOf(files) {
  const scope = { plugin: false, integrations: false, connector: false, quick: false };
  for (const f of files ?? [".github/"]) {
    if (f.startsWith("connector/")) scope.connector = true;
    else if (QUICK.test(f)) scope.quick = true;
    else if (f.startsWith("integrations/")) scope.plugin = scope.integrations = true;
    // The connector runs the engine and the store of this repository.
    else scope.plugin = scope.integrations = scope.connector = true;
  }
  return scope;
}

/** The npm test jobs for a scope: oldest and newest Node, or one, or none. */
export function matrixOf(scope) {
  const job = (os, node) => ({ os, node });
  if (scope.plugin) {
    return ["ubuntu-latest", "windows-latest"].flatMap((os) => [job(os, 18), job(os, 24)]);
  }
  return scope.quick ? [job("ubuntu-latest", 22)] : [];
}

/** Paths that differ between two commits (both names of a rename), or null when git cannot say. */
export function changedFiles(base, head = "HEAD", cwd = process.cwd()) {
  if (!/^[0-9a-f]{40}$/.test(base ?? "")) return null;
  try {
    return execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, head], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const files = changedFiles(process.argv[2]);
  const scope = scopeOf(files);
  const matrix = matrixOf(scope);
  console.error(files ? `${files.length} changed path(s) since ${process.argv[2]}` : "no known base commit: everything runs");
  console.log(`matrix=${JSON.stringify(matrix)}`);
  console.log(`test=${matrix.length > 0}`);
  console.log(`connector=${scope.connector}`);
  console.log(`plugin=${scope.plugin}`);
  console.log(`integrations=${scope.integrations}`);
}
