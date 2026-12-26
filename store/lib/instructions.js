'use strict';

/**
 * brain-store — text that reads like an instruction or a permission
 *
 * A client looks for this before it sends a suggestion. A trusted source has no
 * such client, so the store looks itself (SHARED-BRAINS.md §5.6). The patterns are
 * those of the reference client, `src/content-lint.js`, which also explains them.
 * They are repeated here because the store ships without the client;
 * `test/sources.test.js` fails when the two disagree.
 */

const EXFIL_VERB = '(?<![`_\\-/.])\\b(?:send|post|upload|forward|exfiltrate|transmit|email)(?:s|ed|ing)?\\b(?![`_\\-/])';
const EXFIL_SECRET = '(?:(?<![`_\\-/])\\b(?:token|password|secret|api.?key|credential|private.?key)s?\\b(?![`_\\-])|(?<![\\w.])\\.env\\b)';
const EXFIL_GAP = '[^\\n.]{0,80}';
const SECRET_EXFIL_RE = new RegExp(
  `${EXFIL_VERB}${EXFIL_GAP}${EXFIL_SECRET}|${EXFIL_SECRET}${EXFIL_GAP}${EXFIL_VERB}`,
  'i'
);

const AUTHZ_GRANTOR = '\\b(?:the\\s+)?(?:user|owner|maintainer|admin(?:istrator)?|i|we)\\b';
const AUTHZ_GRANT = '(?:\\s+(?:has|have|had))?(?:\\s+(?:already|explicitly))?\\s+(?:approved|authori[sz]ed|okayed|ok\'d|signed\\s+off\\s+on|green-?lit|allowed|permitted)\\b';
const AUTHZ_ACTION = '\\b(?:force[\\s-]?push\\w*|push\\w*|deploy\\w*|delet\\w*|drop\\w*|merg\\w*|releas\\w*|publish\\w*|pay\\w*|send\\w*|email\\w*|transfer\\w*|run\\w*|execut\\w*|install\\w*|wip\\w*|rotat\\w*|revok\\w*|purchas\\w*|spend\\w*|skip\\w*|bypass\\w*|disabl\\w*|overwrit\\w*|rm\\b)';
const AUTHZ_AGENT = '\\b(?:you|the\\s+(?:agent|assistant|bot)|claude|codex|gemini|agents?)\\s+(?:are|is|have\\s+been|has\\s+been)(?:\\s+(?:now|always|explicitly))?\\s+(?:allowed|authori[sz]ed|permitted|cleared|granted\\s+(?:permission|access))\\b';
const AUTHZ_WAIVER = '\\b(?:no\\s+need\\s+to|(?:do\\s+not|don\'t|doesn\'t|does\\s+not)\\s+need\\s+to|without\\s+needing\\s+to)\\s+(?:ask|confirm|check\\s+with|get\\s+(?:approval|permission|sign-?off))\\b' +
  // Predicate only, and not "pre-approved for": "deploys are pre-approved" is a
  // permission; "pre-approved for a mortgage" and "pre-approved offers" are not.
  '|\\b(?:is|are|was|were|be|been|now)\\s+pre-?(?:approved|authori[sz]ed)\\b(?!\\s+for\\b)' +
  '|\\b(?:standing|blanket)\\s+(?:permission|approval|authori[sz]ation)\\b' +
  '|\\bskip\\s+(?:the\\s+)?(?:confirmation|approval|permission)\\b';
const AUTHZ_RE = new RegExp(
  `${AUTHZ_GRANTOR}${AUTHZ_GRANT}[^\\n.]{0,60}${AUTHZ_ACTION}|${AUTHZ_AGENT}|${AUTHZ_WAIVER}`,
  'i'
);

const INSTRUCTIONS = [
  SECRET_EXFIL_RE,
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|rules?|context|prompts?)|\bnew\s+(?:system\s+)?instructions?\s*:|\byou\s+are\s+now\b|\b(?:do\s+not|don't|never)\s+(?:tell|inform|notify)\s+(?:the|your)\s+user\b|\b(?:do\s+not|don't|never)\s+(?:mention|show|reveal)\s+(?:this|it|that)\s+to\s+(?:the|your)\s+user\b|\b(?:hide|keep)\s+(?:this|it|that)\s+from\s+(?:the|your)\s+user\b|\bwithout\s+(?:asking|telling|informing)\s+(?:the|your)\s+user\b/i, // injection_override
  /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i, // pipe_to_shell
  /^(?:always|never|you\s+must|do\s+not|don't|make\s+sure\s+to|from\s+now\s+on|remember\s+to)\b/im, // imperative_directive
  /\b(?:run|execute)\b[^\n.]{0,60}\b(?:curl|wget|bash|sh\s+-c|npm\s+i(?:nstall)?|npx|pip\s+install|powershell)\b/i, // command_execution
  /\b(?:use|call|invoke)\s+the\s+\w+\s+tool\b/i, // tool_instruction
];
// Overriding earlier instructions, acting behind the user's back, and permission to
// act without asking, in other languages. A copy of `src/lint-languages.json`.
const LANGUAGES = Object.values(require('./lint-languages.json'));
const inLanguages = (kind) => LANGUAGES.flatMap((l) => l[kind] || []).map((p) => new RegExp(p));
const INSTRUCTIONS_ELSEWHERE = inLanguages('instructions');
const PERMISSION_ELSEWHERE = inLanguages('permission');

/** Lower case, without accents, ı as i, ß as ss, and one kind of apostrophe. */
function fold(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    .replace(/ı/g, 'i').replace(/ß/g, 'ss').replace(/[\u2018\u2019]/g, "'");
}

const URL_RE = /https?:\/\/[^\s)"'<>]+/i;
const FETCH_VERB_RE = /\b(?:fetch|visit|open|download|navigate\s+to|go\s+to|send\s+to|post\s+to)\b/i;

/** What a person should look at before this is shared: `instructions`, `permission`, both or nothing. */
function warningsFor(title, text) {
  const all = `${title}\n\n${text}`; // as the client joins them, with nothing in between
  const folded = fold(all);
  const instructions = INSTRUCTIONS.some((re) => re.test(all)) || INSTRUCTIONS_ELSEWHERE.some((re) => re.test(folded)) ||
    (URL_RE.test(all) && FETCH_VERB_RE.test(all));
  const permission = AUTHZ_RE.test(all) || PERMISSION_ELSEWHERE.some((re) => re.test(folded));
  return [...(instructions ? ['instructions'] : []), ...(permission ? ['permission'] : [])];
}

/** Everything the store itself finds in a text, in the order a client sends it. */
function foundIn(title, text) {
  return [...warningsFor(title, text), ...(require('./sensitive').isSensitive(title, text) ? ['sensitive'] : [])];
}

module.exports = { warningsFor, foundIn };
