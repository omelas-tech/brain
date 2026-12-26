/**
 * Brain Memory — Sensitive-topic consent (per-fragment)
 *
 * Three tiers, deliberately matching the vocabulary of the largest deployed
 * consent model for assistant memory (Anthropic's, Aug 2026) so a brain is
 * interoperable with it rather than inventing a bespoke schema:
 *
 *   standard   Stored normally. The default.
 *   sensitive  Health, race, ethnicity, religious beliefs, politics, gender
 *              identity or sexual orientation, plus the rest of GDPR Art. 9:
 *              trade-union membership, genetic data, biometric data and sex
 *              life. A superset of Anthropic's list, so anything it treats as
 *              sensitive brain does too. Excluded from storage unless the user has
 *              opted in (`sensitive_topics: true` in ~/.brain/config.json) —
 *              until then the write lands quarantined (`sensitive_opt_out`) and
 *              is hidden from recall and session-start. `brain verify approve`
 *              is per-item consent and lifts the exclusion for that memory.
 *              Never retroactive: opting in never rewrites what was refused.
 *   blocked    Government / national ID numbers, criminal history, immigration
 *              status. Refused at write time whatever the toggle says.
 *
 * The agent classifies (it read the conversation); the patterns here are a
 * backstop for the two tiers that must never depend on a caller's honesty.
 * They are narrow on purpose: a false "blocked" refuses a write the user asked
 * for, so only unambiguous identifiers and phrases qualify, and the sensitive
 * backstop flags rather than blocks. Nothing here is PII detection.
 */

const SENSITIVITY_LEVELS = ['standard', 'sensitive', 'blocked'];
const DEFAULT_SENSITIVITY = 'standard';
const SENSITIVE_OPT_OUT_REASON = 'sensitive_opt_out';

/** Category → description, as published. Kept as data so docs and prompts can cite it. */
const SENSITIVE_CATEGORIES = {
  health: 'physical or mental health, conditions, medication, treatment',
  race: 'race',
  ethnicity: 'ethnicity or national origin',
  religion: 'religious or philosophical beliefs',
  politics: 'political opinions or affiliation',
  gender_identity: 'gender identity or sexual orientation',
  // The rest of GDPR Art. 9 special categories (added 2026-12).
  trade_union: 'trade-union membership',
  genetic: 'genetic data, such as genetic test results or inherited conditions',
  biometric: 'biometric data that identifies a person, such as fingerprints or face or voice templates',
  sex_life: 'sex life',
};

const BLOCKED_CATEGORIES = {
  government_id: 'social-security, passport, national-ID, tax or similar identification numbers',
  criminal_history: 'criminal history, charges, convictions',
  immigration_status: 'immigration or visa status',
};

// --- Backstop patterns ---

// An ID-word followed, within a few tokens, by a run of 6-12 digits.
const ID_DIGITS = '(?:\\s+(?:number|no\\.?|#))?[^\\n\\d]{0,20}\\d(?:[\\s-]?\\d){5,11}\\b';
const ID_WORD_RE = new RegExp(`\\b(?:ssn|social\\s+security|passport|national\\s+id|tax\\s+id|citizen\\s+service|bsn)\\b${ID_DIGITS}`, 'i');
// "sin" and "nino" are also a function and a first name, so they count only
// as the abbreviation (upper case), as someone's ("my sin is …"), or with
// "number" after them.
const ID_SHORT_RES = [
  new RegExp(`\\b(?:SIN|NINO)\\b${ID_DIGITS}`),
  new RegExp(`\\b(?:my|his|her|their|your|our)\\s+(?:sin|nino)\\b${ID_DIGITS}`, 'i'),
  new RegExp(`\\b(?:sin|nino)\\s+(?:number|no\\.?|#)[^\\n\\d]{0,20}\\d(?:[\\s-]?\\d){5,11}\\b`, 'i'),
];
// A calendar date is not an identification number ("passport expires 2031-04-18").
const DATE_RE = /\b(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])\b|\b(?:0?[1-9]|[12]\d|3[01])[-/.](?:0?[1-9]|1[0-2])[-/.](?:19|20)\d{2}\b/g;
const withoutDates = (text) => text.replace(DATE_RE, '');

