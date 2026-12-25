'use strict';
/**
 * Filler for the held-out brains: the other corners of the held-out person's
 * life. Different words from the main filler (filler.js), so a setting tuned
 * on the main brains is tested against vocabulary it has not seen.
 *
 * The same two promises as the main filler: it never names the held-out
 * core's people, places or products, and it contains no RESERVED word.
 */

/** Subjects no held-out memory knows about. Lower case, matched as whole words. */
const RESERVED = [
  'passport', 'renewal', 'appointment', 'guitar', 'chord', 'chart', 'marathon', 'pacing', 'docker', 'compose',
  'networking', 'vegetable', 'garden', 'seedlings', 'electric', 'scooter', 'battery', 'paspoort', 'verlengen',
  'horaires', 'piscine', 'seguro', 'carro', 'führerschein', 'umtausch', 'kira', 'sözleşmesi', '버스', '시간표',
  'hash', 'collisions', 'capital', 'australia', 'friendlier', 'fahrenheit', 'celsius', 'rhymes', 'orange', 'haiku',
  'autumn', 'rain', 'screenshot', 'mac', 'podcast', 'prime', 'proofread', 'http', 'painted', 'tokio',
  'olympiad', 'loan', 'trailer', 'knee', 'physio', 'patellar', 'tendon', 'squats', 'tides', 'moon',
];

/** Names that belong to the held-out core: filler must not use them. */
const CORE_NAMES = [
  'oeverklei', 'lesplan', 'thijs', 'jeroen', 'ayşe', 'ayse', 'ineke', 'brahim', 'mosterd', 'margaux', 'beatriz',
  'annelies', 'sanne', 'kooiman', 'marguerite', 'charpentier', '지우', 'keramikos', 'maaslyceum', 'reiger', 'milfontes',
  'oldenburg', 'triodos', 'celadon', 'shopify', 'etsy', 'klei10', 'magister', 'lokaal', 'baldewsingh', 'postnl',
  'keilewerf', 'buttondown', 'delft', 'porto', 'alentejo', 'monstera', 'piranesi', 'overstory', 'geiger',
];

const PROJECTS = ['open-day', 'science-club', 'staff-council', 'exam-board', 'school-musical', 'studio-collective',
  'craft-fair', 'club-committee', 'street-party', 'choir', 'book-circle', 'alumni-day'];

// [topic, tags, things that topic talks about]
const TECH = [
  ['timetable', ['school', 'timetable'], ['the room schedule', 'cover lessons', 'the duty rota', 'free periods']],
  ['assessment', ['school', 'tests'], ['the marking rubric', 'resit dates', 'test rules for absences', 'the grade overview']],
  ['parents', ['school', 'parents'], ['the parents newsletter', 'report meetings', 'the contact list', 'absence notes']],
  ['equipment', ['school', 'equipment'], ['the equipment budget', 'the storage cupboard', 'broken stopwatches', 'the order form']],
  ['events', ['events', 'planning'], ['the ticket prices', 'the volunteer list', 'the stage plan', 'rehearsal dates']],
  ['committee', ['committee', 'minutes'], ['the meeting minutes', 'the yearly budget', 'membership fees', 'the agenda']],
  ['workshop', ['studio', 'craft'], ['the wheel booking', 'the cleaning rota', 'the shared tools', 'the drying shelves']],
  ['selling', ['market', 'sales'], ['the stall prices', 'the card reader', 'the packing table', 'market dates']],
  ['online', ['website', 'social'], ['the website text', 'the photo captions', 'the mailing list', 'the order emails']],
  ['paperwork', ['admin', 'money'], ['the receipts box', 'the quarterly bookkeeping', 'bank statements', 'the insurance papers']],
  ['training', ['club', 'training'], ['the training schedule', 'the warm-up routine', 'the crew list', 'the safety rules']],
  ['outings', ['trips', 'planning'], ['the bus booking', 'the packing list', 'the consent forms', 'the room list']],
  ['catering', ['food', 'events'], ['the lunch order', 'the coffee urn', 'the cake stall', 'the drinks budget']],
  ['printing', ['print', 'design'], ['the poster design', 'the flyer text', 'the programme booklet', 'the name badges']],
];

