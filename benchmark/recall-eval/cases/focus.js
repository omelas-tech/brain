'use strict';
/**
 * Cases for the one-subject brain (../corpus/focus.js): asked only there.
 *
 * Every memory in that brain says "recipe", "household" and "app", so a real
 * question about the product is made of words that are common in the brain.
 * `focus-ask` must still find its memory; `focus-quiet` are messages with no
 * subject at all and must bring nothing. A rule that treats common words as
 * "nothing was said" passes the second kind by failing the first.
 */

const only = ['focus'];
const opts = { project: 'ladle' };
const ask = (id, query, spec = {}) => ({ id: `focus-${id}`, cat: 'focus-ask', surface: 'prompt', query, opts, only, ...spec });
const quiet = (id, query) => ({ id: `focus-quiet-${id}`, cat: 'focus-quiet', surface: 'prompt', query, opts, only, none: true });

module.exports = [
  ask('db', 'which database do the recipes live in?', { expect: ['fo-db'] }),
  ask('sync', 'how does sync work between the members of a household?', { expect: ['fo-sync'], ok: ['fo-dup'] }),
  ask('hosting', 'where is the server hosted now?', { expect: ['fo-host-new'], before: [['fo-host-new', 'fo-host-old']], ok: ['fo-host-old'] }),
  ask('pricing', 'what does the app cost for a household?', { expect: ['fo-pricing'] }),
  ask('week', 'which day does the meal plan start on?', { expect: ['fo-week'] }),
  ask('list', 'what does the shopping list do when two recipes need the same ingredient?', { expect: ['fo-list'] }),
  ask('photos', 'where do we keep the recipe photos?', { expect: ['fo-photos'] }),
  ask('search', 'how does the recipe search work?', { expect: ['fo-search'] }),
  ask('import', 'how does the recipe import read a web page?', { expect: ['fo-import'] }),
  ask('pantry', 'did we ship the pantry in version 1?', { expect: ['fo-pantry'] }),
  ask('units', 'in which units are the ingredient amounts stored?', { expect: ['fo-units'], ok: ['fo-scale'] }),
  ask('release', 'when do releases go to the store?', { expect: ['fo-release'] }),
  ask('goal', 'what is our goal for households by July?', { expect: ['fo-goal'] }),
  ask('share', 'can someone open a shared recipe without an account?', { expect: ['fo-share'] }),
  ask('scale', 'does scaling a recipe change the cooking durations?', { expect: ['fo-scale'] }),
  ask('dup', 'recipes show up twice again after a sync', { expect: ['fo-dup'], ok: ['fo-sync'] }),
  ask('avoid', 'what happens in the meal plan with an ingredient someone does not eat?', { expect: ['fo-avoid'] }),

  quiet('do-it', 'sounds good, do it'),
  quiet('undo', 'wait, undo that'),
  quiet('done', 'is it done?'),
  quiet('changed', 'what changed?'),
  quiet('next-one', 'okay, next one'),
  quiet('commit', 'commit this please'),
  quiet('options', 'hm, not sure. what are the options?'),
  quiet('shorter', 'make it shorter'),
  quiet('once-more', 'check it once more and then stop'),
  quiet('both', 'yes, both please'),
  quiet('later', 'leave that for later and carry on'),
  quiet('wrong', 'no that is wrong, look again'),
];