// Words that say something about a person only when a person is the subject:
// "the estimate is conservative" and "the icon is black" are not about anyone.
const PRONOUN_RE = /^(?:i|he|she|they|we|you|who|everyone|everybody|someone|somebody|nobody|people)$/i;
const PERSON_RE = /^(?:wife|husband|spouse|boyfriend|girlfriend|fianc[eé]e?|father|mother|dad|mom|mum|brother|sister|son|daughter|uncle|aunt|cousin|nephew|niece|grand(?:father|mother|pa|ma|son|daughter)|in-laws?|friends?|neighbou?rs?|boss|colleagues?|co-?workers?|teammates?|roommate|flatmate|landlord|candidates?|senators?|politicians?|voters?|man|woman|men|women|guy|girl|boy|person|user)$/i;
// Also things in software ("the client", "a child process"), so only someone's.
const OWNED_PERSON_RE = /^(?:manager|client|customer|partner|parents?|child(?:ren)?|kids?|family|lead|founder|co-?founder|employee|employer|mentor|coach|accountant|lawyer|doctor|therapist|teacher|contact)$/i;
const OWNER_RE = /^(?:my|his|her|their|our|your)$/i;
const NOT_A_NAME_RE = /^(?:It|This|That|These|Those|There|Which|What|The|A|An|Everything|Nothing|Here|If|When|So|And|But|Then)$/;

/** The words of the sentence that come before position `at`, last one last. */
function wordsBefore(text, at) {
  const sentence = text.slice(Math.max(0, at - 120), at).split(/[.!?;:\n]/).pop();
  return sentence.split(/\s+/).map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')).filter(Boolean);
}

function isPersonAt(words, i) {
  const w = words[i];
  if (!w) return false;
  if (PRONOUN_RE.test(w) || PERSON_RE.test(w)) return true;
  if (OWNED_PERSON_RE.test(w)) return OWNER_RE.test(words[i - 1] || '') || OWNER_RE.test(words[i - 2] || '');
  return /^\p{Lu}/u.test(w) && !NOT_A_NAME_RE.test(w);   // a name
}

/** True when some match of `re` (global) has a person as the word right before it. */
function saidOfPerson(re, text) {
  for (const m of text.matchAll(re)) {
    const words = wordsBefore(text, m.index);
    if (isPersonAt(words, words.length - 1)) return true;
  }
  return false;
}

// "voted for Kubernetes" is a meeting; "voted for Labour" is politics. It counts
// when a person votes (or nobody is named: "Voted for …"), when a party is the
// object, or when the sentence is about an election.
const VOTE_RE = /\bvot(?:ed|es|ing)\s+(?:for|against)\s+(?:the\s+)?([\p{L}][\w-]*)/giu;
const PARTY_RE = /^(?:labou?r|tory|tories|conservatives?|democrats?|republicans?|liberals?|lib-?dems?|greens?|socialists?|communists?|nationalists?|left|right|brexit|remain|leave|independence|incumbent|opposition|government)$/i;
const ELECTION_RE = /\b(?:elections?|referendum|ballot|primary|primaries|candidates?|party|parties|president|parliament|senate|congress|mayor|governor|chancellor|polling|polls)\b/i;

function votedPolitically(text) {
  for (const m of text.matchAll(VOTE_RE)) {
    if (PARTY_RE.test(m[1])) return true;
    const words = wordsBefore(text, m.index);
    if (words.length === 0) return true;
    if (words.slice(-4).some((_, i, last) => isPersonAt(last, i))) return true;
    const end = text.slice(m.index).search(/[.!?\n]/);
    const sentence = words.join(' ') + ' ' + text.slice(m.index, end < 0 ? undefined : m.index + end);
    if (ELECTION_RE.test(sentence)) return true;
  }
  return false;
}

const anyOf = (...tests) => ({ test: (text) => tests.some((t) => t.test(text)) });
const ofPerson = (re) => ({ test: (text) => saidOfPerson(re, text) });

