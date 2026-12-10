#!/usr/bin/env node
/**
 * Cue-tagging eval: do write-time anticipatory tags raise recall of implicit cues?
 *
 * Every stored memory (each LoCoMo session and each LoCoMo-Plus cue, the same 1 session = 1
 * memory unit as locomo-plus-e2e.js) gets a {title, tags} written by Sonnet under one of two
 * guidance texts, exactly as an agent calling `brain memorize` would. Recall then replays the
 * stored plans of the full 0.10.0 run (same query and --also phrasings), so only the stored
 * text changes between arms. Everything after tagging is deterministic and free.
 *
 * Arms (guidance text is read verbatim from results/cue-tagging/PREREGISTRATION.md):
 *   baseline              title '', tags [] (reproduces the 0.10.0 run; checked)
 *   control               today's guidance ("topic tags")
 *   control-dehyphenated  control's tags with - and _ turned into spaces (no API call)
 *   treatment             anticipatory-tag guidance (pre-registered)
 *   treatment-v2          post-hoc rewording against example copying (see the change log)
 *   treatment-split       post-hoc: topic `tags` (linking) + `cues` (search only)
 *   treatment-split2      post-hoc: split with specific-subject tags (the shipped wording)
 *
 *   node harness/e2e/cue-tagging-eval.js --dry-run [--count 20]   # cost estimate, free
 *   node harness/e2e/cue-tagging-eval.js --tag --max-usd 4         # paid, Batches API (resumes)
 *   node harness/e2e/cue-tagging-eval.js                           # analyse stored tags, free
 *   node harness/e2e/cue-tagging-eval.js --judge treatment-v2 [--dry-run] --max-usd 4
 *       # paid: answer + judge the held-out Cognitive half with that arm's recall (official prompts)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadEnv } = require('../env');
Object.assign(process.env, { ...loadEnv(), ...process.env });
const api = require('./anthropic');
const recallCli = require('../../../bin/recall');
const tfidf = require('../../../src/tfidf');
const { loadSamples, parsePlan, memText, promptFromIds, judgePrompt, parseJudge, SCORE } = require('./locomo-plus-e2e');

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const MAX_USD = Number(opt('max-usd', 4));
const POLL_MS = Number(opt('poll', 60)) * 1000;
const OUT_DIR = path.join(__dirname, '..', '..', 'results', 'cue-tagging');
const PLAN_FILE = path.join(__dirname, '..', '..', 'results', 'locomo-plus-e2e', 'full-v0.10.plan.jsonl');
const BASE_FILE = path.join(__dirname, '..', '..', 'results', 'locomo-plus-e2e', 'full-v0.10.jsonl');
const PREREG = path.join(OUT_DIR, 'PREREGISTRATION.md');
const TAG_MAX_TOKENS = 300;
const TAGGED_ARMS = ['control', 'treatment', 'treatment-v2', 'treatment-split', 'treatment-split2'];

/* ── guidance, verbatim from the pre-registration ── */
function guidance(arm) {
  const md = fs.readFileSync(PREREG, 'utf-8');
  const key = arm.toUpperCase();
  const a = md.indexOf(`<!-- ${key}-GUIDANCE-START -->`); const b = md.indexOf(`<!-- ${key}-GUIDANCE-END -->`);
  if (a < 0 || b < 0) throw new Error(`guidance for ${arm} not found in ${PREREG}`);
  return md.slice(md.indexOf('\n', a) + 1, b).trim();
}

function tagPrompt(arm, text) {
  if (arm.startsWith('treatment-split')) {
    return 'You are an AI assistant with a long-term memory (Brain Memory). You are storing the conversation excerpt below '
      + 'as one memory with `brain memorize`, and you choose its title, tags and cues. This is the guidance that ships with the tool:\n\n'
      + guidance(arm) + '\n\nThe memory content:\n<<<\n' + text + '\n>>>\n\n'
      + 'Reply with only a JSON object, no prose: {"title": "<short descriptive title>", "tags": ["<tag>", ...], "cues": ["<cue>", ...]}';
  }
  return 'You are an AI assistant with a long-term memory (Brain Memory). You are storing the conversation excerpt below '
    + 'as one memory with `brain memorize`, and you choose its title and tags. This is the tag guidance that ships with the tool:\n\n'
    + guidance(arm) + '\n\nThe memory content:\n<<<\n' + text + '\n>>>\n\n'
    + 'Reply with only a JSON object, no prose: {"title": "<short descriptive title>", "tags": ["<tag>", ...]}';
}
function parseTags(raw) {
  const m = String(raw || '').match(/\{[\s\S]*\}/);
  if (!m) return { title: '', tags: [], parsed: false };
  try {
    const j = JSON.parse(m[0]);
    return {
      title: typeof j.title === 'string' ? j.title.trim() : '',
      tags: (Array.isArray(j.tags) ? j.tags : []).filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()),
      cues: (Array.isArray(j.cues) ? j.cues : []).filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()),
      parsed: true,
    };
  } catch { return { title: '', tags: [], parsed: false }; }
}

