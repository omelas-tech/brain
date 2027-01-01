// How large a brain is, counted the way Brain Cloud counts it, and the limit
// Brain Cloud names for an account's brains.
//
// The store refuses an upload that is too large, but by then the person was told
// that their memory was saved, and it exists only in a working copy that is
// removed later. So the connector counts first and says no before it saves.
//
// The rule is the one in brain-cloud's internal/service/brain_size.go. Both are
// tested against the same file (test/fixtures/brain-size.json).

import fs from "node:fs";
import path from "node:path";

/** Bytes a brain may hold, uncompressed, from this moment on (ms). */
export interface SizeLimit { bytes: number; from: number }

/** The limit in the answer of a store, or null: most answers, and most stores, have none. Never throws: this is a hint, and no reason for a call to fail. */
export function sizeLimitIn(headers: Headers | undefined): SizeLimit | null {
  const bytes = Number(headers?.get("x-brain-size-limit"));
  const from = Date.parse(headers?.get("x-brain-size-limit-from") ?? "");
  return Number.isSafeInteger(bytes) && bytes > 0 && Number.isFinite(from) ? { bytes, from } : null;
}

/** Forgotten memories do not count, nor does the search index, which is ours. `name` is relative to the brain. */
export function countsTowardsSize(name: string): boolean {
  const file = name.replace(/^\.\//, "");
  return file.split("/")[0] !== "_archived" && file !== "search-index.json";
}

/** The size of the files of a brain that count. `uploaded`: whether a top-level name is part of an upload at all. */
export function brainSize(brainDir: string, uploaded: (name: string) => boolean): number {
  let bytes = 0;
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(path.join(brainDir, dir), { withFileTypes: true })) {
      const name = dir ? `${dir}/${entry.name}` : entry.name;
      if (!uploaded(name) || !countsTowardsSize(name)) continue;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) bytes += fs.statSync(path.join(brainDir, name)).size;
    }
  };
  walk("");
  return bytes;
}

/** "20 MB", "16.4 MB". Rounded down: 19.99 MB must not read as a full 20 MB. */
export function megabytes(bytes: number): string {
  return `${Math.floor((bytes * 10) / 1024 / 1024) / 10} MB`;
}
