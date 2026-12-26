'use strict';
/**
 * Working messages: what a person types in the middle of a job.
 *
 * Most of them name no subject ("ok, continue", "did it work?"). A real brain
 * is full of notes that use the same words (implemented, fixed, next step,
 * this session), so every such message shares a word with some memory and is
 * about none of them. The work notes in ../corpus/core.js (keys `wl-`) are
 * that kind of memory. `working` cases must bring nothing; `working-topic`
 * cases are the same kind of message with a subject in it, and must still
 * find its note: a fix that silences every short message fails those.
 *
 * Invented, after the pattern seen in a shadow run on a real brain, where 597
 * of 600 prompts were given a memory.
 */

const none = (id, query, spec = {}) => ({ id: `work-${id}`, cat: 'working', surface: 'prompt', query, none: true, ...spec });
const find = (id, query, spec = {}) => ({ id: `topic-${id}`, cat: 'working-topic', surface: 'prompt', query, ...spec });
const tp = { project: 'tidepool' };

module.exports = [
  none('implement', 'okay good, pls implement', { opts: tp }),
  none('continue', 'pls continue', { opts: tp }),
  none('go-ahead', 'okay, go ahead, implement this', { opts: tp }),
  none('last-hour', 'and now? how is it since the last hour?', { opts: tp }),
  none('not-run', "you didn't run it?", { opts: tp }),
  none('commit-no-build', 'yes add it and commit but dont build yet', { opts: { project: 'kiln' } }),
  none('summarize-session', 'now summarize briefly what has been done in this session', { opts: tp, note: 'asks about the session in front of it, not about an old one' }),
  none('fix-this', 'okay fix this', { opts: tp }),
  none('think', 'what do you think?', { opts: tp }),
  none('all', 'okay do them all', { opts: tp }),
  none('push', 'looks good, push it', { opts: tp }),
  none('worked', 'did it work?', { opts: tp }),
  none('test-some', 'can you test some and tell me if something changed', { opts: tp }),
  none('draft', 'okay describe it like this in the draft', { opts: tp }),
  none('why-fail', 'why did that fail?', { opts: tp }),
  none('diff', 'show me the diff first', { opts: tp }),
  none('revert', 'revert that last change', { opts: tp }),
  none('tests-again', 'run the tests again', { opts: tp }),
  none('next', 'okay, and what is next?', { opts: tp }),
  none('explain', 'i dont understand this, explain it simply', { opts: tp }),
  none('check-again', 'okay but check again before you say it is done', { opts: tp }),
  none('so-far', 'so what have we done so far, and why?', { opts: tp }),
  none('another-way', 'no, i didnt like it, try another way', { opts: tp }),
  none('no-project', 'okay good, go ahead and implement the plan'),
  none('tr', 'tamam, devam edelim', { lang: 'tr' }),
  none('de', 'ok, mach weiter mit dem nächsten Schritt', { lang: 'de' }),

  find('export', 'okay, what is the status of the csv export?', { opts: tp, expect: ['wl-export'] }),
  find('bank', 'pls continue with the bank import', { opts: tp, expect: ['wl-bank-import'] }),
  find('flaky', 'why did the mailer test fail again?', { opts: tp, expect: ['wl-flaky'] }),
  find('onboarding', 'okay fix the logo step of the onboarding', { opts: tp, expect: ['wl-onboarding'] }),
  find('store', 'did harbor get through the store review now?', { opts: { project: 'harbor' }, expect: ['wl-harbor-review'] }),
  find('rounding', 'show me the diff of the rounding change', { opts: tp, expect: ['wl-rounding-review'] }),
  find('welcome-draft', 'write the next draft of the welcome email', { opts: tp, expect: ['wl-welcome-draft'] }),
  find('dunning', 'explain the dunning emails again', { opts: tp, expect: ['wl-dunning'] }),
  find('health', 'and the hourly health check, how is it?', { opts: tp, expect: ['wl-health'] }),
  find('images', 'continue with the image pipeline', { opts: { project: 'kiln' }, expect: ['wl-kiln-images'] }),
  find('numbering', 'where were we with the invoice numbering?', { opts: tp, expect: ['wl-numbering'] }),
];
