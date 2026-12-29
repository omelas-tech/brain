// The sign-in state file is written once for each sign-in, renewal and revocation.
//
// The file holds every login, and writing it holds up every other request. A
// renewal used to write it twice and to encrypt every grant again each time. Pinned:
//   ① a sign-in, a renewal, a replay in the grace window, a Gemini renewal and a
//      revocation each write the file once, and what the app is given is already in it;
//   ② a grant that did not change keeps its text, one that did is written as it is
//      now, and both still decrypt after a restart;
//   ③ a change that throws half way is still written, and a later one as well;
//   ④ a grant cannot be edited in place, which would never reach the file;
//   ⑤ the file is plain JSON in the shape it always had, so an older connector reads it;
//   ⑥ another key or another state directory never gets text made for the last one.
//
// Run: npm test   (from connector/)

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApp } from "../src/server.js";
import { issueToken } from "../src/auth.js";
import {
  createRefreshGrant, getSession, hashToken, initOAuthState, lookupGrant, putClient, revokeFamily, rotateGrant,
  saveOAuthState, saveOnce, setBrainChoice, sweepGrants, updateGrant, type RefreshGrant,
} from "../src/persist.js";

const b64url = (b: Buffer) => b.toString("base64url");
const log = (s: string) => console.log(`  ${s}`);
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "bc-saves-"));

// Every write of the file ends in one rename.
let writes = 0;
const realRename = fs.renameSync;
fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
  if (String(to).endsWith("oauth-state.json")) writes++;
  return realRename(from, to);
}) as typeof fs.renameSync;
async function writesDuring<T>(what: () => T | Promise<T>): Promise<[number, T]> {
  const before = writes;
  const result = await what();
  return [writes - before, result];
}

const grant = (over: Partial<RefreshGrant> = {}): RefreshGrant => ({
  familyId: "fam_" + crypto.randomUUID(), clientId: "client_x", userId: "brain_saves", scope: "brain.read brain.write",
  aud: "http://localhost/mcp", fbRefreshToken: "secret-" + crypto.randomUUID(),
  exp: Date.now() + 3600_000, createdAt: Date.now(), lastUsedAt: Date.now(), ...over,
});

