/**
 * Brain Memory — signed provenance (Ed25519)
 *
 * A memory's `origin` decides how much it is trusted: `user` memories rank at
 * full weight and may be pinned, `external` ones wait in quarantine. Until now
 * that label was just a string in a Markdown file and in index.json, so
 * anything able to write either file — another program in the home directory,
 * a tampered sync tarball, a stolen Brain Cloud account pushing to every device
 * — could mint a `user` memory by typing the word.
 *
 * Signing binds the trust-bearing fields to the writer that stored them. Every
 * write path signs `{ id, type, origin, created, title, body hash, authorization }`
 * with the writer's private key; recall checks the signature against the index
 * entry *and* the file body before letting a memory carry its origin's weight.
 * This follows SMSR (arXiv:2606.12703): signing provenance at write time took
 * unsigned injection from 93–100% success to 0%, and the paper proves no
 * retrieval-time filter without provenance can be certified.
 *
 * ── What it does NOT defend ──────────────────────────────────────────────
 * A writer that holds a trusted key is trusted. If a model calls
 * `brain_memorize` with `origin: "agent-inferred"` for text it actually read on
 * a web page, the write is signed and valid: the signature proves who wrote it,
 * not whether the writer told the truth. That case needs the *host* to set
 * origin from what the agent did (tool outputs read in the turn), not the
 * model's say-so. Signing is the integrity layer underneath that, not a
 * replacement for it.
 *
 * ── Keys and trust ───────────────────────────────────────────────────────
 * Each writer — a device's CLI, the hosted connector — has its own key pair.
 * The private key lives in `<brain>/.local/signing-key.pem` (mode 0600), or at
 * the path in BRAIN_SIGNING_KEY (the connector's service key). `.local/` is
 * excluded from every sync path, so a key never leaves the machine.
 *
 * Each device decides for itself which writers it trusts, in
 * `<brain>/.local/trusted-signers.json`. Its own key is always trusted. A
 * second laptop or the connector is trusted by adding its public key
 * (`brain keys trust`). The trust list is local for the same reason the key is:
 * a list that synced could be extended by whoever controls the sync.
 *
 * ── Modes (config.json `signature_mode`) ─────────────────────────────────
 *   off     — no checks.
 *   flag    — (default) results carry `signature: valid|unsigned|invalid|
 *             untrusted-signer`; ranking is unchanged. Lets a brain with years
 *             of unsigned memories adopt signing without anything vanishing.
 *   enforce — a result whose signature is not valid is treated as origin
 *             `external` for this read: trust-weighted down, marked low-trust,
 *             and held out of results under quarantine `enforce`.
 * `brain keys sign-existing` signs every current memory once, as the user's
 * statement that the brain as it stands is theirs — the same idea as
 * `brain audit --rebaseline`.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readMemoryFile, memoryBody } = require('./memory-file');
const { withBrainLock } = require('./brain-lock');

const SIG_VERSION = 1;
const LOCAL_DIR = '.local';
const KEY_FILE = 'signing-key.pem';
const TRUST_FILE = 'trusted-signers.json';
const MODES = ['off', 'flag', 'enforce'];
const DEFAULT_MODE = 'flag';

function sha256hex(text) {
  return crypto.createHash('sha256').update(String(text), 'utf-8').digest('hex');
}

/** Body normalisation shared by signer and verifier: surrounding whitespace is not content. */
function bodyDigest(body) {
  return sha256hex(String(body == null ? '' : body).trim());
}

/** The memory body of a Markdown file (everything after the frontmatter). */
function bodyOfFile(text) {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

/** Short, stable id of a public key: first 16 hex chars of sha256(spki der). */
function keyIdOf(publicKey) {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16);
}

function publicKeyB64(publicKey) {
  return publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

function publicKeyFromB64(b64) {
  return crypto.createPublicKey({ key: Buffer.from(String(b64), 'base64'), format: 'der', type: 'spki' });
}

function keyPath(brainDir) {
  const env = process.env.BRAIN_SIGNING_KEY && process.env.BRAIN_SIGNING_KEY.trim();
  return env ? path.resolve(env) : path.join(brainDir, LOCAL_DIR, KEY_FILE);
}

/** What is wrong with the key file, and what to do. Never what is in it. */
function unusableKey(file, err) {
  // Set by whoever runs a server: its callers do not get to see where the key is.
  if (process.env.BRAIN_SIGNING_KEY && process.env.BRAIN_SIGNING_KEY.trim()) return 'The signing key that BRAIN_SIGNING_KEY points to cannot be used. Nothing was stored';
  if (/^(EACCES|EPERM|EISDIR|EIO|EBUSY|EMFILE)$/.test(err.code)) return `The signing key cannot be read (${err.code}): ${file}. Nothing was stored`;
  return `The signing key is damaged: ${file}. Nothing was stored. Put the file back from a backup, or move it away: ` +
    'the next memory then makes a new key, and `brain keys sign-existing` signs your existing memories with it';
}

/**
 * This writer's key pair, created on first use.
 * @returns {{ privateKey, publicKey, keyId: string, publicKeyB64: string }}
 */
function loadOrCreateKey(brainDir) {
  const file = keyPath(brainDir);
  let privateKey;
  try {
    privateKey = crypto.createPrivateKey(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(unusableKey(file, err));
    const pair = crypto.generateKeyPairSync('ed25519');
    privateKey = pair.privateKey;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  }
  const publicKey = crypto.createPublicKey(privateKey);
  return { privateKey, publicKey, keyId: keyIdOf(publicKey), publicKeyB64: publicKeyB64(publicKey) };
}

/** Trusted signers on this device: { keyId: { public_key, label, added } }. Own key included. */
function readTrust(brainDir) {
  let keys = {};
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(brainDir, LOCAL_DIR, TRUST_FILE), 'utf-8'));
    if (raw && raw.keys && typeof raw.keys === 'object') keys = raw.keys;
  } catch (_) { /* none yet */ }
  return keys;
}

