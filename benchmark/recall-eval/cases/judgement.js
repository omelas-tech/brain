'use strict';
/**
 * Cases where finding a match is not enough: the right one of two meanings,
 * the right project, the current fact and not the replaced one, the whole set,
 * and a memory reached only through its link to another.
 */

const c = (id, cat, query, spec = {}) => ({ id, cat, query, ...spec });

module.exports = [
  // ── disambiguation: one word, two meanings ──────────────────────────────
  c('dis-python-zoo', 'disambiguation', 'python at the zoo', { first: 'zoo-python' }),
  c('dis-python-lint', 'disambiguation', 'python lint', { first: 'pref-py' }),
  c('dis-kiln-pottery', 'disambiguation', 'when does the kiln fire', { first: 'kl-pottery' }),
  c('dis-kiln-cache', 'disambiguation', 'kiln cache', { any: ['kl-perf', 'kl-flag'], k: 2, before: [['kl-perf', 'kl-pottery'], ['kl-flag', 'kl-pottery']] }),
  c('dis-render-pdf', 'disambiguation', 'render invoice to PDF', { first: 'tp-pdf' }),
  c('dis-render-host', 'disambiguation', 'Render hosting', { first: 'tp-host-new' }),
  c('dis-index-pg', 'disambiguation', 'partial index', { first: 'learn-pg-idx' }),
  c('dis-index-panic', 'disambiguation', 'index out of bounds', { first: 'kl-err' }),
  c('dis-release-app', 'disambiguation', 'App Store rejection', { first: 'hb-release' }),
  c('dis-release-brew', 'disambiguation', 'Homebrew tap', { first: 'kl-release' }),
  c('dis-rate-day', 'disambiguation', 'day rate', { first: 'hb-rate' }),
  c('dis-rate-limit', 'disambiguation', 'rate limit', { first: 'tp-ratelimit' }),
  c('dis-class-pottery', 'disambiguation', 'pottery class', { first: 'kl-pottery' }),
  c('dis-gift-kenji', 'disambiguation', 'gift for Kenji', { first: 'gift-marzipan', ok: ['hb-client'] }),
  c('dis-gift-niece', 'disambiguation', 'gift for my niece', { first: 'p-gift-lina' }),
  c('dis-cache-docker', 'disambiguation', 'docker layer cache', { first: 'learn-docker' }),
  c('dis-starter', 'disambiguation', 'Clint Yeastwood', { first: 'p-starter', ok: ['p-sourdough'] }),

  // ── people: everything about a name ─────────────────────────────────────
  c('who-lina', 'people', 'Lina', { expect: ['p-gift-lina', 'zoo-python'], k: 3 }),
  c('who-lucia', 'people', 'Lucía', { lang: 'es', expect: ['es-clase', 'es-receta'], k: 3 }),
  c('who-mizuno', 'people', 'Mizuno', { expect: ['hb-client', 'hb-rate', 'trip-tokyo'], k: 5 }),
  c('who-kenji', 'people', 'Kenji', { expect: ['hb-client', 'gift-marzipan'], k: 3 }),
  c('who-petra', 'people', 'Petra Hoffmann', { first: 'de-steuer' }),
  c('who-novak', 'people', 'Herr Novak', { first: 'p-electrician' }),

  // ── context: the same words, asked from inside a project ────────────────
  c('ctx-release-kiln', 'context', 'release', { opts: { project: 'kiln' }, first: 'kl-release' }),
  c('ctx-release-harbor', 'context', 'release', { opts: { project: 'harbor' }, first: 'hb-release' }),
  c('ctx-bug-kiln', 'context', 'bug', { opts: { project: 'kiln' }, expect: ['kl-err', 'kl-windows'], k: 3 }),
  c('ctx-bug-tidepool', 'context', 'bug', { opts: { project: 'tidepool' }, first: 'tp-bug-tz' }),
  c('ctx-cache-kiln', 'context', 'cache', { opts: { project: 'kiln' }, expect: ['kl-perf', 'kl-flag'], k: 3 }),
  c('ctx-testing', 'context', 'testing approach', { opts: { project: 'tidepool' }, first: 'tp-tests' }),
  c('ctx-state', 'context', 'state management', { opts: { project: 'harbor' }, first: 'hb-stack' }),
  c('ctx-performance-kiln', 'context', 'performance', { opts: { project: 'kiln' }, first: 'kl-perf' }),
  c('ctx-performance-tidepool', 'context', 'performance', { opts: { project: 'tidepool' }, expect: ['tp-n1', 'learn-pg-idx'], k: 3 }),
  c('ctx-deploy', 'context', 'deploy', { opts: { project: 'tidepool' }, first: 'tp-host-new', ok: ['tr-dagitim', 'tp-host-old'] }),

  // ── temporal: what is true now, what was true, what is newest ───────────
  c('time-current-host', 'temporal', 'where is Tidepool deployed', { first: 'tp-host-new', before: [['tp-host-new', 'tp-host-old']] }),
  c('time-both-hosts', 'temporal', 'Tidepool hosting Fly.io Render', { expect: ['tp-host-new'], before: [['tp-host-new', 'tp-host-old']], flags: { 'tp-host-old': { superseded: true } }, ok: ['tp-host-old', 'tp-incident'] }),
  c('time-old-by-name', 'temporal', 'Fly.io', { expect: ['tp-host-new'], flags: { 'tp-host-old': { superseded: true } }, ok: ['tp-host-old', 'tp-incident'], note: 'asking for the old host by name must still lead to the move' }),
  c('time-as-of', 'temporal', 'Tidepool hosting', { opts: { asOf: '2026-06-01' }, first: 'tp-host-old', absent: ['tp-host-new'] }),
  c('time-as-known-of', 'temporal', 'Tidepool hosting', { opts: { asKnownOf: '2026-06-01' }, first: 'tp-host-old', absent: ['tp-host-new', 'tp-incident'] }),
  c('time-expired-flag', 'temporal', 'EARLYBIRD promo code', { first: 'tp-promo', flags: { 'tp-promo': { expired: true } } }),
  c('time-expired-below', 'temporal', 'Tidepool pricing discount', { expect: ['tp-pricing'], before: [['tp-pricing', 'tp-promo']], ok: ['tp-promo'] }),
  c('time-promo-as-of', 'temporal', 'promo code', { opts: { asOf: '2026-08-15' }, first: 'tp-promo', flags: { 'tp-promo': { expired: false } } }),
  c('time-open-window', 'temporal', 'Mizuno day rate', { first: 'hb-rate', flags: { 'hb-rate': { expired: false } } }),
  c('time-unlinked-change', 'temporal', 'indentation tabs spaces', { expect: ['pref-tabs-new'], before: [['pref-tabs-new', 'pref-tabs-old']], ok: ['pref-tabs-old'], note: 'the newer preference was stored without naming the one it replaces' }),
  c('time-newest-project', 'temporal', null, { opts: { order: 'newest', project: 'tidepool', top: 3 }, order: ['tp-newsletter', 'tp-churn', 'tp-goal'] }),
  c('time-oldest-project', 'temporal', null, { opts: { order: 'oldest', project: 'kiln', top: 2 }, order: ['kl-lang', 'kl-license'] }),
  c('time-newest-query', 'temporal', 'hosting', { opts: { order: 'newest' }, first: 'tp-host-new' }),
  c('time-range', 'temporal', null, { opts: { from: '2026-12-20', to: '2026-12-31' }, k: 10, expect: ['p-books', 'gift-marzipan', 'trip-tokyo', 'p-boulder'], absent: ['kl-talk', 'long-retro'] }),
  c('time-range-query', 'temporal', 'Tokyo', { opts: { from: '2026-12-01', to: '2027-01-15' }, first: 'trip-tokyo' }),
  c('time-faded', 'temporal', 'how long does CI take', { expect: ['tp-ci'], note: 'a two-line observation stored 175 days ago: its strength is gone, the fact is still true' }),
  c('time-old-stable', 'temporal', 'Miete Kündigungsfrist', { lang: 'de', first: 'de-miete', note: '420 days old and marked stable' }),

  // ── associative: reached through a link, not through its words ──────────
  c('assoc-gift', 'associative', 'what to pack for the Tokyo trip', { expect: ['trip-tokyo', 'gift-marzipan'], k: 5, note: 'the gift note does not say Tokyo; it is linked to the trip' }),
  c('assoc-why-moved', 'associative', 'why did we leave Fly.io', { expect: ['tp-host-new', 'tp-incident'], k: 5, ok: ['tp-host-old'] }),
  c('assoc-newsletter', 'associative', 'newsletter sponsorship', { expect: ['tp-newsletter', 'tp-goal'], k: 5, ok: ['tp-email'] }),
  c('assoc-starter', 'associative', 'feeding the starter', { expect: ['p-starter'], ok: ['p-sourdough'] }),

  // ── sets: the question needs all of them ────────────────────────────────
  c('set-invoices', 'set', 'invoices', { opts: { all: true }, k: 50, expect: ['tp-pdf', 'tp-bug-tz', 'tp-search', 'tp-cron', 'tp-n1', 'tp-vat'] }),
  c('set-postgres', 'set', 'Postgres', { opts: { all: true, project: 'tidepool' }, k: 50, expect: ['tp-db', 'tp-search', 'learn-pg-idx', 'tp-tests'] }),
  c('set-kiln-bugs', 'set', 'bugs fixed in Kiln', { opts: { project: 'kiln' }, expect: ['kl-err', 'kl-windows'], k: 5 }),
  c('set-style', 'set', 'code style conventions', { opts: { all: true }, k: 50, expect: ['pref-ts', 'pref-commit', 'pref-tabs-new'] }),
  c('set-tidepool-decisions', 'set', 'Tidepool', { opts: { all: true, project: 'tidepool' }, k: 50, expect: ['tp-db', 'tp-host-new', 'tp-auth', 'tp-pdf', 'tp-pricing', 'tp-backup', 'tp-email', 'tp-search', 'tp-ratelimit', 'tp-flags', 'tp-logging', 'tp-cron'] }),
  c('set-gravel', 'set', 'gravel', { expect: ['p-bike', 'p-bike-route'], k: 3 }),
  c('set-sourdough', 'set', 'sourdough', { expect: ['p-sourdough', 'p-starter'], k: 3 }),
  c('set-harbor-ja', 'set', 'Harbor', { opts: { all: true }, k: 50, expect: ['hb-stack', 'hb-push', 'hb-release', 'hb-ja-spec', 'hb-ja-auth', 'hb-ja-push'], note: 'the Japanese notes carry the project only as a tag' }),
];
