'use strict';
/**
 * Filler memories: what makes a brain of 1,000 or 5,000 out of the hand-written
 * core. Same seed, same memories.
 *
 * They belong to the same invented person but to other projects and other
 * corners of life, and they share everyday vocabulary with the core (postgres,
 * deploy, invoice, release, recipe ...). That is the point: a larger brain
 * makes the right memory harder to find, as it does for a real user.
 *
 * Two promises the cases rely on:
 *   1. No filler memory is the answer to a case. They never name the core's
 *      projects or people.
 *   2. None contains a RESERVED word. The "nothing should come back" cases ask
 *      about exactly those subjects.
 * test/recall-eval.test.js checks both.
 */

/** Subjects no memory in any brain knows about. Lower case, matched as whole words. */
const RESERVED = [
  'plumber', 'phone', 'kubernetes', 'cluster', 'autoscaling', 'chess', 'opening', 'repertoire',
  'violin', 'lesson', 'lessons', 'sailing', 'licence', 'mortgage', 'interest', 'graphql', 'schema', 'stitching',
  'dog', 'vet', 'appointment', 'weather', 'tomorrow', 'linked', 'reverses', 'tcp', 'udp', 'typo', 'readme',
  'paragraph', 'formal', 'translate', 'french', 'morning', 'center', 'div', 'css', 'sky', 'blue',
  'rename', 'variable', 'foo', 'bar', 'times', 'ocean', 'currents', 'araba', 'sigortası', 'zahnarzt', 'termin',
  'piscina', 'horario', 'hava', 'yürüyüşe', 'kürzer', 'formulieren', 'pulley', 'physiotherapist',
];

/** Names that belong to the core: filler must not use them. */
const CORE_NAMES = [
  'tidepool', 'kiln', 'harbor', 'mizuno', 'kenji', 'elif', 'lina', 'lucía', 'lucia', 'amara', 'novak', 'hoffmann',
  'selin', 'dmitry', 'дмитрий', 'valencia', 'tokyo', 'izmir', 'i̇zmir', 'instatus', 'datev', 'earlybird',
];

function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PROJECTS = ['aurora-cms', 'beacon-fit', 'cinder-ml', 'driftwood-api', 'ember-cli', 'forge-iac',
  'gull-analytics', 'heron-docs', 'ibis-shop', 'juniper-bot', 'kestrel-etl', 'larch-auth'];

// [topic, tags, things that topic talks about]
const TECH = [
  ['caching', ['cache', 'redis'], ['the Redis cache', 'cache keys', 'the eviction policy', 'cache warm-up']],
  ['queues', ['queue', 'jobs'], ['the job queue', 'retry policy', 'dead letter handling', 'worker concurrency']],
  ['frontend state', ['frontend', 'state'], ['the store module', 'derived state', 'form state', 'optimistic updates']],
  ['model training', ['ml', 'training'], ['the training loop', 'the learning rate schedule', 'checkpoint files', 'the eval split']],
  ['grpc', ['grpc', 'protobuf'], ['the protobuf files', 'streaming calls', 'deadline propagation', 'the gateway']],
  ['terraform', ['terraform', 'infrastructure'], ['the network module', 'remote state', 'the plan step', 'provider versions']],
  ['logging', ['logging', 'observability'], ['log levels', 'the trace exporter', 'dashboards', 'alert thresholds']],
  ['pagination', ['api', 'pagination'], ['cursor pagination', 'page size limits', 'the list endpoints', 'sort order']],
  ['i18n', ['i18n', 'localization'], ['message catalogs', 'plural rules', 'date formats', 'the fallback locale']],
  ['database', ['database', 'postgres'], ['the Postgres connection pool', 'slow queries', 'the migration order', 'replica lag']],
  ['auth', ['auth', 'security'], ['session cookies', 'the token refresh', 'role checks', 'the login form']],
  ['deploys', ['deploy', 'release'], ['the deploy pipeline', 'the staging environment', 'rollback steps', 'the release checklist']],
  ['testing', ['testing', 'ci'], ['flaky tests', 'the fixture data', 'snapshot tests', 'the test runner']],
  ['payments', ['payments', 'billing'], ['the checkout flow', 'invoice emails', 'refund handling', 'the billing page']],
  ['search', ['search', 'indexing'], ['the search index', 'ranking weights', 'synonym lists', 'the reindex job']],
  ['docs', ['docs', 'writing'], ['the getting started page', 'code samples', 'the changelog', 'API reference pages']],
  ['mobile', ['mobile', 'android'], ['the Android build', 'deep links', 'app start time', 'the navigation stack']],
  ['data pipeline', ['etl', 'data'], ['the nightly import', 'the parquet files', 'column drift checks', 'backfill jobs']],
  ['cli', ['cli', 'tooling'], ['the argument parser', 'shell completions', 'exit codes', 'the config file']],
  ['images', ['images', 'performance'], ['image resizing', 'the CDN rules', 'lazy loading', 'thumbnail sizes']],
  ['email', ['email', 'notifications'], ['the digest email', 'bounce handling', 'unsubscribe links', 'email templates']],
  ['accessibility', ['a11y', 'frontend'], ['focus order', 'colour contrast', 'screen reader labels', 'keyboard traps']],
  ['monitoring', ['monitoring', 'ops'], ['uptime checks', 'the error budget', 'the on-call notes', 'latency percentiles']],
  ['bot', ['bot', 'chat'], ['the command parser', 'reply threading', 'usage limits per user', 'the help text']],
];