/* ── memories: one per LoCoMo session and one per cue ── */
const memKey = (s, sess) => (sess.id === 'CUE' ? `${s.id}_CUE` : `c${s.conv}_${sess.id}`);
function memoriesOf(samples) {
  const out = {};
  for (const s of samples) for (const sess of s.sessions) {
    const k = memKey(s, sess);
    if (!out[k]) out[k] = { key: k, conv: s.conv, text: memText(sess) };
  }
  return out;
}

/* ── split: sha256(sample id), first byte even → dev, odd → held-out ── */
const split = (id) => (crypto.createHash('sha256').update(id).digest()[0] % 2 === 0 ? 'dev' : 'heldout');

/* ── recall with the stored plan, as locomo-plus-e2e.js productRecall but with title/tags ── */
function recall(s, plan, meta) {
  const idx = tfidf.createSearchIndex();
  for (const sess of s.sessions) {
    const m = meta(memKey(s, sess));
    tfidf.addDocument(idx, sess.id, { title: m.title, body: memText(sess), tags: m.tags, cues: m.cues || [], content: '' });
  }
  const merged = {};
  for (const q of [plan.query, ...plan.also]) for (const [id, sc] of Object.entries(tfidf.bm25Search(idx, q))) if (!(merged[id] >= sc)) merged[id] = sc;
  return Object.entries(merged).filter(([, v]) => v >= recallCli.RELEVANCE_FLOOR)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1)).slice(0, plan.all ? recallCli.ALL_MAX : 10).map(([id]) => id);
}

