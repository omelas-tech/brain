'use strict';

/**
 * brain-store — text that looks like a credential
 *
 * A shared brain refuses such text (SHARED-BRAINS.md §3). The patterns are those
 * of the reference client, `SECRET_PATTERNS` in `src/episodes.js`. They are
 * repeated here because the store ships without the client; `test/team.test.js`
 * fails when the two lists differ.
 */

const CREDENTIAL_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /((?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*)["']?[^\s"']{8,}/i,
];

function hasCredential(text) {
  return CREDENTIAL_PATTERNS.some((re) => re.test(text));
}

module.exports = { CREDENTIAL_PATTERNS, hasCredential };
