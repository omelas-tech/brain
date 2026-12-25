'use strict';
/**
 * Cases on the prompt surface: what the UserPromptSubmit hook brings along
 * with a message, without anyone asking. The query is the user's whole
 * message, and only three memories fit. A wrong one here is read by the agent
 * on every turn, so both finding and staying quiet count.
 */

const c = (id, cat, query, spec = {}) => ({ id, cat, surface: 'prompt', query, ...spec });

module.exports = [
  c('ask-db', 'question', 'Can you remind me which database we went with for Tidepool and why?', { expect: ['tp-db'] }),
  c('ask-kenji', 'question', "I need to send Kenji a summary of today's call. What does he prefer?", { expect: ['hb-client'] }),
  c('ask-hydration', 'question', "what's the hydration I use for my sourdough again?", { expect: ['p-sourdough'] }),
  c('ask-migration', 'question', "let's add a new migration for the invoices table", { opts: { project: 'tidepool' }, expect: ['tp-migr'] }),
  c('ask-commit', 'question', 'write the commit message for this change', { expect: ['pref-commit'] }),
  c('ask-stripe-error', 'question', 'The Stripe webhook is failing with "No signatures found matching the expected signature for payload"', { opts: { project: 'tidepool' }, expect: ['tp-stripe'], absent: ['x-stripe'] }),
  c('ask-python', 'question', 'set up a new python project for the data export script', { expect: ['pref-py'], absent: ['zoo-python'] }),
  c('ask-wedding', 'question', "when is Elif's wedding?", { expect: ['tr-dugun'] }),
  c('ask-flights', 'question', 'book flights for the Valencia trip', { expect: ['es-viaje'], ok: ['p-flight'] }),
  c('ask-econnreset', 'question', "we're getting ECONNRESET errors again in production", { opts: { project: 'tidepool' }, expect: ['tp-err'] }),
  c('ask-team-plan', 'question', 'How should I price the team plan?', { opts: { project: 'tidepool' }, expect: ['tp-pricing'] }),
  c('ask-deploy', 'question', 'deploy the latest main to production', { opts: { project: 'tidepool' }, expect: ['tp-host-new'], ok: ['tr-dagitim', 'tp-host-old'] }),
  c('ask-spanish-class', 'question', 'what time is my Spanish class?', { expect: ['es-clase'] }),
  c('ask-invoice-mizuno', 'question', 'draft the January invoice for Mizuno', { opts: { project: 'harbor' }, expect: ['hb-rate'], ok: ['hb-client'] }),
  c('ask-list-slow', 'question', 'the invoice list endpoint is slow again, can you look into it?', { opts: { project: 'tidepool' }, expect: ['tp-n1'] }),
  c('ask-tax-advisor', 'question', "what's my tax advisor's name?", { expect: ['de-steuer'] }),
  c('ask-de-steuer', 'question', 'Wie heißt meine Steuerberaterin?', { lang: 'de', expect: ['de-steuer'] }),
  c('ask-tr-dugun', 'question', "Elif'in düğünü ne zaman?", { lang: 'tr', expect: ['tr-dugun'] }),
  c('ask-es-clase', 'question', '¿A qué hora es la clase de español?', { lang: 'es', expect: ['es-clase'] }),
  c('ask-ja-spec', 'question', '配送追跡画面の仕様を教えて', { lang: 'ja', expect: ['hb-ja-spec'] }),
  c('ask-ru-sosed', 'question', 'у кого запасной ключ от квартиры?', { lang: 'ru', expect: ['ru-sosed'] }),
  c('ask-kiln-release', 'question', 'cut a new Kiln release', { opts: { project: 'kiln' }, expect: ['kl-release'] }),
  c('ask-force', 'question', 'the theme change is not showing up after a rebuild', { opts: { project: 'kiln' }, expect: ['kl-flag'] }),
  c('ask-enum', 'question', 'add an enum for the invoice status', { opts: { project: 'tidepool' }, expect: ['pref-ts'] }),
  c('ask-pdf', 'question', 'the fonts in the invoice PDF look wrong', { opts: { project: 'tidepool' }, expect: ['tp-pdf'] }),
  c('ask-push', 'question', 'push notifications are not arriving on Android', { opts: { project: 'harbor' }, expect: ['hb-push'], ok: ['hb-ja-push'] }),
  c('ask-offline', 'question', 'what happens to scans when a driver has no signal?', { opts: { project: 'harbor' }, expect: ['hb-offline'] }),
  c('ask-goal', 'question', 'how many paying customers are we aiming for?', { opts: { project: 'tidepool' }, expect: ['tp-goal'] }),
  c('ask-vat', 'question', 'does an invoice to a company in France need VAT?', { opts: { project: 'tidepool' }, expect: ['tp-vat'] }),
  c('ask-backup-restore', 'question', 'I dropped a table by mistake, how do I get the data back?', { opts: { project: 'tidepool' }, any: ['tp-backup', 'long-runbook'] }),
  c('ask-hosting-current', 'question', 'which hosting provider are we on right now?', { opts: { project: 'tidepool' }, expect: ['tp-host-new'], before: [['tp-host-new', 'tp-host-old']], ok: ['tp-host-old'] }),
  c('ask-coffee', 'question', 'what ratio do I use for pour-over coffee?', { expect: ['p-coffee'] }),
  c('ask-niece', 'question', 'any ideas what to get Lina for her birthday?', { expect: ['p-gift-lina'], ok: ['zoo-python'] }),
  c('ask-tyres', 'question', 'what pressure do I run on the gravel bike?', { expect: ['p-bike'], ok: ['p-bike-route'] }),
  c('ask-book', 'question', 'what was I going to read after The Dispossessed?', { expect: ['p-books'] }),
  c('ask-bahncard', 'question', 'when does my BahnCard run out?', { expect: ['de-bahn'] }),
  c('ask-wrong-project', 'question', 'how do we release this?', { opts: { project: 'harbor' }, expect: ['hb-release'], absent: ['kl-release'], note: 'asked inside harbor: the release notes of another project are noise' }),
];