/* ── stats ── */
function mulberry32(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** pairs: [[a(0|1), b(0|1)]] → mean(b - a) with paired bootstrap 95% CI and exact McNemar p. */
function pairedDiff(pairs, iters = 10000) {
  const n = pairs.length; if (!n) return null;
  const d = pairs.map(([a, b]) => b - a); const mean = d.reduce((x, y) => x + y, 0) / n;
  const rnd = mulberry32(20261208); const bs = [];
  for (let i = 0; i < iters; i++) { let t = 0; for (let j = 0; j < n; j++) t += d[Math.floor(rnd() * n)]; bs.push(t / n); }
  bs.sort((x, y) => x - y);
  const b01 = pairs.filter(([a, b]) => !a && b).length, b10 = pairs.filter(([a, b]) => a && !b).length;
  const k = Math.min(b01, b10), m = b01 + b10; let p = 0;
  const lc = (nn, kk) => { let r = 0; for (let i = 1; i <= kk; i++) r += Math.log(nn - kk + i) - Math.log(i); return r; };
  for (let i = 0; i <= k; i++) p += Math.exp(lc(m, i) - m * Math.LN2);
  return { n, diff_pts: +(mean * 100).toFixed(2), ci95_pts: [+(bs[Math.floor(iters * 0.025)] * 100).toFixed(2), +(bs[Math.floor(iters * 0.975)] * 100).toFixed(2)], gained: b01, lost: b10, mcnemar_p: m ? +Math.min(1, 2 * p).toFixed(4) : 1 };
}
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (x) => (x === null ? null : +(x * 100).toFixed(1));

/* ── tag storage: one jsonl per arm, keyed by memory key ── */
const tagFile = (arm) => path.join(OUT_DIR, `tags-${arm}.jsonl`);
const stateFile = path.join(OUT_DIR, 'batch-state.json');
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const loadTags = (arm) => Object.fromEntries(readJsonl(tagFile(arm)).map((r) => [r.key, r]));
const spent = () => TAGGED_ARMS.reduce((t, a) => t + readJsonl(tagFile(a)).reduce((s, r) => s + api.cost(r.usage) * 0.5, 0), 0);

function estimate(items) {
  return items.reduce((t, i) => t + (i.prompt.length / 3.3) * api.PRICE.input + 120 * api.PRICE.output, 0) * 0.5;
}

async function runTagging(mems) {
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf-8')) : { batches: [] };
  const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  const have = Object.fromEntries(TAGGED_ARMS.map((a) => [a, loadTags(a)]));
  const store = (r) => {
    const [arm, key] = r.custom_id.split('__');
    if (have[arm][key]) return;
    const p = parseTags(r.text);
    have[arm][key] = { key, ...p, raw: r.text, stop_reason: r.stop_reason, usage: r.usage };
    fs.appendFileSync(tagFile(arm), JSON.stringify(have[arm][key]) + '\n');
  };
  const collect = async (b) => {
    let info;
    for (;;) {
      info = await api.getBatch(b.id); const c = info.request_counts || {};
      console.log(`  batch ${b.id}: ${info.processing_status} — ${c.succeeded || 0} ok, ${c.errored || 0} err, ${c.processing || 0} processing`);
      if (info.processing_status === 'ended') break;
      await api.sleep(POLL_MS);
    }
    for (const r of await api.batchResults(info)) { if (r.ok) store(r); else console.log(`  ${r.custom_id}: ${r.error}`); }
    b.collected = true; save();
  };
  for (const b of state.batches.filter((x) => !x.collected)) await collect(b);
  for (let round = 0; round < 3; round++) {
    const todo = [];
    for (const arm of TAGGED_ARMS) for (const m of Object.values(mems)) if (!have[arm][m.key]) todo.push({ id: `${arm}__${m.key}`, prompt: tagPrompt(arm, m.text) });
    if (!todo.length) return true;
    const est = estimate(todo); const sofar = spent();
    console.log(`[tag] ${todo.length} request(s), est. $${est.toFixed(2)} batch (spent so far $${sofar.toFixed(2)}, cap $${MAX_USD})`);
    if (sofar + est > MAX_USD) { console.log(`[tag] would exceed --max-usd ${MAX_USD}; stopping.`); return false; }
    const res = await api.createBatch(todo.map((i) => ({ custom_id: i.id, params: api.batchParams(i.prompt, TAG_MAX_TOKENS) })));
    const b = { id: res.id, n: todo.length, submitted_at: new Date().toISOString(), collected: false };
    state.batches.push(b); save();
    console.log(`  submitted batch ${res.id} with ${todo.length} requests`);
    await api.sleep(POLL_MS);
    await collect(b);
  }
  return TAGGED_ARMS.every((a) => Object.keys(mems).every((k) => have[a][k]));
}

/* ── graph growth: findTagOverlaps (bin/memorize.js) over all memories in one brain ── */
let GOLD_PAIRS = null; // session pairs a LoCoMo multi-hop question needs together: they should be linked
function graphStats(mems, meta) {
  const keys = Object.keys(mems); let edges = 0, cross = 0, goldHit = 0;
  const tagsOf = keys.map((k) => new Set(meta(k).tags));
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    if (tagsOf[i].size < 2 || tagsOf[j].size < 2) continue;
    let shared = 0; for (const t of tagsOf[i]) if (tagsOf[j].has(t)) shared++;
    if (shared >= 2) { edges++; if (mems[keys[i]].conv !== mems[keys[j]].conv) cross++; if (GOLD_PAIRS.has([keys[i], keys[j]].sort().join('|'))) goldHit++; }
  }
  return { memories: keys.length, tag_overlap_edges: edges, edges_per_memory: +((2 * edges) / keys.length).toFixed(2), cross_conversation_share: edges ? +(cross / edges).toFixed(3) : 0, multihop_pairs_linked: +(goldHit / GOLD_PAIRS.size).toFixed(3), multihop_pairs: GOLD_PAIRS.size };
}

/** How concentrated tags are: a tag on many memories links them all (and may be copied from the guidance). */
const V1_EXAMPLE_TAGS = ['road trip', 'vacation planning', 'long drive', 'moving house', 'weekend away', 'vet', 'add a server', 'cloud backend'];
function tagSpread(T) {
  const c = {}; for (const t of T) for (const x of new Set([...t.tags, ...(t.cues || [])].map((y) => y.toLowerCase()))) c[x] = (c[x] || 0) + 1;
  const occ = Object.values(c).reduce((a, b) => a + b, 0);
  return {
    distinct_tags: Object.keys(c).length,
    share_on_tags_used_20plus: +(Object.values(c).filter((n) => n >= 20).reduce((a, b) => a + b, 0) / occ).toFixed(3),
    top_tags: Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 10),
    v1_example_tags: Object.fromEntries(V1_EXAMPLE_TAGS.map((x) => [x, c[x] || 0])),
  };
}

