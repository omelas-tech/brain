// Used refresh tokens leave the state file, and nothing about them is forgotten.
//
// Writing the state file holds up every request, and used tokens were 94% of it.
// Once a used token's grace window has closed it moves to a file for the day it
// expires on, to which lines are only added. Pinned:
//   ① only settled tokens move, without a secret, readable by the owner alone; the
//      state file no longer grows with every renewal;
//   ② everything that asks about a login still counts them, also after a restart;
//   ③ a replay long after the move ends the login, and that is remembered;
//   ④ when the file cannot be written the tokens stay in the state file, and move later;
//   ⑤ a crash between the two writes, or in the middle of one, loses nothing;
//   ⑥ a file is deleted when its day is over, and nothing else is;
//   ⑦ without a state directory everything stays in memory, as before.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  createRefreshGrant, getSession, hashToken, initOAuthState, loginState, lookupGrant, putClient, putSession, recordBrainSwitch,
  removeUnusedClient, revokeFamily, rotateGrant, sweepGrants, untoldBrainSwitch, type AccessSession, type RefreshGrant,
} from "../src/persist.js";

const log = (s: string) => console.log(`  ${s}`);
const DAY = 86_400_000;
const now = Date.now();
const LATER = now + 61_000; // the grace window is 60 seconds
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const grant = (over: Partial<RefreshGrant> = {}): RefreshGrant => ({
  familyId: "fam_" + crypto.randomUUID(), clientId: "client_x", userId: "brain_used", scope: "brain.read brain.write",
  aud: "http://localhost/mcp", fbRefreshToken: "secret-" + crypto.randomUUID(), exp: now + 20 * DAY, createdAt: now, lastUsedAt: now, ...over,
});
const root = fs.mkdtempSync(path.join(os.tmpdir(), "bc-used-"));
let dir = "", folder = "", file = "";
const fresh = (name: string) => { dir = path.join(root, name); folder = path.join(dir, "used-tokens"); file = path.join(dir, "oauth-state.json"); initOAuthState({ dir }); };
const restart = () => initOAuthState({ dir });
const inState = () => JSON.parse(fs.readFileSync(file, "utf-8")).grants as Record<string, any>;
const files = () => (fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []);
const inFiles = () => files().flatMap((f) => fs.readFileSync(path.join(folder, f), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as [string, RefreshGrant]));
/** One login renewed `n` times. Returns its tokens, the live one last. */
function login(n: number, over: Partial<RefreshGrant> = {}): string[] {
  const g = grant(over);
  const tokens = [createRefreshGrant(g)];
  for (let i = 0; i < n; i++) tokens.push(rotateGrant(hashToken(tokens[i]), { ...g, fbRefreshToken: "secret-" + crypto.randomUUID() }));
  return tokens;
}
const logged: string[] = [];
const realError = console.error;
console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };

