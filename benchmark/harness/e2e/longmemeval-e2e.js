#!/usr/bin/env node
/**
 * LongMemEval-S end-to-end QA — Brain retrieval → Sonnet 5.5 reader → Sonnet 5.5 judge.
 *
 * Mirrors the official pipeline (github.com/xiaowu0162/LongMemEval):
 *   - retriever_type flat-session, history_format json, cot true
 *     (src/generation/run_generation.py): top-k sessions, `has_answer` stripped,
 *     sorted by date, rendered as `\n### Session {i}:\nSession Date: {d}\nSession Content:\n{json}\n`
 *     where {json} is Python `json.dumps(session)` (ensure_ascii, ", "/": " separators).
 *   - judge prompts copied verbatim from src/evaluation/evaluate_qa.py; label = 'yes' in reply.lower().
 *   - headline = accuracy over all 500; task-averaged accuracy also reported.
 *
 * Deviations (all forced by "Sonnet 5.5 only" or the model's API) are written
 * into every results file under `deviations`.
 *
 * Ingestion is raw: one haystack session = one Brain memory, no LLM at write
 * time (the setup every retrieval vendor runs). Retrieval is Brain's production
 * BM25 relevance (the `brain-bm25` arm of harness/longmemeval.js).
 *
 *   node harness/e2e/longmemeval-e2e.js --dry-run              # token + cost estimate, no calls
 *   node harness/e2e/longmemeval-e2e.js --dry-run --count 20   # + free count_tokens on 20 prompts
 *   node harness/e2e/longmemeval-e2e.js --limit 50 --run pilot # paid: 50 questions
 *   node harness/e2e/longmemeval-e2e.js --run full             # paid: all 500 (resumes)
 */
const fs = require('fs');
const path = require('path');
const { loadEnv } = require('../env');
Object.assign(process.env, { ...loadEnv(), ...process.env });

const { instanceToCase, brainBm25 } = require('../longmemeval');
const api = require('./anthropic');

/* ── args ── */
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const TOPK = Number(opt('topk', 10));
const LIMIT = Number(opt('limit', 0));
const CONC = Number(opt('concurrency', 4));
const RUN = opt('run', `run-${new Date().toISOString().slice(0, 10)}`);
const MAX_USD = Number(opt('max-usd', 25));
const DATA = process.env.LONGMEMEVAL_PATH || path.join(__dirname, '..', '..', 'data', 'longmemeval_s_cleaned.json');
const OUT_DIR = path.join(__dirname, '..', '..', 'results', 'longmemeval-e2e');

/* ── official prompts (verbatim) ── */
const ANSWER_COT = 'I will give you several history chats between you and a user. Please answer the question based on the relevant chat history. Answer the question step by step: first extract all the relevant information, and then reason over the information to get the answer.\n\n\nHistory Chats:\n\n{}\n\nCurrent Date: {}\nQuestion: {}\nAnswer (step by step):';
const J = {
  default: "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  temporal: "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  update: "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  preference: "I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: {}\n\nRubric: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  abstention: "I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: {}\n\nExplanation: {}\n\nModel Response: {}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.",
};
const fmt = (t, ...a) => { let i = 0; return t.replace(/\{\}/g, () => String(a[i++])); };

function judgePrompt(inst, response) {
  const abs = String(inst.question_id).includes('_abs');
  const t = abs ? J.abstention
    : ({ 'single-session-user': J.default, 'single-session-assistant': J.default, 'multi-session': J.default,
      'temporal-reasoning': J.temporal, 'knowledge-update': J.update, 'single-session-preference': J.preference })[inst.question_type];
  if (!t) throw new Error(`unknown question_type ${inst.question_type}`);
  return fmt(t, inst.question, inst.answer, response);
}