function analyse(samples, mems) {
  const plansRaw = Object.fromEntries(readJsonl(PLAN_FILE).map((r) => [r.id, r]));
  const base = Object.fromEntries(readJsonl(BASE_FILE).map((r) => [r.id, r]));
  const tags = Object.fromEntries(TAGGED_ARMS.map((a) => [a, loadTags(a)]));
  const dehy = (t) => t.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const metas = {
    baseline: () => ({ title: '', tags: [] }),
    control: (k) => ({ title: tags.control[k].title, tags: tags.control[k].tags }),
    'control-dehyphenated': (k) => ({ title: tags.control[k].title, tags: tags.control[k].tags.map(dehy) }),
    treatment: (k) => ({ title: tags.treatment[k].title, tags: tags.treatment[k].tags }),
    'treatment-v2': (k) => ({ title: tags['treatment-v2'][k].title, tags: tags['treatment-v2'][k].tags }),
    // cues feed search only (src/tfidf.js); graphStats reads `tags`, so cues never link
    'treatment-split': (k) => ({ title: tags['treatment-split'][k].title, tags: tags['treatment-split'][k].tags, cues: (tags['treatment-split'][k].cues || []).slice(0, 12) }),
    'treatment-split2': (k) => ({ title: tags['treatment-split2'][k].title, tags: tags['treatment-split2'][k].tags, cues: (tags['treatment-split2'][k].cues || []).slice(0, 12) }),
  };
  const missing = TAGGED_ARMS.flatMap((a) => Object.keys(mems).filter((k) => !tags[a][k]).map((k) => `${a}:${k}`));
  if (missing.length) throw new Error(`${missing.length} memories untagged (e.g. ${missing.slice(0, 3).join(', ')}); run --tag first`);

  GOLD_PAIRS = new Set();
  for (const s of samples) if (s.category === 'multi-hop' && s.evSessions.length >= 2)
    for (let i = 0; i < s.evSessions.length; i++) for (let j = i + 1; j < s.evSessions.length; j++)
      GOLD_PAIRS.add([`c${s.conv}_${s.evSessions[i]}`, `c${s.conv}_${s.evSessions[j]}`].sort().join('|'));
  const rows = {}; const arms = Object.keys(metas);
  for (const arm of arms) {
    rows[arm] = samples.map((s) => {
      const plan = parsePlan(plansRaw[s.id].text, s);
      const retrieved = recall(s, plan, metas[arm]);
      return { id: s.id, category: s.category, relation: s.relation, split: s.category === 'Cognitive' ? split(s.id) : undefined, retrieved, hit: s.evSessions.length ? (s.evSessions.every((id) => retrieved.includes(id)) ? 1 : 0) : null };
    });
    fs.writeFileSync(path.join(OUT_DIR, `recall-${arm}.jsonl`), rows[arm].map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  // the baseline arm must reproduce the stored 0.10.0 retrievals exactly
  const mismatch = rows.baseline.filter((r) => base[r.id] && JSON.stringify(base[r.id].retrieved) !== JSON.stringify(r.retrieved)).length;

  const cogStats = (rs) => ({
    n: rs.length, cue_recall: pct(avg(rs.map((r) => r.hit))),
    by_relation: Object.fromEntries(['causal', 'state', 'goal', 'value'].map((k) => [k, pct(avg(rs.filter((r) => r.relation === k).map((r) => r.hit)))])),
  });
  const per = {};
  for (const arm of arms) {
    const R = rows[arm]; const cog = R.filter((r) => r.category === 'Cognitive'); const loc = R.filter((r) => r.category !== 'Cognitive');
    per[arm] = {
      cognitive_heldout: cogStats(cog.filter((r) => r.split === 'heldout')),
      cognitive_dev: cogStats(cog.filter((r) => r.split === 'dev')),
      cognitive_all: cogStats(cog),
      locomo_evidence_recall: Object.fromEntries(['single-hop', 'multi-hop', 'temporal', 'common-sense', 'adversarial'].map((c) => [c, pct(avg(loc.filter((r) => r.category === c && r.hit !== null).map((r) => r.hit)))])),
      retrieved_mean: +avg(R.map((r) => r.retrieved.length)).toFixed(2),
      graph: graphStats(mems, metas[arm]),
    };
    if (arm !== 'baseline') {
      const T = Object.values(mems).map((m) => metas[arm](m.key));
      per[arm].tags = {
        mean_per_memory: +avg(T.map((t) => t.tags.length)).toFixed(2),
        mean_cues_per_memory: +avg(T.map((t) => (t.cues || []).length)).toFixed(2),
        hyphenated_share: +avg(T.flatMap((t) => t.tags.map((x) => (/[-_]/.test(x) ? 1 : 0)))).toFixed(3),
        mean_tag_chars: +avg(T.map((t) => JSON.stringify(t.tags).length)).toFixed(1),
        est_added_tokens_per_memorize: +(avg(T.map((t) => JSON.stringify(t.tags).length + (t.cues ? JSON.stringify(t.cues).length : 0))) / 4).toFixed(1),
        ...tagSpread(T),
      };
    }
  }
  const pairs = (a, b, filt) => {
    const A = Object.fromEntries(rows[a].map((r) => [r.id, r]));
    return rows[b].filter((r) => filt(r) && r.hit !== null).map((r) => [A[r.id].hit, r.hit]);
  };
  const cmp = (a, b) => ({
    heldout: pairedDiff(pairs(a, b, (r) => r.split === 'heldout')),
    dev: pairedDiff(pairs(a, b, (r) => r.split === 'dev')),
    all_cognitive: pairedDiff(pairs(a, b, (r) => r.category === 'Cognitive')),
  });
  const comparisons = {
    'treatment_vs_control': cmp('control', 'treatment'),
    'treatment_vs_control-dehyphenated': cmp('control-dehyphenated', 'treatment'),
    'control_vs_baseline': cmp('baseline', 'control'),
    'treatment_vs_baseline': cmp('baseline', 'treatment'),
    'treatment-v2_vs_control': cmp('control', 'treatment-v2'),
    'treatment-v2_vs_treatment': cmp('treatment', 'treatment-v2'),
    'treatment-split_vs_control': cmp('control', 'treatment-split'),
    'treatment-split_vs_treatment': cmp('treatment', 'treatment-split'),
    'treatment-split2_vs_control': cmp('control', 'treatment-split2'),
    'treatment-split2_vs_split': cmp('treatment-split', 'treatment-split2'),
  };
  const h = comparisons.treatment_vs_control.heldout;
  const locOk = Object.entries(per.treatment.locomo_evidence_recall).every(([c, v]) => v >= per.control.locomo_evidence_recall[c] - 1);
  const widthOk = per.treatment.retrieved_mean <= per.control.retrieved_mean * 1.10;
  const summary = {
    eval: 'cue-tagging (write-time anticipatory tags)', model: api.MODEL, plans: 'full-v0.10.plan.jsonl (replayed, no new plan calls)',
    baseline_reproduces_0_10_0: mismatch === 0, baseline_mismatches: mismatch,
    preregistered_threshold: 'held-out cue recall +5.0 pts over control, paired 95% CI lower bound > 0; LoCoMo evidence recall within 1 pt of control per category; retrieved mean ≤ +10%',
    verdict: { cue_gain_ok: !!h && h.diff_pts >= 5 && h.ci95_pts[0] > 0, locomo_ok: locOk, width_ok: widthOk },
    arms: per, comparisons,
    tagging_usd: +spent().toFixed(3),
    unparsed_tags: Object.fromEntries(TAGGED_ARMS.map((a) => [a, Object.values(tags[a]).filter((r) => !r.parsed).length])),
    caveats: [
      'one LoCoMo session (many topics) = one memory, as in locomo-plus-e2e.js; a real memorize stores one distilled fact, so absolute gains may not transfer',
      'cues are short documents, which BM25 length normalization favours when tags are added',
      'the pinned tier is not simulated: the "values become pinned preferences" half of the change is not measured here',
    ],
  };
  summary.verdict.ship = summary.verdict.cue_gain_ok && locOk && widthOk;
  const h2 = comparisons['treatment-v2_vs_control'].heldout;
  summary.verdict_v2_posthoc = {
    cue_gain_ok: !!h2 && h2.diff_pts >= 5 && h2.ci95_pts[0] > 0,
    locomo_ok: Object.entries(per['treatment-v2'].locomo_evidence_recall).every(([c, v]) => v >= per.control.locomo_evidence_recall[c] - 1),
    width_ok: per['treatment-v2'].retrieved_mean <= per.control.retrieved_mean * 1.10,
  };
  const h3 = comparisons['treatment-split_vs_control'].heldout;
  summary.verdict_split_posthoc = {
    cue_gain_ok: !!h3 && h3.diff_pts >= 5 && h3.ci95_pts[0] > 0,
    locomo_ok: Object.entries(per['treatment-split'].locomo_evidence_recall).every(([c, v]) => v >= per.control.locomo_evidence_recall[c] - 1),
    width_ok: per['treatment-split'].retrieved_mean <= per.control.retrieved_mean * 1.10,
  };
  const g1 = per['treatment-split'].graph; const g2 = per['treatment-split2'].graph;
  summary.verdict_split2_posthoc = {
    cue_recall_within_2_of_split: per['treatment-split2'].cognitive_heldout.cue_recall >= per['treatment-split'].cognitive_heldout.cue_recall - 2,
    locomo_ok: Object.entries(per['treatment-split2'].locomo_evidence_recall).every(([c, v]) => v >= per.control.locomo_evidence_recall[c] - 1),
    links_better: g2.multihop_pairs_linked > g1.multihop_pairs_linked && g2.cross_conversation_share < g1.cross_conversation_share,
  };
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

/* ── answer + judge (held-out Cognitive half), one generic resumable batch phase ── */
async function batchPhase(name, items, maxTokens, cap) {
  const f = path.join(OUT_DIR, `${name}.jsonl`);
  const have = Object.fromEntries(readJsonl(f).map((r) => [r.id, r]));
  const todo = items.filter((i) => !have[i.id]);
  if (todo.length) {
    const est = todo.reduce((t, i) => t + (i.prompt.length / 3.3) * 1.18 * api.PRICE.input + maxTokens * 0.4 * api.PRICE.output, 0) * 0.5;
    console.log(`[${name}] ${todo.length} request(s), est. $${est.toFixed(2)} batch (cap for this phase $${cap.toFixed(2)})`);
    if (est > cap) { console.log(`[${name}] over cap; stopping.`); return null; }
    const st = path.join(OUT_DIR, `${name}.batch.json`);
    let b = fs.existsSync(st) ? JSON.parse(fs.readFileSync(st, 'utf-8')) : null;
    if (!b) { const res = await api.createBatch(todo.map((i) => ({ custom_id: i.id, params: api.batchParams(i.prompt, maxTokens) }))); b = { id: res.id }; fs.writeFileSync(st, JSON.stringify(b)); console.log(`  submitted ${res.id}`); }
    let info;
    for (;;) { info = await api.getBatch(b.id); const c = info.request_counts || {}; console.log(`  [${name}] ${info.processing_status} — ${c.succeeded || 0} ok, ${c.errored || 0} err`); if (info.processing_status === 'ended') break; await api.sleep(POLL_MS); }
    for (const r of await api.batchResults(info)) if (r.ok && !have[r.custom_id]) { have[r.custom_id] = { id: r.custom_id, text: r.text, stop_reason: r.stop_reason, usage: r.usage }; fs.appendFileSync(f, JSON.stringify(have[r.custom_id]) + '\n'); }
    fs.rmSync(st);
  }
  return have;
}

async function judgeArm(samples, arm, cap) {
  const rec = Object.fromEntries(readJsonl(path.join(OUT_DIR, `recall-${arm}.jsonl`)).map((r) => [r.id, r]));
  if (!Object.keys(rec).length) throw new Error(`no recall-${arm}.jsonl; run the analysis first`);
  const S = samples.filter((s) => s.category === 'Cognitive' && split(s.id) === 'heldout');
  const P = S.map((s) => ({ s, ...promptFromIds(s, rec[s.id].retrieved) }));
  if (flag('dry-run')) {
    const inTok = P.reduce((t, p) => t + p.prompt.length / 3.3 * 1.18, 0);
    const est = (inTok * api.PRICE.input + P.length * 300 * api.PRICE.output + P.length * (900 * api.PRICE.input + 60 * api.PRICE.output)) * 0.5;
    console.log(`judge ${arm}: ${P.length} held-out samples, answer input ≈ ${(inTok / 1e6).toFixed(2)}M tok, est. ≈ $${est.toFixed(2)} batch (answer + judge)`);
    return;
  }
  const ans = await batchPhase(`judge-${arm}.answer`, P.map((p) => ({ id: p.s.id, prompt: p.prompt })), 1024, cap);
  if (!ans || S.some((s) => !ans[s.id])) return;
  const jd = await batchPhase(`judge-${arm}.judge`, S.map((s) => ({ id: s.id, prompt: judgePrompt(s, ans[s.id].text) })), 512, cap);
  if (!jd || S.some((s) => !jd[s.id])) return;
  const base = Object.fromEntries(readJsonl(BASE_FILE).map((r) => [r.id, r]));
  const rows = S.map((s) => { const label = parseJudge(jd[s.id].text).toLowerCase(); return { id: s.id, relation: s.relation, cue_recalled: rec[s.id].hit, label, score: SCORE[label] || 0, baseline_score: base[s.id].score, baseline_cue_recalled: base[s.id].recall_all ? 1 : 0, prediction: ans[s.id].text }; });
  fs.writeFileSync(path.join(OUT_DIR, `judge-${arm}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const usd = ['answer', 'judge'].reduce((t, ph) => t + readJsonl(path.join(OUT_DIR, `judge-${arm}.${ph}.jsonl`)).reduce((u, r) => u + api.cost(r.usage) * 0.5, 0), 0);
  const out = {
    arm, n: rows.length, split: 'held-out Cognitive half', judge: api.MODEL,
    score: pct(avg(rows.map((r) => r.score))), baseline_score_same_samples: pct(avg(rows.map((r) => r.baseline_score))),
    paired_vs_baseline: pairedDiff(rows.map((r) => [r.baseline_score, r.score])),
    by_relation: Object.fromEntries(['causal', 'state', 'goal', 'value'].map((k) => { const x = rows.filter((r) => r.relation === k); return [k, { n: x.length, score: pct(avg(x.map((r) => r.score))), baseline: pct(avg(x.map((r) => r.baseline_score))) }]; })),
    score_when_cue_recalled: pct(avg(rows.filter((r) => r.cue_recalled).map((r) => r.score))),
    score_when_cue_missed: pct(avg(rows.filter((r) => !r.cue_recalled).map((r) => r.score))),
    truncated_answers: Object.values(ans).filter((r) => r.stop_reason === 'max_tokens').length,
    usd: +usd.toFixed(3),
  };
  fs.writeFileSync(path.join(OUT_DIR, `judge-${arm}.summary.json`), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const samples = loadSamples();
  const mems = memoriesOf(samples);
  const n = Object.keys(mems).length;
  console.log(`cue-tagging | ${samples.length} samples | ${n} memories (${Object.keys(mems).filter((k) => k.endsWith('_CUE')).length} cues) | arms ${TAGGED_ARMS.join(', ')}`);
  if (opt('judge')) return judgeArm(samples, opt('judge'), MAX_USD);
  if (flag('dry-run')) {
    const items = TAGGED_ARMS.flatMap((a) => Object.values(mems).map((m) => ({ prompt: tagPrompt(a, m.text) })));
    const inTok = items.reduce((t, i) => t + i.prompt.length / 3.3, 0);
    console.log(`tagging: ${items.length} requests, input ≈ ${(inTok / 1e6).toFixed(2)}M tok, output ≈ ${(items.length * 120 / 1e6).toFixed(2)}M tok`);
    console.log(`est. ≈ $${(estimate(items) * 2).toFixed(2)} standard, $${estimate(items).toFixed(2)} batch (output budgeted at 120 tok/request; cap ${TAG_MAX_TOKENS})`);
    const nCount = Number(opt('count', 0));
    if (nCount) {
      let real = 0, e = 0; const step = Math.max(1, Math.floor(items.length / nCount));
      for (let i = 0; i < items.length && i / step < nCount; i += step) { real += await api.countTokens(items[i].prompt); e += items[i].prompt.length / 3.3; }
      console.log(`count_tokens sample: real/est ratio ${(real / e).toFixed(2)}`);
    }
    return;
  }
  if (flag('tag')) { if (!(await runTagging(mems))) return; }
  analyse(samples, mems);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { parseTags, split, pairedDiff };