try {
  // ①
  fresh("one");
  const a = login(5, { familyId: "fam_a" });
  const b = login(1, { familyId: "fam_b", exp: now + 3 * DAY });
  const gemini = createRefreshGrant(grant({ persistent: true }));
  sweepGrants(now + 30_000);
  assert.equal(files().length, 0, "nothing moves inside the grace window: a retry still gets its answer");
  assert.ok(inState()[hashToken(a[4])].successorTokenEnc);
  sweepGrants(LATER);
  assert.deepEqual(files(), [`${day(now + 3 * DAY)}.jsonl`, `${day(now + 20 * DAY)}.jsonl`], "one file for each day they expire on");
  assert.deepEqual(inFiles().map(([h]) => h).sort(), [...a.slice(0, 5), b[0]].map(hashToken).sort(), "the used ones, each once");
  assert.deepEqual(Object.keys(inState()).sort(), [a[5], b[1], gemini].map(hashToken).sort(), "the state file keeps the live ones");
  for (const [, g] of inFiles()) assert.deepEqual(Object.keys(g).filter((k) => /Enc$|^fbRefreshToken$|^successorToken$/.test(k)), []);
  const text = files().map((f) => fs.readFileSync(path.join(folder, f), "utf-8")).join();
  for (const s of ["secret-", ...a, ...b]) assert.ok(!text.includes(s), `no secret or token in the files (${s.slice(0, 9)})`);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
    for (const f of files()) assert.equal(fs.statSync(path.join(folder, f)).mode & 0o777, 0o600);
  }
  const before = inFiles().length;
  sweepGrants(LATER);
  assert.equal(inFiles().length, before, "a token is not written again on the next sweep");
  const size = fs.statSync(file).size;
  login(60, { familyId: "fam_busy" });
  sweepGrants(LATER);
  assert.ok(fs.statSync(file).size < size + 1500, "sixty renewals later the state file holds one more grant");
  log("① only settled tokens move, without a secret, and the state file stops growing");

  // ②
  const session = (over: Partial<AccessSession>): AccessSession => ({ userId: "brain_used", brainDir: "/x", scope: "s", aud: "a", exp: now + DAY, ...over });
  const ask = () => {
    assert.equal(lookupGrant(a[0])!.grant.rotatedTo, hashToken(a[1]));
    assert.equal(lookupGrant(a[5])!.grant.rotatedTo, undefined);
    assert.equal(loginState("fam_a"), "live");
  };
  ask(); restart(); ask();
  assert.equal(inFiles().length, 66, "a restart writes nothing");
  putClient("only-in-used", { redirectUris: ["https://x.test/"] });
  // The live token of this login expires before its used one, so only the files still know the login.
  const c = createRefreshGrant(grant({ familyId: "fam_c", clientId: "only-in-used", exp: now + 5 * DAY }));
  const cLive = rotateGrant(hashToken(c), grant({ familyId: "fam_c", clientId: "only-in-used", exp: now + DAY }));
  sweepGrants(now + 2 * DAY);
  assert.equal(lookupGrant(cLive), null);
  assert.equal(inState()[hashToken(c)], undefined);
  assert.equal(removeUnusedClient(["client_x"]), undefined, "a client that only used tokens refer to is in use");
  assert.equal(loginState("fam_c", now), "ended", "and the login is known, as one that is over");
  putSession("me", session({ familyId: "fam_me" })); putSession("other", session({ familyId: "fam_a" }));
  recordBrainSwitch(getSession("me")!, { brainId: "z", name: "Z", app: "claude", at: now, fromId: "y" });
  assert.equal(untoldBrainSwitch(getSession("other")!)?.brainId, "z", "and is told about a brain switch");
  log("② lookups, login states, clients and brain switches count them, before and after a restart");

  // ③
  restart();
  const seen = lookupGrant(a[1])!.grant;
  assert.ok(seen.rotatedTo && !seen.revoked && !seen.successorToken, "seen as used, with no grace left: oauth.ts takes that for theft");
  assert.equal(revokeFamily("fam_a", { accountGone: true }), 6);
  for (let i = 0; i < 2; i++) {
    for (const t of a) assert.equal(lookupGrant(t)!.grant.revoked, true);
    assert.equal(loginState("fam_a"), "unknown", "the account is gone, and that is remembered too");
    assert.equal(revokeFamily("fam_a"), 0, "nothing left to revoke");
    restart();
  }
  assert.equal(lookupGrant(b[0])!.grant.revoked, undefined, "another login is untouched");
  assert.deepEqual(logged, []);
  log("③ a replay long after the move ends the login, for good");

  // ④
  fresh("four");
  fs.writeFileSync(folder, "a file where the folder should be");
  const d = login(3, { familyId: "fam_d" });
  sweepGrants(LATER);
  assert.match(logged.splice(0).join("|"), /^\[connector\] used-token file not written, 3 token\(s\) stay in the state file: /);
  assert.equal(Object.keys(inState()).length, 4, "all still in the state file");
  restart(); logged.length = 0;
  for (const t of d) assert.ok(lookupGrant(t));
  fs.rmSync(folder);
  sweepGrants(LATER);
  assert.equal(inFiles().length, 3);
  assert.equal(Object.keys(inState()).length, 1, "and they move once it can be written");
  fs.rmSync(folder, { recursive: true }); fs.writeFileSync(folder, "again");
  assert.equal(revokeFamily("fam_d"), 4);
  assert.equal(Object.values(inState()).filter((g) => g.revoked).length, 4, "a revocation that cannot be added to the files is kept in the state file");
  restart(); logged.length = 0;
  for (const t of d) assert.equal(lookupGrant(t)!.grant.revoked, true);
  log("④ when the file cannot be written nothing is lost, and the tokens move later");

  // ⑤
  fresh("five");
  const e = login(2, { familyId: "fam_e" });
  const stateBefore = fs.readFileSync(file);
  sweepGrants(LATER);
  fs.writeFileSync(file, stateBefore); // killed after the used-token file was written, before the state file was
  restart();
  assert.equal(lookupGrant(e[1])!.grant.successorToken, e[2], "the state file's word: the retry in the grace window still works");
  sweepGrants(LATER);
  restart();
  assert.ok(e.every((t) => lookupGrant(t)) && Object.keys(inState()).length === 1);
  const last = path.join(folder, files()[0]);
  fs.appendFileSync(last, '\n["cut-short",{"familyId":"fam'); // killed half way through a line
  const f = login(1, { familyId: "fam_f" });
  sweepGrants(LATER);
  restart();
  assert.ok(lookupGrant(f[0])!.grant.rotatedTo, "the line after the cut one is whole");
  assert.deepEqual(logged.splice(0), ["[connector] skipped 1 unreadable line(s) about used refresh tokens"]);
  log("⑤ a crash between or during the writes loses nothing");

  // ⑥
  const g = login(1, { familyId: "fam_g", exp: now + 2 * DAY });
  sweepGrants(LATER);
  fs.writeFileSync(path.join(folder, "notes.txt"), "not ours");
  assert.equal(files().length, 3);
  sweepGrants(now + 2 * DAY + 1);
  assert.equal(lookupGrant(g[0]), null, "expired");
  assert.ok(files().includes(`${day(now + 2 * DAY)}.jsonl`), "its file stays until the day is over");
  sweepGrants(now + 3 * DAY + 1);
  assert.deepEqual(files(), [`${day(now + 20 * DAY)}.jsonl`, "notes.txt"].sort());
  assert.ok(lookupGrant(e[0]) && lookupGrant(f[0]));
  log("⑥ a file goes when its day is over, and only that");

  // ⑦
  initOAuthState({ dir: null });
  const h = login(2, { familyId: "fam_h" });
  sweepGrants(LATER);
  assert.ok(h.every((t) => lookupGrant(t)) && loginState("fam_h") === "live");
  assert.equal(revokeFamily("fam_h"), 3);
  assert.deepEqual(logged, []);
  log("⑦ without a state directory everything stays in memory");
  console.log("\n✅ USED TOKENS: out of the way, and none is forgotten.");
} catch (err) {
  realError("\n❌ used tokens test failed:", err);
  process.exitCode = 1;
} finally {
  console.error = realError;
  fs.rmSync(root, { recursive: true, force: true });
}