const TECH_TITLES = [
  (p, t, x) => `${p}: moved ${x} into its own module`,
  (p, t, x) => `Decided how ${x} work in ${p}`,
  (p, t, x) => `${p}: ${x} got slower after the upgrade`,
  (p, t, x) => `Convention for ${x} in ${p}`,
  (p, t, x) => `Compared three options for ${x}`,
  (p, t, x) => `${p} bug: ${x} broke on empty input`,
  (p, t, x) => `Notes on ${x} from the ${p} review`,
  (p, t, x) => `${p}: ${x} need a second look`,
  (p, t, x) => `What I learned about ${x}`,
  (p, t, x) => `${p}: cleaned up ${x}`,
];

const TECH_BODIES = [
  (p, t, x) => `The old version grew by copy and paste. Now one place owns ${x}, and the rest of ${p} asks it.`,
  (p, t, x) => `Measured before and after. ${x[0].toUpperCase()}${x.slice(1)} took most of the time; the fix was to do the work once and keep the result.`,
  (p, t, x) => `Two approaches were on the table. The simpler one won because nobody on ${p} would have to learn a new tool.`,
  (p, t, x) => `It failed only in production, never on my machine. The difference was the data size, not the code.`,
  (p, t, x) => `Wrote it down so the next change to ${t} does not start from zero. Three rules, one example each.`,
  (p, t, x) => `The reviewer asked for a smaller change. Split into two pull requests: the move first, the behaviour change after.`,
  (p, t, x) => `Pinned the older version for now. The new one changes defaults for ${t} and the notes do not say why.`,
  (p, t, x) => `Customers noticed before the alerts did. Added a check that looks at ${x} every five minutes.`,
  (p, t, x) => `Keep it boring: a table, a job and a log line. No new service for ${t}.`,
  (p, t, x) => `The edge case was an empty list. It must return early and quietly; before, it raised an error deep inside.`,
];

const LIFE = [
  ['running', ['running', 'sport'], ['a 10 km run along the canal', 'interval training on the track', 'new running shoes', 'the half marathon plan']],
  ['garden', ['garden', 'allotment'], ['the raised beds', 'the compost heap', 'bean poles', 'the rain barrel']],
  ['cooking', ['cooking', 'recipe'], ['a recipe for roasted cauliflower', 'the weekly meal plan', 'a recipe for dal', 'the cast iron pan']],
  ['films', ['films', 'culture'], ['a documentary about lighthouses', 'the film club list', 'an old heist film', 'the open air cinema']],
  ['music', ['music', 'concerts'], ['the piano practice plan', 'a concert at the Philharmonie', 'a playlist for long drives', 'the choir rehearsal']],
  ['household', ['home', 'household'], ['the washing machine filter', 'the electricity contract', 'the cellar shelves', 'the window seals']],
  ['friends', ['friends', 'social'], ['dinner with Jonah and Mette', 'the board game evening', 'a housewarming gift', 'the hiking group']],
  ['money', ['money', 'budget'], ['the yearly budget review', 'the insurance comparison', 'the receipt folder', 'the pension statement']],
  ['travel', ['travel', 'trip'], ['a weekend trip to Leipzig', 'the night train to Vienna', 'packing for a hiking trip', 'the ferry to Bornholm']],
  ['reading', ['books', 'reading'], ['a history of cartography', 'the book club pick', 'a collection of short stories', 'a biography of a mathematician']],
  ['swimming', ['swimming', 'sport'], ['lane swimming at the lake', 'the technique course', 'a new pair of goggles', 'the winter membership']],
  ['photography', ['photography', 'hobby'], ['the film camera', 'a roll of black and white film', 'the darkroom course', 'prints for the hallway']],
];

