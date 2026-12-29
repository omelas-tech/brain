// Used refresh tokens kept outside the state file, by a newer version, are read back.
//
// A newer connector moves used refresh tokens out of oauth-state.json into
// used-tokens/<day they expire>.jsonl. Going back from it must forget none of
// them: a used token that comes back is how a stolen login is noticed. Pinned:
//   ① tokens in the files are known after a start, the last line about one counts,
//      and the state file is the newer word on a token that is in both;
//   ② a line cut short by a crash, a foreign file or an expired day does no harm;
//   ③ a used token from a file still ends its login when it is replayed.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createRefreshGrant, hashToken, initOAuthState, loginState, lookupGrant, revokeFamily, rotateGrant, type RefreshGrant } from "../src/persist.js";

const log = (s: string) => console.log(`  ${s}`);
const DAY = 86_400_000;
const now = Date.now();
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const grant = (over: Partial<RefreshGrant> = {}): RefreshGrant => ({
  familyId: "fam_" + crypto.randomUUID(), clientId: "client_x", userId: "brain_used", scope: "brain.read brain.write",
  aud: "http://localhost/mcp", exp: now + 20 * DAY, createdAt: now, lastUsedAt: now, ...over,
});
const token = () => "rt_" + crypto.randomBytes(32).toString("base64url");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-used-"));
const folder = path.join(dir, "used-tokens");
const add = (name: string, text: string) => { fs.mkdirSync(folder, { recursive: true }); fs.appendFileSync(path.join(folder, name), text); };
const line = (t: string, g: RefreshGrant) => "\n" + JSON.stringify([hashToken(t), g]);
const logged: string[] = [];
const realError = console.error;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };

try {
  // ①
  initOAuthState({ dir });
  const live = createRefreshGrant(grant({ familyId: "fam_a", fbRefreshToken: "secret" }));
  const both = createRefreshGrant(grant({ familyId: "fam_both", scope: "from the state file" }));
  const used = token(), twice = token(), soon = token(), gone = token(), oldDay = token();
  add(`${day(now + 20 * DAY)}.jsonl`, line(used, grant({ familyId: "fam_a", rotatedTo: hashToken(live), rotatedAt: now - DAY })) +
    line(twice, grant({ familyId: "fam_b", rotatedTo: "x", rotatedAt: 1 })) +
    line(twice, grant({ familyId: "fam_b", rotatedTo: "x", rotatedAt: 1, revoked: true, accountGone: true })) +
    line(both, grant({ familyId: "fam_both", scope: "from the used-token file", rotatedTo: "x" })));
  add(`${day(now)}.jsonl`, line(soon, grant({ rotatedTo: "x", exp: now + 5000 })) + line(gone, grant({ rotatedTo: "x", exp: now - 5000 })));
  add(`${day(now - 2 * DAY)}.jsonl`, line(oldDay, grant({ rotatedTo: "x", exp: now - 2 * DAY })));
  initOAuthState({ dir });
  assert.equal(lookupGrant(used)?.grant.rotatedTo, hashToken(live));
  assert.equal(lookupGrant(live)?.grant.fbRefreshToken, "secret");
  assert.equal(lookupGrant(twice)?.grant.revoked, true, "the last line about a token counts");
  assert.equal(loginState("fam_b"), "unknown", "and so does what it says about the account");
  assert.equal(lookupGrant(both)?.grant.scope, "from the state file");
  assert.ok(lookupGrant(soon));
  assert.equal(lookupGrant(gone), null);
  assert.equal(lookupGrant(oldDay), null);
  assert.deepEqual(logged, []);
  log("① used tokens in the files are known, and the state file has the last word");

  // ②
  const after = token();
  add(`${day(now + 20 * DAY)}.jsonl`, line(token(), grant()).slice(0, 90)); // a crash half way through a line
  add(`${day(now + 20 * DAY)}.jsonl`, line(after, grant({ rotatedTo: "x" }))); // and the next write after it
  add(`${day(now + 20 * DAY)}.jsonl`, '\n["only-a-hash"]\n[1,{}]\nnull\n{}');
  add("notes.txt", "not ours"); add("2099-99-99x.jsonl", "not ours");
  initOAuthState({ dir });
  assert.ok(lookupGrant(after) && lookupGrant(used) && lookupGrant(live), "everything else is still read");
  assert.deepEqual(logged.splice(0), ["[connector] skipped 5 unreadable line(s) about used refresh tokens"]);
  fs.chmodSync(folder, 0o000);
  const unreadable = process.getuid?.() === 0 || process.platform === "win32" ? null : initOAuthState({ dir });
  fs.chmodSync(folder, 0o700);
  if (unreadable) {
    assert.ok(unreadable.persistent && lookupGrant(live), "sign-ins still work and are still saved when the files cannot be read");
    assert.match(logged.splice(0).join(), /used-token files could not be read/);
  }
  log("② cut lines, foreign files and an unreadable folder do no harm");

  // ③ the check oauth.ts makes on a replay
  initOAuthState({ dir });
  logged.length = 0;
  const replayed = lookupGrant(used)!.grant;
  assert.ok(replayed.rotatedTo && !replayed.successorToken, "seen as used, with no grace left");
  assert.equal(revokeFamily(replayed.familyId), 2, "the login's live token ends with it");
  initOAuthState({ dir });
  assert.equal(lookupGrant(live)?.grant.revoked, true);
  assert.equal(lookupGrant(used)?.grant.revoked, true, "and it stays that way after a restart");
  const next = createRefreshGrant(grant({ familyId: "fam_c" }));
  rotateGrant(hashToken(next), grant({ familyId: "fam_c" }));
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, "oauth-state.json"), "utf-8")).grants[hashToken(used)], "this version keeps them all in the state file");
  log("③ a used token from a file still ends its login when it comes back");
  console.log("\n✅ USED TOKENS: what a newer version put in the files is known.");
} catch (e) {
  realError("\n❌ used tokens test failed:", e);
  process.exitCode = 1;
} finally {
  console.error = realError;
  fs.rmSync(dir, { recursive: true, force: true });
}
