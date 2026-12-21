// Who is told about a brain switch (persist.ts). The brain in use is the
// account's choice, so brain_use in one app moves the user's other apps; each of
// those sign-ins is told once (server.ts adds the words). Pinned here:
//   • the sign-in that switched is not told; every other live sign-in of that
//     user is, and nobody else's;
//   • a sign-in is one login across its hourly token renewals;
//   • what is still to be told survives a restart of the connector, and so does
//     having been told;
//   • a sign-in made after the switch is told nothing.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { issueToken } from "../src/auth.js";
import { getSession, initOAuthState, recordBrainSwitch, toldBrainSwitch, untoldBrainSwitch, getBrainChoice } from "../src/persist.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-told-"));
const key = "c".repeat(64);
const restart = () => initOAuthState({ dir, key });
const signIn = (user: string, familyId?: string) =>
  issueToken(user, `/tmp/${user}/.brain`, { aud: "http://localhost/mcp", scope: "brain.read brain.write", clientId: `client-${familyId}`, familyId });
const s = (token: string) => getSession(token)!;

try {
  restart();
  const cursor = signIn("brain_ann", "fam_cursor");
  const claude = signIn("brain_ann", "fam_claude");
  const dev = signIn("brain_ann"); // a token from no login (dev, tests): stands for itself
  const other = signIn("brain_bob", "fam_bob");

  assert.equal(untoldBrainSwitch(s(claude)), undefined, "nothing to tell before any switch");
  recordBrainSwitch(s(cursor), { brainId: "home", name: "Home", fromId: "work", fromName: "Work", app: "cursor", at: 1_000 });
  assert.equal(getBrainChoice("brain_ann"), "home", "the switch is the choice");
  assert.equal(untoldBrainSwitch(s(cursor)), undefined, "the sign-in that switched is not told");
  assert.equal(untoldBrainSwitch(s(claude))?.name, "Home");
  assert.equal(untoldBrainSwitch(s(dev))?.fromName, "Work");
  assert.equal(untoldBrainSwitch(s(other)), undefined, "another user is not told");
  console.log("  ① a switch is told to the user's other sign-ins, not to the one that made it, not to anyone else");

  // The hourly renewal gives the same login a new token.
  const claudeRenewed = signIn("brain_ann", "fam_claude");
  assert.equal(untoldBrainSwitch(s(claudeRenewed))?.name, "Home", "a renewed token is the same sign-in");
  const cursorRenewed = signIn("brain_ann", "fam_cursor");
  assert.equal(untoldBrainSwitch(s(cursorRenewed)), undefined);
  console.log("  ② a sign-in is one login across its token renewals");

  restart();
  assert.equal(untoldBrainSwitch(s(claude))?.name, "Home", "still to be told after a restart");
  assert.equal(untoldBrainSwitch(s(dev))?.name, "Home");
  toldBrainSwitch(s(claudeRenewed));
  assert.equal(untoldBrainSwitch(s(claude)), undefined, "told once, for every token of that sign-in");
  assert.equal(untoldBrainSwitch(s(dev))?.name, "Home", "the others are still to be told");
  restart();
  assert.equal(untoldBrainSwitch(s(claudeRenewed)), undefined, "having been told survives a restart too");
  assert.equal(untoldBrainSwitch(s(dev))?.name, "Home");
  console.log("  ③ what is still to be told, and what was told, survive a restart");

  const late = signIn("brain_ann", "fam_late");
  assert.equal(untoldBrainSwitch(s(late)), undefined, "a sign-in made after the switch was never on the other brain");
  // The next switch starts over: everyone but its maker, the late sign-in included.
  recordBrainSwitch(s(claude), { brainId: "work", name: "Work", fromId: "home", fromName: "Home", app: "claude", at: 2_000 });
  assert.equal(untoldBrainSwitch(s(claude)), undefined);
  assert.equal(untoldBrainSwitch(s(cursor))?.name, "Work");
  assert.equal(untoldBrainSwitch(s(late))?.app, "claude");
  console.log("  ④ a sign-in made after a switch is told nothing; the next switch is told to all but its maker");

  // There and back. `dev` was never told about the first switch, and it last
  // used Work: now the account is on Work again, so it has nothing to be told.
  assert.equal(untoldBrainSwitch(s(dev)), undefined, "back on the brain it last used");
  // On to a third brain without the others having called: each is told from the
  // brain IT last used, which is not the same for all of them.
  recordBrainSwitch(s(claude), { brainId: "fresh", name: "Fresh", fromId: "work", fromName: "Work", app: "claude", at: 3_000 });
  assert.deepEqual([untoldBrainSwitch(s(cursor))?.fromName, untoldBrainSwitch(s(cursor))?.name], ["Home", "Fresh"], "cursor last used Home");
  assert.deepEqual([untoldBrainSwitch(s(dev))?.fromName, untoldBrainSwitch(s(dev))?.name], ["Work", "Fresh"], "dev last used Work");
  restart();
  assert.equal(untoldBrainSwitch(s(cursor))?.fromName, "Home", "which brain each last used survives a restart");
  // And back to Home: cursor is where it was; dev is not.
  recordBrainSwitch(s(claude), { brainId: "home", name: "Home", fromId: "fresh", fromName: "Fresh", app: "claude", at: 4_000 });
  assert.equal(untoldBrainSwitch(s(cursor)), undefined);
  assert.equal(untoldBrainSwitch(s(dev))?.fromName, "Work");
  assert.equal(untoldBrainSwitch(s(late)), undefined, "late signed in on Home and is back on it");
  console.log("  ⑤ a switch there and back tells nothing to a sign-in that is on the brain it last used; otherwise it is told from that brain");

  // A state file written before this existed, or with a damaged entry, loads without it.
  const file = path.join(dir, "oauth-state.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(untoldBrainSwitch(s(dev)), "something is still to be told before the file is damaged");
  // The list form of the first hour: it cannot say which brain a sign-in last used.
  raw.brainSwitches = { brain_ann: { brainId: "home", name: "Home", app: "claude", at: 4_000, fromName: "Fresh", pending: Object.keys(raw.brainSwitches.brain_ann.pending) }, brain_bob: null, brain_cy: { brainId: 7, pending: "x" } };
  fs.writeFileSync(file, JSON.stringify(raw));
  restart();
  assert.equal(untoldBrainSwitch(s(dev)), undefined);
  assert.equal(getBrainChoice("brain_ann"), "home", "the choice itself is kept");
  console.log("  ⑥ a damaged record, or one in the first hour's list form, is dropped; the choice is kept");

  console.log("\n✅ BRAIN SWITCH TOLD: every other sign-in of the user is told once, across renewals and restarts.");
} catch (e) {
  console.error("\n❌ brain-switch-told test failed:", e);
  process.exitCode = 1;
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