const LIFE_TITLES = [
  (t, x) => `Note on ${x}`,
  (t, x) => `${x[0].toUpperCase()}${x.slice(1)}: what worked`,
  (t, x) => `Plan for ${x}`,
  (t, x) => `Remember about ${x}`,
  (t, x) => `${x[0].toUpperCase()}${x.slice(1)}, second try`,
];

const LIFE_BODIES = [
  (t, x) => `Better than expected. Next time start earlier and bring less.`,
  (t, x) => `Did not go as planned; the second attempt a week later was fine. Worth writing down what changed.`,
  (t, x) => `Costs about forty euros and lasts the season. The cheaper one broke last year.`,
  (t, x) => `Saturday is the only day that works. Ask two weeks ahead.`,
  (t, x) => `Three things to keep: the order of steps, the timing, and who to ask when it goes wrong.`,
  (t, x) => `A friend recommended it and was right. Passing it on to my brother.`,
];

// Other languages: [language, tags, titles, bodies]. Plain everyday sentences.
const OTHER = [
  ['tr', ['notlar'], [
    'Pazar alışverişi için liste', 'Spor salonu üyeliği yenilendi', 'Komşularla apartman toplantısı', 'Yeni kulaklık siparişi',
    'Kışlık lastikler takıldı', 'Bisiklet tamircisi önerisi', 'Hafta sonu film gecesi', 'Balkon için yeni sandalyeler',
    'Kütüphane kartı yenilendi', 'Elektrik faturası itirazı', 'Yaz tatili için fikirler', 'Yoga dersi saatleri değişti',
  ], [
    'Geçen sefer unuttuklarımı bu kez yazdım. Cumartesi sabahı erken gitmek daha iyi.',
    'Fiyat geçen yıla göre arttı ama hizmet aynı. Bir yıl sonra yeniden bakacağım.',
    'Herkes aynı fikirde değildi; karar gelecek aya kaldı. Tutanağı yönetici gönderecek.',
    'İlk gelen bozuktu, değiştirdiler. Faturayı saklamak gerekiyor.',
    'Arkadaşım önerdi, gerçekten iyiydi. Bir dahaki sefere erken rezervasyon yapmalı.',
  ]],
  ['de', ['notizen'], [
    'Einkaufsliste für das Wochenende', 'Fahrrad zur Inspektion gebracht', 'Stromanbieter gewechselt', 'Bürgeramt: Zeitfenster gebucht',
    'Neue Regale für den Keller', 'Elternabend in der Schule meines Neffen', 'Wanderung im Harz geplant', 'Abo der Zeitung gekündigt',
    'Rundfunkbeitrag abgebucht', 'Balkonkästen neu bepflanzt', 'Nebenkostenabrechnung geprüft', 'Bibliotheksausweis verlängert',
  ], [
    'Beim letzten Mal hat es länger gedauert als gedacht. Diesmal eine Woche früher anfangen.',
    'Der neue Vertrag ist günstiger, läuft aber zwei Jahre. Kündigungsdatum im Kalender eingetragen.',
    'Alle Unterlagen liegen im blauen Ordner. Die Kopie ist beim Vermieter.',
    'Hat gut funktioniert, kostet aber mehr als im Vorjahr. Nächstes Jahr Preise vergleichen.',
    'Eine Freundin hat es empfohlen. Am Samstag ist es dort am ruhigsten.',
  ]],
  ['es', ['notas'], [
    'Lista de la compra para la cena', 'Película recomendada por Marta', 'Apuntes del libro de gramática', 'Ideas para el cumpleaños de Pablo',
    'Canciones para practicar la pronunciación', 'Restaurante peruano cerca de casa', 'Palabras nuevas de esta semana', 'Mercado de los sábados',
  ], [
    'La próxima vez hay que reservar antes. El sábado por la tarde está lleno.',
    'Me costó entenderlo al principio, pero con ejemplos fue más fácil. Repasar dentro de un mes.',
    'Buena relación entre calidad y precio. Volveremos con más gente.',
    'Lo apunté para no olvidarlo. Falta comprobar las fechas con los demás.',
  ]],
  ['ja', ['メモ'], [
    '週末の買い物リスト', '図書館の本を返却する', '新しい炊飯器の使い方', '日本語の勉強計画', '友人への年賀状', '駅前の喫茶店',
  ], [
    '前回は時間が足りなかった。次は一週間前から準備する。',
    '値段は少し高いが品質は良い。来年もう一度比べてみる。',
    '友人に勧められて試した。土曜日の午前が一番空いている。',
  ]],
];

