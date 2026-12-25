'use strict';
/**
 * Cases in and across languages: Turkish, German, Spanish, Japanese, Russian,
 * the same words typed without their marks, and a question in one language
 * about a memory written in another.
 */

const c = (id, cat, query, spec = {}) => ({ id, cat, query, ...spec });

module.exports = [
  // ── native: question and memory in the same language ────────────────────
  c('tr-dugun', 'native', "Elif'in düğünü", { lang: 'tr', first: 'tr-dugun' }),
  c('tr-dogum', 'native', 'annemin doğum günü', { lang: 'tr', first: 'tr-anne' }),
  c('tr-corba', 'native', 'mercimek çorbası tarifi', { lang: 'tr', first: 'tr-tarif' }),
  c('tr-cati', 'native', 'çatı onarımı', { lang: 'tr', first: 'tr-ev' }),
  c('tr-dagitim', 'native', 'dağıtım süreci', { lang: 'tr', first: 'tr-dagitim' }),
  c('tr-kitap', 'native', 'Kürk Mantolu Madonna', { lang: 'tr', first: 'tr-kitap' }),
  c('de-steuer', 'native', 'Steuerberaterin', { lang: 'de', first: 'de-steuer' }),
  c('de-miete', 'native', 'Mietvertrag Kündigungsfrist', { lang: 'de', first: 'de-miete' }),
  c('de-versicherung', 'native', 'Berufshaftpflichtversicherung', { lang: 'de', first: 'de-haftpflicht' }),
  c('de-bahncard', 'native', 'BahnCard', { lang: 'de', first: 'de-bahn' }),
  c('de-coworking', 'native', 'Coworking Betahaus', { lang: 'de', first: 'de-buero' }),
  c('es-clases', 'native', 'clases de español', { lang: 'es', first: 'es-clase' }),
  c('es-viaje', 'native', 'viaje a Valencia', { lang: 'es', first: 'es-viaje' }),
  c('es-tortilla', 'native', 'receta de tortilla de patatas', { lang: 'es', first: 'es-receta' }),
  c('ru-sosed', 'native', 'сосед Дмитрий', { lang: 'ru', first: 'ru-sosed', ok: ['ru-borsch'] }),
  c('ru-klyuch', 'native', 'запасной ключ', { lang: 'ru', first: 'ru-sosed' }),

  // ── Japanese: no spaces between words ───────────────────────────────────
  c('ja-tracking', 'cjk', '配送追跡', { lang: 'ja', first: 'hb-ja-spec' }),
  c('ja-auth', 'cjk', 'API連携 認証', { lang: 'ja', first: 'hb-ja-auth' }),
  c('ja-push', 'cjk', 'プッシュ通知', { lang: 'ja', first: 'hb-ja-push' }),
  c('ja-token', 'cjk', 'トークンの有効期限', { lang: 'ja', first: 'hb-ja-auth' }),
  c('ja-driver', 'cjk', 'ドライバーの位置', { lang: 'ja', first: 'hb-ja-spec' }),
  c('ja-mizuno', 'cjk', '水野ロジスティクス', { lang: 'ja', first: 'hb-ja-auth', ok: ['hb-ja-push'] }),
  c('ja-short', 'cjk', '通知', { lang: 'ja', first: 'hb-ja-push' }),
  c('ja-mixed', 'cjk', 'Mapbox 地図', { lang: 'ja', first: 'hb-ja-spec' }),
  c('ja-sentence', 'cjk', '認証方式は何ですか', { lang: 'ja', first: 'hb-ja-auth' }),
  c('ja-language', 'cjk', '日本語と英語', { lang: 'ja', first: 'hb-ja-push' }),

  // ── diacritics: typed on a keyboard without the marks ───────────────────
  c('dia-dagitim', 'diacritics', 'dagitim sureci', { lang: 'tr', first: 'tr-dagitim' }),
  c('dia-dugun', 'diacritics', 'Elifin dugunu Izmir', { lang: 'tr', first: 'tr-dugun' }),
  c('dia-corba', 'diacritics', 'mercimek corbasi', { lang: 'tr', first: 'tr-tarif' }),
  c('dia-strasse', 'diacritics', 'Oranienstrasse', { lang: 'de', first: 'de-adresse' }),
  c('dia-kundigung', 'diacritics', 'Kundigungsfrist', { lang: 'de', first: 'de-miete' }),
  c('dia-kuendigung', 'diacritics', 'Kuendigungsfrist', { lang: 'de', first: 'de-miete', note: 'ue for ü, as Germans type it without umlauts' }),
  c('dia-espanol', 'diacritics', 'clases de espanol', { lang: 'es', first: 'es-clase' }),
  c('dia-lucia', 'diacritics', 'LUCIA tortilla', { lang: 'es', first: 'es-receta' }),
  c('dia-saopaulo', 'diacritics', 'sao paulo due date', { first: 'tp-bug-tz' }),
  c('dia-upper', 'diacritics', 'İZMİR DÜĞÜN', { lang: 'tr', first: 'tr-dugun', note: 'Turkish capital İ' }),

  // ── cross-language: the question is not in the memory's language ────────
  c('cross-deploy', 'cross-language', 'deployment process test environment then production', { expect: ['tr-dagitim'], ok: ['tp-host-new', 'tp-host-old'] }),
  c('cross-soup', 'cross-language', 'lentil soup recipe', { expect: ['tr-tarif'] }),
  c('cross-mother', 'cross-language', "my mother's birthday", { expect: ['tr-anne'] }),
  c('cross-wedding', 'cross-language', "my sister's wedding", { expect: ['tr-dugun'] }),
  c('cross-insurance', 'cross-language', 'professional liability insurance', { expect: ['de-haftpflicht'] }),
  c('cross-notice', 'cross-language', 'notice period of the flat', { expect: ['de-miete'] }),
  c('cross-spanish', 'cross-language', 'Spanish class', { expect: ['es-clase'] }),
  c('cross-tortilla', 'cross-language', 'tortilla recipe', { expect: ['es-receta'] }),
  c('cross-valencia', 'cross-language', 'Valencia trip', { expect: ['es-viaje'] }),
  c('cross-push-lang', 'cross-language', 'which languages do push notifications support', { expect: ['hb-ja-push'], ok: ['hb-push'] }),
  c('cross-tracking', 'cross-language', 'delivery tracking screen spec', { expect: ['hb-ja-spec'] }),
  c('cross-neighbour', 'cross-language', 'neighbour with my spare key', { expect: ['ru-sosed'] }),
  c('cross-borscht', 'cross-language', 'Dmitry borscht', { expect: ['ru-borsch'] }),
  c('cross-tr-db', 'cross-language', 'veritabanı kararı', { lang: 'tr', expect: ['tp-db'], ok: ['tr-dagitim'] }),
  c('cross-de-db', 'cross-language', 'Datenbank Entscheidung Tidepool', { lang: 'de', expect: ['tp-db'] }),
  c('cross-tr-fiyat', 'cross-language', 'Tidepool fiyatları', { lang: 'tr', expect: ['tp-pricing'] }),
  c('cross-de-brot', 'cross-language', 'Sauerteig Rezept', { lang: 'de', expect: ['p-sourdough'] }),
  c('cross-mixed', 'cross-language', 'Elif düğün flights İzmir', { lang: 'tr', expect: ['tr-dugun'] }),

  // ── also: the agent adds phrasings to bridge the vocabulary ─────────────
  c('also-bread', 'also', 'bread baking', { opts: { also: ['sourdough'] }, expect: ['p-sourdough'], ok: ['p-starter'] }),
  c('also-taxes', 'also', 'who does my taxes', { opts: { also: ['tax advisor', 'Steuerberater', 'Steuerberaterin'] }, expect: ['de-steuer'] }),
  c('also-climbing', 'also', 'climbing', { opts: { also: ['bouldering'] }, expect: ['p-boulder'] }),
  c('also-soup', 'also', 'lentil soup', { opts: { also: ['mercimek çorbası'] }, expect: ['tr-tarif'] }),
  c('also-spanish', 'also', 'Spanish class', { opts: { also: ['clase de español'] }, expect: ['es-clase'] }),
  c('also-wedding', 'also', "sister's wedding", { opts: { also: ['düğün', 'Elif'] }, expect: ['tr-dugun'] }),
  c('also-recipes', 'also', 'recipes', { opts: { also: ['tarif', 'receta', 'рецепт'] }, k: 10, expect: ['tr-tarif', 'es-receta', 'ru-borsch'], ok: ['p-sourdough', 'p-starter'] }),
  c('also-trips', 'also', 'trips planned for 2027', { opts: { also: ['travel', 'viaje', 'flight'] }, k: 10, expect: ['trip-tokyo', 'es-viaje'], ok: ['tr-dugun', 'kl-talk', 'p-flight', 'de-bahn', 'gift-marzipan'] }),
];
