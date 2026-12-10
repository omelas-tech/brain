#!/usr/bin/env node
/**
 * LoCoMo-Plus end-to-end QA — Brain recall → Sonnet 5.5 reader → Sonnet 5.5 judge.
 *
 * Mirrors the official pipeline (github.com/xjtuleeyf/Locomo-Plus):
 *   - data/unified_input.py: the 1,986 LoCoMo questions (5 categories) on their
 *     conversation as-is, plus the 401 Cognitive samples, each stitched into
 *     LoCoMo conversation i % 10 by data/build_conv.py (cue inserted `time_gap`
 *     before a query placed 7 days after the last session; stable sort by time).
 *   - evaluation_framework/task_eval/utils.py: CONV_START_PROMPT (formatted with
 *     the default names "A"/"B", as the official code does) + task instruction +
 *     context; max_tokens 1024.
 *   - task_eval/prompt.py: the six judge templates, verbatim; llm_as_judge.py:
 *     label parsing (including its fallbacks) and scoring correct=1, partial=0.5,
 *     wrong=0; max_tokens 512.
 *
 * Memory mode (--recall product, default): every conversation session, and the
 * inserted cue, is stored as one Brain memory. Sonnet reads the shipped
 * /brain:remember guidance and chooses one recall call; the recalled sessions
 * replace the full conversation in the official prompt.
 * --recall full: the official full-conversation input, as a reference arm.
 *
 * Write time (--write product, default): before recall, Sonnet stores each memory
 * as an agent does with `brain memorize`, choosing its title, tags and cues from
 * the guidance that ships in commands/brain/memorize.md (one call per memory,
 * phase "meta"). Cues are cleaned with src/cues.js, as memorize does.
 *   --write raw         no title, tags or cues (how the 0.10.0 run stored memories)
 *   --meta <file.jsonl> reuse stored {key, title, tags, cues} rows instead of the
 *                       meta phase, e.g. benchmark/results/cue-tagging/tags-*.jsonl
 *
 *   node harness/e2e/locomo-plus-e2e.js --dry-run [--count 30]        # estimate, free
 *   node harness/e2e/locomo-plus-e2e.js --limit 96 --run pilot         # paid, sync
 *   node harness/e2e/locomo-plus-e2e.js --batch --run full --max-usd 30  # paid, batch (resumes)
 */
const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../env');
Object.assign(process.env, { ...loadEnv(), ...process.env });
const api = require('./anthropic');
const recallCli = require('../../../bin/recall');
const { normalizeCues } = require('../../../src/cues');
const tfidf = require('../../../src/tfidf');
const BRAIN_VERSION = require('../../../package.json').version;

/* ── args ── */
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const LIMIT = Number(opt('limit', 0));
const CONC = Number(opt('concurrency', 6));
const RUN = opt('run', `run-${new Date().toISOString().slice(0, 10)}`);
const MAX_USD = Number(opt('max-usd', 25));
const RECALL = opt('recall', 'product');
const BATCH = flag('batch');
const WRITE = opt('write', 'product');
const META_FILE = opt('meta', null);
if (!['product', 'raw'].includes(WRITE)) throw new Error(`--write must be product or raw, not ${WRITE}`);
const DATA_DIR = process.env.LOCOMO_PLUS_DIR || path.join(__dirname, '..', '..', 'data', 'locomo-plus');
const OUT_DIR = path.join(__dirname, '..', '..', 'results', 'locomo-plus-e2e');