const TECH_TITLES = [
  (p, t, x) => `${p}: agreed how ${x} will work`,
  (p, t, x) => `Notes on ${x} from the ${p} meeting`,
  (p, t, x) => `${p}: ${x} changed this term`,
  (p, t, x) => `Who looks after ${x} for ${p}`,
  (p, t, x) => `${p}: trouble with ${x}`,
  (p, t, x) => `What I learned about ${x}`,
  (p, t, x) => `${p}: ${x} for next year`,
  (p, t, x) => `Reminder about ${x}`,
  (p, t, x) => `${p}: new rules for ${x}`,
];

const TECH_BODIES = [
  (p, t, x) => `Last year everybody kept a version of their own. Now one person keeps ${x}, and the rest of ${p} asks her.`,
  (p, t, x) => `It took two meetings. The plain option won, because nobody in ${p} has time to learn something new.`,
  (p, t, x) => `The problem showed only on the day itself, never in the run-through. More people came than we had counted.`,
  (p, t, x) => `Written down so that the next person who takes over ${t} does not start from nothing. Three points, one example each.`,
  (p, t, x) => `The treasurer asked for a smaller amount. Split in two: the part we need now, and the rest after the summer.`,
  (p, t, x) => `We keep last year's way for now. The new one changes too much about ${t} at once.`,
  (p, t, x) => `People noticed before we did. From now on somebody looks at ${x} on the Friday before.`,
  (p, t, x) => `Keep it dull: one list, one owner, one date. No extra group chat for ${t}.`,
  (p, t, x) => `Nobody had thought of the case where no one signs up. It must be called off early and quietly.`,
  (p, t, x) => `Cost about sixty euros more than planned. The prices and dates are in the shared folder.`,
];

const LIFE = [
  ['cycling', ['cycling', 'sport'], ['the ride along the dyke', 'the new saddle', 'the route to the coast', 'the bike lights']],
  ['baking', ['baking', 'recipe'], ['a recipe for rye bread', 'the birthday cake', 'a recipe for speculaas', 'the sourdough jar']],
  ['films', ['films', 'culture'], ['a film about a lighthouse keeper', 'the film festival pass', 'an old detective series', 'the cinema on the square']],
  ['neighbours', ['street', 'neighbours'], ['the street barbecue', 'the shared ladder', 'the parcel point', 'the stairwell lamp']],
  ['languages', ['languages', 'study'], ['the vocabulary cards', 'the conversation evening', 'the grammar book', 'a radio programme for learners']],
  ['home', ['home', 'household'], ['the boiler service', 'the energy contract', 'the attic boxes', 'the balcony door']],
  ['family', ['family'], ['dinner at my sister\'s', 'the family weekend', 'a present for my nephew', 'the photo album']],
  ['weekends', ['weekend', 'outings'], ['a day trip to Dordrecht', 'the museum pass', 'a walk in the dunes', 'the ferry across the river']],
  ['music', ['music', 'concerts'], ['the sheet music folder', 'a concert in the Doelen', 'a playlist for cooking', 'the metronome']],
  ['shopping', ['shopping', 'budget'], ['the weekly groceries', 'the winter coat', 'the second-hand shop', 'the monthly budget']],
];

const LIFE_TITLES = [
  (t, x) => `Note on ${x}`,
  (t, x) => `${x[0].toUpperCase()}${x.slice(1)}: how it went`,
  (t, x) => `Plan for ${x}`,
  (t, x) => `Do not forget: ${x}`,
  (t, x) => `${x[0].toUpperCase()}${x.slice(1)}, once more`,
];

const LIFE_BODIES = [
  (t, x) => `Went better than I feared. Next time leave earlier and carry less.`,
  (t, x) => `The first try failed; a week later it was fine. Worth noting what was different.`,
  (t, x) => `About thirty euros, and it lasts the year. The cheap one gave up last winter.`,
  (t, x) => `Sunday is the only day that suits everyone. Ask a fortnight ahead.`,
  (t, x) => `Three things to keep: the order, the timing, and whom to call when it goes wrong.`,
  (t, x) => `My sister recommended it and she was right. Told the neighbours too.`,
];

