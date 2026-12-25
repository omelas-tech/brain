'use strict';
/**
 * Cases about the words themselves: the same words, some of the words, other
 * words for the same thing, other forms of the word, misspellings, and things
 * that are not words at all (error codes, flags, paths, numbers).
 */

const c = (id, cat, query, spec = {}) => ({ id, cat, query, ...spec });

module.exports = [
  // ── exact: the query uses the memory's own words ────────────────────────
  c('exact-pricing', 'exact', 'Tidepool pricing', { first: 'tp-pricing', ok: ['tp-promo'] }),
  c('exact-auth', 'exact', 'magic links authentication', { first: 'tp-auth' }),
  c('exact-sourdough', 'exact', 'sourdough hydration', { first: 'p-sourdough', ok: ['p-starter'] }),
  c('exact-release', 'exact', 'releasing Kiln', { first: 'kl-release' }),
  c('exact-commit', 'exact', 'commit messages', { first: 'pref-commit' }),
  c('exact-pdf', 'exact', 'invoice PDFs headless Chromium', { first: 'tp-pdf' }),
  c('exact-ratelimit', 'exact', 'rate limiting token bucket', { first: 'tp-ratelimit' }),
  c('exact-coffee', 'exact', 'coffee V60', { first: 'p-coffee' }),
  c('exact-books', 'exact', 'The Dispossessed Le Guin', { first: 'p-books' }),
  c('exact-electrician', 'exact', 'electrician fuse box', { first: 'p-electrician' }),

  // ── keyword: a few words an agent would pick ────────────────────────────
  c('kw-database', 'keyword', 'database choice tidepool', { expect: ['tp-db'], ok: ['tp-backup', 'tp-migr', 'tp-search', 'tp-tests'] }),
  c('kw-backup', 'keyword', 'backup retention', { expect: ['tp-backup'], ok: ['long-runbook', 'tr-dagitim'] }),
  c('kw-offline', 'keyword', 'offline sync drivers', { expect: ['hb-offline'] }),
  c('kw-barcode', 'keyword', 'barcode scanner library', { expect: ['hb-barcode'] }),
  c('kw-editor', 'keyword', 'editor neovim', { expect: ['pref-editor'] }),
  c('kw-vat', 'keyword', 'VAT reverse charge', { expect: ['tp-vat'] }),
  c('kw-flags', 'keyword', 'feature flags', { expect: ['tp-flags'] }),
  c('kw-search', 'keyword', 'full-text search invoices', { expect: ['tp-search'] }),
  c('kw-savings', 'keyword', 'savings ETF', { expect: ['p-finance'] }),
  c('kw-tyres', 'keyword', 'gravel bike tyre pressure', { expect: ['p-bike'], ok: ['p-bike-route'] }),
  c('kw-watch', 'keyword', 'watch mode debounce', { expect: ['kl-watch'] }),
  c('kw-mentor', 'keyword', 'mentoring Amara', { expect: ['p-mentor'] }),
  c('kw-churn', 'keyword', 'churn reasons', { expect: ['tp-churn'] }),
  c('kw-accountant', 'keyword', 'Jonas Brandt', { expect: ['tp-accountant'] }),

  // ── paraphrase: the user's words are not the memory's words ─────────────
  c('para-login', 'paraphrase', 'how do users log in without a password', { expect: ['tp-auth'] }),
  c('para-charge', 'paraphrase', 'what do we charge for the product', { expect: ['tp-pricing'], ok: ['tp-promo'] }),
  c('para-hosted', 'paraphrase', 'where is the app hosted', { opts: { project: 'tidepool' }, expect: ['tp-host-new'], ok: ['tp-host-old', 'long-runbook', 'tp-incident'] }),
  c('para-n1', 'paraphrase', 'slow page caused by too many database queries', { expect: ['tp-n1'], ok: ['learn-pg-idx'] }),
  c('para-ship', 'paraphrase', 'how do I ship a new version of the static site generator', { expect: ['kl-release'], ok: ['kl-lang', 'kl-talk'] }),
  c('para-taxes', 'paraphrase', 'who does my taxes', { expect: ['de-steuer'] }),
  c('para-bread', 'paraphrase', 'bread recipe', { expect: ['p-sourdough'], ok: ['p-starter'] }),
  c('para-throttle', 'paraphrase', 'throttling API requests', { expect: ['tp-ratelimit'] }),
  c('para-cancel', 'paraphrase', 'why do customers cancel', { expect: ['tp-churn'] }),
  c('para-laptop', 'paraphrase', 'which computer do I own', { expect: ['p-laptop'] }),
  c('para-dup-payments', 'paraphrase', 'payment notifications arriving twice', { expect: ['tp-stripe'] }),
  c('para-speed', 'paraphrase', 'making the site build faster', { expect: ['kl-perf'], ok: ['kl-talk', 'kl-flag'] }),
  c('para-outage', 'paraphrase', 'the day the servers went down', { expect: ['tp-incident'], ok: ['long-runbook', 'tp-host-new'] }),
  c('para-dayrate', 'paraphrase', 'how much do I bill the Japanese client per day', { expect: ['hb-rate'] }),
  c('para-present', 'paraphrase', 'birthday present for the kid', { expect: ['p-gift-lina'] }),
  c('para-climbing', 'paraphrase', 'climbing schedule', { expect: ['p-boulder'] }),
  c('para-put-aside', 'paraphrase', 'money I put aside every month', { expect: ['p-finance'] }),
  c('para-neighbour', 'paraphrase', 'who fixed the wiring at home', { expect: ['p-electrician'] }),
  c('para-status', 'paraphrase', 'where do customers see whether we are down', { expect: ['long-runbook'] }),
  c('para-indent', 'paraphrase', 'tabs or spaces', { expect: ['pref-tabs-new'], ok: ['pref-tabs-old'] }),

  // ── morphology: another form of the same word ───────────────────────────
  c('morph-migrating', 'morphology', 'migrating the database', { expect: ['tp-migr'], ok: ['tp-db', 'tp-backup'] }),
  c('morph-authenticate', 'morphology', 'authenticate users', { expect: ['tp-auth'] }),
  c('morph-scanned', 'morphology', 'scanned barcodes', { expect: ['hb-barcode'], ok: ['hb-offline'] }),
  c('morph-priced', 'morphology', 'how is the team plan priced', { expect: ['tp-pricing'], ok: ['tp-promo'] }),
  c('morph-backed-up', 'morphology', 'is the database backed up', { expect: ['tp-backup'], ok: ['tp-db', 'long-runbook', 'tr-dagitim'] }),
  c('morph-recur', 'morphology', 'invoices that recur', { expect: ['tp-cron'] }),
  c('morph-fermenting', 'morphology', 'fermenting dough', { expect: ['p-sourdough'] }),
  c('morph-mentor', 'morphology', 'who do I mentor', { expect: ['p-mentor'] }),
  c('morph-tr-dugune', 'morphology', 'düğüne ne giyeceğim', { lang: 'tr', expect: ['tr-dugun'], note: 'düğüne / düğünü: Turkish case endings' }),
  c('morph-tr-corba', 'morphology', 'çorba tarifleri', { lang: 'tr', expect: ['tr-tarif'], note: 'çorba / çorbası, tarifleri / tarifi' }),
  c('morph-tr-anne', 'morphology', 'annem ne sever', { lang: 'tr', expect: ['tr-anne'] }),
  c('morph-de-berater', 'morphology', 'Steuerberater', { lang: 'de', expect: ['de-steuer'], note: 'Steuerberater / Steuerberaterin' }),
  c('morph-de-erklaerung', 'morphology', 'Steuererklärung', { lang: 'de', expect: ['de-steuer'], note: 'part of the compound Einkommensteuererklärung' }),
  c('morph-de-kuendigen', 'morphology', 'Wohnung kündigen', { lang: 'de', expect: ['de-miete'], note: 'kündigen / Kündigungsfrist; Wohnung is a tag' }),
  c('morph-es-verbo', 'morphology', 'verbo irregular', { lang: 'es', expect: ['es-clase'] }),
  c('morph-es-clase', 'morphology', 'clase de español', { lang: 'es', expect: ['es-clase'] }),
  c('morph-ru-posylka', 'morphology', 'посылка', { lang: 'ru', expect: ['ru-sosed'], note: 'посылка / посылки' }),
  c('morph-ru-borsch', 'morphology', 'рецепт борща', { lang: 'ru', expect: ['ru-borsch'] }),

  // ── typos ───────────────────────────────────────────────────────────────
  c('typo-postgress', 'typo', 'postgress database tidepool', { expect: ['tp-db'], ok: ['tp-backup', 'tp-migr', 'tp-search', 'tp-tests'] }),
  c('typo-sourdoh', 'typo', 'sourdoh hydration', { expect: ['p-sourdough'] }),
  c('typo-authentification', 'typo', 'authentification magic link', { expect: ['tp-auth'] }),
  c('typo-webhok', 'typo', 'stripe webhok', { expect: ['tp-stripe'] }),
  c('typo-neo-vim', 'typo', 'neo vim setup', { expect: ['pref-editor'] }),
  c('typo-bouldring', 'typo', 'bouldring sessions', { expect: ['p-boulder'] }),
  c('typo-mizno', 'typo', 'Kenji Mizno', { expect: ['hb-client'], ok: ['gift-marzipan'] }),
  c('typo-recieve', 'typo', 'recieve payments twice', { expect: ['tp-stripe'] }),

  // ── identifiers: codes, flags, paths, numbers ───────────────────────────
  c('ident-econnreset', 'identifier', 'ECONNRESET', { first: 'tp-err' }),
  c('ident-cve', 'identifier', 'CVE-2022-23529', { first: 'tp-cve' }),
  c('ident-env', 'identifier', 'TIDEPOOL_DATABASE_URL', { first: 'tp-env' }),
  c('ident-advisory', 'identifier', 'pg_advisory_lock', { first: 'tp-cron' }),
  c('ident-force', 'identifier', '--force', { first: 'kl-flag' }),
  c('ident-path', 'identifier', 'src/output/url.rs', { first: 'kl-windows' }),
  c('ident-port', 'identifier', 'port 54329', { first: 'tp-port' }),
  c('ident-version', 'identifier', 'build 1.2.0', { expect: ['hb-release'], note: '1, 2 and 0 are single characters and are not indexed' }),
  c('ident-plist', 'identifier', 'NSLocationWhenInUseUsageDescription', { first: 'hb-release' }),
  c('ident-jsonagg', 'identifier', 'json_agg', { first: 'tp-n1' }),
  c('ident-colour', 'identifier', '#0F766E', { first: 'tp-design' }),
  c('ident-dbmate', 'identifier', 'dbmate', { first: 'tp-migr' }),
  c('ident-jwt', 'identifier', 'jsonwebtoken 9.0.2', { first: 'tp-cve' }),
  c('ident-hyphen', 'identifier', 'rate-limit', { first: 'tp-ratelimit' }),
  c('ident-joined', 'identifier', 'ratelimit', { first: 'tp-ratelimit' }),
  c('ident-header', 'identifier', 'Retry-After', { first: 'tp-ratelimit' }),
  c('ident-status', 'identifier', '429', { first: 'tp-ratelimit' }),
  c('ident-ed25519', 'identifier', 'ed25519', { first: 'learn-ssh' }),
  c('ident-fritzbox', 'identifier', 'FritzBox', { first: 'p-wifi' }),
  c('ident-event', 'identifier', 'invoice.paid', { expect: ['tp-stripe'] }),
  c('ident-crate', 'identifier', 'pulldown-cmark', { first: 'kl-md' }),
  c('ident-sql', 'identifier', 'deleted_at IS NULL', { first: 'learn-pg-idx' }),

  // ── length: a fact inside a long memory, and long memories as noise ─────
  c('len-status-page', 'length', 'status page Instatus', { expect: ['long-runbook'] }),
  c('len-bounces', 'length', 'receipts not arriving bounces', { expect: ['long-runbook'], ok: ['tp-email'] }),
  c('len-backups-first', 'length', 'database backups', { first: 'tp-backup', before: [['tp-backup', 'long-runbook']] }),
  c('len-postmark-first', 'length', 'Postmark', { any: ['tp-email', 'tp-err'], before: [['tp-email', 'long-runbook'], ['tp-err', 'long-runbook']] }),
  c('len-retro', 'length', '2026 retrospective', { first: 'long-retro' }),
  c('len-support-email', 'length', 'answering support email at night', { expect: ['long-retro'] }),
  c('len-runbook-title', 'length', 'incident runbook', { first: 'long-runbook', ok: ['tp-incident'] }),
];
