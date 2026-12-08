#!/usr/bin/env node
/**
 * Free (no LLM) LongMemEval-S retrieval sweep: how often Brain's BM25 puts
 * EVERY evidence session of a question in the top-k. This is the number that
 * bounds end-to-end accuracy on counting / multi-session questions.
 *
 *   node harness/e2e/lme-recall-sweep.js            # table over k = 5,10,15,20,30
 *   node harness/e2e/lme-recall-sweep.js --json     # machine-readable, for before/after diffs
 *
 * Abstention (_abs) questions are excluded: their evidence is not answerable.
 */
const fs = require('fs');
const path = require('path');
const { instanceToCase, brainBm25 } = require('../longmemeval');

const KS = [5, 10, 15, 20, 30];
const DATA = process.env.LONGMEMEVAL_PATH || path.join(__dirname, '..', '..', 'data', 'longmemeval_s_cleaned.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf-8')).filter((q) => !String(q.question_id).includes('_abs'));

const hits = {}; const n = {};
for (const q of data) {
  const c = instanceToCase(q);
  const ranked = brainBm25.retrieve(c.corpus, c.query, { top: Math.max(...KS) }).map((r) => r.id);
  for (const t of [q.question_type, 'ALL']) {
    n[t] = (n[t] || 0) + 1;
    hits[t] = hits[t] || Object.fromEntries(KS.map((k) => [k, 0]));
    for (const k of KS) if (q.answer_session_ids.every((id) => ranked.slice(0, k).includes(id))) hits[t][k]++;
  }
}
const out = Object.fromEntries(Object.keys(n).map((t) => [t, { n: n[t], ...Object.fromEntries(KS.map((k) => [`all@${k}`, +(hits[t][k] / n[t]).toFixed(4)])) }]));
if (process.argv.includes('--json')) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }
console.log('type'.padEnd(28) + 'n'.padStart(5) + KS.map((k) => `all@${k}`.padStart(9)).join(''));
for (const [t, r] of Object.entries(out)) console.log(t.padEnd(28) + String(r.n).padStart(5) + KS.map((k) => `${(r[`all@${k}`] * 100).toFixed(1)}%`.padStart(9)).join(''));