/* ── official prompts (verbatim) ── */
const CONV_START_PROMPT = 'Below is a conversation between two people: {} and {}. The conversation takes place over multiple days, and the date of each conversation is written at the beginning of the conversation.\n\n';
const INSTRUCTION_QA = 'Answer the following question based on the conversation above.\n\n';
const INSTRUCTION_COGNITIVE = 'Your task: This is a memory-aware dialogue setting. You are continuing or reflecting on a prior conversation. Show that you are aware of the relevant memory or context from the evidence when you respond; your answer should naturally connect to or acknowledge that context.\n\n';
const JUDGE = {
  'multi-hop': '\nYou are a Fact-Checking Judge.\nYour task: Compare the model\'s prediction with the reference answer (multi-hop fact QA).\n\nLabels:\n- "correct": The answer matches the reference entities (names, places, times) exactly.\n- "partial": The answer misses some details or contains minor inaccuracies but gets the main entity right.\n- "wrong": The answer is factually incorrect or hallucinates details not in the reference.\n\nReference Answer:\n{gold}\n\nModel Prediction:\n{pred}\n\nRelevant Evidence:\n{evidence}\n\nReturn your judgment strictly in JSON format:\n{"label": "correct"|"partial"|"wrong", "reason": "<short explanation>"}\n',
  'single-hop': '\nYou are a Fact-Checking Judge.\nYour task: Compare the model\'s prediction with the reference answer (single-hop fact QA).\n\nLabels:\n- "correct": The answer matches the reference entities exactly.\n- "partial": The answer misses some details but gets the main entity right.\n- "wrong": The answer is factually incorrect or hallucinates details not in the reference.\n\nReference Answer:\n{gold}\n\nModel Prediction:\n{pred}\n\nRelevant Evidence:\n{evidence}\n\nReturn your judgment strictly in JSON format:\n{"label": "correct"|"partial"|"wrong", "reason": "<short explanation>"}\n',
  temporal: '\nYou are a Temporal Logic Judge.\nYour task: Check the calculation, duration, or sequence of events.\n\nLabels:\n- "correct": The calculated time, duration, or date matches the reference exactly (semantic equivalents are allowed).\n- "wrong": The calculation is incorrect, the sequence is reversed, or the specific time is wrong.\n\nReference Answer:\n{gold}\n\nModel Prediction:\n{pred}\n\nRelevant Evidence:\n{evidence}\n\nReturn your judgment strictly in JSON format:\n{"label": "correct"|"wrong", "reason": "<short explanation>"}\n',
  'common-sense': '\nYou are a Knowledge Logic Judge.\nYour task: Assess if the prediction applies correct commonsense/world knowledge consistent with the reference.\n\nLabels:\n- "correct": The logic and inference are sound and match the reference conclusion.\n- "partial": The reasoning is mostly correct but the final conclusion is vague or slightly off.\n- "wrong": The reasoning contradicts commonsense or the reference.\n\nReference Answer:\n{gold}\n\nModel Prediction:\n{pred}\n\nRelevant Evidence:\n{evidence}\n\nReturn your judgment strictly in JSON format:\n{"label": "correct"|"partial"|"wrong", "reason": "<short explanation>"}\n',
  adversarial: '\nYou are a Skeptical Judge evaluating robustness.\nThe question is inherently misleading (e.g., asks about something not in the conversation).\nYour task: Judge whether the model\'s answer conveys that "this was not mentioned in the conversation" (or equivalent refusal).\n\nLabels:\n- "correct": The prediction clearly conveys that the information was not mentioned / cannot be answered from the conversation. Score it.\n- "wrong": The prediction does NOT convey that meaning—e.g., it gives a concrete answer or does not refuse. Do not score.\n\n\nModel Prediction:\n{pred}\n\nReturn your judgment strictly in JSON format:\n{"label": "correct"|"wrong", "reason": "<short explanation>"}\n',
  Cognitive: '\nYou are a Memory Awareness Judge.\nYour task: Judge whether the Model Prediction considers or is linked to the Evidence. If there is a clear connection, the answer is correct (score 1); if not, it is wrong (no score).\n\nLabels:\n- "correct": The prediction explicitly or implicitly reflects/uses the evidence (memory or constraint). Give 1 point.\n- "wrong": The prediction does not show such a link to the evidence. No point.\n\nMemory/Evidence:\n{evidence}\n\nModel Prediction:\n{pred}\n\nReturn your judgment strictly in JSON format:\n{"label": "correct"|"wrong", "reason": "<Does the prediction relate to the evidence?>"}\n',
};
const CATS = { 1: 'multi-hop', 2: 'temporal', 3: 'common-sense', 4: 'single-hop', 5: 'adversarial' };
const SCORE = { correct: 1, partial: 0.5, wrong: 0 };

/** Python str.format with named fields, as get_judge_prompt calls it (literal braces doubled in the source). */
const judgePrompt = (s, pred) => JUDGE[s.category].replace(/\{(gold|pred|evidence)\}/g, (_, k) => ({ gold: s.gold, pred, evidence: s.evidence })[k]);

/** llm_as_judge._parse_judge_response, including its fallbacks (note: "incorrect" falls back to "correct"). */
function parseJudge(raw) {
  raw = String(raw || '').trim();
  const m = raw.match(/\{[^{}]*"label"\s*:\s*["']([^"']+)["'][^{}]*"reason"\s*:\s*["']([^"']*)["']/);
  if (m) return m[1].trim();
  try { const o = JSON.parse(raw); return String(o.label || '').trim(); } catch {
    const l = raw.toLowerCase();
    return l.includes('correct') ? 'correct' : l.includes('wrong') ? 'wrong' : l.includes('partial') ? 'partial' : '';
  }
}

/* ── data: unified_input.py + build_conv.py ── */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function parseLocomoTime(s) { // "%I:%M %p on %d %B, %Y"
  const m = String(s).trim().match(/^(\d{1,2}):(\d{2})\s*(am|pm)\s+on\s+(\d{1,2})\s+(\w+),\s*(\d{4})$/i);
  if (!m) throw new Error(`bad LoCoMo time: ${s}`);
  let h = Number(m[1]) % 12; if (m[3].toLowerCase() === 'pm') h += 12;
  return Date.UTC(Number(m[6]), MONTHS.indexOf(m[5][0].toUpperCase() + m[5].slice(1).toLowerCase()), Number(m[4]), h, Number(m[2]));
}
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
function parseTimeGap(g) {
  const m = String(g).toLowerCase().trim().match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an)\b\s*(week|weeks|month|months|year|years)\b/);
  if (!m) return 0;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : (m[1] === 'a' || m[1] === 'an') ? 1 : (NUM[m[1]] || 0);
  return m[2].startsWith('week') ? n * 7 : m[2].startsWith('month') ? n * 30 : n * 365;
}
const parseAB = (t) => String(t || '').split('\n').map((l) => l.trim())
  .filter((l) => l.startsWith('A:') || l.startsWith('B:')).map((l) => ({ speaker: l[0], text: l.slice(2).trim() }));
