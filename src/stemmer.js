/**
 * Brain Memory — Porter2 (Snowball English) stemmer.
 *
 * A dependency-free implementation of the Snowball "english" stemmer
 * (https://snowballstem.org/algorithms/english/stemmer.html), checked against
 * the official snowball-data vocabulary in test/fixtures/porter2-vectors.txt.
 *
 * It replaces an ad-hoc suffix stripper that split singular and plural
 * (bike/bikes, kit/kits, house/houses) and merged unrelated words
 * (metal → met, notes → not, water → wat). The term space is part of the
 * search index format: changing this file means bumping TOKENIZER_VERSION
 * in tfidf.js so every stored index is rebuilt.
 *
 * Input is expected lowercase. Characters outside a–z (digits, '-', '_')
 * count as non-vowels, as in the reference implementation.
 */

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const DOUBLES = new Set(['bb', 'dd', 'ff', 'gg', 'mm', 'nn', 'pp', 'rr', 'tt']);
const LI_ENDING = new Set(['c', 'd', 'e', 'g', 'h', 'k', 'm', 'n', 'r', 't']);

// Whole words with an irregular stem (or none).
const EXCEPTIONS = {
  skis: 'ski', skies: 'sky', idly: 'idl', gently: 'gentl', ugly: 'ugli',
  early: 'earli', only: 'onli', singly: 'singl',
  sky: 'sky', news: 'news', howe: 'howe', atlas: 'atlas', cosmos: 'cosmos',
  bias: 'bias', andes: 'andes',
  // -ying after a single consonant.
  dying: 'die', lying: 'lie', tying: 'tie', hying: 'hie', vying: 'vie',
  // The reference keeps the e of "paste" against the "past" R1 prefix.
  paste: 'paste', pastes: 'paste', pasted: 'paste', pasting: 'paste',
};

// Prefixes whose R1 begins right after them ("generous" keeps "gener").
const R1_PREFIXES = ['gener', 'commun', 'arsen', 'past', 'univers', 'later', 'emerg', 'organ', 'inter'];

const isVowel = (w, i) => VOWELS.has(w[i]);

/** Start of the region after the first non-vowel that follows a vowel. */
function regionAfter(w, from) {
  for (let i = from + 1; i < w.length; i++) {
    if (!isVowel(w, i) && isVowel(w, i - 1)) return i + 1;
  }
  return w.length;
}

function r1Start(w) {
  for (const p of R1_PREFIXES) if (w.startsWith(p)) return p.length;
  return regionAfter(w, 0);
}

/** Does w (considered up to length `end`) end in a short syllable? */
function endsShortSyllable(w, end = w.length) {
  if (end === 2) return isVowel(w, 0) && !isVowel(w, 1);
  if (end < 3) return false;
  const c = w[end - 1];
  return !isVowel(w, end - 3) && isVowel(w, end - 2) && !isVowel(w, end - 1) &&
    c !== 'w' && c !== 'x' && c !== 'Y';
}

/** Longest suffix of w found in `suffixes` (an array sorted longest-first). */
function longest(w, suffixes) {
  for (const s of suffixes) if (w.endsWith(s)) return s;
  return null;
}

const STEP1A = ['sses', 'ied', 'ies', 'us', 'ss', 's'];
const STEP1A_INVARIANT = new Set(['inning', 'outing', 'canning', 'herring', 'earring', 'evening', 'proceed', 'exceed', 'succeed']);
const STEP1B = ['eedly', 'ingly', 'edly', 'eed', 'ing', 'ed'];
const STEP2 = {
  ization: 'ize', ational: 'ate', fulness: 'ful', ousness: 'ous', iveness: 'ive',
  tional: 'tion', biliti: 'ble', ogist: 'og', lessli: 'less', entli: 'ent', ation: 'ate',
  alism: 'al', aliti: 'al', ousli: 'ous', iviti: 'ive', fulli: 'ful',
  enci: 'ence', anci: 'ance', abli: 'able', izer: 'ize', ator: 'ate',
  alli: 'al', bli: 'ble', ogi: 'og', li: '',
};
const STEP2_KEYS = Object.keys(STEP2).sort((a, b) => b.length - a.length);
const STEP3 = {
  ational: 'ate', tional: 'tion', alize: 'al', icate: 'ic', iciti: 'ic',
  ative: '', ical: 'ic', ness: '', ful: '',
};
const STEP3_KEYS = Object.keys(STEP3).sort((a, b) => b.length - a.length);
const STEP4 = ['ement', 'ance', 'ence', 'able', 'ible', 'ment', 'ant', 'ent', 'ism', 'ate',
  'iti', 'ous', 'ive', 'ize', 'ion', 'al', 'er', 'ic'];

