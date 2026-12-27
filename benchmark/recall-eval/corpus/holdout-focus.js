'use strict';
/**
 * The one-subject brain of the held-out set: a third invented person, who
 * runs a campsite (Duinrand) and whose whole brain is about running it.
 * Other words than the main set's one-subject brain (focus.js), for the same
 * reason the held-out person has other words than the main one.
 *
 * Hand-written memories (keys `du-`) are what the held-out cases ask for; the
 * work notes around them are generated and never the answer to a case.
 */

const { workNotes } = require('./focus');

const P = 'professional/duinrand';
const m = (key, age, type, title, content, extra = {}) =>
  ({ key, age, lang: 'en', type, path: `${P}/${key}.md`, title, content, project: 'duinrand', ...extra });

const ANSWERS = [
  m('du-booking-old', 520, 'decision', 'Duinrand takes bookings by email and keeps them in a spreadsheet',
    'Guests write an email, the booking goes into the season spreadsheet by hand and a confirmation is sent back. Works while there are few bookings a day.',
    { tags: ['duinrand', 'bookings', 'spreadsheet'] }),
  m('du-booking-new', 95, 'decision', 'Duinrand bookings moved from the spreadsheet to Campwise',
    'After two double bookings of the same pitch in August, bookings moved to the Campwise system. Guests book and pay the deposit themselves; the spreadsheet is closed.',
    { tags: ['duinrand', 'bookings', 'campwise'], supersedes: ['du-booking-old'] }),
  m('du-deposit', 300, 'decision', 'Guests pay a deposit of 30% when they book and the rest on arrival',
    'The deposit is 30% of the stay. The rest is paid at reception on arrival, by card or cash. A booking without a deposit is released after five days.',
    { tags: ['duinrand', 'deposit', 'payment'] }),
  m('du-prices', 210, 'decision', 'Pitch prices: €28 a night in high season and €19 outside it',
    'A pitch for two guests costs €28 a night in July and August and €19 in the rest of the season. Each further guest is €5. Cabins are €85 and €60.',
    { tags: ['duinrand', 'prices', 'pitches'] }),
  m('du-arrival', 280, 'decision', 'Arrival is from 14:00 and departure before 11:00',
    'Guests can arrive from 14:00. On the day of departure the pitch or cabin is free by 11:00. A late departure until 17:00 costs €10 when the pitch is not booked again that day.',
    { tags: ['duinrand', 'arrival', 'departure'] }),
  m('du-dogs', 260, 'decision', 'Dogs are welcome on the pitches but not in the cabins',
    'One dog for each pitch, on a lead, €3 a night. No dogs in the cabins since the cleaning after one stay took a whole day.',
    { tags: ['duinrand', 'dogs', 'cabins'] }),
  m('du-cabins', 190, 'observation', 'The six cabins are cleaned by the Vermeer family firm on Saturdays',
    'Cabin stays run from Saturday to Saturday in high season. The Vermeer firm cleans all six between 11:00 and 14:00 and leaves the keys at reception.',
    { tags: ['duinrand', 'cabins', 'cleaning'] }),
  m('du-season', 330, 'decision', 'The season runs from 28 March to 25 October',
    'The campsite opens on 28 March and closes on 25 October. The wash block in the back field opens only from May.',
    { tags: ['duinrand', 'season'] }),
  m('du-wifi', 170, 'observation', 'Wifi reaches reception and the first two fields only',
    'The wifi covers reception, the terrace and fields A and B. Guests on fields C and D are told so at booking, because it was the most common complaint in reviews.',
    { tags: ['duinrand', 'wifi', 'reviews'] }),
  m('du-power', 230, 'observation', 'Every pitch has a power connection of 10 amps',
    'Each pitch has its own 10 amp connection with a blue plug. Guests who cook and heat at once trip the fuse; the fuse boxes are at the head of each field.',
    { tags: ['duinrand', 'power', 'pitches'] }),
  m('du-cancel', 250, 'decision', 'Guests can cancel without cost up to 14 days before arrival',
    'Up to 14 days before arrival the deposit is paid back in full. After that the deposit is kept, unless the pitch is booked again.',
    { tags: ['duinrand', 'cancellation', 'deposit'] }),
  m('du-groups', 140, 'decision', 'No groups larger than 8 guests since the summer of 2025',
    'A group of twenty kept two fields awake for three nights. Since then a booking is at most 8 guests, and two bookings side by side for one group are refused.',
    { tags: ['duinrand', 'groups', 'rules'] }),
  m('du-reception', 200, 'observation', 'Reception is open from 9 to 12 and from 15 to 19',
    'Outside those hours a late guest finds the key and the field plan in the key safe at the gate; the code goes out by text message on the day of arrival.',
    { tags: ['duinrand', 'reception', 'arrival'] }),
  m('du-bread', 120, 'observation', 'The camp shop sells bread from bakery Jansma, ordered the evening before',
    'Guests order bread at the camp shop before 19:00. Jansma delivers at 7:30. Unsold bread is the reason no more than ten spare loaves are ordered.',
    { tags: ['duinrand', 'camp shop', 'bakery Jansma'] }),
  m('du-goal', 80, 'goal', 'Goal: 70% of pitch nights booked in June and September',
    'July and August are full anyway. The goal is the months around them: 70% of pitch nights booked in June and in September, from 48% and 41% last season.',
    { tags: ['duinrand', 'goal', 'bookings'] }),
  m('du-waste', 160, 'observation', 'Waste is collected on Tuesday and Friday during the season',
    'The containers at the gate are emptied on Tuesday and Friday from April to October, and once a week outside the season. Glass goes to the village.',
    { tags: ['duinrand', 'waste'] }),
];

