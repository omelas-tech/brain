#!/usr/bin/env node

/**
 * brain keys — signed provenance keys and trust (see src/signing.js).
 *
 * Usage:
 *   brain keys show                     This writer's key id and public key
 *   brain keys list                     Signers this device trusts
 *   brain keys trust <public-key> [--label NAME]
 *                                       Trust another device's or the connector's key
 *   brain keys untrust <key-id>         Stop trusting a signer
 *   brain keys status                   Count memories by signature status
 *   brain keys sign-existing [--dry-run]
 *                                       Sign every memory that is unsigned or
 *                                       signed by an untrusted key, as this writer.
 *                                       Run it once to adopt signing: it states that
 *                                       the brain as it stands now is yours.
 *                                       Memories with an INVALID signature (edited
 *                                       since signing) are reported, never re-signed.
 */

const fs = require('fs');
const path = require('path');
const { readIndex, writeIndex, getBrainDir } = require('../src/index-manager');
const { lockBrain } = require('../src/brain-lock');
const { setFrontmatterFields } = require('../src/pinning');
const { appendAudit } = require('../src/audit');
const {
  loadOrCreateKey, readTrust, trustSigner, untrustSigner, trustContext, verifyEntry, signExisting,
} = require('../src/signing');

function emit(obj) { console.log(JSON.stringify(obj, null, 2)); }
function fail(obj) { console.error(JSON.stringify(obj)); process.exit(1); }

const USAGE = 'Usage: brain keys <show|list|trust <public-key> [--label NAME]|untrust <key-id>|status|sign-existing [--dry-run]>';

function statusCounts(brainDir, index) {
  const ctx = trustContext(brainDir);
  const counts = { valid: 0, unsigned: 0, invalid: 0, 'untrusted-signer': 0 };
  const invalid = [];
  for (const [id, entry] of Object.entries(index.memories || {})) {
    const s = verifyEntry(brainDir, id, entry, ctx);
    counts[s]++;
    if (s === 'invalid') invalid.push({ id, title: entry.title });
  }
  return { counts, invalid };
}

function main(argv) {
  try {
    return runKeys(argv || process.argv.slice(2));
  } catch (err) {
    return fail({ error: err.message });
  }
}

function runKeys(args) {
  const action = args[0];
  const brainDir = getBrainDir();

  switch (action) {
    case 'show': {
      const k = loadOrCreateKey(brainDir);
      return emit({ key_id: k.keyId, public_key: k.publicKeyB64, algorithm: 'ed25519' });
    }
    case 'list': {
      const own = loadOrCreateKey(brainDir);
      const keys = readTrust(brainDir);
      return emit({
        this_device: own.keyId,
        trusted: Object.entries(keys).map(([id, k]) => ({ key_id: id, label: k.label || '', added: k.added })),
      });
    }
    case 'trust': {
      const pub = args[1];
      if (!pub || pub.startsWith('--')) return fail({ error: USAGE });
      const li = args.indexOf('--label');
      const r = trustSigner(brainDir, pub, li !== -1 ? args[li + 1] : '');
      if (r.error) return fail(r);
      appendAudit(brainDir, { ts: new Date().toISOString(), event: 'keys-trust', key_id: r.key_id, label: r.label });
      return emit(r);
    }
    case 'untrust': {
      if (!args[1]) return fail({ error: USAGE });
      const r = untrustSigner(brainDir, args[1]);
      if (r.error) return fail(r);
      appendAudit(brainDir, { ts: new Date().toISOString(), event: 'keys-untrust', key_id: r.key_id });
      return emit(r);
    }
    case 'status': {
      const index = readIndex();
      if (!index) return fail({ error: 'No brain found' });
      return emit(statusCounts(brainDir, index));
    }
    case 'sign-existing': {
      const dryRun = args.includes('--dry-run');
      if (!dryRun) lockBrain(brainDir); // released on exit
      const index = readIndex();
      if (!index) return fail({ error: 'No brain found' });
      const key = loadOrCreateKey(brainDir);
      const ctx = trustContext(brainDir);
      const signed = [];
      const skipped = [];
      for (const [id, entry] of Object.entries(index.memories || {})) {
        const s = verifyEntry(brainDir, id, entry, ctx);
        if (s === 'valid') continue;
        if (s === 'invalid' && entry.sig) { skipped.push({ id, title: entry.title, reason: 'invalid-signature' }); continue; }
        if (!fs.existsSync(path.join(brainDir, entry.path || ''))) { skipped.push({ id, title: entry.title, reason: 'missing-file' }); continue; }
        if (!dryRun) {
          let sig;
          try { sig = signExisting(brainDir, id, entry, key); } catch { skipped.push({ id, title: entry.title, reason: 'unusable-file' }); continue; }
          entry.sig = sig;
          setFrontmatterFields(brainDir, entry.path, { sig });
        }
        signed.push({ id, title: entry.title, was: s });
      }
      if (!dryRun && signed.length) {
        writeIndex(index);
        appendAudit(brainDir, { ts: new Date().toISOString(), event: 'keys-sign-existing', key_id: key.keyId, count: signed.length });
      }
      return emit({ dry_run: dryRun, key_id: key.keyId, signed: signed.length, skipped, items: signed.slice(0, 20) });
    }
    default:
      return fail({ error: USAGE });
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { main, statusCounts };
