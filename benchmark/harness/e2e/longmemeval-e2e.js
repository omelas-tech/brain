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
 *   node harness/e2e/longmemeval-e2e.js --run full             # paid: all 500, sync (resumes)
 *   node harness/e2e/longmemeval-e2e.js --batch --topk 20 --run full-k20 --max-usd 60
 *                                                    # paid: all 500 via Batches API at 50% (resumes; re-run to re-attach)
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
// --recall product: an agent (Sonnet) reads the shipped /brain:remember guidance and
// chooses the recall call (query, --also phrasings, --all); the harness then applies
// bin/recall.js's relevance merge, floor and caps. --recall topk: plain BM25 top-k (pilots 1–2).
const RECALL = opt('recall', 'topk');
const CTX_TOKEN_CAP = 180000; // keep the reader prompt inside the context window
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

/* ── product-mode recall: the agent-facing guidance, read from the shipped command file ── */
const RECALL_GUIDE = (() => {
  const md = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'commands', 'brain', 'remember.md'), 'utf-8');
  const a = md.indexOf('**Broad questions'); const w = md.indexOf('**Whole-set', a);
  if (a < 0 || w < 0) return null;
  const end = md.indexOf('\n\n', w);
  return md.slice(a, end < 0 ? undefined : end).trim();
})();
const recallCli = require('../../../bin/recall');
const tfidf = require('../../../src/tfidf');
const BRAIN_VERSION = require('../../../package.json').version;

function planPrompt(inst) {
  return 'You are an AI assistant with access to the user\'s long-term memory through the `brain recall` command. '
    + 'Before answering the user\'s question you make exactly one recall call. This is the guidance that ships with the tool:\n\n'
    + RECALL_GUIDE
    + '\n\nUser\'s question: ' + JSON.stringify(inst.question)
    + '\n\nReply with only a JSON object describing your recall call, no prose: '
    + '{"query": "<recall query>", "also": ["<extra phrasing>", ...], "all": <true|false>}. '
    + 'Use an empty "also" list and false for "all" when the guidance does not call for them.';
}

function parsePlan(text, inst) {
  const fallback = { query: inst.question, also: [], all: false, parsed: false };
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return fallback;
  try {
    const j = JSON.parse(m[0]);
    return {
      query: (typeof j.query === 'string' && j.query.trim()) || inst.question,
      also: (Array.isArray(j.also) ? j.also : []).filter((x) => typeof x === 'string' && x.trim()).slice(0, recallCli.MAX_ALSO),
      all: j.all === true, parsed: true,
    };
  } catch { return fallback; }
}

/** bin/recall.js semantics over one haystack: best normalized BM25 across phrasings, relevance floor, top-10 or --all cap. */
function productRecall(corpus, plan) {
  const idx = tfidf.createSearchIndex();
  for (const m of corpus) tfidf.addDocument(idx, m.id, { title: m.title, body: m.body, tags: m.tags, content: m.content });
  const merged = {};
  for (const q of [plan.query, ...plan.also]) for (const [id, sc] of Object.entries(tfidf.bm25Search(idx, q))) if (!(merged[id] >= sc)) merged[id] = sc;
  const cap = plan.all ? recallCli.ALL_MAX : 10;
  return Object.entries(merged).filter(([, v]) => v >= recallCli.RELEVANCE_FLOOR)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, cap).map(([id, score]) => ({ id, score }));
}

