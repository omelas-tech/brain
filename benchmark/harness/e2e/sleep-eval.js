#!/usr/bin/env node
/**
 * Sleep A/B: does a maintenance cycle change what recall returns?
 *
 * DRAFT, NOT RUN. The plan is in PREREGISTRATION.md ("Sleep A/B"). No paid arm
 * of this harness has been executed; see `runSleepAgent` below.
 *
 * Unlike the other e2e harnesses, which rank an in-memory BM25 index, this one
 * builds a real brain directory per LoCoMo conversation (one session = one
 * memory, dated, with the stored title/tags/cues of the cue-tagging run) and
 * recalls through bin/recall.js, so strength, decay, supersession and archival
 * all take part. Sleep rewrites, merges and archives memories, so the evidence
 * ids of the dataset stop existing; scoring therefore follows lineage
 * (`derived_from`) and checks whether the words of the gold answer are still in
 * what recall returns.
 *
 * Arms (each a copy of the control brains with one treatment applied):
 *   control       no maintenance
 *   review-auto   every proposal of the deterministic `brain review` applied
 *                 (forget duplicates and faded, supersede candidates). Free.
 *   sleep-agent   one headless /brain:sleep cycle run by Claude Code with every
 *                 approval answered "approve all". PAID. Never run by default.
 *
 * Measurement replays the stored recall plans of the 0.10.0 LoCoMo-Plus run, so
 * it makes no model call: the only paid step is the sleep cycle itself.
 *
 *   node harness/e2e/sleep-eval.js --build [--aging aged|fresh] [--conv 0,1]   # free
 *   node harness/e2e/sleep-eval.js --arm review-auto                            # free
 *   node harness/e2e/sleep-eval.js --arm sleep-agent --dry-run                  # free: command + estimate
 *   node harness/e2e/sleep-eval.js --arm sleep-agent --paid --max-usd 15        # PAID (resumes per brain)
 *   node harness/e2e/sleep-eval.js                                              # free: score all arms
 *
 * Brains hold LoCoMo text, so they live under data/ (ignored); results/ gets
 * ids and numbers only.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const installer = require('../../../src/installer');
const indexManager = require('../../../src/index-manager');
const tfidf = require('../../../src/tfidf');
const recallCli = require('../../../bin/recall');
const { computeReview } = require('../../../src/review');
const { computeDecayedStrength } = require('../../../src/scorer');
const { seedMemories } = require('../seeder');

const BENCH = path.join(__dirname, '..', '..');
const BRAIN_BIN = path.join(BENCH, '..', 'bin', 'brain.js');
const SLEEP_MD = path.join(BENCH, '..', 'commands', 'brain', 'sleep.md');
const PREREG = path.join(BENCH, 'PREREGISTRATION.md');
const DAY = 86400000;
const brainOf = (homeDir) => path.join(homeDir, '.brain');
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Run `fn` with BRAIN_DIR pointing at this brain, so no product helper can fall back to the real ~/.brain. */
function withBrain(homeDir, fn) {
  const prev = process.env.BRAIN_DIR;
  process.env.BRAIN_DIR = brainOf(homeDir);
  try { return fn(); } finally { if (prev === undefined) delete process.env.BRAIN_DIR; else process.env.BRAIN_DIR = prev; }
}
/** The brain CLI against one isolated brain (HOME and BRAIN_DIR both point inside it). */
function brainCli(homeDir, args) {
  return execFileSync('node', [BRAIN_BIN, ...args], {
    cwd: homeDir, env: { ...process.env, HOME: homeDir, BRAIN_DIR: brainOf(homeDir) }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/* ── build ── */

/** Create a brain at homeDir/.brain holding `memories` (seeder shape, plus optional `cues`). */
function buildBrain(homeDir, memories) {
  fs.mkdirSync(homeDir, { recursive: true });
  installer.initializeBrain(homeDir);
  seedMemories(homeDir, memories);
  const index = indexManager.readIndex(homeDir);
  for (const m of memories) Object.assign(index.memories[m.id], { title: m.title || '', ...(m.cues && m.cues.length ? { cues: m.cues } : {}) });
  indexManager.writeIndex(index, homeDir);
}

const memId = (conv, sessId) => `mem_lc_c${conv}_${sessId}`;

/**
 * LoCoMo's 10 conversations as memories, and its 1,986 questions with their stored recall plans.
 * aging 'aged': every session keeps its distance to the others and the last one lands 7 days
 * before `now` (where build_conv.py puts a query); 'fresh': all written in the minutes before `now`.
 */
function locomoCorpus({ aging = 'aged', now = Date.now(), metaFile, planFile }) {
  const { loadSamples, parsePlan, memText } = require('./locomo-plus-e2e');
  const samples = loadSamples().filter((s) => s.category !== 'Cognitive');
  const meta = Object.fromEntries(readJsonl(metaFile).map((r) => [r.key, r]));
  const plans = Object.fromEntries(readJsonl(planFile).map((r) => [r.id, r]));
  const convs = {};
  for (const s of samples) {
    if (convs[s.conv]) continue;
    const shift = now - 7 * DAY - Math.max(...s.sessions.map((x) => x.t));
    convs[s.conv] = s.sessions.map((sess, k) => {
      const m = meta[`c${s.conv}_${sess.id}`] || {};
      const at = new Date(aging === 'fresh' ? now - (s.sessions.length - k) * 60000 : sess.t + shift).toISOString();
      const title = m.title || '';
      return {
        id: memId(s.conv, sess.id), type: 'experience', cognitive_type: 'episodic', title,
        content: `${title ? `# ${title}\n\n` : ''}Session date: ${sess.date}\n\n${memText(sess)}`,
        path: `social/conversations/c${s.conv}_${sess.id}.md`,
        strength: 0.75, decay_rate: 0.985, salience: 0.5, confidence: 0.8, // the product's defaults for `experience`
        tags: m.tags || [], cues: m.cues || [], created: at, last_accessed: at, access_count: 0,
        encoding_context: { project: `locomo-c${s.conv}`, topics: [], task_type: 'conversation' },
      };
    });
  }
  const questions = samples.map((s) => ({
    id: s.id, conv: s.conv, category: s.category, gold: s.gold,
    plan: parsePlan(plans[s.id] ? plans[s.id].text : '', s), evidence: s.evSessions.map((id) => memId(s.conv, id)),
  }));
  return { convs, questions };
}

/* ── arms ── */

/** Apply every proposal `brain review` makes, until it has none left. Returns what was applied. */
function applyReviewAuto(homeDir, { maxRounds = 40 } = {}) {
  const applied = { forget: 0, supersede: 0, failed: 0, rounds: 0 };
  const seen = new Set();
  for (; applied.rounds < maxRounds; applied.rounds++) {
    const r = withBrain(homeDir, () => computeReview(brainOf(homeDir), indexManager.readIndex(homeDir), indexManager.readConfig(homeDir)));
    const cmds = [...r.duplicates.items.flatMap((d) => d.apply), ...r.supersession_candidates.items.map((s) => s.apply), ...r.faded.items.map((f) => f.apply)]
      .filter((c) => !seen.has(c));
    if (!cmds.length) break;
    for (const c of cmds) {
      seen.add(c);
      const [, verb, ...rest] = c.split(/\s+/);
      try { brainCli(homeDir, [verb, ...rest]); applied[verb] = (applied[verb] || 0) + 1; } catch { applied.failed++; }
    }
  }
  return applied;
}

/** The registered wording put in front of sleep.md, read verbatim from the pre-registration. */
function sleepPreamble() {
  const md = fs.readFileSync(PREREG, 'utf-8');
  const a = md.indexOf('<!-- SLEEP-AB-PREAMBLE-START -->'); const b = md.indexOf('<!-- SLEEP-AB-PREAMBLE-END -->');
  if (a < 0 || b < 0) throw new Error(`sleep preamble not found in ${PREREG}`);
  return md.slice(md.indexOf('\n', a) + 1, b).trim();
}

/**
 * Low and high dollar estimate for one headless sleep cycle. Nothing here is measured on a
 * benchmark brain: every input is an assumption, printed with the estimate.
 */
function estimateSleepCost(contentTok, promptTok) {
  const { PRICE } = require('./anthropic'); // Sonnet 5.5: $2 in, $10 out, $0.10 cache read per MTok (as recorded in this repo)
  const CACHE_WRITE = PRICE.input * 1.25; // not recorded in this repo: list-price convention, to be confirmed
  const HOST = 30000; // Claude Code's own system prompt and tools (figure from harness/agents/claude.js)
  const one = ({ calls, readFactor, outTok }) => {
    const fresh = HOST + promptTok + contentTok * readFactor + outTok; // tokens that enter the context once
    const cacheRead = calls * (HOST + promptTok + (contentTok * readFactor + outTok) / 2); // context re-read each call, growing linearly
    return { calls, fresh_tokens: Math.round(fresh), cache_read_tokens: Math.round(cacheRead), output_tokens: outTok, usd: +(fresh * CACHE_WRITE + cacheRead * PRICE.cacheRead + outTok * PRICE.output).toFixed(2) };
  };
  return {
    low: one({ calls: 20, readFactor: 1.2, outTok: Math.round(8000 + contentTok * 0.3) }),
    high: one({ calls: 150, readFactor: 2.5, outTok: Math.round(20000 + contentTok * 1.5) }),
    assumptions: 'low: 20 calls, brain read 1.2x, output 8K + 0.3x brain; high: 150 calls, brain read 2.5x, output 20K + 1.5x brain; cache write 1.25x input (to be confirmed); 30K host prompt',
  };
}

/** The exact command a paid sleep run would execute for this brain, and its estimate. Spawns nothing. */
function sleepAgentPlan(homeDir, { model = 'claude-sonnet-5-5', maxTurns = 200, maxBudgetUsd = 3 } = {}) {
  const sleepMd = fs.readFileSync(SLEEP_MD, 'utf-8');
  const body = sleepMd.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').split('$ARGUMENTS').join('(none: the whole brain)');
  const prompt = `${sleepPreamble()}\n\n${body}`;
  const index = indexManager.readIndex(homeDir) || { memories: {} };
  const chars = Object.values(index.memories).reduce((t, e) => { try { return t + fs.statSync(path.join(brainOf(homeDir), e.path)).size; } catch { return t; } }, 0);
  return {
    command: 'claude',
    args: ['-p', prompt, '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--model', model, '--max-turns', String(maxTurns), '--max-budget-usd', String(maxBudgetUsd)],
    cwd: homeDir, env: { HOME: homeDir, BRAIN_DIR: brainOf(homeDir), PATH: `${path.join(homeDir, '.bench-bin')}:$PATH` },
    model, sleep_md_sha256: sha(sleepMd), prompt_sha256: sha(prompt),
    brain_tokens_est: Math.round(chars / 3.3), prompt_tokens_est: Math.round(prompt.length / 3.3),
    estimate: estimateSleepCost(chars / 3.3, prompt.length / 3.3),
  };
}

/**
 * PAID, and never executed so far: written from harness/agents/claude.js, not tested.
 * Runs one sleep cycle with Claude Code in the brain's own HOME. Refuses without `paid: true`.
 */
function runSleepAgent(homeDir, opts = {}) {
  if (opts.paid !== true) throw new Error('runSleepAgent makes paid model calls; pass { paid: true } (CLI: --paid --max-usd N)');
  const plan = sleepAgentPlan(homeDir, opts);
  const bin = path.join(homeDir, '.bench-bin');
  fs.mkdirSync(bin, { recursive: true }); // `brain` on PATH = this checkout, so sleep.md's CLI steps work
  fs.writeFileSync(path.join(bin, 'brain'), `#!/bin/sh\nexec node ${JSON.stringify(BRAIN_BIN)} "$@"\n`, { mode: 0o755 });
  const { loadEnv } = require('../env');
  const key = loadEnv().ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY;
  const t0 = Date.now();
  const r = spawnSync(plan.command, plan.args, {
    cwd: homeDir, encoding: 'utf-8', timeout: opts.timeoutMs || 3600000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, HOME: homeDir, BRAIN_DIR: brainOf(homeDir), PATH: `${bin}:${process.env.PATH}`, ...(key ? { ANTHROPIC_API_KEY: key } : {}) },
  });
  let raw = null; try { raw = JSON.parse(r.stdout); } catch { /* reported below */ }
  return {
    ok: r.status === 0 && !!raw && raw.is_error !== true, exit: r.status, time_ms: Date.now() - t0,
    usd: raw ? raw.total_cost_usd : null, usage: raw ? raw.usage : null, turns: raw ? raw.num_turns : null,
    result: raw ? String(raw.result || '').slice(0, 4000) : String(r.stderr || r.stdout || '').slice(0, 2000),
    model: plan.model, sleep_md_sha256: plan.sleep_md_sha256, prompt_sha256: plan.prompt_sha256,
  };
}

/* ── measurement ── */

const STOP = new Set('a an the of in on at to and or is was were be been for with by from as it its his her their they he she i my we our you your that this these those not no yes'.split(' '));
const tokens = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t && !STOP.has(t));

/** ids named by a `derived_from:` / `consolidated_from:` frontmatter key, inline or block list. */
function frontmatterSources(raw) {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw || ''); if (!fm) return [];
  const lines = fm[1].split(/\r?\n/); const i = lines.findIndex((l) => /^(derived_from|consolidated_from):/.test(l)); if (i < 0) return [];
  const rest = lines[i].slice(lines[i].indexOf(':') + 1).trim();
  const items = rest ? rest.replace(/^\[|\]$/g, '').split(',') : [];
  if (!rest) for (let j = i + 1; j < lines.length && /^\s*-\s+/.test(lines[j]); j++) items.push(lines[j].replace(/^\s*-\s+/, ''));
  return items.map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

/** live id → every id it stands for: itself and, through derived_from (also of archived memories), its sources. */
function lineage(homeDir) {
  const index = indexManager.readIndex(homeDir); const arch = indexManager.readArchiveIndex(homeDir) || { memories: {} };
  const direct = (id) => {
    const live = index.memories[id]; const e = live || (arch.memories || {})[id]; if (!e) return [];
    if (Array.isArray(e.derived_from)) return e.derived_from;
    if (!live || !e.path) return [];
    try { return frontmatterSources(fs.readFileSync(path.join(brainOf(homeDir), e.path), 'utf-8')); } catch { return []; }
  };
  const out = new Map();
  for (const id of Object.keys(index.memories)) {
    const seen = new Set([id]); const todo = [id];
    while (todo.length) for (const s of direct(todo.pop())) if (typeof s === 'string' && !seen.has(s)) { seen.add(s); todo.push(s); }
    out.set(id, seen);
  }
  return out;
}

function memoryText(homeDir, entry) {
  let body = '';
  try { body = fs.readFileSync(path.join(brainOf(homeDir), entry.path), 'utf-8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, ''); } catch { /* a missing file contributes nothing */ }
  return `${entry.title || ''}\n${body}`;
}

/**
 * Recall every question against one brain. questions: [{ id, conv, category, gold, plan: {query, also, all}, evidence: [ids] }].
 * Per row: ev_strict (every evidence memory returned under its own id), ev_lineage (returned itself or
 * through a memory derived from it), ev_live (still represented anywhere in the live brain), aic (every
 * word of the gold answer is in the returned text), alive (… anywhere in the live brain), ctx_chars.
 */
function scoreBrain(homeDir, questions) {
  return withBrain(homeDir, () => {
    const brainDir = brainOf(homeDir);
    const index = indexManager.readIndex(homeDir);
    // an in-place body edit does not mark the search index stale (src/tfidf.js), so always rebuild after a treatment
    tfidf.writeSearchIndex(brainDir, tfidf.rebuildIndex(brainDir, index));
    const src = lineage(homeDir);
    const text = Object.fromEntries(Object.entries(index.memories).map(([id, e]) => [id, memoryText(homeDir, e)]));
    const liveTok = new Set(tokens(Object.values(text).join('\n')));
    const liveCovered = new Set([...src.values()].flatMap((s) => [...s]));
    return questions.map((q) => {
      const res = recallCli.computeRecall({ query: q.plan.query, also: q.plan.also || [], all: !!q.plan.all, top: 10 }, homeDir);
      const ids = res.map((r) => r.id);
      const covered = new Set(ids.flatMap((id) => [...(src.get(id) || [id])]));
      const gold = [...new Set(tokens(q.gold))];
      const ctx = ids.map((id) => text[id] || '').join('\n'); const ctxTok = new Set(tokens(ctx));
      const E = q.evidence || [];
      return {
        id: q.id, conv: q.conv, category: q.category, retrieved: ids,
        ev_strict: E.length ? +E.every((e) => ids.includes(e)) : null,
        ev_lineage: E.length ? +E.every((e) => covered.has(e)) : null,
        ev_live: E.length ? +E.every((e) => liveCovered.has(e)) : null,
        aic: gold.length ? +gold.every((t) => ctxTok.has(t)) : null,
        alive: gold.length ? +gold.every((t) => liveTok.has(t)) : null,
        ctx_chars: ctx.length, superseded_in_ctx: res.filter((r) => r.superseded_by).length,
      };
    });
  });
}

/** What a brain holds, and how much of it the product's own thresholds call due for maintenance. */
function brainStats(homeDir) {
  const index = indexManager.readIndex(homeDir); const arch = indexManager.readArchiveIndex(homeDir) || { memories: {} };
  const E = Object.values(index.memories);
  const tiers = { strong: 0, moderate: 0, weak: 0, fading: 0 };
  for (const e of E) {
    const s = computeDecayedStrength(e.strength, e.decay_rate, e.last_accessed, !!(e.stable || e.pinned));
    tiers[s >= 0.6 ? 'strong' : s >= 0.3 ? 'moderate' : s >= 0.1 ? 'weak' : 'fading']++; // sleep.md Phase 1 tiers
  }
  return {
    live: E.length, archived: Object.keys(arch.memories || {}).length, superseded: E.filter((e) => e.superseded_by).length,
    derived: [...lineage(homeDir).values()].filter((s) => s.size > 1).length, tiers,
    live_chars: E.reduce((t, e) => t + memoryText(homeDir, e).length, 0),
  };
}

/** Which memories a treatment removed, added or rewrote, against the control copy of the same brain. */
function diffBrains(controlHome, armHome) {
  const A = indexManager.readIndex(controlHome).memories; const B = indexManager.readIndex(armHome).memories;
  const h = (home, e) => sha(memoryText(home, e));
  const kept = Object.keys(A).filter((id) => B[id]);
  return {
    removed: Object.keys(A).filter((id) => !B[id]).length, added: Object.keys(B).filter((id) => !A[id]).length,
    rewritten: kept.filter((id) => h(controlHome, A[id]) !== h(armHome, B[id])).length,
    restrengthened: kept.filter((id) => A[id].strength !== B[id].strength).length,
  };
}

/* ── statistics ── */

function mulberry32(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pts = (x) => (x === null ? null : +(x * 100).toFixed(2));

/**
 * Paired difference (arm − control) with a bootstrap over CONVERSATIONS, not questions: one sleep cycle
 * treats a whole brain, so its questions are not independent. items: [{ conv, a, b }] with a, b in {0,1}.
 */
function clusterPaired(items, iters = 10000, seed = 20261221) {
  if (!items.length) return null;
  const by = {}; for (const it of items) (by[it.conv] = by[it.conv] || []).push(it.b - it.a);
  const C = Object.values(by); const rnd = mulberry32(seed); const bs = [];
  for (let i = 0; i < iters; i++) { let s = 0, n = 0; for (let j = 0; j < C.length; j++) { const c = C[Math.floor(rnd() * C.length)]; for (const d of c) { s += d; n++; } } bs.push(s / n); }
  bs.sort((x, y) => x - y);
  const per = Object.fromEntries(Object.entries(by).map(([k, d]) => [k, pts(mean(d))]));
  return {
    n: items.length, clusters: C.length, control: pts(mean(items.map((i) => i.a))), arm: pts(mean(items.map((i) => i.b))),
    diff_pts: pts(mean(items.map((i) => i.b - i.a))), ci95_pts: [pts(bs[Math.floor(iters * 0.025)]), pts(bs[Math.floor(iters * 0.975)])],
    gained: items.filter((i) => !i.a && i.b).length, lost: items.filter((i) => i.a && !i.b).length,
    clusters_down: Object.values(per).filter((v) => v < 0).length, clusters_up: Object.values(per).filter((v) => v > 0).length, per_cluster_pts: per,
  };
}

/** control and arm rows (same questions) → the registered comparisons. */
function compare(control, arm) {
  const A = Object.fromEntries(control.map((r) => [r.id, r]));
  const pair = (key, filt = () => true) => arm.filter((r) => A[r.id] && A[r.id][key] !== null && r[key] !== null && filt(A[r.id], r)).map((r) => ({ conv: r.conv, category: r.category, a: A[r.id][key], b: r[key] }));
  const extractive = (c) => c.alive === 1; // the gold answer's words exist in the control brain: fixed before any treatment
  const aic = pair('aic', extractive);
  const lostRows = arm.filter((r) => A[r.id] && extractive(A[r.id]) && A[r.id].aic === 1 && r.aic === 0);
  const cats = [...new Set(arm.map((r) => r.category))].sort();
  return {
    n_questions: arm.length,
    primary_answer_in_context_single_multi_hop: clusterPaired(aic.filter((i) => i.category === 'single-hop' || i.category === 'multi-hop')),
    answer_in_context: clusterPaired(aic),
    answer_in_context_by_category: Object.fromEntries(cats.map((c) => [c, clusterPaired(aic.filter((i) => i.category === c))])),
    answer_losses: { total: lostRows.length, destroyed: lostRows.filter((r) => r.alive === 0).length, present_but_not_recalled: lostRows.filter((r) => r.alive === 1).length },
    evidence_lineage: clusterPaired(pair('ev_lineage')),
    evidence_lineage_by_category: Object.fromEntries(cats.map((c) => [c, clusterPaired(pair('ev_lineage').filter((i) => i.category === c))])),
    evidence_strict: clusterPaired(pair('ev_strict')),
    evidence_still_in_brain: clusterPaired(pair('ev_live')),
    context_chars: { control: Math.round(mean(control.map((r) => r.ctx_chars))), arm: Math.round(mean(arm.map((r) => r.ctx_chars))), ratio: +(mean(arm.map((r) => r.ctx_chars)) / Math.max(1, mean(control.map((r) => r.ctx_chars)))).toFixed(3) },
    recalled_per_query: { control: +mean(control.map((r) => r.retrieved.length)).toFixed(2), arm: +mean(arm.map((r) => r.retrieved.length)).toFixed(2) },
    same_recall_set: +(arm.filter((r) => A[r.id] && JSON.stringify(A[r.id].retrieved) === JSON.stringify(r.retrieved)).length / arm.length).toFixed(3),
  };
}

/* ── cli ── */

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n) => argv.includes(`--${n}`);
  const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const aging = opt('aging', 'aged');
  if (!['aged', 'fresh'].includes(aging)) throw new Error('--aging must be aged or fresh');
  const NAME = opt('name', `locomo10-${aging}`);
  const DATA_ROOT = path.join(BENCH, 'data', 'sleep-eval', NAME);
  const OUT_DIR = path.join(BENCH, 'results', 'sleep-eval');
  const metaFile = path.resolve(opt('meta', path.join(BENCH, 'results', 'cue-tagging', 'tags-treatment-split2.jsonl')));
  const planFile = path.join(BENCH, 'results', 'locomo-plus-e2e', 'full-v0.10.plan.jsonl');
  const only = opt('conv') ? new Set(opt('conv').split(',')) : null;
  const home = (arm, c) => path.join(DATA_ROOT, arm, `c${c}`);
  const manifestFile = path.join(DATA_ROOT, 'manifest.json');

  if (flag('build')) {
    if (fs.existsSync(path.join(DATA_ROOT, 'control'))) throw new Error(`${DATA_ROOT}/control exists; delete it or pick another --name (arms are copies of it)`);
    const now = Date.now();
    const { convs } = locomoCorpus({ aging, now, metaFile, planFile });
    for (const [c, mems] of Object.entries(convs)) { if (only && !only.has(c)) continue; buildBrain(home('control', c), mems); console.log(`c${c}: ${mems.length} memories`, JSON.stringify(brainStats(home('control', c)).tiers)); }
    fs.writeFileSync(manifestFile, JSON.stringify({ name: NAME, aging, built_at: new Date(now).toISOString(), meta_file: path.basename(metaFile), plan_file: path.basename(planFile), brain_version: require('../../../package.json').version }, null, 2));
    return;
  }
  if (!fs.existsSync(manifestFile)) throw new Error(`no brains at ${DATA_ROOT}; run --build first`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf-8'));
  const convIds = fs.readdirSync(path.join(DATA_ROOT, 'control')).filter((d) => /^c\d+$/.test(d)).map((d) => d.slice(1)).filter((c) => !only || only.has(c)).sort((a, b) => a - b);

  const arm = opt('arm');
  if (arm) {
    const base = arm.replace(/-r\d+$/, ''); // sleep-agent-r2 = a second, independent sleep run of the same brains
    if (!['review-auto', 'sleep-agent'].includes(base)) throw new Error('--arm must be review-auto or sleep-agent[-rN]');
    const logFile = path.join(OUT_DIR, `${NAME}.${arm}.treatment.jsonl`);
    const done = Object.fromEntries(readJsonl(logFile).map((r) => [r.conv, r]));
    const maxUsd = Number(opt('max-usd', 0)); let spent = Object.values(done).reduce((t, r) => t + (r.usd || 0), 0);
    if (base === 'sleep-agent' && flag('dry-run')) {
      let lo = 0, hi = 0;
      for (const c of convIds) { const p = sleepAgentPlan(home('control', c)); lo += p.estimate.low.usd; hi += p.estimate.high.usd; console.log(`c${c}: brain ≈ ${p.brain_tokens_est} tok, prompt ≈ ${p.prompt_tokens_est} tok, est. $${p.estimate.low.usd}–$${p.estimate.high.usd}`); if (c === convIds[0]) console.log(`  ${p.command} ${p.args.map((a, i) => (i === 1 ? `<prompt sha256 ${p.prompt_sha256.slice(0, 12)}, sleep.md ${p.sleep_md_sha256.slice(0, 12)}>` : a)).join(' ')}\n  ${p.estimate.assumptions}`); }
      console.log(`${convIds.length} sleep run(s): est. $${lo.toFixed(2)}–$${hi.toFixed(2)} (assumptions above; nothing was run)`);
      return;
    }
    if (base === 'sleep-agent' && !(flag('paid') && maxUsd > 0)) throw new Error('sleep-agent makes paid model calls: pass --paid --max-usd N (or --dry-run for the estimate)');
    fs.mkdirSync(OUT_DIR, { recursive: true });
    for (const c of convIds) {
      if (done[c]) continue;
      fs.rmSync(home(arm, c), { recursive: true, force: true }); // a half-treated copy from a killed run is discarded
      fs.cpSync(home('control', c), home(arm, c), { recursive: true });
      let rec;
      if (base === 'review-auto') rec = { applied: applyReviewAuto(home(arm, c)) };
      else {
        if (spent >= maxUsd) { console.log(`stopped at --max-usd ${maxUsd} ($${spent.toFixed(2)} spent)`); break; }
        rec = runSleepAgent(home(arm, c), { paid: true, maxBudgetUsd: Math.min(Number(opt('per-run-usd', 3)), maxUsd - spent) });
        spent += rec.usd || 0;
        if (!rec.ok) { console.log(`c${c}: sleep run failed (exit ${rec.exit}); not recorded, re-run to retry`); fs.appendFileSync(path.join(OUT_DIR, `${NAME}.${arm}.errors.log`), JSON.stringify({ conv: c, ...rec }) + '\n'); continue; }
      }
      const row = { conv: c, at: new Date().toISOString(), ...rec, diff: diffBrains(home('control', c), home(arm, c)) };
      fs.appendFileSync(logFile, JSON.stringify(row) + '\n');
      console.log(`c${c}: ${JSON.stringify(row.applied || { usd: row.usd, turns: row.turns })} ${JSON.stringify(row.diff)}`);
    }
    return;
  }

  // default: score every arm present
  const ageH = (Date.now() - Date.parse(manifest.built_at)) / 3600000;
  if (ageH > 24) console.log(`WARNING: brains were built ${ageH.toFixed(0)} h ago; decay runs on the real clock, so aged brains drift. The registered window is 24 h.`);
  const { questions } = locomoCorpus({ aging: manifest.aging, metaFile, planFile });
  const arms = fs.readdirSync(DATA_ROOT).filter((d) => fs.statSync(path.join(DATA_ROOT, d)).isDirectory()).sort((a, b) => (a === 'control' ? -1 : b === 'control' ? 1 : a < b ? -1 : 1));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const rows = {}; const stats = {};
  for (const a of arms) {
    const cs = convIds.filter((c) => fs.existsSync(home(a, c)));
    rows[a] = cs.flatMap((c) => scoreBrain(home(a, c), questions.filter((q) => String(q.conv) === c)));
    stats[a] = Object.fromEntries(cs.map((c) => [`c${c}`, brainStats(home(a, c))]));
    fs.writeFileSync(path.join(OUT_DIR, `${NAME}.${a}.rows.jsonl`), rows[a].map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  const published = Object.fromEntries(readJsonl(path.join(BENCH, 'results', 'locomo-plus-e2e', 'full-v0.10.jsonl')).map((r) => [r.id, r]));
  const summary = {
    eval: 'sleep A/B (retrieval only, stored plans replayed, real brain + bin/recall.js)', status: 'DRAFT — see PREREGISTRATION.md', ...manifest,
    scored_at: new Date().toISOString(), conversations: convIds.length, questions: rows.control.length,
    control: {
      answer_in_context_pct: pts(mean(rows.control.filter((r) => r.alive === 1).map((r) => r.aic))), extractive_questions: rows.control.filter((r) => r.alive === 1).length,
      evidence_all_pct: pts(mean(rows.control.filter((r) => r.ev_strict !== null).map((r) => r.ev_strict))),
      same_set_as_published_0_10_run: +(rows.control.filter((r) => published[r.id] && JSON.stringify(published[r.id].retrieved.map((s) => memId(r.conv, s)).sort()) === JSON.stringify([...r.retrieved].sort())).length / rows.control.length).toFixed(3),
    },
    arms: Object.fromEntries(arms.filter((a) => a !== 'control').map((a) => {
      const ids = new Set(rows[a].map((r) => r.id));
      return [a, { ...compare(rows.control.filter((r) => ids.has(r.id)), rows[a]), treatment: readJsonl(path.join(OUT_DIR, `${NAME}.${a}.treatment.jsonl`)).map((t) => ({ conv: t.conv, applied: t.applied, usd: t.usd, turns: t.turns, diff: t.diff })) }];
    })),
    brains: stats,
  };
  fs.writeFileSync(path.join(OUT_DIR, `${NAME}.summary.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ ...summary, brains: undefined }, null, 2));
}

if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
module.exports = { buildBrain, locomoCorpus, applyReviewAuto, sleepPreamble, estimateSleepCost, sleepAgentPlan, runSleepAgent, frontmatterSources, lineage, scoreBrain, brainStats, diffBrains, clusterPaired, compare, tokens, memId };