const VOCAB = {
  name: 'Duinrand',
  project: 'duinrand',
  path: P,
  parts: ['field A', 'field B', 'back field', 'cabins', 'reception desk', 'wash block', 'playground', 'camp shop',
    'booking system', 'guest emails', 'price list', 'season opening', 'season closing', 'staff rota',
    'signposts', 'laundry room', 'entrance gate', 'campsite website', 'guest reviews', 'supplier list'],
  titles: [
    (n, part) => `${n}: the ${part} is ready for the guests`,
    (n, part) => `${n}: notes from the walk round the ${part}`,
    (n, part) => `${n}: what is still to do at the ${part}`,
    (n, part) => `Where the work on the ${part} of the campsite stands`,
    (n, part) => `${n}: the ${part} after the busy weekend`,
    (n, part) => `Plan for the ${part} before the next arrivals`,
    (n, part) => `${n}: repairs at the ${part} finished`,
    (n, part) => `Notes of the staff meeting about the ${part}`,
  ],
  bodies: [
    (n, part) => `Finished the first round of work at the ${part} and checked it with the staff; it holds.`,
    (n, part) => `The ${part} is fine for a quiet week, but nobody has seen it with a full campsite yet.`,
    (n, part) => `Next step: go round the ${part} again with a guest's eyes and fix what stands out.`,
    (n, part) => `We agreed to continue with the ${part} after the holidays, and to leave it as it is until then.`,
    (n, part) => `Two things went wrong at the ${part} at first; both are fixed and written in the log.`,
    (n, part) => `The draft of the new text for the ${part} is good enough to show to the guests of ${n}.`,
    (n, part) => `Status of the ${part}: done on our side, the supplier still has to come once.`,
    (n, part) => `What changed at the ${part}: less to explain to guests, and the bookings run as before.`,
    (n, part) => `Checked the ${part} again after the last change on the campsite; nothing else was affected.`,
    (n, part) => `The plan for the ${part} is written down; the work itself starts next week.`,
  ],
  types: ['experience', 'observation', 'learning', 'decision'],
};

const HOLDOUT_FOCUS = [...ANSWERS, ...workNotes(VOCAB, 560, 77)];

module.exports = { HOLDOUT_FOCUS, ANSWERS, VOCAB };