function answerPrompt(inst, plan) {
  const { corpus, query } = instanceToCase(inst);
  let ranked = plan ? productRecall(corpus, plan) : brainBm25.retrieve(corpus, query, { top: TOPK });
  let ctxCut = 0;
  if (plan) { // context guard: drop lowest-ranked sessions until the history fits
    const tok = (id) => pyDumps(inst.haystack_sessions[inst.haystack_session_ids.indexOf(id)]).length / 2.85;
    let total = ranked.reduce((t, r) => t + tok(r.id), 0);
    while (total > CTX_TOKEN_CAP && ranked.length > 1) { total -= tok(ranked[ranked.length - 1].id); ranked = ranked.slice(0, -1); ctxCut++; }
  }
  const byId = {};
  inst.haystack_session_ids.forEach((id, i) => { byId[id] = { date: inst.haystack_dates[i], session: inst.haystack_sessions[i] }; });
  const chunks = ranked.map((r) => {
    const { date, session } = byId[r.id];
    return [date, session.map((t) => { const c = { ...t }; delete c.has_answer; return c; })];
  });
  chunks.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); // Python list.sort on date string (stable)
  let history = '';
  chunks.forEach(([d, s], i) => { history += fmt('\n### Session {}:\nSession Date: {}\nSession Content:\n{}\n', i + 1, d, '\n' + pyDumps(s)); });
  if (!chunks.length) history = '\n(no memories matched)\n'; // official code asserts non-empty; an empty recall is a real outcome here
  const ids = ranked.map((r) => r.id);
  const ev = inst.answer_session_ids || [];
  return {
    prompt: fmt(ANSWER_COT, history, inst.question_date, inst.question), retrieved: ids,
    recallHit: ev.some((id) => ids.includes(id)), recallAll: ev.length > 0 && ev.every((id) => ids.includes(id)), ctxCut,
  };
}

const DEVIATIONS = [
  'reader and judge are both claude-sonnet-5-5 (official: gpt-4o-2024-08-06 judge); self-judging bias possible — label scores "Sonnet-judged"',
  'temperature not settable on Sonnet 5.5 (official T=0); runs are not bit-reproducible',
  'thinking: between_tools (cannot be disabled); no tools in request, so no thinking blocks expected',
  'judge max_tokens 16 (official 10) to leave room for a leading token; label rule unchanged',
  RECALL === 'product'
    ? 'retrieval: raw sessions (1 session = 1 memory); recall call chosen by Sonnet from the shipped /brain:remember guidance (query, --also, --all), scored with bin/recall.js relevance merge + floor + caps (strength/decay/context terms constant across a haystack, so omitted); sessions dropped lowest-first if history exceeds 180K tokens'
    : 'retrieval: Brain BM25 over raw sessions (1 session = 1 memory), top-k flat-session',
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

  let plans = {};
  if (RECALL === 'product') {
    if (!RECALL_GUIDE) throw new Error('could not find the recall guidance in commands/brain/remember.md');
    if (flag('dry-run')) {
      plans = Object.fromEntries(data.map((i) => [i.question_id, { query: i.question, also: [], all: false }]));
      console.log('(dry run: no plans generated; estimating with the plain question and no --all)');
    } else {
      fs.mkdirSync(OUT_DIR, { recursive: true });
      plans = await ensurePlans(data);
    }
  }
  const prompts = data.map((inst) => ({ inst, plan: plans[inst.question_id], ...answerPrompt(inst, plans[inst.question_id]) }));
  const estIn = prompts.reduce((s, p) => s + p.prompt.length / 3.6, 0);
  const estOut = prompts.length * 450; // CoT answers; refined after pilot
  const estJudge = prompts.length * (700 / 3.6 + 450) * api.PRICE.input + prompts.length * 3 * api.PRICE.output;
  const est = estIn * api.PRICE.input + estOut * api.PRICE.output + estJudge;
  const recall = prompts.filter((p) => p.recallHit).length / prompts.length;
  console.log(`LongMemEval-S e2e | brain ${BRAIN_VERSION} | recall=${RECALL} | ${prompts.length} questions | top-${TOPK} | Brain any-evidence-recall@${TOPK} = ${(recall * 100).toFixed(1)}%`);
  console.log(`est. answer input ≈ ${(estIn / 1e6).toFixed(2)}M tok (avg ${Math.round(estIn / prompts.length)}/q) | est. total ≈ $${est.toFixed(2)} standard, $${(est / 2).toFixed(2)} batch`);

  const nCount = Number(opt('count', 0));
  if (nCount) {
    let est2 = 0, real = 0;
    for (const p of prompts.slice(0, nCount)) { real += await api.countTokens(p.prompt); est2 += p.prompt.length / 3.6; }
    console.log(`count_tokens on ${nCount}: real ${Math.round(real / nCount)} vs est ${Math.round(est2 / nCount)} tok/prompt (ratio ${(real / est2).toFixed(2)})`);
  }
  if (flag('dry-run')) return;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (flag('batch')) await runBatch(prompts); else await runSync(prompts);
  summarize();
}