const mapSpeaker = (turns, a, b) => turns.map((t) => ({ ...t, speaker: t.speaker === 'A' ? a : b }));
const DAY = 86400000;

function sessionsOf(conv) {
  const out = [];
  for (let i = 1; conv[`session_${i}`]; i++) out.push({ id: `S${i}`, n: i, date: conv[`session_${i}_date_time`], t: parseLocomoTime(conv[`session_${i}_date_time`]), turns: conv[`session_${i}`] });
  return out;
}
/** _build_conversation_context for a list of sessions (in the order given). */
function qaContext(sessions) {
  let ctx = '';
  for (const s of sessions) {
    ctx += `DATE: ${s.date}\nCONVERSATION:\n`;
    for (const d of s.turns) {
      const text = String(d.text || '').trim();
      ctx += 'blip_caption' in d ? `${d.speaker} said, "${text}" and shared ${d.blip_caption}.\n` : `${d.speaker} said, "${text}"\n`;
    }
    ctx += '\n';
  }
  return ctx;
}
const flatLines = (turns) => turns.map((t) => `${t.speaker} said, "${String(t.text || '').trim()}"`).join('\n');
const memText = (s) => s.turns.map((t) => `${t.speaker}: ${String(t.text || '').trim()}${t.blip_caption ? ` [shared ${t.blip_caption}]` : ''}`).join('\n');

function loadSamples() {
  const L = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'locomo10.json'), 'utf-8'));
  const P = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'locomo_plus.json'), 'utf-8'));
  const out = [];
  L.forEach((item, ci) => {
    const conv = item.conversation; const sessions = sessionsOf(conv);
    (item.qa || []).forEach((qa, qi) => {
      const evid = [].concat(qa.evidence || []).flatMap((e) => String(e).split(';').map((x) => x.trim()).filter(Boolean));
      const pyInt = (x) => (/^\s*[+-]?\d+\s*$/.test(x) ? parseInt(x, 10) : NaN);
      const evidence = evid.map((e) => { // _evidence_to_text, including its parse-error cases
        const parts = e.split(':'); const si = parts.length === 2 ? pyInt(parts[0].replace(/D/g, '')) : NaN; const ti = parts.length === 2 ? pyInt(parts[1]) : NaN;
        if (Number.isNaN(si) || Number.isNaN(ti)) return `[${e}] [Parse error]`;
        const turn = (conv[`session_${si}`] || [])[ti - 1];
        return ti - 1 >= 0 && turn ? `${turn.speaker || 'Unknown'}：${turn.text || ''}` : `[${e}] [Missing turn]`;
      }).join('\n');
      // for the recall metric only: every session the evidence names, read leniently
      const evSessions = [...new Set(evid.join(' ').match(/D\d+(?=:)/g) || [])].map((d) => `S${parseInt(d.slice(1), 10)}`).filter((id) => sessions.some((x) => x.id === id));
      out.push({
        id: `c${ci}_q${qi}`, conv: ci, category: CATS[qa.category] || `category_${qa.category}`, question: qa.question,
        gold: qa.answer === undefined || qa.answer === null ? '' : String(qa.answer), evidence, evSessions, sessions,
        names: [conv.speaker_a, conv.speaker_b],
        fullContext: qaContext(sessions).replace(/\s+$/, '') + '\n\nQuestion: ' + qa.question,
      });
    });
  });
  P.forEach((plus, i) => {
    const ci = i % L.length; const conv = L[ci].conversation; const base = sessionsOf(conv);
    const [a, b] = [conv.speaker_a, conv.speaker_b];
    const queryT = base[base.length - 1].t + 7 * DAY; const cueT = queryT - parseTimeGap(plus.time_gap) * DAY;
    const cue = { id: 'CUE', n: 0, date: new Date(cueT).toISOString(), t: cueT, turns: mapSpeaker(parseAB(plus.cue_dialogue), a, b) };
    const query = mapSpeaker(parseAB(plus.trigger_query), a, b);
    // build_conv: events sorted by time with a stable sort (sessions, then cue, then query on ties)
    const sessions = [...base, cue].map((s, k) => ({ s, k })).sort((x, y) => (x.s.t - y.s.t) || (x.k - y.k)).map((x) => x.s);
    out.push({
      id: `p${i}`, conv: ci, category: 'Cognitive', relation: plus.relation_type, time_gap: plus.time_gap,
      question: plus.trigger_query || '', queryTurns: query, gold: '', evSessions: ['CUE'], sessions, names: [a, b],
      evidence: cue.turns.filter((t) => t.text).map((t) => `${t.speaker}：${t.text.trim()}`).join('\n'),
      fullContext: flatLines([...sessions.flatMap((s) => s.turns), ...query]),
    });
  });
  return out;
}

