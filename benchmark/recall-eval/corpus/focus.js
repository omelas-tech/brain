'use strict';
/**
 * The one-subject brain of the main set: a second invented person, whose
 * whole brain is about one product (Ladle, a meal-planning app for
 * households).
 *
 * In the other brains a subject's words are rare, so a memory that shares
 * them with a question stands out. Here almost every memory says "recipe",
 * "household", "app" and "Ladle". A real question about the product is made
 * of exactly those words, and a rule that reads common words as "nothing to
 * say" hides the answer. That is what this brain is for.
 *
 * Hand-written memories (keys `fo-`) are what the cases in ../cases/focus.js
 * ask for. The work notes around them (keys `fn`) are generated: the same on
 * every run, never the answer to a case.
 */

const { createRng } = require('./filler');

const P = 'professional/projects/ladle';
const m = (key, age, type, title, content, extra = {}) =>
  ({ key, age, lang: 'en', type, path: `${P}/${key}.md`, title, content, project: 'ladle', ...extra });

const ANSWERS = [
  m('fo-db', 420, 'decision', 'Ladle keeps recipes in SQLite on the device and Postgres on the server',
    'Every device holds the whole recipe collection of its household in SQLite, so the app works in a kitchen without signal. The server keeps a Postgres copy for sync and for the share pages.',
    { tags: ['ladle', 'sqlite', 'postgres'] }),
  m('fo-sync', 380, 'decision', 'Sync between household members: the last write wins for each recipe field',
    'Two people in a household can edit the same recipe. Sync compares field by field (title, each ingredient, each step) and keeps the later write. A whole recipe is never overwritten by an older device.',
    { tags: ['ladle', 'sync', 'household'] }),
  m('fo-host-old', 400, 'decision', 'The Ladle server runs on one Hetzner machine in Falkenstein',
    'One machine for the API, Postgres and the photo resizer. Cheap and simple while there are few households.',
    { tags: ['ladle', 'hosting', 'hetzner'] }),
  m('fo-host-new', 70, 'decision', 'The Ladle server moved from Hetzner to Fly.io with two machines',
    'After a disk failure took the app offline for a Sunday evening, the API moved to Fly.io in Amsterdam on two machines, with Postgres managed by Fly. The Hetzner machine is switched off.',
    { tags: ['ladle', 'hosting', 'fly-io'], supersedes: ['fo-host-old'] }),
  m('fo-import', 300, 'decision', 'Recipe import from a web page reads the structured recipe data first',
    'Import asks the page for its structured recipe data and falls back to the visible text when there is none. Ingredients go through the ingredient parser; the household checks the result before the recipe is saved.',
    { tags: ['ladle', 'recipe import', 'parser'] }),
  m('fo-units', 280, 'decision', 'Ingredient amounts are stored in metric and shown in the units the household chose',
    'Grams and millilitres in the database. A household picks metric or cups and ounces in settings, and the app converts when it shows a recipe. Stored amounts never change when the setting does.',
    { tags: ['ladle', 'units', 'ingredients'] }),
  m('fo-pricing', 260, 'decision', 'Ladle pricing: free for a household up to 50 recipes, then €4 a month',
    'The free tier covers one household and 50 recipes. Above that it is €4 a month or €36 a year for the household, not for each member. No trial period: the free tier is the trial.',
    { tags: ['ladle', 'pricing'] }),
  m('fo-week', 240, 'decision', 'The meal plan week starts on Monday unless the household changes it',
    'Monday is the default first day of the meal plan. A household can pick Saturday or Sunday in settings, because many people plan and shop at the weekend.',
    { tags: ['ladle', 'meal plan', 'settings'] }),
  m('fo-list', 220, 'decision', 'The shopping list merges the same ingredient from several recipes into one line',
    'Two recipes that both need onions give one line with the sum. Merging happens only when the units can be added; "2 onions" and "150 g onions" stay two lines.',
    { tags: ['ladle', 'shopping list', 'ingredients'] }),
  m('fo-photos', 200, 'decision', 'Recipe photos are resized to 1600 px and kept in object storage',
    'A photo is resized on the server to 1600 px on its long side and stored in a Tigris bucket. The database holds only the address. Originals are not kept.',
    { tags: ['ladle', 'photos', 'storage'] }),
  m('fo-search', 190, 'decision', 'Recipe search uses the full text index of SQLite on title and ingredients',
    'Search runs on the device, over the title and the ingredient names, with prefix matching. The steps of a recipe are not searched: they made every search for "salt" return everything.',
    { tags: ['ladle', 'search', 'sqlite'] }),
  m('fo-pantry', 170, 'decision', 'The pantry feature was cut from version 1 of Ladle',
    'Tracking what a household has at home needed too much typing from the user to stay correct. Cut from version 1. The shopping list has a "we have this" tick as the small replacement.',
    { tags: ['ladle', 'pantry', 'scope'] }),
  m('fo-dup', 120, 'experience', 'Bug: recipes appeared twice after two devices synced edits made offline',
    'Both devices created the recipe while offline and each gave it its own id. Fixed by making the id on the device from the household and a counter claimed at the first sync, and by a one-time merge of the doubles.',
    { tags: ['ladle', 'sync', 'bug'] }),
  m('fo-release', 150, 'learning', 'Ladle releases go to testers on Thursday and to the store the Monday after',
    'A build goes to the 40 test households on Thursday. If nothing serious comes back over the weekend it is submitted to the stores on Monday.',
    { tags: ['ladle', 'release'], cognitive_type: 'procedural' }),
  m('fo-goal', 90, 'goal', 'Goal: 2,000 households with a meal plan in their fourth week by July',
    'What counts is households that still plan meals a month after they start, not downloads. 2,000 of them by July; in December it was 310.',
    { tags: ['ladle', 'goal', 'retention'] }),
  m('fo-share', 110, 'decision', 'A shared recipe opens in the browser without an account',
    'A share link shows the recipe as a plain web page. No sign-in and no app needed to read it; saving it into a household asks for an account.',
    { tags: ['ladle', 'sharing'] }),
  m('fo-scale', 130, 'decision', 'Scaling a recipe changes the amounts but never the cooking durations',
    'Doubling a recipe doubles the ingredient amounts. Durations in the steps stay as written, with a note that larger amounts may need longer.',
    { tags: ['ladle', 'scaling', 'ingredients'] }),
  m('fo-avoid', 100, 'decision', 'A household can mark ingredients to avoid and the meal plan warns about them',
    'Each member can list ingredients they do not eat. A recipe that contains one shows a warning in the meal plan and in search. Nothing is hidden: a warning, not a filter.',
    { tags: ['ladle', 'allergies', 'meal plan'] }),
];

