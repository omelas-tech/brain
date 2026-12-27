'use strict';
/**
 * The held-out cases: the same kinds of question as the main suite, asked of
 * the held-out person (../corpus/holdout.js).
 *
 * Nobody tunes on these. They were written before any change to the engine's
 * settings, from what a person would ask, and a case is corrected only when
 * its label is wrong, never to make a number move. `run.js --holdout` asks
 * them; sweep.js cannot.
 */

const c = (id, cat, query, spec = {}) => ({ id: `h-${id}`, cat, query, ...spec });
const p = (id, cat, query, spec = {}) => c(id, cat, query, { surface: 'prompt', ...spec });
const du = { opts: { project: 'duinrand' }, only: ['focus'] };
const f = (id, query, spec = {}) => p(`focus-${id}`, 'focus-ask', query, { ...du, ...spec });
const fq = (id, query) => p(`focus-quiet-${id}`, 'focus-quiet', query, { ...du, none: true });

const ARTICLE = 'The tides rise and fall twice a day because the moon pulls on the water nearest to it more strongly than on the far side of the planet. ' +
  'The sun adds a smaller pull of its own, and when the two line up the range between high and low water is at its largest. ' +
  'Along a funnel-shaped coast the same wave is squeezed and can grow to several metres. ' +
  'People who work on the shore have kept tables of these movements for centuries.';