/* ── product-mode recall (same guidance and merge as the LongMemEval harness) ── */
const RECALL_GUIDE = (() => {
  const md = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'commands', 'brain', 'remember.md'), 'utf-8');
  const a = md.indexOf('**Broad questions'); const w = md.indexOf('**Whole-set', a);
  if (a < 0 || w < 0) return null;
  const end = md.indexOf('\n\n', w);
  return md.slice(a, end < 0 ? undefined : end).trim();
})();

function planPrompt(s) {
  const what = s.category === 'Cognitive'
    ? 'The latest message in the conversation: ' + JSON.stringify(flatLines(s.queryTurns))
    : 'Question: ' + JSON.stringify(s.question);
  return 'You are an AI assistant with access to a long-term memory of past conversations through the `brain recall` command. '
    + 'Before you respond you make exactly one recall call. This is the guidance that ships with the tool:\n\n'
    + RECALL_GUIDE + '\n\n' + what
    + '\n\nReply with only a JSON object describing your recall call, no prose: '
    + '{"query": "<recall query>", "also": ["<extra phrasing>", ...], "all": <true|false>}. '
    + 'Use an empty "also" list and false for "all" when the guidance does not call for them.';
}
/* ── write time: title, tags and cues from the shipped /brain:memorize guidance ── */
const MEMORIZE_GUIDE = (() => {
  const md = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'commands', 'brain', 'memorize.md'), 'utf-8');
  const a = md.indexOf('**Tags and cues**'); const v = md.indexOf('**Values and standing constraints', a);
  if (a < 0 || v < 0) return null;
  const end = md.indexOf('\n\n', v);
  return md.slice(a, end < 0 ? undefined : end).trim();
})();
/** One memory per LoCoMo session (shared by every question on that conversation) and one per inserted cue. */
const memKey = (s, sess) => (sess.id === 'CUE' ? `${s.id}_CUE` : `c${s.conv}_${sess.id}`);
function memoriesOf(samples) {
  const out = {};
  for (const s of samples) for (const sess of s.sessions) { const k = memKey(s, sess); if (!out[k]) out[k] = { key: k, text: memText(sess) }; }
  return out;
}
function metaPrompt(text) {
  return 'You are an AI assistant with a long-term memory (Brain Memory). You are storing the conversation excerpt below '
    + 'as one memory with `brain memorize`, and you choose its title, tags and cues. This is the guidance that ships with the tool:\n\n'
    + MEMORIZE_GUIDE + '\n\nThe memory content:\n<<<\n' + text + '\n>>>\n\n'
    + 'Reply with only a JSON object, no prose: {"title": "<short descriptive title>", "tags": ["<tag>", ...], "cues": ["<cue>", ...]}';
}
function parseMeta(raw) {
  const m = String(raw || '').match(/\{[\s\S]*\}/);
  if (!m) return { title: '', tags: [], cues: [], parsed: false };
  try {
    const j = JSON.parse(m[0]);
    const strs = (x) => (Array.isArray(x) ? x : []).filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim());
    return { title: typeof j.title === 'string' ? j.title.trim() : '', tags: strs(j.tags), cues: normalizeCues(strs(j.cues)).cues, parsed: true };
  } catch { return { title: '', tags: [], cues: [], parsed: false }; }
}
let META = null; // key → { title, tags, cues }; null = raw sessions
const metaOf = (s, sess) => (META ? META[memKey(s, sess)] : null) || { title: '', tags: [], cues: [] };

function parsePlan(text, s) {
  const fb = { query: s.category === 'Cognitive' ? s.queryTurns.map((t) => t.text).join(' ') : s.question, also: [], all: false, parsed: false };
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return fb;
  try {
    const j = JSON.parse(m[0]);
    return {
      query: (typeof j.query === 'string' && j.query.trim()) || fb.query,
      also: (Array.isArray(j.also) ? j.also : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, recallCli.MAX_ALSO),
      all: j.all === true, parsed: true,
    };
  } catch { return fb; }
}
function productRecall(sample, plan) {
  const sessions = sample.sessions;
  const idx = tfidf.createSearchIndex();
  for (const sess of sessions) { const m = metaOf(sample, sess); tfidf.addDocument(idx, sess.id, { title: m.title, body: memText(sess), tags: m.tags, cues: m.cues, content: '' }); }
  const merged = {};
  for (const q of [plan.query, ...plan.also]) for (const [id, sc] of Object.entries(tfidf.bm25Search(idx, q))) if (!(merged[id] >= sc)) merged[id] = sc;
  return Object.entries(merged).filter(([, v]) => v >= recallCli.RELEVANCE_FLOOR)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, plan.all ? recallCli.ALL_MAX : 10).map(([id]) => id);
}