/** The words the work notes of this brain are made of. */
const VOCAB = {
  name: 'Ladle',
  project: 'ladle',
  path: P,
  parts: ['recipe editor', 'meal plan view', 'shopping list', 'recipe import', 'household invite', 'sync engine',
    'photo upload', 'recipe search', 'first-run tour', 'settings screen', 'share page', 'reminder emails',
    'ingredient parser', 'unit conversion', 'week overview', 'account page', 'billing page', 'offline mode',
    'backup export', 'recipe collections'],
  titles: [
    (n, part) => `${n}: first version of the ${part} is done`,
    (n, part) => `${n}: review notes on the ${part}`,
    (n, part) => `${n}: what is left on the ${part}`,
    (n, part) => `Work on the ${part} of the app, where it stands`,
    (n, part) => `${n}: the ${part} was tested with three households`,
    (n, part) => `Plan for the next step on the ${part}`,
    (n, part) => `${n}: clean-up of the ${part} finished`,
    (n, part) => `Session notes: the ${part} and its tests`,
  ],
  bodies: [
    (n, part) => `Implemented the first pass of the ${part} in the app and ran the tests; they pass.`,
    (n, part) => `The ${part} works for a household with a few recipes, but it has not been checked with a large collection yet.`,
    (n, part) => `Next step: go through the ${part} again with a real household and fix what they find.`,
    (n, part) => `We agreed to continue with the ${part} after the release, and to change nothing in it before.`,
    (n, part) => `Two things did not work at first in the ${part}; both are fixed and committed.`,
    (n, part) => `The draft of the ${part} is good enough to show to the test households of ${n}.`,
    (n, part) => `Status of the ${part}: done on the device, the server side still needs a look.`,
    (n, part) => `What changed in the ${part}: less code, the same behaviour, and the recipes load faster.`,
    (n, part) => `Checked the ${part} again after the last change to the app; nothing else broke.`,
    (n, part) => `The plan for the ${part} is written down; the work itself starts in the next session.`,
  ],
  types: ['experience', 'observation', 'learning', 'decision'],
};

/**
 * Work notes about one product: every one names the product and one of its
 * parts, in the working vocabulary a real brain is full of.
 *
 * @param {Object} vocab - in the shape of VOCAB
 * @param {number} n
 * @param {number} seed
 */
function workNotes(vocab, n, seed) {
  const rng = createRng(seed);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const out = [];
  for (let i = 0; i < n; i++) {
    const key = `fn${String(i).padStart(4, '0')}`;
    const part = pick(vocab.parts);
    out.push({
      key, age: 30 + Math.floor(rng() * 120) * 4, lang: 'en', type: pick(vocab.types), filler: true,
      path: `${vocab.path}/notes/${key}.md`,
      title: pick(vocab.titles)(vocab.name, part),
      content: `${pick(vocab.bodies)(vocab.name, part)} ${pick(vocab.bodies)(vocab.name, part)}`,
      tags: [vocab.project, part], project: vocab.project,
    });
  }
  return out;
}

const NOTES = 580;
const FOCUS = [...ANSWERS, ...workNotes(VOCAB, NOTES, 31)];

module.exports = { FOCUS, ANSWERS, VOCAB, workNotes };