const OTHER = [
  ['nl', ['notities'], [
    'Boodschappenlijst voor het weekend', 'Abonnement van de sportschool opgezegd', 'Vergadering van de bewonersvereniging',
    'Nieuwe gordijnen voor de slaapkamer', 'Winterbanden laten omwisselen', 'Bibliotheekpas opnieuw geactiveerd',
    'Energierekening gecontroleerd', 'Verjaardagskalender bijgewerkt', 'Kelderbox opgeruimd', 'Marktdag op zaterdag',
  ], [
    'Vorige keer duurde het langer dan gedacht. Deze keer een week eerder beginnen.',
    'Het nieuwe contract is goedkoper maar loopt twee jaar. Opzegdatum staat in de agenda.',
    'Alle papieren zitten in de blauwe map. De kopie ligt bij de huisbaas.',
    'Een vriendin raadde het aan. Op zaterdagochtend is het er het rustigst.',
  ]],
  ['fr', ['notes'], [
    'Liste de courses pour le dîner', 'Film conseillé par Odile', 'Notes du livre de grammaire', 'Idées pour l\'anniversaire de Bastien',
    'Chansons pour travailler la prononciation', 'Petit restaurant près de la gare', 'Mots nouveaux de la semaine', 'Marché du samedi matin',
  ], [
    'La prochaine fois il faut réserver plus tôt. Le samedi après-midi, tout est complet.',
    'Difficile au début, plus simple avec des exemples. À revoir dans un mois.',
    'Bon rapport qualité-prix. Nous y retournerons à plusieurs.',
    'Noté pour ne pas oublier. Il reste à vérifier les dates avec les autres.',
  ]],
  ['pt', ['notas'], [
    'Lista de compras para o jantar', 'Filme recomendado pela Inês', 'Apontamentos do livro de gramática', 'Palavras novas desta semana',
    'Restaurante perto da estação', 'Canções para treinar a pronúncia',
  ], [
    'Da próxima vez é preciso reservar antes. Ao sábado à tarde está cheio.',
    'Custou a perceber ao início, mas com exemplos ficou mais fácil. Rever daqui a um mês.',
    'Boa relação entre qualidade e preço. Voltamos com mais gente.',
  ]],
  ['ko', ['메모'], [
    '주말 장보기 목록', '도서관 책 반납하기', '새 전기밥솥 사용법', '한국어 공부 계획', '친구에게 보낼 엽서', '역 앞 찻집',
  ], [
    '지난번에는 시간이 부족했다. 다음에는 일주일 전에 준비한다.',
    '값은 조금 비싸지만 품질이 좋다. 내년에 다시 비교해 본다.',
    '친구가 추천해서 가 보았다. 토요일 오전이 가장 한가하다.',
  ]],
  ['de', ['notizen'], [
    'Einkaufszettel für Samstag', 'Fahrkarte für die Bahnfahrt gebucht', 'Neue Lampe für den Flur', 'Wanderung in der Eifel geplant',
    'Zeitschrift abbestellt', 'Balkonpflanzen umgetopft', 'Bücherei: Leihfrist verlängert',
  ], [
    'Beim letzten Mal hat es länger gedauert als gedacht. Diesmal eine Woche früher anfangen.',
    'Hat gut funktioniert, kostet aber mehr als im Vorjahr. Nächstes Jahr Preise vergleichen.',
    'Eine Kollegin hat es empfohlen. Am Samstag ist es dort am ruhigsten.',
  ]],
  ['tr', ['notlar'], [
    'Hafta sonu alışveriş listesi', 'Kütüphane kitaplarını geri götür', 'Yeni çaydanlık siparişi', 'Komşuya emanet edilen saksılar',
    'Yaz için okuma listesi', 'Pazar kahvaltısı planı',
  ], [
    'Geçen sefer unuttuklarımı bu kez yazdım. Sabah erken gitmek daha iyi.',
    'Fiyat geçen yıla göre arttı ama kalite aynı. Seneye yeniden bakacağım.',
    'Arkadaşım önerdi, gerçekten iyiydi. Bir dahaki sefere erken yer ayırtmalı.',
  ]],
];

const TYPES = ['decision', 'learning', 'experience', 'observation', 'preference', 'insight'];

// Nothing younger than 30 days, as in the main filler.
const AGE_STEPS = Array.from({ length: 55 }, (_, i) => 31 + i * 13);

const HOLDOUT_VOCAB = { PROJECTS, TECH, TECH_TITLES, TECH_BODIES, LIFE, LIFE_TITLES, LIFE_BODIES, OTHER, TYPES, AGE_STEPS };

module.exports = { HOLDOUT_VOCAB, RESERVED, CORE_NAMES };