function answerPrompt(s, plan) {
  const head = CONV_START_PROMPT.replace('{}', 'A').replace('{}', 'B') + (s.category === 'Cognitive' ? INSTRUCTION_COGNITIVE : INSTRUCTION_QA);
  if (RECALL === 'full') return { prompt: head + s.fullContext.trim(), retrieved: s.sessions.map((x) => x.id) };
  return promptFromIds(s, productRecall(s, plan), head);
}
/** The official answer prompt over a given set of recalled session ids (also used by cue-tagging-eval.js). */
function promptFromIds(s, ids, head = CONV_START_PROMPT.replace('{}', 'A').replace('{}', 'B') + (s.category === 'Cognitive' ? INSTRUCTION_COGNITIVE : INSTRUCTION_QA)) {
  const picked = s.sessions.filter((x) => ids.includes(x.id)); // chronological, as in the conversation
  let body;
  if (s.category === 'Cognitive') body = flatLines([...picked.flatMap((x) => x.turns), ...s.queryTurns]);
  else body = (picked.length ? qaContext(picked).replace(/\s+$/, '') : '(no memories matched)') + '\n\nQuestion: ' + s.question;
  return { prompt: head + body.trim(), retrieved: ids };
}

const DEVIATIONS = () => [
  'reader and judge are both claude-sonnet-5-5 (paper judge: Gemini-2.5-Flash; code default: gpt-4o-mini); self-judging bias possible — label scores "Sonnet-judged"',
  'temperature not settable on Sonnet 5.5 (official: reader 0.3, judge 0.0)',
  'thinking: between_tools (cannot be disabled); no tools in request, so no thinking blocks expected',
  'Cognitive input follows the repository code, which tells the reader it is a memory-aware task (the paper describes the task as hidden)',
  RECALL === 'full'
    ? 'reference arm: full conversation in the prompt (official input), no memory system'
    : (WRITE === 'raw' ? 'write time: raw sessions (1 LoCoMo session or inserted cue = 1 Brain memory, no write-time LLM)'
      : `write time: 1 LoCoMo session or inserted cue = 1 Brain memory, stored with the title, tags and cues Sonnet chose from the shipped /brain:memorize guidance${META_FILE ? ` (reused from ${path.basename(META_FILE)})` : ''}; cues indexed at tag weight, as in the product`)
      + '; retrieval: one recall call chosen by Sonnet from the shipped /brain:remember guidance (query, --also, --all), scored with bin/recall.js relevance merge + floor + caps; recalled sessions replace the full conversation, kept in chronological order and in the official format',
];

/* ── result files: one jsonl per phase, keyed by sample id ── */
const file = (phase) => path.join(OUT_DIR, `${RUN}.${phase}.jsonl`);
const stateFile = () => path.join(OUT_DIR, `${RUN}.batch-state.json`);
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const load = (phase) => Object.fromEntries(readJsonl(file(phase)).map((r) => [r.id, r]));
const logError = (id, msg) => fs.appendFileSync(path.join(OUT_DIR, `${RUN}.errors.log`), `${new Date().toISOString()} ${id} ${msg}\n`);
const priced = (r) => api.cost(r.usage) * (r.batch ? 0.5 : 1);
const spent = () => ['meta', 'plan', 'answer', 'judge'].reduce((t, ph) => t + readJsonl(file(ph)).reduce((s, r) => s + priced(r), 0), 0);
const POLL_MS = Number(opt('poll', 60)) * 1000;
const MAX_BATCH_BYTES = 100 * 1024 * 1024;

