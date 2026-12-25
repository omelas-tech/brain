'use strict';

/**
 * brain-store — what every part of shared brains agrees on: refusals, and the text
 * rules of SHARED-BRAINS.md §3.
 */

const crypto = require('crypto');
const { hasCredential } = require('./credentials');
const { stripInvisible } = require('./invisible');

const MAX_TITLE = 200;
const MAX_TEXT = 2000;
const MAX_NAME = 60;

/** A refusal meant for the person: safe to show, with a stable code. */
class TeamError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'TeamError';
    this.status = status;
    this.code = code;
  }
}

const fail = (status, code, message) => new TeamError(status, code, message);
// One answer for "does not exist" and "not yours", so neither can be probed.
const notFound = (what) => fail(404, 'not_found', `${what} not found`);
const ownerOnly = () => fail(403, 'owner_only', 'only the owner can do this');
const readOnly = () => fail(409, 'read_only', 'this shared brain is read-only');

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const textHash = (title, text) => sha256(title + '\0' + text);

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const chars = (s) => [...s].length;

/** Validate what a person or an AI tool submitted, and return it cleaned. */
function cleanText(title, text) {
  title = title == null ? '' : title;
  text = text == null ? '' : text;
  if (typeof title !== 'string' || typeof text !== 'string') throw fail(400, 'invalid_request', 'invalid request');
  if (LONE_SURROGATE.test(title) || LONE_SURROGATE.test(text)) {
    throw fail(400, 'invalid_text', 'the text is not valid UTF-8');
  }
  // A person approves what they see, so nothing invisible may travel with it.
  title = stripInvisible(title.replace(/[\p{Cc}\u2028\u2029]/gu, ' ')).trim();
  text = stripInvisible(text.replace(/[\u2028\u2029]/g, '\n').replace(/[^\P{Cc}\n\t]/gu, '')).trim();
  if (!title || !text) throw fail(400, 'empty', 'a title and a text are required');
  if (chars(title) > MAX_TITLE) throw fail(400, 'too_long', 'the title is longer than 200 characters');
  if (chars(text) > MAX_TEXT) throw fail(400, 'too_long', 'the text is longer than 2,000 characters');
  if (hasCredential(title + '\n' + text)) {
    throw fail(422, 'credential',
      'this looks like it contains a password, key or token, so it was not stored. Remove it and try again');
  }
  return { title, text };
}

function cleanName(name) {
  if (typeof name !== 'string' || LONE_SURROGATE.test(name)) throw fail(400, 'invalid_name', 'use a name of 1 to 60 characters');
  const clean = stripInvisible(name.replace(/\p{Cc}/gu, ' ')).replace(/\s+/g, ' ').trim();
  if (!clean || chars(clean) > MAX_NAME) throw fail(400, 'invalid_name', 'use a name of 1 to 60 characters');
  return clean;
}

/** How two brain names are compared: without the spaces around them, and without case. */
const nameKey = (name) => String(name == null ? '' : name).trim().toLowerCase();

/** The words Brain Cloud uses for the same refusal. */
const NAME_TAKEN = 'this account already has a brain with that name: choose another name';

module.exports = { TeamError, fail, notFound, ownerOnly, readOnly, sha256, textHash, chars, cleanText, cleanName, nameKey, NAME_TAKEN, LONE_SURROGATE };