function writeTrust(brainDir, keys) {
  const dir = path.join(brainDir, LOCAL_DIR);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, TRUST_FILE);
  const tmp = `${file}.tmp.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, keys }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Trust another writer's public key on this device.
 * @returns {{ key_id: string, label: string } | { error: string }}
 */
function trustSigner(brainDir, publicKeyBase64, label = '') {
  let pub;
  try { pub = publicKeyFromB64(publicKeyBase64); } catch (_) {
    return { error: 'Not a valid Ed25519 public key (expected base64 SPKI DER, as `brain keys show` prints it)' };
  }
  if (pub.asymmetricKeyType !== 'ed25519') return { error: 'Only Ed25519 keys are accepted' };
  const keyId = keyIdOf(pub);
  // Read and written under the brain's lock, so two calls at once both land.
  return withBrainLock(brainDir, () => {
    const keys = readTrust(brainDir);
    keys[keyId] = { public_key: publicKeyB64(pub), label: String(label || '').slice(0, 80), added: new Date().toISOString() };
    writeTrust(brainDir, keys);
    return { key_id: keyId, label: keys[keyId].label };
  });
}

function untrustSigner(brainDir, keyId) {
  return withBrainLock(brainDir, () => {
    const keys = readTrust(brainDir);
    if (!Object.hasOwn(keys, keyId)) return { error: `Not a trusted signer: ${keyId}` };
    delete keys[keyId];
    writeTrust(brainDir, keys);
    return { key_id: keyId, removed: true };
  });
}

/** The exact bytes a signature covers. Field order is fixed. */
function canonicalPayload(fields) {
  return JSON.stringify({
    v: SIG_VERSION,
    id: String(fields.id || ''),
    type: String(fields.type || ''),
    origin: String(fields.origin || ''),
    created: String(fields.created || ''),
    title: String(fields.title || ''),
    body: bodyDigest(fields.body),
    authorization: Boolean(fields.authorization),
  });
}

/**
 * Sign a memory's trust-bearing fields.
 * @param {Object} key - from loadOrCreateKey
 * @param {Object} fields - { id, type, origin, created, title, body, authorization }
 * @returns {string} `ed25519:<keyId>:<base64 signature>`
 */
function signFields(key, fields) {
  const sig = crypto.sign(null, Buffer.from(canonicalPayload(fields), 'utf-8'), key.privateKey);
  return `ed25519:${key.keyId}:${sig.toString('base64')}`;
}

/**
 * Check a signature against the fields it should cover.
 *
 * @param {string} brainDir
 * @param {string} sig - `ed25519:<keyId>:<base64 signature>`
 * @param {Object|Function} fields - as for signFields, or a function that returns
 *   them (called only when the signer is known) or null when they cannot be read
 * @param {Object} [ctx] - { trust } reuse a trust map
 * @returns {'valid'|'unsigned'|'invalid'|'untrusted-signer'}
 */
function verifyFields(brainDir, sig, fields, ctx = {}) {
  if (!sig) return 'unsigned';
  const m = /^ed25519:([0-9a-f]{16}):([A-Za-z0-9+/=]+)$/.exec(String(sig));
  if (!m) return 'invalid';
  const [, keyId, sigB64] = m;

  let trust = ctx.trust;
  if (!trust) {
    trust = { ...readTrust(brainDir) };
    try {
      const own = loadOwnPublicKey(brainDir);
      if (own) trust[own.keyId] = { public_key: own.publicKeyB64 };
    } catch (_) { /* unreadable key: own signatures cannot be checked */ }
  }
  const signer = trust[keyId];
  if (!signer) return 'untrusted-signer';

  const covered = typeof fields === 'function' ? fields() : fields;
  if (!covered) return 'invalid';
  try {
    const ok = crypto.verify(null, Buffer.from(canonicalPayload(covered), 'utf-8'), publicKeyFromB64(signer.public_key), Buffer.from(sigB64, 'base64'));
    return ok ? 'valid' : 'invalid';
  } catch (_) {
    return 'invalid';
  }
}

/**
 * Check a memory's signature against its index entry and on-disk body.
 *
 * @param {string} brainDir
 * @param {string} id
 * @param {Object} entry - index entry (supplies origin/title/type/created/sig)
 * @param {Object} [ctx] - { trust, raw } reuse a trust map or verify an already-read memory
 * @returns {'valid'|'unsigned'|'invalid'|'untrusted-signer'}
 */
function verifyEntry(brainDir, id, entry, ctx = {}) {
  return verifyFields(brainDir, entry && entry.sig, () => {
    const body = ctx.raw === undefined ? readMemoryFile(brainDir, id, entry.path)?.body : memoryBody(ctx.raw, id);
    if (body == null) return null;
    return { id, type: entry.type, origin: entry.origin, created: entry.created, title: entry.title, body, authorization: entry.authorization };
  }, ctx);
}

/** Own public key without creating one (verification must never write a key). */
function loadOwnPublicKey(brainDir) {
  try {
    const priv = crypto.createPrivateKey(fs.readFileSync(keyPath(brainDir), 'utf-8'));
    const pub = crypto.createPublicKey(priv);
    return { keyId: keyIdOf(pub), publicKeyB64: publicKeyB64(pub) };
  } catch (_) {
    return null;
  }
}

/** Trust map for a batch of checks: the trust file plus this device's own key. */
function trustContext(brainDir) {
  const trust = { ...readTrust(brainDir) };
  const own = loadOwnPublicKey(brainDir);
  if (own) trust[own.keyId] = { public_key: own.publicKeyB64, label: 'this device' };
  return { trust };
}

function signatureMode(config) {
  const m = config && config.signature_mode;
  return MODES.includes(m) ? m : DEFAULT_MODE;
}

/**
 * Apply signature policy to a ranked result list (the final, small set).
 *
 * flag:    annotate each result with `signature`.
 * enforce: annotate, and treat a non-valid result as origin `external` for
 *          this read — `effective_origin`, low_trust, and `signature_hold`
 *          so callers in quarantine-enforce mode can drop it.
 *
 * @returns {Object[]} new result objects (inputs untouched)
 */
function applySignaturePolicy(brainDir, results, config) {
  const mode = signatureMode(config);
  if (mode === 'off' || !Array.isArray(results) || results.length === 0) return results;
  const ctx = trustContext(brainDir);
  return results.map((r) => {
    const status = verifyEntry(brainDir, r.id, r, ctx);
    if (status === 'valid' || mode === 'flag') return { ...r, signature: status };
    return { ...r, signature: status, effective_origin: 'external', signature_hold: true };
  });
}

/**
 * Screen a ranked candidate list before the top-N cut, verifying only as many
 * candidates as the cut needs (each check reads one file).
 *
 * flag:    every survivor carries `signature`; nothing is dropped or changed.
 * enforce: a candidate whose signature is not valid has its origin replaced by
 *          `external` (the claimed one kept as `claimed_origin`); when
 *          `hidePending` is set (quarantine enforce), it is dropped instead and
 *          counted in `held`.
 *
 * @param {Function} enough - (survivors) => boolean, true once the cut is filled
 * @returns {{ list: Object[], held: number, mode: string }}
 */
function screenRanked(brainDir, ranked, config, { hidePending = false, enough = () => false } = {}) {
  const mode = signatureMode(config);
  if (mode === 'off') return { list: ranked, held: 0, mode };
  const ctx = trustContext(brainDir);
  const list = [];
  let held = 0;
  for (const mem of ranked) {
    const status = verifyEntry(brainDir, mem.id, mem, ctx);
    if (status === 'valid' || mode === 'flag') {
      list.push({ ...mem, signature: status });
    } else if (hidePending) {
      held++;
    } else {
      list.push({ ...mem, signature: status, claimed_origin: mem.origin || null, origin: 'external' });
    }
    if (enough(list)) break;
  }
  return { list, held, mode };
}

/** Re-sign an existing memory from its index entry and file (sign-existing, approve). */
function signExisting(brainDir, id, entry, key) {
  const file = readMemoryFile(brainDir, id, entry.path);
  if (!file) throw new Error('Memory file unavailable or inconsistent with the index');
  return signFields(key, {
    id, type: entry.type, origin: entry.origin, created: entry.created,
    title: entry.title, body: file.body, authorization: entry.authorization,
  });
}

module.exports = {
  SIG_VERSION,
  MODES,
  DEFAULT_MODE,
  bodyDigest,
  bodyOfFile,
  canonicalPayload,
  loadOrCreateKey,
  loadOwnPublicKey,
  readTrust,
  trustSigner,
  untrustSigner,
  trustContext,
  signFields,
  signExisting,
  verifyFields,
  verifyEntry,
  signatureMode,
  applySignaturePolicy,
  screenRanked,
};