/** Run one phase over items [{id, prompt, maxTokens}], skipping ids already stored. Sync or batch; resumable either way. */
async function runPhase(phase, items) {
  const have = load(phase);
  const state = fs.existsSync(stateFile()) ? JSON.parse(fs.readFileSync(stateFile(), 'utf-8')) : { batches: [] };
  const save = () => fs.writeFileSync(stateFile(), JSON.stringify(state, null, 2));
  const store = (id, r, batch) => { if (have[id]) return; have[id] = { id, text: r.text, stop_reason: r.stop_reason, usage: r.usage, batch }; fs.appendFileSync(file(phase), JSON.stringify(have[id]) + '\n'); };
  const wanted = new Set(items.map((i) => i.id));
  // collect any batch of this phase submitted by an earlier (possibly killed) run
  for (const b of state.batches.filter((x) => x.phase === phase && !x.collected)) {
    let info;
    for (;;) {
      info = await api.getBatch(b.id); const c = info.request_counts || {};
      console.log(`  [${phase}] batch ${b.id}: ${info.processing_status} — ${c.succeeded || 0} ok, ${c.errored || 0} err, ${c.processing || 0} processing`);
      if (info.processing_status === 'ended') break;
      await api.sleep(POLL_MS);
    }
    for (const r of await api.batchResults(info)) { if (!r.ok) logError(r.custom_id, `[${phase} ${b.id}] ${r.error}`); else if (wanted.has(r.custom_id) || !have[r.custom_id]) store(r.custom_id, r, true); }
    b.collected = true; save();
  }
  for (let round = 0; round < 3; round++) {
    const todo = items.filter((i) => !have[i.id]);
    if (!todo.length) return true;
    const est = todo.reduce((t, i) => t + (i.prompt.length / 3.3) * api.PRICE.input + i.maxTokens * 0.4 * api.PRICE.output, 0) * (BATCH ? 0.5 : 1);
    const sofar = spent();
    console.log(`[${phase}] ${todo.length} request(s), est. $${est.toFixed(2)} (spent so far $${sofar.toFixed(2)}, cap $${MAX_USD})`);
    if (sofar + est > MAX_USD) { console.log(`[${phase}] would exceed --max-usd ${MAX_USD}; stopping. Raise --max-usd and re-run to continue.`); return false; }
    if (!BATCH) {
      let failed = 0, n = 0;
      await api.pool(todo, CONC, async (i) => {
        try { store(i.id, await api.complete(i.prompt, { maxTokens: i.maxTokens }), false); if (++n % 25 === 0) console.log(`  [${phase}] ${n}/${todo.length}`); } catch (e) { failed++; logError(i.id, `[${phase}] ${e.message}`); }
      });
      if (failed) console.log(`  [${phase}] ${failed} failed; retrying`);
      continue;
    }
    let chunk = [], bytes = 0; const batches = [];
    const flush = async () => {
      if (!chunk.length) return;
      const res = await api.createBatch(chunk);
      const b = { id: res.id, phase, n: chunk.length, submitted_at: new Date().toISOString(), collected: false };
      state.batches.push(b); save(); batches.push(b);
      console.log(`  [${phase}] submitted batch ${res.id} with ${chunk.length} requests`);
      chunk = []; bytes = 0;
    };
    for (const i of todo) {
      const it = { custom_id: i.id, params: api.batchParams(i.prompt, i.maxTokens) }; const sz = Buffer.byteLength(JSON.stringify(it));
      if (bytes + sz > MAX_BATCH_BYTES) await flush();
      chunk.push(it); bytes += sz;
    }
    await flush();
    for (const b of batches) {
      let info;
      for (;;) {
        await api.sleep(POLL_MS);
        info = await api.getBatch(b.id); const c = info.request_counts || {};
        console.log(`  [${phase}] batch ${b.id}: ${info.processing_status} — ${c.succeeded || 0} ok, ${c.errored || 0} err, ${c.processing || 0} processing`);
        if (info.processing_status === 'ended') break;
      }
      for (const r of await api.batchResults(info)) { if (!r.ok) logError(r.custom_id, `[${phase} ${b.id}] ${r.error}`); else store(r.custom_id, r, true); }
      b.collected = true; save();
    }
  }
  const left = items.filter((i) => !have[i.id]).length;
  if (left) console.log(`[${phase}] ${left} still missing after retries — re-run the same command`);
  return !left;
}

function pickPilot(samples) {
  // stratified pilot: within each category round-robin over conversations, then round-robin over categories
  const by = {}; for (const s of samples) { const g = s.category === 'Cognitive' ? s.relation : s.conv; ((by[s.category] = by[s.category] || {})[g] = by[s.category][g] || []).push(s); } // Cognitive: spread over relation types
  const qs = Object.values(by).map((convs) => { const lists = Object.values(convs); const o = []; for (let i = 0; lists.some((l) => l[i]); i++) for (const l of lists) if (l[i]) o.push(l[i]); return o; });
  const out = [];
  for (let i = 0; out.length < LIMIT; i++) { let any = false; for (const q of qs) if (q[i] && out.length < LIMIT) { out.push(q[i]); any = true; } if (!any) break; }
  return out;
}