/* ── shared result files (both modes read and write the same ones, so a run can mix them) ── */
const F = {
  out: () => path.join(OUT_DIR, `${RUN}.jsonl`),               // one judged row per question (final)
  answers: () => path.join(OUT_DIR, `${RUN}.answers.jsonl`),   // paid answers, cached before judging
  errors: () => path.join(OUT_DIR, `${RUN}.errors.log`),
  state: () => path.join(OUT_DIR, `${RUN}.batch-state.json`),  // submitted batch ids, so a restart re-attaches
};
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const loadAnswers = () => Object.fromEntries(readJsonl(F.answers()).map((a) => [a.question_id, a]));
const loadDone = () => new Set(readJsonl(F.out()).map((r) => r.question_id));
const logError = (qid, msg) => fs.appendFileSync(F.errors(), `${new Date().toISOString()} ${qid} ${msg}\n`);
const priced = (usage, batch) => api.cost(usage) * (batch ? 0.5 : 1);

function judgedRow(p, ans, jr, judgeBatch) {
  const { inst, retrieved, recallHit } = p;
  return {
    question_id: inst.question_id, question_type: inst.question_type, abstention: String(inst.question_id).includes('_abs'),
    retrieved, recall_hit: recallHit, recall_all: p.recallAll, ctx_cut: p.ctxCut || 0,
    plan: p.plan ? { query: p.plan.query, also: p.plan.also, all: p.plan.all, parsed: p.plan.parsed } : undefined,
    hypothesis: ans.text, answer_stop: ans.stop_reason,
    judge_raw: jr.text, label: jr.text.toLowerCase().includes('yes'),
    usage: { answer: ans.usage, judge: jr.usage }, batch: { answer: !!ans.batch, judge: !!judgeBatch },
    usd: priced(ans.usage, ans.batch) + priced(jr.usage, judgeBatch),
  };
}

/* ── recall plans (product mode): one small synchronous call per question, cached and resumable ── */
async function ensurePlans(data) {
  const file = path.join(OUT_DIR, `${RUN}.plans.jsonl`);
  const plans = Object.fromEntries(readJsonl(file).map((p) => [p.question_id, p]));
  const todo = data.filter((i) => !plans[i.question_id]);
  if (todo.length) console.log(`planning recall for ${todo.length} question(s)…`);
  let failed = 0;
  await api.pool(todo, CONC * 2, async (inst) => {
    try {
      const r = await api.complete(planPrompt(inst), { maxTokens: 400 });
      const plan = { question_id: inst.question_id, ...parsePlan(r.text, inst), raw: r.text, usage: r.usage };
      plans[inst.question_id] = plan;
      fs.appendFileSync(file, JSON.stringify(plan) + '\n');
    } catch (e) { failed++; logError(inst.question_id, `[plan] ${e.message}`); }
  });
  if (failed) throw new Error(`${failed} recall plan(s) failed — re-run the same command to retry only those`);
  return plans;
}

/* ── synchronous mode (pilots): concurrent Messages calls ── */
async function runSync(prompts) {
  const done = loadDone(); const answers = loadAnswers();
  let spent = 0, n = 0, failed = 0;
  if (done.size) console.log(`resuming: ${done.size} already done in ${F.out()}`);
  await api.pool(prompts.filter((p) => !done.has(p.inst.question_id)), CONC, async (p) => {
    if (spent > MAX_USD) return;
    try {
      // answers are cached separately, so a failed judge call never re-pays the (expensive) answer
      let ans = answers[p.inst.question_id];
      if (!ans) {
        ans = await api.complete(p.prompt, { maxTokens: 800 });
        spent += api.cost(ans.usage);
        answers[p.inst.question_id] = ans;
        fs.appendFileSync(F.answers(), JSON.stringify({ question_id: p.inst.question_id, ...ans }) + '\n');
      }
      const jr = await api.complete(judgePrompt(p.inst, ans.text), { maxTokens: 16 });
      spent += api.cost(jr.usage); n++;
      fs.appendFileSync(F.out(), JSON.stringify(judgedRow(p, ans, jr, false)) + '\n');
      if (n % 10 === 0) console.log(`  ${n} done, $${spent.toFixed(2)} spent this session`);
    } catch (e) { failed++; logError(p.inst.question_id, e.message); }
  });
  if (failed) console.log(`${failed} question(s) failed (see ${F.errors()}) — re-run the same command to retry only those`);
  if (spent > MAX_USD) console.log(`stopped at --max-usd ${MAX_USD}`);
}