/** Python json.dumps(obj) byte-for-byte: ", " / ": " separators, ensure_ascii. */
function pyDumps(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return JSON.stringify(v).replace(/[\u007f-￿]/g, (c) => (c === '\u007f' ? c : '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return '[' + v.map(pyDumps).join(', ') + ']';
  return '{' + Object.keys(v).map((k) => pyDumps(k) + ': ' + pyDumps(v[k])).join(', ') + '}';
}

function answerPrompt(inst) {
  const { corpus, query } = instanceToCase(inst);
  const ranked = brainBm25.retrieve(corpus, query, { top: TOPK });
  const byId = {};
  inst.haystack_session_ids.forEach((id, i) => { byId[id] = { date: inst.haystack_dates[i], session: inst.haystack_sessions[i] }; });
  const chunks = ranked.map((r) => {
    const { date, session } = byId[r.id];
    return [date, session.map((t) => { const c = { ...t }; delete c.has_answer; return c; })];
  });
  chunks.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); // Python list.sort on date string (stable)
  let history = '';
  chunks.forEach(([d, s], i) => { history += fmt('\n### Session {}:\nSession Date: {}\nSession Content:\n{}\n', i + 1, d, '\n' + pyDumps(s)); });
  const recallHit = (inst.answer_session_ids || []).some((id) => ranked.some((r) => r.id === id));
  return { prompt: fmt(ANSWER_COT, history, inst.question_date, inst.question), retrieved: ranked.map((r) => r.id), recallHit };
}

const DEVIATIONS = [
  'reader and judge are both claude-sonnet-5-5 (official: gpt-4o-2024-08-06 judge); self-judging bias possible — label scores "Sonnet-judged"',
  'temperature not settable on Sonnet 5.5 (official T=0); runs are not bit-reproducible',
  'thinking: between_tools (cannot be disabled); no tools in request, so no thinking blocks expected',
  'judge max_tokens 16 (official 10) to leave room for a leading token; label rule unchanged',
  'retrieval: Brain BM25 over raw sessions (1 session = 1 memory), top-k flat-session',
];

async function main() {
  if (!fs.existsSync(DATA)) throw new Error(`dataset not found: ${DATA}`);
  let data = JSON.parse(fs.readFileSync(DATA, 'utf-8'));
  if (LIMIT) {
    // stratified pilot: take questions round-robin across types so every judge template is exercised
    const byType = {};
    for (const x of data) (byType[x.question_type] = byType[x.question_type] || []).push(x);
    const queues = Object.values(byType); const pick = [];
    for (let i = 0; pick.length < LIMIT; i++) { let added = false; for (const q of queues) if (q[i] && pick.length < LIMIT) { pick.push(q[i]); added = true; } if (!added) break; }
    data = pick;
  }

  const prompts = data.map((inst) => ({ inst, ...answerPrompt(inst) }));
  const estIn = prompts.reduce((s, p) => s + p.prompt.length / 3.6, 0);
  const estOut = prompts.length * 450; // CoT answers; refined after pilot
  const estJudge = prompts.length * (700 / 3.6 + 450) * api.PRICE.input + prompts.length * 3 * api.PRICE.output;
  const est = estIn * api.PRICE.input + estOut * api.PRICE.output + estJudge;
  const recall = prompts.filter((p) => p.recallHit).length / prompts.length;
  console.log(`LongMemEval-S e2e | ${prompts.length} questions | top-${TOPK} | Brain any-evidence-recall@${TOPK} = ${(recall * 100).toFixed(1)}%`);
  console.log(`est. answer input ≈ ${(estIn / 1e6).toFixed(2)}M tok (avg ${Math.round(estIn / prompts.length)}/q) | est. total ≈ $${est.toFixed(2)} standard, $${(est / 2).toFixed(2)} batch`);

  const nCount = Number(opt('count', 0));
  if (nCount) {
    let est2 = 0, real = 0;
    for (const p of prompts.slice(0, nCount)) { real += await api.countTokens(p.prompt); est2 += p.prompt.length / 3.6; }
    console.log(`count_tokens on ${nCount}: real ${Math.round(real / nCount)} vs est ${Math.round(est2 / nCount)} tok/prompt (ratio ${(real / est2).toFixed(2)})`);
  }
  if (flag('dry-run')) return;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `${RUN}.jsonl`);
  const done = new Set(fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l).question_id) : []);
  let spent = 0, n = 0, failed = 0;
  const ansFile = path.join(OUT_DIR, `${RUN}.answers.jsonl`);
  const answers = {};
  if (fs.existsSync(ansFile)) for (const l of fs.readFileSync(ansFile, 'utf-8').split('\n').filter(Boolean)) { const a = JSON.parse(l); answers[a.question_id] = a; }
  if (done.size) console.log(`resuming: ${done.size} already done in ${outFile}`);

  await api.pool(prompts.filter((p) => !done.has(p.inst.question_id)), CONC, async ({ inst, prompt, retrieved, recallHit }) => {
    if (spent > MAX_USD) return;
    try {
    // answers are cached separately, so a failed judge call never re-pays the (expensive) answer
    let ans = answers[inst.question_id];
    if (!ans) {
      ans = await api.complete(prompt, { maxTokens: 800 });
      spent += api.cost(ans.usage);
      answers[inst.question_id] = ans;
      fs.appendFileSync(ansFile, JSON.stringify({ question_id: inst.question_id, ...ans }) + '\n');
    }
    const jp = judgePrompt(inst, ans.text);
    const jr = await api.complete(jp, { maxTokens: 16 });
    const usd = api.cost(ans.usage) + api.cost(jr.usage);
    spent += api.cost(jr.usage); n++;
    const row = {
      question_id: inst.question_id, question_type: inst.question_type, abstention: String(inst.question_id).includes('_abs'),
      retrieved, recall_hit: recallHit, hypothesis: ans.text, answer_stop: ans.stop_reason,
      judge_raw: jr.text, label: jr.text.toLowerCase().includes('yes'),
      usage: { answer: ans.usage, judge: jr.usage }, usd,
    };
    fs.appendFileSync(outFile, JSON.stringify(row) + '\n');
    if (n % 10 === 0) console.log(`  ${n} done, $${spent.toFixed(2)} spent this session`);
    } catch (e) {
      failed++;
      fs.appendFileSync(path.join(OUT_DIR, `${RUN}.errors.log`), `${new Date().toISOString()} ${inst.question_id} ${e.message}\n`);
    }
  });
  if (failed) console.log(`${failed} question(s) failed (see ${RUN}.errors.log) — re-run the same command to retry only those`);
  if (spent > MAX_USD) console.log(`stopped at --max-usd ${MAX_USD}`);

  const rows = fs.readFileSync(outFile, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const byType = {};
  for (const r of rows) (byType[r.question_type] = byType[r.question_type] || []).push(r.label);
  const acc = (xs) => xs.filter(Boolean).length / xs.length;
  const summary = {
    benchmark: 'LongMemEval-S (cleaned)', run: RUN, model: api.MODEL, judge: api.MODEL, retrieval: `brain-bm25 flat-session top-${TOPK}`,
    n: rows.length,
    accuracy: acc(rows.map((r) => r.label)),
    task_averaged: Object.values(byType).reduce((s, xs) => s + acc(xs), 0) / Object.keys(byType).length,
    abstention_accuracy: acc(rows.filter((r) => r.abstention).map((r) => r.label)) || null,
    by_type: Object.fromEntries(Object.entries(byType).map(([k, xs]) => [k, { n: xs.length, acc: acc(xs) }])),
    evidence_recall: acc(rows.map((r) => r.recall_hit)),
    truncated_answers: rows.filter((r) => r.answer_stop === 'max_tokens').length,
    tokens: rows.reduce((t, r) => ({ in: t.in + r.usage.answer.input + r.usage.judge.input, out: t.out + r.usage.answer.output + r.usage.judge.output }), { in: 0, out: 0 }),
    usd_total: rows.reduce((s, r) => s + r.usd, 0),
    deviations: DEVIATIONS,
  };
  fs.writeFileSync(path.join(OUT_DIR, `${RUN}.summary.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