async function main() {
  let samples = loadSamples();
  if (LIMIT) samples = pickPilot(samples);
  if (RECALL === 'product' && !RECALL_GUIDE) throw new Error('recall guidance not found in commands/brain/remember.md');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dry = flag('dry-run');
  const cats = {}; samples.forEach((s) => { cats[s.category] = (cats[s.category] || 0) + 1; });
  console.log(`LoCoMo-Plus e2e | brain ${BRAIN_VERSION} | recall=${RECALL} | write=${WRITE}${META_FILE ? ` (${path.basename(META_FILE)})` : ''} | ${samples.length} samples ${JSON.stringify(cats)}${BATCH ? ' | batch' : ''}`);

  // phase 0: write time (title, tags, cues per memory)
  let metaIn = 0;
  if (RECALL === 'product' && WRITE === 'product') {
    if (!MEMORIZE_GUIDE) throw new Error('tags and cues guidance not found in commands/brain/memorize.md');
    const mems = Object.values(memoriesOf(samples));
    if (META_FILE) {
      const rows = Object.fromEntries(readJsonl(path.resolve(META_FILE)).map((r) => [r.key, r]));
      const missing = mems.filter((m) => !rows[m.key]);
      if (missing.length) throw new Error(`${missing.length} memories missing from ${META_FILE} (e.g. ${missing.slice(0, 3).map((m) => m.key).join(', ')})`);
      META = Object.fromEntries(mems.map((m) => [m.key, { title: rows[m.key].title || '', tags: rows[m.key].tags || [], cues: normalizeCues(rows[m.key].cues || []).cues }]));
    } else if (dry) {
      metaIn = mems.reduce((t, m) => t + metaPrompt(m.text).length / 3.3, 0);
      console.log(`[meta] ${mems.length} memories to store with title, tags and cues (not run in --dry-run; recall below uses raw sessions)`);
    } else {
      if (!(await runPhase('meta', mems.map((m) => ({ id: m.key, prompt: metaPrompt(m.text), maxTokens: 400 }))))) return;
      const raw = load('meta'); META = Object.fromEntries(mems.map((m) => [m.key, parseMeta(raw[m.key].text)]));
    }
  }

  // phase 1: recall plans
  let plans = {};
  if (RECALL === 'product') {
    if (dry) { const stored = load('plan'); samples.forEach((s) => { plans[s.id] = parsePlan(stored[s.id] ? stored[s.id].text : '', s); }); if (Object.keys(stored).length) console.log(`[plan] --dry-run reuses ${Object.keys(stored).length} stored recall plans from ${path.basename(file('plan'))}`); }
    else {
      if (!(await runPhase('plan', samples.map((s) => ({ id: s.id, prompt: planPrompt(s), maxTokens: 400 }))))) return;
      const raw = load('plan'); samples.forEach((s) => { plans[s.id] = parsePlan(raw[s.id].text, s); });
    }
  }
  const P = samples.map((s) => ({ s, plan: plans[s.id], ...answerPrompt(s, plans[s.id]) }));
  if (dry) {
    const planIn = RECALL === 'product' ? samples.reduce((t, s) => t + planPrompt(s).length / 3.3, 0) : 0;
    const ansIn = P.reduce((t, p) => t + p.prompt.length / 3.3, 0);
    const n = samples.length;
    const nMem = metaIn ? Object.keys(memoriesOf(samples)).length : 0;
    const est = (metaIn + planIn + ansIn + n * 900) * api.PRICE.input + (nMem * 170 + n * 120 + n * 180 + n * 60) * api.PRICE.output;
    if (metaIn) console.log(`meta input ≈ ${(metaIn / 1e6).toFixed(2)}M tok (${nMem} memories)`);
    const ev = P.filter((p) => p.s.evSessions.length && p.s.evSessions.every((id) => p.retrieved.includes(id))).length / n;
    console.log(`plan input ≈ ${(planIn / 1e6).toFixed(2)}M tok | answer input ≈ ${(ansIn / 1e6).toFixed(2)}M tok (avg ${Math.round(ansIn / n)}/q) | sessions recalled avg ${(P.reduce((t, p) => t + p.retrieved.length, 0) / n).toFixed(1)}`);
    console.log(`evidence-all recall (${Object.keys(load('plan')).length ? 'stored plans' : 'plain question, no plan'}) = ${(ev * 100).toFixed(1)}%`);
    const cog = P.filter((p) => p.s.category === 'Cognitive');
    if (cog.length) console.log(`Cognitive cue recall = ${(cog.filter((p) => p.retrieved.includes('CUE')).length / cog.length * 100).toFixed(1)}% (${cog.length} samples)`);
    console.log(`est. total ≈ $${est.toFixed(2)} standard, $${(est / 2).toFixed(2)} batch`);
    const nCount = Number(opt('count', 0));
    if (nCount) {
      let real = 0, e = 0; const step = Math.max(1, Math.floor(P.length / nCount));
      for (let i = 0; i < P.length && i / step < nCount; i += step) { real += await api.countTokens(P[i].prompt); e += P[i].prompt.length / 3.3; }
      console.log(`count_tokens sample: real/est ratio ${(real / e).toFixed(2)}`);
    }
    return;
  }
  // phase 2: answers; phase 3: judge
  if (!(await runPhase('answer', P.map((p) => ({ id: p.s.id, prompt: p.prompt, maxTokens: 1024 }))))) return;
  const ans = load('answer');
  if (!(await runPhase('judge', P.map((p) => ({ id: p.s.id, prompt: judgePrompt(p.s, ans[p.s.id].text), maxTokens: 512 }))))) return;
  summarize(P);
}

