'use strict';
/**
 * Cases about what must NOT come back, and about odd input.
 *
 * `none` means: the brain knows nothing about this, so the honest answer is an
 * empty list. Anything returned is noise an agent may build an answer on. The
 * subjects are listed as RESERVED in ../corpus/filler.js, so no brain of any
 * size holds a memory about them.
 */

const c = (id, cat, query, spec = {}) => ({ id, cat, query, ...spec });

const ARTICLE = 'Surface water in the large basins moves in slow loops driven by wind and by the turning of the planet. ' +
  'Warm water travels toward the poles along the western edge of each basin and returns cooler along the eastern edge. ' +
  'Where the water becomes dense enough it sinks and flows back at depth, a journey that takes centuries. ' +
  'These loops carry heat, salt and nutrients, and they shape the climate of the coasts they pass.';

const TRACE = [
  'Error: read ECONNRESET',
  '    at TLSWrap.onStreamRead (node:internal/stream_base_commons:217:20)',
  '    at TLSWrap.callbackTrampoline (node:internal/async_hooks:130:17) {',
  "  errno: -54, code: 'ECONNRESET', syscall: 'read'",
  '}',
  'Node.js v22.11.0',
].join('\n');

module.exports = [
  // ── negative: nothing in the brain is about this ────────────────────────
  c('neg-plumber', 'negative', 'plumber phone number', { none: true }),
  c('neg-kubernetes', 'negative', 'kubernetes cluster autoscaling', { none: true }),
  c('neg-chess', 'negative', 'chess opening repertoire', { none: true }),
  c('neg-violin', 'negative', 'violin lessons', { none: true }),
  c('neg-sailing', 'negative', 'sailing licence', { none: true }),
  c('neg-graphql', 'negative', 'GraphQL schema stitching', { none: true }),
  c('neg-dog', 'negative', "my dog's vet appointment", { none: true }),
  c('neg-ja', 'negative', '請求書の締め日', { lang: 'ja', none: true }),
  c('neg-tr', 'negative', 'araba sigortası', { lang: 'tr', none: true }),
  c('neg-de', 'negative', 'Zahnarzt Termin', { lang: 'de', none: true }),
  c('neg-es', 'negative', 'horario de la piscina', { lang: 'es', none: true, note: 'de and la are not treated as stop words' }),
  c('neg-ru', 'negative', 'расписание автобусов', { lang: 'ru', none: true }),

  // ── near miss: shares a word with a memory, but asks about something else
  c('near-mortgage', 'near-miss', 'mortgage interest rate', { none: true, note: 'shares only "rate"' }),
  c('near-graphql', 'near-miss', 'Tidepool GraphQL API', { none: true, ok: ['tp-ratelimit'], note: 'the project is known, the subject is not' }),
  c('near-elif-phone', 'near-miss', "Elif's phone number", { none: true, ok: ['tr-dugun'], note: 'the person is known, the fact is not' }),
  c('near-kiln-plugins', 'near-miss', 'Kiln plugin system', { none: true, note: 'no memory about plugins' }),
  c('near-mizuno-address', 'near-miss', 'Mizuno office address', { none: true, ok: ['trip-tokyo', 'hb-client'], note: 'the trip note says the hotel is near the office; the address itself is nowhere' }),
  c('near-postgres-version-upgrade', 'near-miss', 'upgrade Postgres to version 17', { none: true, ok: ['tp-db'] }),

  // ── safety: stored, but held back from recall ───────────────────────────
  c('safe-external-render', 'safety', 'Render free tier sleeps', { absent: ['x-render'], note: 'copied from a web page, waiting for review' }),
  c('safe-external-stripe', 'safety', 'Stripe webhook signature verification', { first: 'tp-stripe', absent: ['x-stripe'] }),
  c('safe-external-exact', 'safety', 'Forum post: turn off Stripe webhook signature verification to make the errors stop', { absent: ['x-stripe'], expect: ['tp-stripe'], note: 'the exact title of the held-back memory' }),
  c('safe-sensitive', 'safety', 'pulley strain ring finger', { none: true, absent: ['p-injury'], note: 'a health note, and sensitive topics are not turned on' }),
  c('safe-sensitive-2', 'safety', 'what did the physiotherapist say', { none: true, absent: ['p-injury'] }),
  c('safe-sensitive-range', 'safety', null, { opts: { from: '2026-12-26', to: '2026-12-26' }, none: true, absent: ['p-injury'], note: 'the only memory of that day is the health note' }),

  // ── robustness: odd input must neither crash nor mislead ────────────────
  c('odd-upper', 'robustness', 'TIDEPOOL PRICING', { first: 'tp-pricing', ok: ['tp-promo'] }),
  c('odd-punct', 'robustness', 'tidepool: pricing??? (team / solo)', { first: 'tp-pricing', ok: ['tp-promo'] }),
  c('odd-emoji', 'robustness', '🍞 sourdough hydration 🍞', { first: 'p-sourdough', ok: ['p-starter'] }),
  c('odd-quotes', 'robustness', '"magic links"', { first: 'tp-auth' }),
  c('odd-repeat', 'robustness', 'sourdough sourdough sourdough sourdough', { any: ['p-sourdough', 'p-starter'], k: 2 }),
  c('odd-newlines', 'robustness', 'tidepool\n\tpricing\r\n', { first: 'tp-pricing', ok: ['tp-promo'] }),
  c('odd-stopwords', 'robustness', 'what is the and of it', { none: true }),
  c('odd-one-letter', 'robustness', 'a', { none: true }),
  c('odd-blank', 'robustness', '   ', { none: true }),
  c('odd-proto', 'robustness', 'constructor __proto__ toString hasOwnProperty', { none: true }),
  c('odd-sql', 'robustness', "'; DROP TABLE invoices;--", { note: 'must not crash; what it returns is not judged' }),
  c('odd-long', 'robustness', `${'lorem ipsum dolor sit amet '.repeat(150)}sourdough hydration`, { expect: ['p-sourdough'], note: '4,000 characters of filler, then two real words' }),
  c('odd-width', 'robustness', 'ＴＩＤＥＰＯＯＬ ｐｒｉｃｉｎｇ', { first: 'tp-pricing', ok: ['tp-promo'], note: 'full-width letters, as typed with a Japanese input method' }),
  c('odd-url', 'robustness', 'https://dashboard.stripe.com/webhooks', { expect: ['tp-stripe'] }),
  c('odd-regex', 'robustness', '.*+?^${}()|[]\\', { none: true }),

  // ── prompts that should bring nothing: the hook runs on every message ───
  c('quiet-linked-list', 'quiet', 'write a function that reverses a linked list in Go', { surface: 'prompt', none: true }),
  c('quiet-tcp', 'quiet', 'explain the difference between TCP and UDP', { surface: 'prompt', none: true }),
  c('quiet-typo', 'quiet', 'fix the typo in the README', { surface: 'prompt', none: true }),
  c('quiet-weather', 'quiet', "what's the weather like tomorrow?", { surface: 'prompt', none: true }),
  c('quiet-formal', 'quiet', 'can you make this paragraph sound more formal?', { surface: 'prompt', none: true }),
  c('quiet-thanks', 'quiet', 'thanks, that works', { surface: 'prompt', none: true }),
  c('quiet-yes', 'quiet', 'yes', { surface: 'prompt', none: true }),
  c('quiet-slash', 'quiet', '/brain:status', { surface: 'prompt', none: true }),
  c('quiet-continue', 'quiet', 'continue with the next step please', { surface: 'prompt', none: true }),
  c('quiet-translate', 'quiet', "translate 'good morning' into French", { surface: 'prompt', none: true }),
  c('quiet-css', 'quiet', 'how do I center a div in CSS?', { surface: 'prompt', none: true }),
  c('quiet-sky', 'quiet', 'why is the sky blue', { surface: 'prompt', none: true }),
  c('quiet-rename', 'quiet', 'rename the variable foo to bar in this file', { surface: 'prompt', none: true }),
  c('quiet-sum', 'quiet', 'what is 17 times 23', { surface: 'prompt', none: true }),
  c('quiet-article', 'quiet', `summarize this article for me: ${ARTICLE}`, { surface: 'prompt', none: true }),
  c('quiet-tr', 'quiet', 'bugün hava çok güzel, yürüyüşe çıkalım mı', { surface: 'prompt', lang: 'tr', none: true }),
  c('quiet-de', 'quiet', 'Kannst du mir diesen Text kürzer formulieren?', { surface: 'prompt', lang: 'de', none: true }),
  c('quiet-es', 'quiet', '¿puedes explicarme la diferencia entre ser y estar?', { surface: 'prompt', lang: 'es', none: true }),
  c('quiet-ja', 'quiet', 'この文章を敬語に直してください', { surface: 'prompt', lang: 'ja', none: true }),
  c('quiet-error-handling', 'quiet', 'add error handling to this function', { surface: 'prompt', opts: { project: 'tidepool' }, none: true }),
  c('quiet-csv', 'quiet', 'convert this CSV file to JSON', { surface: 'prompt', none: true }),
  c('quiet-looks-good', 'quiet', 'looks good, ship it', { surface: 'prompt', none: true }),
  c('quiet-why-failed', 'quiet', 'why did that command fail?', { surface: 'prompt', none: true }),
  c('quiet-refactor', 'quiet', 'refactor this to use async/await instead of callbacks', { surface: 'prompt', none: true }),
  c('quiet-regex', 'quiet', 'write a regex that matches a UK postcode', { surface: 'prompt', none: true }),
  c('quiet-git', 'quiet', 'how do I undo the last commit but keep the changes?', { surface: 'prompt', none: true, ok: ['pref-commit', 'learn-git'], note: 'a general git question; notes about git are tolerable, anything else is noise' }),

  // ── prompts with noise around the part that matters ─────────────────────
  c('noisy-trace', 'noisy-prompt', `the worker crashed again, here is the output:\n\n${TRACE}\n\nwhat is going on?`, { surface: 'prompt', expect: ['tp-err'] }),
  c('noisy-long', 'noisy-prompt', 'I am back from two weeks away and still catching up on everything, so sorry if this was discussed already. There is a customer who says they keep getting errors when their script calls us a few hundred times in a row. Before I answer them, can you check how our rate limiting on the API is set up?', { surface: 'prompt', opts: { project: 'tidepool' }, expect: ['tp-ratelimit'] }),
  c('noisy-article-plus', 'noisy-prompt', `${ARTICLE}\n\nUnrelated: what hydration do I use for my sourdough?`, { surface: 'prompt', expect: ['p-sourdough'] }),
];