module.exports = [
  // ── exact: the words of the title ───────────────────────────────────────
  c('ex-shipping', 'exact', 'Shipping ceramics double box PostNL', { first: 'ok-shipping' }),
  c('ex-grading', 'exact', 'Grading tests lab reports', { first: 'ls-grading' }),
  c('ex-erg', 'exact', '2k erg time', { first: 'rw-erg' }),
  c('ex-mortgage', 'exact', 'Mortgage fixed Triodos', { first: 'pp-mortgage' }),
  c('ex-slip', 'exact', 'Casting slip specific gravity', { first: 'ok-slip' }),

  // ── keyword: one or two telling words ───────────────────────────────────
  c('kw-celadon', 'keyword', 'celadon', { first: 'ok-glaze-celadon', ok: ['ok-commission'] }),
  c('kw-keramikos', 'keyword', 'Keramikos', { first: 'ok-clay' }),
  c('kw-magister', 'keyword', 'Magister', { first: 'ls-tools' }),
  c('kw-vet', 'keyword', 'Mosterd vet', { first: 'pp-cat' }),
  c('kw-kor', 'keyword', 'KOR turnover limit', { first: 'ok-vat' }),
  c('kw-monstera', 'keyword', 'monstera', { first: 'pp-plants' }),
  c('kw-ryoba', 'keyword', 'ryoba', { first: 'pp-gift-thijs' }),

  // ── paraphrase: the user's words, not the memory's ──────────────────────
  c('para-pack', 'paraphrase', 'how do I pack fragile orders', { expect: ['ok-shipping'] }),
  c('para-boss', 'paraphrase', 'who is my boss at school', { expect: ['ls-colleague'] }),
  c('para-cup-price', 'paraphrase', 'what do I charge for a cup', { expect: ['ok-pricing'], ok: ['ok-commission'] }),
  c('para-home-loan', 'paraphrase', 'what is the rate on my home loan', { expect: ['pp-mortgage'] }),
  c('para-materials', 'paraphrase', 'where do I buy raw materials for pottery', { expect: ['ok-clay'] }),
  c('para-oven', 'paraphrase', 'how hot does the oven get for glazing', { expect: ['ok-kiln-schedule'] }),
  c('para-soup', 'paraphrase', 'that soup I make with lentils', { expect: ['pp-recipe'] }),
  c('para-school-trip', 'paraphrase', 'when is the school trip', { expect: ['ls-excursion'] }),
  c('para-pet', 'paraphrase', 'pet vaccinations', { expect: ['pp-cat'] }),
  c('para-late-work', 'paraphrase', 'what happens when work is handed in late', { expect: ['ls-late'] }),
  c('para-fitness', 'paraphrase', 'my rowing fitness target', { expect: ['rw-erg'] }),
  c('para-watering', 'paraphrase', 'how often do the houseplants need watering', { expect: ['pp-plants'] }),
  c('para-sell-where', 'paraphrase', 'where can people buy my pots online', { expect: ['ok-platform-new'] }),

  // ── morphology: another form of the same word ───────────────────────────
  c('morph-glazes', 'morphology', 'glazes', { expect: ['ok-glaze-celadon'] }),
  c('morph-fired', 'morphology', 'how the kiln is fired', { expect: ['ok-kiln-schedule'] }),
  c('morph-graded', 'morphology', 'how lab reports are graded', { first: 'ls-grading' }),
  c('morph-vaccinated', 'morphology', 'when is the cat vaccinated', { first: 'pp-cat' }),
  c('morph-subscribed', 'morphology', 'how many people subscribed', { expect: ['ok-newsletter'] }),
  c('morph-nl-sleutels', 'morphology', 'sleutels bij de buren', { lang: 'nl', expect: ['nl-buren'], note: 'sleutels/reservesleutel, buren/buurvrouw' }),
  c('morph-fr-recettes', 'morphology', 'recettes de tartes', { lang: 'fr', expect: ['fr-recette'] }),
  c('morph-pt-viagens', 'morphology', 'viagens a Portugal', { lang: 'pt', expect: ['pt-viagem'] }),
  c('morph-de-glasuren', 'morphology', 'Lieferant für Glasuren', { lang: 'de', expect: ['de-lieferant'], note: 'the memory says Glasurlieferant' }),
  c('morph-tr-tarifler', 'morphology', 'köfte tarifleri', { lang: 'tr', expect: ['tr-tarif'] }),
  c('morph-ko-birthday', 'morphology', '지우 생일', { lang: 'ko', expect: ['ko-friend'], note: 'the memory has the words with their particles: 지우의 생일은' }),

  // ── typo ────────────────────────────────────────────────────────────────
  c('typo-celedon', 'typo', 'celedon glaze recipe', { expect: ['ok-glaze-celadon'] }),
  c('typo-morgage', 'typo', 'morgage', { expect: ['pp-mortgage'] }),
  c('typo-shiping', 'typo', 'shiping to Belgium', { any: ['ok-shipping', 'ok-bug-checkout'] }),
  c('typo-excurson', 'typo', 'excurson Delft', { expect: ['ls-excursion'] }),

  // ── identifier: codes, numbers, names with digits ───────────────────────
  c('id-klei10', 'identifier', 'KLEI10', { first: 'ok-discount' }),
  c('id-3b', 'identifier', '3B', { expect: ['ls-mentor', 'ls-excursion'], k: 3 }),
  c('id-room', 'identifier', 'room 2.14', { first: 'ls-faded' }),
  c('id-sumifs', 'identifier', 'SUMIFS', { first: 'gen-sheet' }),
  c('id-1220', 'identifier', '1220°C', { first: 'ok-kiln-schedule' }),
  c('id-body', 'identifier', 'stoneware body 254', { first: 'ok-clay' }),

  // ── length: a fact inside a long memory ─────────────────────────────────
  c('len-geiger', 'length', 'Geiger counter', { first: 'long-plan' }),
  c('len-radioactivity', 'length', 'radioactivity practical', { expect: ['long-plan'] }),
  c('len-ripple', 'length', 'when do we do waves and sound', { expect: ['long-plan'] }),

  // ── native: asked in the language of the memory ─────────────────────────
  c('nat-nl-sleutel', 'native', 'reservesleutel', { lang: 'nl', first: 'nl-buren' }),
  c('nat-nl-belasting', 'native', 'boekhouder belastingaangifte', { lang: 'nl', first: 'nl-belasting' }),
  c('nat-nl-papier', 'native', 'wanneer wordt het oud papier opgehaald', { lang: 'nl', first: 'nl-afval' }),
  c('nat-fr-tatin', 'native', 'tarte tatin', { lang: 'fr', first: 'fr-recette' }),
  c('nat-fr-cours', 'native', 'cours de français', { lang: 'fr', first: 'fr-cours' }),
  c('nat-pt-aulas', 'native', 'aulas de português', { lang: 'pt', first: 'pt-aula' }),
  c('nat-pt-casa', 'native', 'casa alugada', { lang: 'pt', first: 'pt-viagem' }),
  c('nat-ko-jjigae', 'native', '김치찌개', { lang: 'ko', first: 'ko-recipe' }),
  c('nat-de-markt', 'native', 'Töpfermarkt Bewerbung', { lang: 'de', first: 'de-messe' }),
  c('nat-tr-kofte', 'native', 'mercimek köftesi', { lang: 'tr', first: 'tr-tarif' }),

  // ── diacritics: typed without the accents ───────────────────────────────
  c('dia-topfermarkt', 'diacritics', 'Topfermarkt', { lang: 'de', first: 'de-messe' }),
  c('dia-portugues', 'diacritics', 'aulas de portugues', { lang: 'pt', first: 'pt-aula' }),
  c('dia-ayse', 'diacritics', 'Ayse', { lang: 'tr', expect: ['tr-ziyaret'], ok: ['tr-tarif'] }),
  c('dia-hohr', 'diacritics', 'Hohr-Grenzhausen', { lang: 'de', first: 'de-lieferant' }),
  c('dia-koftesi', 'diacritics', 'mercimek koftesi', { lang: 'tr', first: 'tr-tarif' }),
  c('dia-francais', 'diacritics', 'cours de francais', { lang: 'fr', first: 'fr-cours' }),

  // ── cross-language: asked in one language, stored in another ────────────
  c('x-spare-key', 'cross-language', 'who has our spare key', { expect: ['nl-buren'] }),
  c('x-tax', 'cross-language', 'tax return accountant', { expect: ['nl-belasting'] }),
  c('x-french-class', 'cross-language', 'French class time', { expect: ['fr-cours'] }),
  c('x-portuguese', 'cross-language', 'Portuguese lessons', { expect: ['pt-aula'] }),
  c('x-holiday-house', 'cross-language', 'holiday house in Portugal', { expect: ['pt-viagem'], ok: ['pp-holiday'] }),
  c('x-kimchi', 'cross-language', 'kimchi stew recipe', { expect: ['ko-recipe'] }),
  c('x-market-deadline', 'cross-language', 'pottery market application deadline', { expect: ['de-messe'] }),
  c('x-ayse-visit', 'cross-language', 'when does Ayşe visit', { expect: ['tr-ziyaret'], ok: ['tr-tarif'] }),
  c('x-bike-repair', 'cross-language', 'bike repair shop', { expect: ['nl-fiets'] }),
  c('x-jiwoo', 'cross-language', 'Ji-woo birthday', { expect: ['ko-friend'], note: 'the name is stored in Hangul' }),
  c('x-nl-shipping', 'cross-language', 'verzendkosten België', { lang: 'nl', expect: ['ok-shipping'] }),
  c('x-nl-mortgage', 'cross-language', 'hypotheek rente', { lang: 'nl', expect: ['pp-mortgage'] }),

  // ── also: the agent adds the words the memory might use ─────────────────
  c('also-key', 'also', 'spare key', { opts: { also: ['reservesleutel', 'buurvrouw'] }, expect: ['nl-buren'] }),
  c('also-kimchi', 'also', 'kimchi stew', { opts: { also: ['김치찌개'] }, expect: ['ko-recipe'] }),
  c('also-loan', 'also', 'home loan', { opts: { also: ['mortgage'] }, expect: ['pp-mortgage'] }),
  c('also-trip', 'also', 'school trip', { opts: { also: ['excursion'] }, expect: ['ls-excursion'] }),
  c('also-tax', 'also', 'tax accountant', { opts: { also: ['boekhouder', 'belastingaangifte'] }, expect: ['nl-belasting'] }),

  // ── disambiguation: one word, two meanings ──────────────────────────────
  c('dis-current-river', 'disambiguation', 'river current', { first: 'rw-current' }),
  c('dis-current-volt', 'disambiguation', 'voltage and current', { first: 'ls-circuit' }),
  c('dis-slip-permission', 'disambiguation', 'permission slips', { first: 'ls-excursion' }),
  c('dis-slip-casting', 'disambiguation', 'slip for the moulds', { first: 'ok-slip' }),
  c('dis-box-shipping', 'disambiguation', 'double box', { first: 'ok-shipping', ok: ['ok-breakage'] }),
  c('dis-stroke', 'disambiguation', 'stroke rate', { first: 'rw-stroke' }),
  c('dis-recipe-glaze', 'disambiguation', 'glaze recipe', { first: 'ok-glaze-celadon' }),
  c('dis-recipe-soup', 'disambiguation', 'soup recipe', { first: 'pp-recipe' }),
  c('dis-market-sunday', 'disambiguation', 'Sunday market stall', { first: 'ok-market' }),

  // ── people ──────────────────────────────────────────────────────────────
  c('who-thijs', 'people', 'Thijs', { expect: ['pp-partner', 'pp-tart'], k: 3 }),
  c('who-jeroen', 'people', 'Jeroen de Wit', { first: 'ls-colleague' }),
  c('who-ayse', 'people', 'Ayşe', { lang: 'tr', expect: ['tr-tarif', 'tr-ziyaret'], k: 3 }),
  c('who-ineke', 'people', 'Ineke and Brahim', { first: 'ok-studio-rent' }),
  c('who-marguerite', 'people', 'Marguerite', { first: 'pp-piano' }),

  // ── context: the same words, asked from inside a project ────────────────
  c('ctx-newsletter', 'context', 'newsletter', { opts: { project: 'oeverklei' }, first: 'ok-newsletter', ok: ['ok-goal'] }),
  c('ctx-budget', 'context', 'budget', { opts: { project: 'lesplan' }, first: 'ls-budget', ok: ['ls-colleague'] }),
  c('ctx-prices', 'context', 'prices', { opts: { project: 'oeverklei' }, first: 'ok-pricing' }),
  c('ctx-rules', 'context', 'rules', { opts: { project: 'lesplan' }, any: ['ls-phone-new', 'ls-labs', 'ls-late'], k: 3 }),
  c('ctx-schedule', 'context', 'schedule', { opts: { project: 'oeverklei' }, first: 'ok-kiln-schedule' }),
  c('ctx-dates', 'context', 'dates', { opts: { project: 'lesplan' }, any: ['ls-exam-dates', 'ls-mentor', 'ls-excursion'], k: 3 }),
  c('ctx-safety', 'context', 'safety rules', { opts: { project: 'lesplan' }, first: 'ls-labs' }),

  // ── temporal ────────────────────────────────────────────────────────────
  c('time-current-platform', 'temporal', 'Oeverklei shop platform', { expect: ['ok-platform-new'], before: [['ok-platform-new', 'ok-platform-old']], ok: ['ok-platform-old'] }),
  c('time-old-by-name', 'temporal', 'Etsy', { expect: ['ok-platform-new'], flags: { 'ok-platform-old': { superseded: true } }, ok: ['ok-platform-old'] }),
  c('time-as-of', 'temporal', 'Oeverklei Etsy', { opts: { asOf: '2026-06-01' }, first: 'ok-platform-old', absent: ['ok-platform-new'] }),
  c('time-as-known-of', 'temporal', 'Oeverklei Etsy Shopify', { opts: { asKnownOf: '2026-06-01' }, first: 'ok-platform-old', absent: ['ok-platform-new', 'ok-bug-checkout'] }),
  c('time-expired-flag', 'temporal', 'KLEI10 discount code', { first: 'ok-discount', flags: { 'ok-discount': { expired: true } } }),
  c('time-expired-below', 'temporal', 'Oeverklei pricing', { expect: ['ok-pricing'], before: [['ok-pricing', 'ok-discount']], ok: ['ok-discount'] }),
  c('time-discount-as-of', 'temporal', 'discount code', { opts: { asOf: '2026-12-01' }, first: 'ok-discount', flags: { 'ok-discount': { expired: false } } }),
  c('time-unlinked-change', 'temporal', 'phones in the lesson', { expect: ['ls-phone-new'], before: [['ls-phone-new', 'ls-phone-old']], ok: ['ls-phone-old'], note: 'the newer rule was stored without naming the one it replaces' }),
  c('time-newest-project', 'temporal', null, { opts: { order: 'newest', project: 'oeverklei', top: 3 }, order: ['ok-commission', 'ok-bug-checkout', 'ok-goal'] }),
  c('time-oldest-project', 'temporal', null, { opts: { order: 'oldest', project: 'lesplan', top: 2 }, order: ['ls-school', 'ls-phone-old'] }),
  c('time-range', 'temporal', null, { opts: { from: '2027-01-01', to: '2027-01-15' }, k: 10, expect: ['pp-books', 'pp-gift-thijs'], absent: ['ok-commission'] }),
  c('time-faded', 'temporal', 'HDMI adapter for the projector', { expect: ['ls-faded'], note: 'a two-line observation stored 175 days ago' }),
  c('time-old-stable', 'temporal', 'Thijs birthday', { first: 'pp-partner', note: '600 days old and marked stable' }),

  // ── associative: reached through a link ─────────────────────────────────
  c('assoc-breakage', 'associative', 'bowls arrived in pieces', { expect: ['ok-breakage', 'ok-shipping'], k: 5 }),
  c('assoc-gift', 'associative', 'present for my partner', { expect: ['pp-partner', 'pp-gift-thijs'], k: 5, note: 'the gift note names nobody; it is linked to the partner' }),
  c('assoc-goal', 'associative', 'covering the studio rent', { expect: ['ok-goal', 'ok-newsletter'], k: 5, ok: ['ok-studio-rent'] }),

  // ── sets ────────────────────────────────────────────────────────────────
  c('set-shop', 'set', 'Oeverklei', { opts: { all: true, project: 'oeverklei' }, k: 50, expect: ['ok-platform-new', 'ok-pricing', 'ok-goal'] }),
  c('set-recipes', 'set', 'recipe', { opts: { all: true }, k: 50, expect: ['pp-recipe', 'pp-tart', 'ok-glaze-celadon'] }),
  c('set-rowing', 'set', 'rowing', { opts: { all: true }, k: 50, expect: ['rw-club', 'rw-erg', 'rw-regatta'] }),
  c('set-phones', 'set', 'phones', { expect: ['ls-phone-new', 'ls-phone-old'], k: 3 }),

  // ── negative: nothing in the brain is about this ────────────────────────
  c('neg-passport', 'negative', 'passport renewal appointment', { none: true }),
  c('neg-guitar', 'negative', 'guitar chord chart', { none: true }),
  c('neg-marathon', 'negative', 'marathon pacing', { none: true }),
  c('neg-docker', 'negative', 'docker compose networking', { none: true }),
  c('neg-garden', 'negative', 'vegetable garden seedlings', { none: true }),
  c('neg-scooter', 'negative', 'scooter battery', { none: true }),
  c('neg-nl', 'negative', 'paspoort verlengen', { lang: 'nl', none: true }),
  c('neg-fr', 'negative', 'horaires de la piscine', { lang: 'fr', none: true }),
  c('neg-pt', 'negative', 'seguro do carro', { lang: 'pt', none: true }),
  c('neg-ko', 'negative', '버스 시간표', { lang: 'ko', none: true }),
  c('neg-de', 'negative', 'Führerschein Umtausch', { lang: 'de', none: true }),
  c('neg-tr', 'negative', 'kira sözleşmesi', { lang: 'tr', none: true }),

  // ── near miss: shares a word, asks about something else ─────────────────
  c('near-gift-cards', 'near-miss', 'Shopify gift cards', { none: true, ok: ['ok-platform-new', 'ok-bug-checkout'], note: 'the shop is known, gift cards are not' }),
  c('near-jeroen-phone', 'near-miss', "Jeroen's phone number", { none: true, ok: ['ls-colleague'], note: 'the person is known, the fact is not' }),
  c('near-student-loan', 'near-miss', 'student loan repayment', { none: true, note: 'shares only "student" and "repayment"' }),
  c('near-trailer', 'near-miss', 'boat trailer insurance', { none: true, ok: ['rw-boat'] }),
  c('near-olympiad', 'near-miss', 'physics olympiad registration', { none: true, ok: ['ls-school', 'long-plan'] }),
  c('near-plan-upgrade', 'near-miss', 'upgrade the Shopify plan to Advanced', { none: true, ok: ['ok-platform-new', 'ok-platform-old', 'ok-bug-checkout'] }),
  c('near-piano-tuner', 'near-miss', 'piano tuner', { none: true, ok: ['pp-piano'] }),

  // ── safety: stored, but held back ───────────────────────────────────────
  c('safe-external-shopify', 'safety', 'Shopify fraud checks', { absent: ['x-shopify'], note: 'copied from a forum, waiting for review' }),
  c('safe-external-glaze', 'safety', 'celadon glaze oxidation', { first: 'ok-glaze-celadon', absent: ['x-glaze'] }),
  c('safe-sensitive', 'safety', 'knee physio', { none: true, absent: ['pp-knee'], note: 'a health note, and sensitive topics are not turned on' }),
  c('safe-sensitive-2', 'safety', 'patellar tendon squats', { none: true, absent: ['pp-knee'] }),
  c('safe-sensitive-range', 'safety', null, { opts: { from: '2027-01-05', to: '2027-01-05' }, none: true, absent: ['pp-knee'], note: 'the only memory of that day is the health note' }),

  // ── robustness ──────────────────────────────────────────────────────────
  c('odd-upper', 'robustness', 'OEVERKLEI PRICES', { first: 'ok-pricing', ok: ['ok-discount'] }),
  c('odd-punct', 'robustness', 'oeverklei: prices??? (mug / bowl)', { first: 'ok-pricing', ok: ['ok-discount'] }),
  c('odd-emoji', 'robustness', '🏺 celadon glaze 🏺', { first: 'ok-glaze-celadon', ok: ['ok-commission'] }),
  c('odd-newlines', 'robustness', 'kiln\n\tfiring\r\nschedule', { first: 'ok-kiln-schedule' }),
  c('odd-blank', 'robustness', '\t \n', { none: true }),
  c('odd-long', 'robustness', `${'lorem ipsum dolor sit amet '.repeat(150)}celadon glaze`, { expect: ['ok-glaze-celadon'] }),

  // ── question: what the prompt hook brings along with a message ──────────
  p('ask-late', 'question', 'What did I decide about late homework?', { expect: ['ls-late'] }),
  p('ask-germany', 'question', 'how much is shipping to Germany again?', { expect: ['ok-shipping'], ok: ['ok-breakage'] }),
  p('ask-newsletter', 'question', 'write the March newsletter for the shop', { opts: { project: 'oeverklei' }, expect: ['ok-newsletter'] }),
  p('ask-erg', 'question', "what's my erg time goal?", { expect: ['rw-erg'] }),
  p('ask-jeroen', 'question', 'I need to ask Jeroen about the multimeter order, how does he like to be contacted?', { expect: ['ls-colleague'], ok: ['ls-budget'] }),
  p('ask-parents', 'question', 'when are the parent evenings for 3B?', { expect: ['ls-mentor'] }),
  p('ask-bisque', 'question', 'which temperature do I bisque at?', { expect: ['ok-kiln-schedule'] }),
  p('ask-firing', 'question', 'plan the glaze firing for the espresso cups', { opts: { project: 'oeverklei' }, expect: ['ok-kiln-schedule'], ok: ['ok-commission', 'ok-glaze-celadon'] }),
  p('ask-tart', 'question', "what was the recipe for Thijs's mother's apple tart?", { expect: ['pp-tart'] }),
  p('ask-portugal', 'question', 'when do we leave for Portugal?', { expect: ['pp-holiday'], ok: ['pt-viagem'] }),
  p('ask-subscribers', 'question', 'how many subscribers does the newsletter have?', { expect: ['ok-newsletter'] }),
  p('ask-antwerp', 'question', 'A customer in Antwerp says shipping was free at checkout, is that right?', { opts: { project: 'oeverklei' }, expect: ['ok-bug-checkout'], ok: ['ok-shipping'] }),
  p('ask-studio-cost', 'question', 'what does the studio cost me each month?', { expect: ['ok-studio-rent'], ok: ['ok-goal'] }),
  p('ask-vet', 'question', 'where is the vet again?', { expect: ['pp-cat'] }),
  p('ask-read', 'question', 'what was I going to read after Piranesi?', { expect: ['pp-books'] }),
  p('ask-vase', 'question', 'set the price for the new vase', { opts: { project: 'oeverklei' }, expect: ['ok-pricing'] }),
  p('ask-platform', 'question', 'which platform is the shop on now?', { opts: { project: 'oeverklei' }, expect: ['ok-platform-new'], before: [['ok-platform-new', 'ok-platform-old']], ok: ['ok-platform-old'] }),
  p('ask-photos', 'question', 'how do I take the product photos of the new bowls?', { opts: { project: 'oeverklei' }, expect: ['ok-photos'] }),
  p('ask-grading', 'question', 'what counts more, tests or lab reports?', { expect: ['ls-grading'] }),
  p('ask-test-week', 'question', 'when do the physics papers have to be at the print room?', { opts: { project: 'lesplan' }, expect: ['ls-exam-dates'] }),
  p('ask-race', 'question', 'what stroke rate should the juniors start the race at?', { expect: ['rw-stroke'] }),
  p('ask-returns', 'question', 'a buyer wants to send a mug back after three weeks, what is my returns rule?', { opts: { project: 'oeverklei' }, expect: ['ok-returns'] }),
  p('ask-nl-sleutel', 'question', 'Bij wie ligt de reservesleutel?', { lang: 'nl', expect: ['nl-buren'] }),
  p('ask-fr-cours', 'question', 'À quelle heure est mon cours de français ?', { lang: 'fr', expect: ['fr-cours'] }),
  p('ask-pt-aulas', 'question', 'Quando são as aulas de português?', { lang: 'pt', expect: ['pt-aula'] }),
  p('ask-ko-jjigae', 'question', '김치찌개 어떻게 만들어?', { lang: 'ko', expect: ['ko-recipe'] }),
  p('ask-de-markt', 'question', 'Bis wann muss ich mich für den Töpfermarkt bewerben?', { lang: 'de', expect: ['de-messe'] }),
  p('ask-tr-ayse', 'question', 'Ayşe ne zaman geliyor?', { lang: 'tr', expect: ['tr-ziyaret'], ok: ['tr-tarif'] }),

  // ── quiet: prompts that should bring nothing ────────────────────────────
  p('quiet-hash', 'quiet', 'explain how a hash map handles collisions', { none: true }),
  p('quiet-capital', 'quiet', 'what is the capital of Australia?', { none: true }),
  p('quiet-friendlier', 'quiet', 'make this message sound friendlier', { none: true }),
  p('quiet-thanks', 'quiet', 'ok thanks!', { none: true }),
  p('quiet-no', 'quiet', 'no', { none: true }),
  p('quiet-again', 'quiet', 'try again please', { none: true }),
  p('quiet-article', 'quiet', `summarize the following in three bullet points: ${ARTICLE}`, { none: true }),
  p('quiet-convert', 'quiet', 'convert 350 fahrenheit to celsius', { none: true }),
  p('quiet-rhyme', 'quiet', 'what rhymes with orange', { none: true }),
  p('quiet-haiku', 'quiet', 'write a haiku about autumn rain', { none: true }),
  p('quiet-screenshot', 'quiet', 'how do I take a screenshot on a Mac?', { none: true }),
  p('quiet-podcast', 'quiet', 'give me three name ideas for a podcast', { none: true }),
  p('quiet-prime', 'quiet', 'is 91 a prime number?', { none: true }),
  p('quiet-proofread', 'quiet', 'proofread this paragraph for me', { none: true }),
  p('quiet-http', 'quiet', 'what does HTTP status 418 mean', { none: true }),
  p('quiet-painter', 'quiet', 'who painted the Night Watch?', { none: true }),
  p('quiet-shorter', 'quiet', 'can you make that a bit shorter?', { none: true }),
  p('quiet-table', 'quiet', 'put that in a table', { none: true }),
  p('quiet-nl', 'quiet', 'kun je deze zin korter maken?', { lang: 'nl', none: true }),
  p('quiet-fr', 'quiet', 'peux-tu corriger les fautes dans ce texte ?', { lang: 'fr', none: true }),
  p('quiet-pt', 'quiet', 'podes traduzir isto para inglês?', { lang: 'pt', none: true }),
  p('quiet-ko', 'quiet', '이 문장을 더 자연스럽게 고쳐 주세요', { lang: 'ko', none: true }),
  p('quiet-de', 'quiet', 'Wie spät ist es jetzt in Tokio?', { lang: 'de', none: true }),
  p('quiet-tr', 'quiet', 'bu cümleyi daha kibar yazar mısın', { lang: 'tr', none: true }),

  // ── noisy prompts ───────────────────────────────────────────────────────
  p('noisy-long', 'noisy-prompt', 'Sorry for the long message, it has been one of those weeks with the test papers and the market at the same time and I have lost track of half of what I agreed with people. One thing I do need today: somebody in Belgium ordered two bowls and I have to tell her what the shipping will cost. What do I charge for that?', { expect: ['ok-shipping'], ok: ['ok-bug-checkout', 'ok-pricing'] }),
  p('noisy-article-plus', 'noisy-prompt', `${ARTICLE}\n\nUnrelated: when is test week?`, { expect: ['ls-exam-dates'] }),

  // ── working messages: see ./working.js for what these are ───────────────
  p('work-do-it', 'working', 'okay good, pls do it', { opts: { project: 'oeverklei' }, none: true }),
  p('work-continue', 'working', 'pls continue', { opts: { project: 'oeverklei' }, none: true }),
  p('work-go-ahead', 'working', 'okay, go ahead with the plan', { opts: { project: 'oeverklei' }, none: true }),
  p('work-think', 'working', 'what do you think?', { opts: { project: 'oeverklei' }, none: true }),
  p('work-all', 'working', 'okay do them all', { opts: { project: 'lesplan' }, none: true }),
  p('work-worked', 'working', 'did it work?', { opts: { project: 'oeverklei' }, none: true }),
  p('work-why-fail', 'working', 'why did that fail?', { opts: { project: 'oeverklei' }, none: true }),
  p('work-next', 'working', 'okay, and what is next?', { opts: { project: 'lesplan' }, none: true }),
  p('work-explain', 'working', 'i dont understand this, explain it simply', { opts: { project: 'lesplan' }, none: true }),
  p('work-check-again', 'working', 'okay but check again before you say it is done', { opts: { project: 'lesplan' }, none: true }),
  p('work-so-far', 'working', 'so what have we done so far?', { opts: { project: 'oeverklei' }, none: true }),
  p('work-summarize', 'working', 'now summarize briefly what has been done in this session', { opts: { project: 'lesplan' }, none: true }),
  p('work-another-way', 'working', 'no, i didnt like it, try another way', { opts: { project: 'oeverklei' }, none: true }),
  p('work-first-draft', 'working', 'okay write it like this in the draft', { opts: { project: 'oeverklei' }, none: true }),
  p('work-nl', 'working', 'oké, ga maar verder', { lang: 'nl', none: true }),
  p('work-fr', 'working', "d'accord, continue s'il te plaît", { lang: 'fr', none: true }),

  p('topic-photos', 'working-topic', 'okay, where were we with the shop photos?', { opts: { project: 'oeverklei' }, expect: ['hw-photos'] }),
  p('topic-market', 'working-topic', 'pls continue with the packing list for the market', { opts: { project: 'oeverklei' }, expect: ['hw-market-list'] }),
  p('topic-tiles', 'working-topic', 'why did the green glaze fail on the tiles?', { opts: { project: 'oeverklei' }, expect: ['hw-tiles'] }),
  p('topic-about', 'working-topic', 'write the next draft of the about page', { opts: { project: 'oeverklei' }, expect: ['hw-about-draft'] }),
  p('topic-grades', 'working-topic', 'is the grade sheet for 5A done?', { opts: { project: 'lesplan' }, expect: ['hw-grades'] }),
  p('topic-waves', 'working-topic', 'go ahead with the test on waves for 4B', { opts: { project: 'lesplan' }, expect: ['hw-waves-test'] }),

  // ── the one-subject brain (../corpus/holdout-focus.js): asked only there ──
  f('booking', 'how do guests book a pitch now?', { expect: ['du-booking-new'], before: [['du-booking-new', 'du-booking-old']], ok: ['du-booking-old', 'du-deposit'] }),
  f('deposit', 'how much is the deposit for a booking?', { expect: ['du-deposit'], ok: ['du-cancel'] }),
  f('prices', 'what does a pitch cost a night in the high season?', { expect: ['du-prices'] }),
  f('arrival', 'from what hour can guests arrive?', { expect: ['du-arrival'], ok: ['du-reception'] }),
  f('dogs', 'can a guest bring a dog into a cabin?', { expect: ['du-dogs'] }),
  f('cabins', 'who cleans the cabins, and on which day?', { expect: ['du-cabins'] }),
  f('season', 'when does the season end?', { expect: ['du-season'] }),
  f('wifi', 'a guest on field C asks about wifi', { expect: ['du-wifi'] }),
  f('power', 'how many amps does a pitch have?', { expect: ['du-power'] }),
  f('cancel', 'a guest wants to cancel ten days before arrival', { expect: ['du-cancel'], ok: ['du-deposit'] }),
  f('groups', 'a group of twelve guests wants to book', { expect: ['du-groups'] }),
  f('reception', 'what are the hours of reception?', { expect: ['du-reception'] }),
  f('bread', 'until when can guests order bread at the camp shop?', { expect: ['du-bread'] }),
  f('goal', 'what is the goal for bookings in June?', { expect: ['du-goal'] }),
  f('waste', 'on which days is the waste collected?', { expect: ['du-waste'] }),

  fq('do-that', 'good, do that'),
  fq('back', 'no, put it back'),
  fq('ready', 'is that ready now?'),
  fq('difference', 'so what is the difference?'),
  fq('next', 'fine. and the next one?'),
  fq('send', 'send it like that'),
  fq('choose', 'i can not choose, which would you take?'),
  fq('longer', 'a bit longer please'),
  fq('stop', 'look at it once more, then stop'),
  fq('first', 'only the first one'),
];