const TYPES = ['decision', 'learning', 'experience', 'observation', 'preference', 'insight'];

// Ages in days. Nothing younger than 30: the cases that list memories by date
// look at the last four weeks and expect only core memories there.
const AGE_STEPS = Array.from({ length: 60 }, (_, i) => 30 + i * 12);

/** The words the filler of the main brains is made of. The held-out brains have their own (holdout-filler.js). */
const MAIN_VOCAB = { PROJECTS, TECH, TECH_TITLES, TECH_BODIES, LIFE, LIFE_TITLES, LIFE_BODIES, OTHER, TYPES, AGE_STEPS };

/**
 * @param {number} n - how many
 * @param {number} [seed]
 * @param {Object} [vocab] - the lists to draw from, in the shape of MAIN_VOCAB
 * @returns {Object[]} memories in the shape of corpus/core.js
 */
function generateFiller(n, seed = 20270115, vocab = MAIN_VOCAB) {
  const { PROJECTS, TECH, TECH_TITLES, TECH_BODIES, LIFE, LIFE_TITLES, LIFE_BODIES, OTHER, TYPES, AGE_STEPS } = vocab;
  const rng = createRng(seed);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const out = [];
  for (let i = 0; i < n; i++) {
    const key = `f${String(i).padStart(5, '0')}`;
    const age = pick(AGE_STEPS);
    const roll = rng();
    let mem;
    if (roll < 0.62) {
      const project = pick(PROJECTS);
      const [topic, tags, things] = pick(TECH);
      const thing = pick(things);
      mem = {
        lang: 'en', type: pick(TYPES), path: `professional/projects/${project}/${key}.md`,
        title: pick(TECH_TITLES)(project, topic, thing),
        content: `${pick(TECH_BODIES)(project, topic, thing)} ${pick(TECH_BODIES)(project, topic, thing)}`,
        tags: [project, ...tags], project,
      };
    } else if (roll < 0.82) {
      const [topic, tags, things] = pick(LIFE);
      const thing = pick(things);
      mem = {
        lang: 'en', type: pick(TYPES), path: `personal/${topic}/${key}.md`,
        title: pick(LIFE_TITLES)(topic, thing),
        content: `${pick(LIFE_BODIES)(topic, thing)} ${pick(LIFE_BODIES)(topic, thing)}`,
        tags,
      };
    } else {
      const [lang, tags, titles, bodies] = pick(OTHER);
      mem = {
        lang, type: pick(['observation', 'learning', 'experience']), path: `personal/notes-${lang}/${key}.md`,
        title: pick(titles), content: `${pick(bodies)} ${pick(bodies)}`, tags,
      };
    }
    // The path carries the key, so two with the same words are still two memories.
    out.push({ key, age, filler: true, ...mem });
  }
  return out;
}

module.exports = { generateFiller, createRng, RESERVED, CORE_NAMES, MAIN_VOCAB };