/**
 * Stem one lowercase word.
 *
 * @param {string} word
 * @returns {string}
 */
function porter2(word) {
  if (word.length <= 2) return word;
  if (Object.prototype.hasOwnProperty.call(EXCEPTIONS, word)) return EXCEPTIONS[word];

  let w = word;

  // Mark consonantal y: at the start, or after a vowel.
  let chars = w.split('');
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === 'y' && (i === 0 || VOWELS.has(chars[i - 1]))) chars[i] = 'Y';
  }
  w = chars.join('');

  const r1 = r1Start(w);
  const r2 = regionAfter(w, r1);
  const inR1 = (suffix) => w.length - suffix.length >= r1;
  const inR2 = (suffix) => w.length - suffix.length >= r2;

  // (Step 0, possessive apostrophes, is skipped: tokenize() never yields one.)

  // Step 1a: plurals.
  const s1a = longest(w, STEP1A);
  if (s1a === 'sses') {
    w = w.slice(0, -2);
  } else if (s1a === 'ied' || s1a === 'ies') {
    w = w.length > 4 ? w.slice(0, -2) : w.slice(0, -1);
  } else if (s1a === 's') {
    // Delete if a vowel occurs before the letter preceding the s.
    for (let i = 0; i < w.length - 2; i++) {
      if (isVowel(w, i)) { w = w.slice(0, -1); break; }
    }
  }

  if (STEP1A_INVARIANT.has(w)) return w;

  // Step 1b: -ed / -ing.
  const s1b = longest(w, STEP1B);
  if (s1b === 'eed' || s1b === 'eedly') {
    if (inR1(s1b)) w = w.slice(0, -s1b.length) + 'ee';
  } else if (s1b) {
    const base = w.slice(0, -s1b.length);
    let hasVowel = false;
    for (let i = 0; i < base.length; i++) if (isVowel(base, i)) { hasVowel = true; break; }
    if (hasVowel) {
      w = base;
      if (w.endsWith('at') || w.endsWith('bl') || w.endsWith('iz')) {
        w += 'e';
      } else if (DOUBLES.has(w.slice(-2)) && !(w.length === 3 && isVowel(w, 0))) {
        // Undouble (hopp → hop), but not a vowel-led three-letter root (add, ebb, err, off).
        w = w.slice(0, -1);
      } else if (r1 >= w.length && endsShortSyllable(w)) {
        w += 'e';
      }
    }
  }

  // Step 1c: terminal y → i after a non-vowel that is not the first letter.
  if ((w.endsWith('y') || w.endsWith('Y')) && w.length > 2 && !isVowel(w, w.length - 2)) {
    w = w.slice(0, -1) + 'i';
  }

  // Step 2.
  const s2 = longest(w, STEP2_KEYS);
  if (s2 && inR1(s2)) {
    if (s2 === 'ogi') {
      if (w[w.length - 4] === 'l') w = w.slice(0, -3) + 'og';
    } else if (s2 === 'li') {
      if (LI_ENDING.has(w[w.length - 3])) w = w.slice(0, -2);
    } else {
      w = w.slice(0, -s2.length) + STEP2[s2];
    }
  }

  // Step 3.
  const s3 = longest(w, STEP3_KEYS);
  if (s3 && inR1(s3)) {
    if (s3 === 'ative') {
      if (inR2(s3)) w = w.slice(0, -5);
    } else {
      w = w.slice(0, -s3.length) + STEP3[s3];
    }
  }

  // Step 4.
  const s4 = longest(w, STEP4);
  if (s4 && inR2(s4)) {
    if (s4 === 'ion') {
      const c = w[w.length - 4];
      if (c === 's' || c === 't') w = w.slice(0, -3);
    } else {
      w = w.slice(0, -s4.length);
    }
  }

  // Step 5.
  if (w.endsWith('e')) {
    if (inR2('e') || (inR1('e') && !endsShortSyllable(w, w.length - 1))) w = w.slice(0, -1);
  } else if (w.endsWith('l')) {
    if (inR2('l') && w[w.length - 2] === 'l') w = w.slice(0, -1);
  }

  return w.replace(/Y/g, 'y');
}

module.exports = { porter2 };