/* ── batch mode (full runs): Message Batches API, 50% price ──
 * Phase 1 submits every question that has no cached answer; phase 2 judges every
 * answered question without a row. Batch ids are saved the moment a batch is
 * created, so killing the process (or a reboot) loses nothing: re-run the same
 * command and it re-attaches to in-flight batches, collects finished ones, and
 * resubmits only questions whose request errored or expired. */
const POLL_MS = Number(opt('poll', 60)) * 1000;
const RETRY_ROUNDS = 2;
const MAX_BATCH_BYTES = 100 * 1024 * 1024; // API cap is 256 MB per batch

async function runBatch(prompts) {
  const state = fs.existsSync(F.state()) ? JSON.parse(fs.readFileSync(F.state(), 'utf-8')) : { batches: [] };
  const save = () => fs.writeFileSync(F.state(), JSON.stringify(state, null, 2));
  const byId = Object.fromEntries(prompts.map((p) => [p.inst.question_id, p]));
  const bad = prompts.map((p) => p.inst.question_id).filter((id) => !/^[a-zA-Z0-9_-]{1,64}$/.test(id));
  if (bad.length) throw new Error(`question ids not valid as batch custom_id: ${bad.slice(0, 5).join(', ')}`);

  const spentSoFar = () => readJsonl(F.answers()).reduce((s, a) => s + priced(a.usage, a.batch), 0)
    + readJsonl(F.out()).reduce((s, r) => s + priced(r.usage.judge, r.batch && r.batch.judge), 0)
    + readJsonl(path.join(OUT_DIR, `${RUN}.plans.jsonl`)).reduce((s, p) => s + api.cost(p.usage), 0); // recall plans (sync, full price)

  async function settle(phase) {
    for (const b of state.batches.filter((x) => x.phase === phase && !x.collected)) {
      let info;
      for (;;) {
        info = await api.getBatch(b.id);
        const c = info.request_counts || {};
        console.log(`  [${phase}] batch ${b.id}: ${info.processing_status} — ${c.succeeded || 0} ok, ${c.errored || 0} err, ${c.expired || 0} expired, ${c.processing || 0} processing`);
        if (info.processing_status === 'ended') break;
        await api.sleep(POLL_MS);
      }
      const results = await api.batchResults(info);
      const answers = loadAnswers(); const done = loadDone();
      for (const r of results) {
        const p = byId[r.custom_id];
        if (!p) continue;
        if (!r.ok) { logError(r.custom_id, `[${phase} batch ${b.id}] ${r.error}`); continue; }
        if (phase === 'answer' && !answers[r.custom_id]) {
          fs.appendFileSync(F.answers(), JSON.stringify({ question_id: r.custom_id, text: r.text, stop_reason: r.stop_reason, usage: r.usage, batch: true }) + '\n');
        } else if (phase === 'judge' && !done.has(r.custom_id) && answers[r.custom_id]) {
          fs.appendFileSync(F.out(), JSON.stringify(judgedRow(p, answers[r.custom_id], r, true)) + '\n');
        }
      }
      b.collected = true; b.collected_at = new Date().toISOString(); save();
    }
  }

  async function submit(phase, items) {
    // items: [{ custom_id, params }], split so no batch exceeds MAX_BATCH_BYTES
    let chunk = [], bytes = 0;
    const flush = async () => {
      if (!chunk.length) return;
      const res = await api.createBatch(chunk);
      state.batches.push({ id: res.id, phase, ids: chunk.map((c) => c.custom_id), submitted_at: new Date().toISOString(), collected: false });
      save(); // persisted before anything else can fail
      console.log(`  [${phase}] submitted batch ${res.id} with ${chunk.length} requests`);
      chunk = []; bytes = 0;
    };
    for (const it of items) {
      const sz = Buffer.byteLength(JSON.stringify(it));
      if (bytes + sz > MAX_BATCH_BYTES) await flush();
      chunk.push(it); bytes += sz;
    }
    await flush();
  }

  for (const phase of ['answer', 'judge']) {
    for (let round = 0; ; round++) {
      await settle(phase);
      const answers = loadAnswers(); const done = loadDone();
      const pending = prompts.filter((p) => {
        const id = p.inst.question_id;
        return phase === 'answer' ? !answers[id] && !done.has(id) : !!answers[id] && !done.has(id);
      });
      if (!pending.length) break;
      if (round > RETRY_ROUNDS) { console.log(`[${phase}] ${pending.length} question(s) still failing after ${RETRY_ROUNDS} resubmissions — see ${F.errors()}; re-run to try again`); break; }
      const items = pending.map((p) => ({
        custom_id: p.inst.question_id,
        params: phase === 'answer' ? api.batchParams(p.prompt, 800) : api.batchParams(judgePrompt(p.inst, answers[p.inst.question_id].text), 16),
      }));
      // budget guard: estimate this submission at batch price (tokens ≈ chars / 2.85, measured with count_tokens)
      const est = items.reduce((s, it) => s + (it.params.messages[0].content.length / 2.85) * api.PRICE.input + it.params.max_tokens * 0.6 * api.PRICE.output, 0) * 0.5;
      const sofar = spentSoFar();
      console.log(`[${phase}] round ${round + 1}: ${items.length} request(s), est. $${est.toFixed(2)} (spent so far $${sofar.toFixed(2)}, cap $${MAX_USD})`);
      if (sofar + est > MAX_USD) { console.log(`[${phase}] would exceed --max-usd ${MAX_USD}; not submitting. Raise --max-usd to continue.`); return; }
      await submit(phase, items);
    }
  }
}