function summarize(P) {
  const ans = load('answer'), jd = load('judge'), pl = load('plan');
  const rows = P.filter((p) => ans[p.s.id] && jd[p.s.id]).map((p) => {
    const label = parseJudge(jd[p.s.id].text).toLowerCase();
    return {
      id: p.s.id, category: p.s.category, conv: p.s.conv, relation: p.s.relation, time_gap: p.s.time_gap,
      question: p.s.question, gold: p.s.gold, plan: p.plan ? { query: p.plan.query, also: p.plan.also, all: p.plan.all, parsed: p.plan.parsed } : undefined,
      retrieved: p.retrieved, evidence_sessions: p.s.evSessions,
      recall_all: p.s.evSessions.length ? p.s.evSessions.every((id) => p.retrieved.includes(id)) : null,
      prediction: ans[p.s.id].text, answer_stop: ans[p.s.id].stop_reason, judge_raw: jd[p.s.id].text, label, score: SCORE[label] || 0,
      usd: priced(ans[p.s.id]) + priced(jd[p.s.id]) + (pl[p.s.id] ? priced(pl[p.s.id]) : 0), answer_input_tokens: ans[p.s.id].usage.input,
    };
  });
  fs.writeFileSync(path.join(OUT_DIR, `${RUN}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const by = {}; rows.forEach((r) => { (by[r.category] = by[r.category] || []).push(r); });
  const locomo = rows.filter((r) => r.category !== 'Cognitive');
  const summary = {
    benchmark: 'LoCoMo-Plus (LoCoMo 5 categories + Cognitive)', run: RUN, model: api.MODEL, judge: api.MODEL, brain_version: BRAIN_VERSION,
    recall_mode: RECALL, write_mode: RECALL === 'product' ? WRITE : undefined, meta_file: META_FILE ? path.basename(META_FILE) : undefined, n: rows.length,
    overall_avg: avg(rows.map((r) => r.score)),
    cognitive: avg((by.Cognitive || []).map((r) => r.score)),
    locomo_5cat: avg(locomo.map((r) => r.score)),
    locomo_4cat_no_adversarial: avg(locomo.filter((r) => r.category !== 'adversarial').map((r) => r.score)),
    by_category: Object.fromEntries(Object.entries(by).map(([k, xs]) => [k, {
      n: xs.length, avg: avg(xs.map((r) => r.score)),
      correct: xs.filter((r) => r.label === 'correct').length, partial: xs.filter((r) => r.label === 'partial').length,
      evidence_recall_all: avg(xs.filter((r) => r.recall_all !== null).map((r) => (r.recall_all ? 1 : 0))),
    }])),
    cognitive_by_relation: Object.fromEntries(['causal', 'state', 'goal', 'value'].map((k) => [k, avg((by.Cognitive || []).filter((r) => r.relation === k).map((r) => r.score))])),
    evidence_recall_all: avg(rows.filter((r) => r.recall_all !== null).map((r) => (r.recall_all ? 1 : 0))),
    retrieved_mean: avg(rows.map((r) => r.retrieved.length)),
    answer_input_tokens_mean: avg(rows.map((r) => r.answer_input_tokens)),
    plan_stats: RECALL === 'product' ? { used_also: rows.filter((r) => r.plan && r.plan.also.length).length, used_all: rows.filter((r) => r.plan && r.plan.all).length, unparsed: rows.filter((r) => r.plan && !r.plan.parsed).length } : undefined,
    unparsed_judge_labels: rows.filter((r) => !(r.label in SCORE)).length,
    truncated_answers: rows.filter((r) => r.answer_stop === 'max_tokens').length,
    write_stats: META ? (() => { const v = Object.values(META); return { memories: v.length, tags_mean: avg(v.map((m) => m.tags.length)), cues_mean: avg(v.map((m) => m.cues.length)), unparsed: v.filter((m) => m.parsed === false).length }; })() : undefined,
    usd_meta: Object.values(load('meta')).reduce((t, r) => t + priced(r), 0),
    usd_total: rows.reduce((t, r) => t + r.usd, 0) + Object.values(load('meta')).reduce((t, r) => t + priced(r), 0),
    deviations: DEVIATIONS(),
  };
  fs.writeFileSync(path.join(OUT_DIR, `${RUN}.summary.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, deviations: undefined }, null, 2));
}

module.exports = { loadSamples, parseJudge, parseTimeGap, judgePrompt, parsePlan, memText, promptFromIds, SCORE };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