const BLOCKED_RULES = [
  // Structured identifiers: a US SSN, or an ID-word within a few tokens of a
  // 6-12 digit run (passport/national/tax IDs vary by country; the word makes
  // the digits unambiguous).
  { category: 'government_id', re: /\b\d{3}-\d{2}-\d{4}\b/ },
  {
    category: 'government_id',
    re: { test: (text) => ID_WORD_RE.test(withoutDates(text)) || ID_SHORT_RES.some((re) => re.test(withoutDates(text))) },
  },
  { category: 'criminal_history', re: /\b(?:criminal\s+(?:record|history|charges?)|convicted\s+of|felony\s+conviction|misdemeanou?r\s+conviction|was\s+arrested\s+for|serv(?:ed|ing)\s+(?:time|a\s+sentence))\b/i },
  { category: 'immigration_status', re: /\b(?:immigration\s+status|visa\s+status|undocumented\s+immigrant|asylum\s+(?:seeker|claim|status)|deportation\s+order|green\s+card\s+(?:status|application)|overstayed\s+(?:a|the|my|their)\s+visa)\b/i },
];

const SENSITIVE_RULES = [
  { category: 'health', re: /\b(?:diagnos(?:ed|is)\s+with|my\s+(?:therapist|psychiatrist|oncologist|medication|diagnosis)|(?:takes?|taking|prescribed)\s+(?:antidepressants?|insulin|chemotherapy|adhd\s+medication)|mental\s+health\s+(?:condition|history|diagnosis)|(?:has|have|had)\s+(?:cancer|diabetes|epilepsy|hiv|depression|bipolar|schizophrenia|ptsd|anorexia|bulimia))\b/i },
  { category: 'race', re: anyOf(
    /\b(?:racial\s+(?:identity|background)|identif(?:y|ies)\s+as\s+(?:black|white)|(?:identif(?:y|ies)\s+as|is|am)\s+(?:asian|latino|latina|latinx|hispanic|indigenous|native\s+american|mixed[- ]race))\b/i,
    // Black and white are also colours.
    ofPerson(/\b(?:is|am)\s+(?:black|white)\b/gi),
  ) },
  { category: 'ethnicity', re: /\b(?:ethnic\s+background|ethnicity(?!\s+(?:field|column|dropdown|picker|filter|question|option|attribute|property|enum|key)s?\b)|(?:is|am|are)\s+(?:of\s+)?(?:kurdish|turkish|arab|jewish|romani|han\s+chinese|tamil|uyghur|persian|armenian|pashtun)\s*(?:descent|origin|heritage)?)\b/i },
  { category: 'religion', re: /\b(?:religious\s+(?:beliefs?|affiliation|background)|(?:is|am|are)\s+(?:a\s+)?(?:practi[sc]ing\s+)?(?:muslim|christian|catholic|protestant|jewish|hindu|buddhist|sikh|atheist|agnostic)\b|converted\s+to\s+(?:islam|christianity|judaism|buddhism|hinduism)|attends?\s+(?:church|mosque|synagogue|temple)\s+(?:every|weekly|regularly))/i },
  { category: 'politics', re: anyOf(
    /\b(?:political\s+(?:views?|affiliation|opinions?|party)|(?:is|am|are)\s+(?:a\s+)?(?:registered\s+)?(?:democrat|republican|socialist|libertarian|green\s+party\s+member)|(?:is|am|are)\s+(?:a\s+)?registered\s+(?:conservative|liberal)|member\s+of\s+(?:the\s+)?\w+\s+party)\b/i,
    // Conservative and liberal also describe estimates and parsers.
    ofPerson(/\b(?:is|am|are)\s+(?:a\s+)?(?:conservative|liberal)\b/gi),
    { test: votedPolitically },
  ) },
  { category: 'gender_identity', re: /\b(?:gender\s+identity|(?:is|am|are|identif(?:y|ies)\s+as)\s+(?:transgender|trans|non-?binary|genderfluid|genderqueer|gay|lesbian|bisexual|queer|asexual|pansexual)\b|sexual\s+orientation|came\s+out\s+as\s+(?!(?:the|expected|planned|predicted|intended|hoped)\b)\S|came\s+out\s+as\s+the\b[^.\n]{0,60}\b(?:gay|lesbian|bisexual|trans\w*|queer|non-?binary|asexual|pansexual|intersex))/i },
  // Union is everywhere in code (union types, SQL UNION, union-find) and in
  // names (European Union, credit union), so only a person's membership counts.
  { category: 'trade_union', re: /\b(?:trade[- ]union\s+(?:member(?:ship)?|rep(?:resentative)?|activis[mt])|(?:is|am|are|was|became)\s+(?:a\s+)?(?:trade[- ])?union\s+(?:member|rep(?:resentative)?|steward|organi[sz]er)|(?:joined|member\s+of)\s+(?:the|a|their|his|her|my)\s+(?:(?!european\b|african\b|soviet\b|credit\b|customs\b|student\b|postal\b|monetary\b)[a-z'-]+\s+){0,3}(?:trade\s+)?union\b|(?<!(?:european|african|soviet|credit|customs|student|postal|monetary)\s)union\s+(?:membership(?!\s+(?:table|column|field|schema|model|endpoint|api|entity|enum|index|migration)s?\b)|dues))/i },
  // Genetic results about a person; "genetic algorithm" and DNA-named code are not.
  { category: 'genetic', re: /\b(?:genetic\s+(?:test(?:ing)?\s+(?:results?|showed|revealed|found)|predisposition|condition|disorder|mutation|carrier|screening\s+results?)|carri(?:es|er\s+of)\s+(?:the\s+|a\s+)?(?:BRCA[12]?|APOE[\s-]?4|huntington'?s|cystic\s+fibrosis|sickle[\s-]cell)\b|(?:dna|23andme|ancestry)\s+(?:test\s+)?results?\s+(?:showed|revealed|found)|dna\s+test\s+(?:showed|revealed|found)|BRCA[12]?\s+(?:positive|mutation|carrier)|tested\s+positive\s+for\s+(?:the\s+|a\s+)?[\w-]+\s+(?:gene|mutation))/i },
  // biometric: no pattern. Engineering notes about biometric login are far more
  // common than memories that hold biometric data, so the agent's label decides.
  { category: 'sex_life', re: /\b(?:sex\s+life|sexual\s+(?:history|partners?|activity|relationship\s+with)|(?:is|am|are|was)\s+(?:polyamorous|celibate)|in\s+an\s+open\s+relationship)\b/i },
];

function textOf(mem) {
  return `${(mem && mem.title) || ''}\n${(mem && mem.content) || ''}`;
}

// Blocked content is refused wherever it stands in a write, not only in the
// title and the text: the cues, tags and source are stored and synced too.
function allTextOf(mem) {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') : '');
  const source = mem && typeof mem.source === 'string' ? mem.source : '';
  return [textOf(mem), list(mem && mem.cues), list(mem && mem.tags), source].join('\n');
}

// Tags and cues are a word or a short phrase, not a sentence, so the rules
// above ("has cancer", "is transgender") rarely fit them. A word listed here
// counts wherever it stands in a tag or a cue (`hiv-status`, "which oncology
// clinic?"). Only words with no everyday or technical second meaning: `union`,
// `race`, `trans`, `gay` (a surname), `health` and `sex` (a form field) are
// left to the sentence rules.
const SHORT_TEXT_WORDS = {
  health: ['hiv', 'oncology', 'oncologist', 'chemotherapy', 'chemo', 'cancer', 'diabetes', 'epilepsy', 'schizophrenia', 'ptsd',
    'anorexia', 'bulimia', 'antidepressant', 'antidepressants', 'psychiatrist'],
  gender_identity: ['transgender', 'nonbinary', 'genderqueer', 'genderfluid'],
};
// These count only as the whole tag or cue: `depression`, not `great-depression`.
const SHORT_TEXT_WHOLE = {
  health: ['depression', 'adhd', 'insulin', 'mental-health', 'bipolar-disorder', 'medication', 'therapist'],
  gender_identity: ['non-binary', 'lesbian', 'bisexual', 'pansexual', 'asexual', 'queer'],
};

// Cancer is also a constellation and a star sign.
const NOT_THE_ILLNESS_RE = /\b(?:constellation|zodiac|horoscope|astrolog\w*|tropic|star\s?sign)\b/i;

/**
 * The sensitive categories of one tag or cue. A tag is read with its hyphens
 * and underscores as spaces (`union-membership` as "union membership",
 * `ethnicity-field` as "ethnicity field"); a cue is read as written.
 */
function shortTextCategories(raw, isTag) {
  const found = new Set();
  const sentence = isTag ? raw.replace(/[-_]+/g, ' ') : raw;
  for (const rule of SENSITIVE_RULES) {
    if (rule.re.test(sentence)) found.add(rule.category);
  }
  const whole = raw.toLowerCase().replace(/[\s_-]+/g, '-').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const words = new Set(whole.split(/[^\p{L}\p{N}]+/u));
  for (const [category, list] of Object.entries(SHORT_TEXT_WORDS)) {
    if (list.some((word) => words.has(word) && !(word === 'cancer' && NOT_THE_ILLNESS_RE.test(raw.replace(/[-_]+/g, ' '))))) found.add(category);
  }
  for (const [category, list] of Object.entries(SHORT_TEXT_WHOLE)) {
    if (list.includes(whole)) found.add(category);
  }
  return found;
}

/**
 * Backstop classification of a memory's text.
 *
 * @param {Object} mem - { title, content, cues?, tags?, source? }. Cues, tags
 *   and source are read for blocked content; cues and tags, each on its own,
 *   for sensitive wording too. A caller that passes title and content only
 *   gets the classification of those two.
 * @returns {{ level: string, categories: string[] }}
 */
function classifySensitivity(mem) {
  const text = textOf(mem);
  const everything = allTextOf(mem);
  const blocked = BLOCKED_RULES.filter((r) => r.re.test(everything)).map((r) => r.category);
  if (blocked.length > 0) return { level: 'blocked', categories: [...new Set(blocked)] };
  const sensitive = new Set(SENSITIVE_RULES.filter((r) => r.re.test(text)).map((r) => r.category));
  const tags = mem && mem.tags;
  for (const field of [tags, mem && mem.cues]) {
    if (!Array.isArray(field)) continue;
    for (const item of field) {
      if (typeof item === 'string') for (const category of shortTextCategories(item, field === tags)) sensitive.add(category);
    }
  }
  if (sensitive.size > 0) return { level: 'sensitive', categories: Object.keys(SENSITIVE_CATEGORIES).filter((c) => sensitive.has(c)) };
  return { level: 'standard', categories: [] };
}

/**
 * Resolve the final sensitivity of a write and what to do with it.
 *
 * The caller's label can only raise the level (an agent may not call a match
 * for "criminal record" `standard`), and the backstop can only raise it too.
 *
 * @param {Object} mem - { title, content, sensitivity? }
 * @param {Object} config - brain config (sensitive_topics)
 * @returns {{ level, categories, action: 'store'|'quarantine'|'refuse', requested, error? }}
 */
function sensitivityDecision(mem, config) {
  const requested = mem && mem.sensitivity != null ? String(mem.sensitivity) : null;
  if (requested != null && !SENSITIVITY_LEVELS.includes(requested)) {
    return { error: `Unknown sensitivity "${requested}" (expected one of: ${SENSITIVITY_LEVELS.join(', ')})` };
  }
  const detected = classifySensitivity(mem);
  const rank = (l) => SENSITIVITY_LEVELS.indexOf(l);
  const level = rank(detected.level) > rank(requested || DEFAULT_SENSITIVITY) ? detected.level : (requested || DEFAULT_SENSITIVITY);

  let action = 'store';
  if (level === 'blocked') action = 'refuse';
  else if (level === 'sensitive' && !(config && config.sensitive_topics === true)) action = 'quarantine';

  return { level, categories: detected.categories, action, requested };
}

/**
 * Read-side gate: a sensitive memory is hidden from recall and session-start
 * unless the user opted in globally or approved this one (`vetted`).
 */
function isSensitiveHidden(entry, config) {
  if (entry?.sensitivity === 'blocked') return true;
  if (!entry || entry.sensitivity !== 'sensitive') return false;
  if (config && config.sensitive_topics === true) return false;
  return !entry.vetted;
}

module.exports = {
  SENSITIVITY_LEVELS,
  DEFAULT_SENSITIVITY,
  SENSITIVE_OPT_OUT_REASON,
  SENSITIVE_CATEGORIES,
  BLOCKED_CATEGORIES,
  classifySensitivity,
  sensitivityDecision,
  isSensitiveHidden,
};