async function main() {
  process.env.CONNECTOR_BRAIN_BASE = tmpDir();
  process.env.CONNECTOR_DEV_AUTH = "1"; // headless dev login
  for (const k of ["NODE_ENV", "FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "CONNECTOR_STATE_KEY", "CONNECTOR_REFRESH_GRACE_MS"]) delete process.env[k];
  const dir = tmpDir();
  const file = path.join(dir, "oauth-state.json");
  const onDisk = () => JSON.parse(fs.readFileSync(file, "utf-8"));
  const restart = () => initOAuthState({ dir });
  restart();

  const srv = createApp().listen(0);
  await new Promise((r) => srv.once("listening", r));
  const base = `http://localhost:${(srv.address() as import("node:net").AddressInfo).port}`;
  const post = async (where: string, params: Record<string, string>) => {
    const res = await fetch(`${base}${where}`, { method: "POST", body: new URLSearchParams(params) });
    const text = await res.text();
    // Read before anything else runs: what the app was given has to be there already.
    return { status: res.status, body: text ? JSON.parse(text) : null, disk: onDisk() };
  };

  try {
    // ① one write each
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const reg: any = await (await fetch(`${base}/register`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [redirectUri] }),
    })).json();
    const verifier = b64url(crypto.randomBytes(32));
    const authUrl = new URL(`${base}/authorize`);
    authUrl.search = new URLSearchParams({
      response_type: "code", client_id: reg.client_id, redirect_uri: redirectUri, resource: `${base}/mcp`, scope: "brain.read brain.write",
      code_challenge: b64url(crypto.createHash("sha256").update(verifier).digest()), code_challenge_method: "S256", state: "s",
    }).toString();
    const code = new URL((await fetch(authUrl, { redirect: "manual" })).headers.get("location")!).searchParams.get("code")!;
    const [nLogin, login] = await writesDuring(() => post("/token", {
      grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: reg.client_id, code_verifier: verifier, resource: `${base}/mcp`,
    }));
    assert.equal(login.status, 200);
    assert.equal(nLogin, 1, "a sign-in writes the file once");
    const saved = (r: typeof login) => {
      assert.ok(r.disk.grants[hashToken(r.body.refresh_token)], "the refresh token the app got is on disk");
      assert.ok(r.disk.sessions[hashToken(r.body.access_token)], "the access token the app got is on disk");
    };
    saved(login);

    const renew = (refresh_token: string) => post("/token", { grant_type: "refresh_token", refresh_token, client_id: reg.client_id });
    const [nRenew, r1] = await writesDuring(() => renew(login.body.refresh_token));
    assert.equal(r1.status, 200);
    assert.equal(nRenew, 1, "a renewal writes the file once");
    saved(r1);
    assert.equal(r1.disk.grants[hashToken(login.body.refresh_token)].rotatedTo, hashToken(r1.body.refresh_token), "in the same write as the used token's mark");

    const [nReplay, replay] = await writesDuring(() => renew(login.body.refresh_token));
    assert.equal(replay.body.refresh_token, r1.body.refresh_token, "a replay in the grace window gets the same successor");
    assert.equal(nReplay, 1, "a replay writes the file once");
    saved(replay);

    const persistent = createRefreshGrant({ ...lookupGrant(r1.body.refresh_token)!.grant, familyId: "fam_gemini", persistent: true, profile: "gemini", exp: Date.now() + 1000 });
    const [nGemini, gemini] = await writesDuring(() => renew(persistent));
    assert.equal(gemini.body.refresh_token, persistent, "Gemini keeps its token");
    assert.equal(nGemini, 1, "a Gemini renewal writes the file once");
    assert.ok(gemini.disk.grants[hashToken(persistent)].exp > Date.now() + 24 * 3600_000, "and its new expiry is on disk");

    const [nRevoke, revoked] = await writesDuring(() => post("/revoke", { token: r1.body.refresh_token, client_id: reg.client_id }));
    assert.equal(revoked.status, 200);
    assert.equal(nRevoke, 1, "a revocation writes the file once");
    assert.equal(revoked.disk.grants[hashToken(r1.body.refresh_token)].revoked, true);
    for (const t of [login, r1, replay]) assert.equal(revoked.disk.sessions[hashToken(t.body.access_token)].revoked, true, "with every access token of the login");
    log("① a sign-in, a renewal, a replay, a Gemini renewal and a revocation: one write each, saved before the answer");

    // ② unchanged text is kept, changed grants are written as they are now
    const still = createRefreshGrant(grant({ fbRefreshToken: "secret-still" }));
    const moving = createRefreshGrant(grant({ fbRefreshToken: "secret-first" }));
    const before = onDisk().grants;
    updateGrant(hashToken(moving), { fbRefreshToken: "secret-second", brainId: "b2" });
    const after = onDisk().grants;
    assert.deepEqual(after[hashToken(still)], before[hashToken(still)], "the untouched grant has the same encrypted text");
    assert.notEqual(after[hashToken(moving)].fbRefreshTokenEnc, before[hashToken(moving)].fbRefreshTokenEnc);
    assert.equal(after[hashToken(moving)].brainId, "b2");
    const next = rotateGrant(hashToken(moving), grant({ fbRefreshToken: "secret-third" }));
    process.env.CONNECTOR_REFRESH_GRACE_MS = "0";
    await new Promise((r) => setTimeout(r, 5));
    sweepGrants();
    delete process.env.CONNECTOR_REFRESH_GRACE_MS;
    assert.equal(onDisk().grants[hashToken(moving)], undefined, "after the grace window a used token leaves the file (used-tokens.test.ts), and the successor kept for it is gone");
    for (let i = 0; i < 2; i++) {
      restart();
      assert.equal(lookupGrant(still)!.grant.fbRefreshToken, "secret-still");
      assert.equal(lookupGrant(next)!.grant.fbRefreshToken, "secret-third");
      assert.equal(lookupGrant(moving)!.grant.fbRefreshToken, undefined, "a used token keeps no credential");
      assert.equal(lookupGrant(moving)!.grant.rotatedTo, hashToken(next));
      saveOAuthState(); // written again from what was read
    }
    const raw = fs.readFileSync(file, "utf-8");
    for (const s of ["secret-", still, moving, next]) assert.ok(!raw.includes(s), "no secret and no token in the clear");
    revokeFamily(lookupGrant(still)!.grant.familyId);
    assert.equal(onDisk().grants[hashToken(still)].revoked, true);
    assert.equal(onDisk().grants[hashToken(still)].fbRefreshTokenEnc, undefined, "a revoked login keeps no credential");
    log("② an untouched grant keeps its text, a changed one is written as it is now; both decrypt after a restart");

    // ③ throwing, nesting, nothing to write
    let inside = "";
    const [nThrow] = await writesDuring(() => assert.throws(() => saveOnce(() => {
      inside = createRefreshGrant(grant());
      throw new Error("half way");
    }), /half way/));
    assert.equal(nThrow, 1);
    assert.ok(onDisk().grants[hashToken(inside)], "what changed before the throw is on disk");
    const [nNested] = await writesDuring(() => saveOnce(() => {
      createRefreshGrant(grant());
      saveOnce(() => { createRefreshGrant(grant()); setBrainChoice("brain_saves", "b9"); });
      issueToken("brain_saves", "/tmp/x", { aud: "a" });
    }));
    assert.equal(nNested, 1, "one inside another: still one write, at the end");
    assert.equal(onDisk().brainChoices.brain_saves, "b9");
    assert.equal((await writesDuring(() => saveOnce(() => 1)))[0], 0, "nothing changed, nothing written");
    assert.equal((await writesDuring(() => createRefreshGrant(grant())))[0], 1, "and a change on its own is written at once, as before");
    // An async change is outside the promise, but must not lose anything.
    let late = "";
    await saveOnce(async () => { createRefreshGrant(grant()); await null; late = createRefreshGrant(grant()); });
    assert.ok(onDisk().grants[hashToken(late)], "a change after an await is written too");
    log("③ a throw, nesting and an async change lose nothing");

    // ④ no edit in place
    const mine = grant();
    const kept = createRefreshGrant(mine);
    assert.throws(() => { (lookupGrant(kept)!.grant as RefreshGrant).revoked = true; }, TypeError);
    mine.revoked = true; // the caller's own object is not the one kept
    assert.equal(lookupGrant(kept)!.grant.revoked, undefined);
    log("④ a kept grant cannot be edited in place");

    // ⑤ the shape on disk
    putClient('odd "client"\n', { redirectUris: ["https://x.test/ü"], name: "Zoë \u2028" });
    createRefreshGrant(grant({ identityNote: 'quote " and \\ and \u2028 and ü', brainId: undefined }));
    const text = fs.readFileSync(file, "utf-8");
    const state = JSON.parse(text);
    assert.equal(JSON.stringify(state), text, "the text is what JSON.stringify makes of it");
    assert.deepEqual(Object.keys(state), ["version", "clients", "grants", "brainChoices", "brainSwitches", "sessions", "pendingLogins"]);
    assert.equal(state.version, 1);
    assert.ok(Object.values<any>(state.grants).some((g) => g.identityNote === 'quote " and \\ and \u2028 and ü'));
    assert.equal(state.clients['odd "client"\n'].name, "Zoë \u2028");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "only the service can read it");
    assert.ok(!fs.existsSync(`${file}.tmp`));
    log("⑤ the file is the same plain JSON as before, readable by the service only");

    // ⑥ another directory, another key
    const other = tmpDir();
    initOAuthState({ dir: other, key: "ab".repeat(32) });
    const there = createRefreshGrant(grant({ fbRefreshToken: "secret-there" }));
    initOAuthState({ dir: other, key: "cd".repeat(32) });
    assert.equal(lookupGrant(there), null, "another key cannot read it: that login has to sign in again");
    initOAuthState({ dir: other, key: "ab".repeat(32) });
    assert.equal(lookupGrant(there)!.grant.fbRefreshToken, "secret-there");
    initOAuthState({ dir: null }); // memory only
    const memory = createRefreshGrant(grant());
    assert.ok(lookupGrant(memory));
    assert.equal((await writesDuring(() => saveOnce(() => createRefreshGrant(grant()))))[0], 0, "no directory, no write");
    restart();
    assert.equal(lookupGrant(memory), null);
    assert.ok(lookupGrant(kept) && getSession("none") === undefined);
    fs.rmSync(other, { recursive: true, force: true });
    log("⑥ another key or directory starts clean");

    console.log("\n✅ SIGN-IN SAVES: one write each, on disk before the app has its answer.");
  } finally {
    srv.close();
    initOAuthState({ dir: null });
    fs.renameSync = realRename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => { console.error("\n❌ sign-in saves test failed:", e); process.exit(1); });