function summarize() {
  const rows = readJsonl(F.out());
  if (!rows.length) return;
  const byType = {};
  for (const r of rows) (byType[r.question_type] = byType[r.question_type] || []).push(r.label);
  const acc = (xs) => (xs.length ? xs.filter(Boolean).length / xs.length : null);
  const summary = {
    benchmark: 'LongMemEval-S (cleaned)', run: RUN, model: api.MODEL, judge: api.MODEL, retrieval: RECALL === 'product' ? 'brain recall (agent-planned --also/--all, floor, caps)' : `brain-bm25 flat-session top-${TOPK}`,
    n: rows.length,
    accuracy: acc(rows.map((r) => r.label)),
    task_averaged: Object.values(byType).reduce((s, xs) => s + acc(xs), 0) / Object.keys(byType).length,
    abstention_accuracy: acc(rows.filter((r) => r.abstention).map((r) => r.label)),
    by_type: Object.fromEntries(Object.entries(byType).map(([k, xs]) => [k, { n: xs.length, acc: acc(xs) }])),
    evidence_recall_any: acc(rows.map((r) => r.recall_hit)),
    evidence_recall_all: acc(rows.filter((r) => r.recall_all !== undefined).map((r) => r.recall_all)),
    brain_version: BRAIN_VERSION, recall_mode: RECALL,
    retrieved_mean: rows.reduce((t, r) => t + r.retrieved.length, 0) / rows.length,
    plan_stats: rows[0] && rows[0].plan ? {
      used_also: rows.filter((r) => r.plan && r.plan.also.length).length,
      used_all: rows.filter((r) => r.plan && r.plan.all).length,
      unparsed: rows.filter((r) => r.plan && !r.plan.parsed).length,
      ctx_cut_questions: rows.filter((r) => r.ctx_cut).length,
      plan_usd: Object.values(readJsonl(path.join(OUT_DIR, `${RUN}.plans.jsonl`))).reduce((t, p) => t + api.cost(p.usage), 0),
    } : undefined,
    truncated_answers: rows.filter((r) => r.answer_stop === 'max_tokens').length,
    tokens: rows.reduce((t, r) => ({ in: t.in + r.usage.answer.input + r.usage.judge.input, out: t.out + r.usage.answer.output + r.usage.judge.output }), { in: 0, out: 0 }),
    usd_total: rows.reduce((s, r) => s + r.usd, 0),
    deviations: DEVIATIONS,
  };
  fs.writeFileSync(path.join(OUT_DIR, `${RUN}.summary.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
