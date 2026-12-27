'use strict';
/**
 * The two reports of a run: a short one for the terminal and a full one as a
 * single HTML file (no network, opens from disk).
 */

const show = (v, unit = '') => (v == null ? '–' : `${v}${unit}`);
const pad = (s, n) => String(s).padEnd(n);
const padl = (s, n) => String(s).padStart(n);

/* ─────────────────────────────── terminal ─────────────────────────────── */

function table(title, groups, sizes) {
  const names = Object.keys(groups);
  const width = Math.max(14, ...names.map((n) => n.length)) + 2;
  const lines = [`\n${title}`, `${pad('', width)}${padl('cases', 6)}${padl('all', 8)}${sizes.map((s) => padl(s, 9)).join('')}`];
  for (const name of names) {
    const g = groups[name];
    lines.push(`${pad(name, width)}${padl(g.all.cases, 6)}${padl(show(g.all.pass_rate, '%'), 8)}${sizes.map((s) => padl(g[s].cases ? show(g[s].pass_rate, '%') : '', 9)).join('')}`);
  }
  return lines.join('\n');
}

function caseDetail(row) {
  const lines = [`\n${row.pass ? 'PASS' : 'FAIL'}  ${row.id} @ ${row.size}  [${row.cat}, ${row.surface}, ${row.lang}]`];
  lines.push(`  query: ${JSON.stringify(row.query && row.query.length > 160 ? `${row.query.slice(0, 160)}…` : row.query)}${row.opts ? `  opts: ${JSON.stringify(row.opts)}` : ''}`);
  if (row.note) lines.push(`  note:  ${row.note}`);
  for (const reason of row.reasons) lines.push(`  ✗ ${reason}`);
  if (row.gate) lines.push('  (the prompt hook skips this message: no recall ran)');
  if (row.results.length) {
    lines.push(`  ${pad('#', 3)}${pad('memory', 22)}${padl('score', 7)}${padl('relev', 7)}${padl('stren', 7)}${padl('ctx', 6)}${padl('spread', 8)}  title`);
    for (const r of row.results) {
      const mark = r.noise ? '·' : (row.required.includes(r.key) ? '★' : ' ');
      lines.push(`  ${pad(r.rank, 3)}${pad(`${mark} ${r.key}`, 22)}${padl(show(r.score), 7)}${padl(show(r.relevance), 7)}${padl(show(r.strength), 7)}${padl(show(r.context), 6)}${padl(show(r.spreading), 8)}  ${String(r.title).slice(0, 60)}${r.expired ? ' [expired]' : ''}${r.superseded ? ' [superseded]' : ''}`);
    }
    lines.push('  ★ wanted   · noise (not named by the case)');
  }
  return lines.join('\n');
}

function terminal(run, diff, { verbose = false, full = false } = {}) {
  const s = run.summary;
  const o = s.overall.all;
  const out = [];
  out.push(`Recall evaluation · brain-memory ${run.engine}${run.filters ? ' · filtered run' : ''}`);
  out.push(`Brains: ${s.sizes.map((size) => `${size} ${s.brains[size].memories}`).join(' · ')} memories`);
  out.push(`\nPassed ${o.passed} of ${o.cases} (${show(o.pass_rate, '%')})`);
  out.push(`  finds what it should   recall@1 ${show(o.recall_at_1, '%')} · @3 ${show(o.recall_at_3, '%')} · @5 ${show(o.recall_at_5, '%')} · @10 ${show(o.recall_at_10, '%')} · MRR ${show(o.mrr)}`);
  out.push(`  stays quiet            ${show(o.quiet_rate, '%')} of ${o.none_cases} "nothing should come back" cases return nothing`);
  out.push(`  noise                  ${show(o.noise_per_find)} unwanted results per finding case · ${show(o.noise_per_none)} per quiet case`);

  out.push(table('By category (pass rate)', s.by_category, s.sizes));
  out.push(table('By language of the question', s.by_language, s.sizes));
  out.push(table('By surface', s.by_surface, s.sizes));

  out.push('\nIf the relevance floor were higher (now 0.05), other things equal');
  out.push(`${pad('', 10)}${padl('floor', 7)}${padl('finds lost', 14)}${padl('quiet fixed', 14)}${padl('noise removed', 16)}`);
  for (const surface of ['explicit', 'prompt']) {
    for (const row of s.floor_sweep[surface]) {
      out.push(`${pad(row === s.floor_sweep[surface][0] ? surface : '', 10)}${padl(row.floor, 7)}${padl(`${row.finds_lost}/${row.finds_passing}`, 14)}${padl(`${row.nones_fixed}/${row.nones_noisy}`, 14)}${padl(`${row.noise_removed}/${row.noise_total}`, 16)}`);
    }
  }

  out.push(`\nLatency per recall (ms): ${s.sizes.map((size) => `${size} p50 ${show(s.latency_ms[size].p50)} p95 ${show(s.latency_ms[size].p95)}`).join(' · ')}`);

  if (diff) {
    out.push(`\nAgainst the baseline (brain-memory ${diff.baseline_engine}${diff.baseline_overall ? `, ${diff.baseline_overall.pass_rate}% passed` : ''})`);
    out.push(`  regressions ${diff.regressions.length} · fixed ${diff.fixes.length} · ranked worse ${diff.rank_worse.length} · ranked better ${diff.rank_better.length} · noisier ${diff.noisier.length} · quieter ${diff.quieter.length}${diff.added.length ? ` · new ${diff.added.length}` : ''}`);
    for (const r of diff.regressions) out.push(`  ✗ ${r.key}: ${r.reasons.join('; ')}`);
    for (const r of diff.fixes) out.push(`  ✓ ${r.key} now passes`);
    if (verbose) {
      for (const r of diff.rank_worse) out.push(`  ↓ ${r.key}: ${r.moved.map((m) => `${m.memory} ${show(m.from)}→${show(m.to)}`).join(', ')}`);
      for (const r of diff.rank_better) out.push(`  ↑ ${r.key}: ${r.moved.map((m) => `${m.memory} ${show(m.from)}→${show(m.to)}`).join(', ')}`);
    }
  }

  const failing = run.rows.filter((r) => !r.pass);
  if (full) {
    for (const row of run.rows) out.push(caseDetail(row));
  } else if (verbose) {
    for (const row of failing) out.push(caseDetail(row));
  } else if (failing.length) {
    const byCase = new Map();
    for (const row of failing) byCase.set(row.id, [...(byCase.get(row.id) || []), row.size]);
    out.push(`\nFailing: ${byCase.size} cases (--verbose for reasons, --case <id> for one in full)`);
    const byCat = new Map();
    for (const row of failing) byCat.set(row.cat, new Set([...(byCat.get(row.cat) || []), row.id]));
    for (const [cat, ids] of byCat) out.push(`  ${pad(cat, 16)}${[...ids].join(', ')}`);
  }
  console.log(out.join('\n'));
}

/* ───────────────────────────────── HTML ───────────────────────────────── */

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/** Background for a rate: red at 0, clear at 100. */
function heat(rate) {
  if (rate == null) return '';
  const miss = (100 - rate) / 100;
  return ` style="background: rgba(214, 64, 69, ${(miss * 0.55).toFixed(2)})"`;
}

function matrixHtml(title, hint, groups, sizes) {
  const head = `<tr><th></th><th class="n">cases</th><th class="n">all</th>${sizes.map((s) => `<th class="n">${s}</th>`).join('')}<th class="n">recall@1</th><th class="n">recall@5</th><th class="n">MRR</th><th class="n">noise</th><th class="n">quiet</th></tr>`;
  const body = Object.entries(groups).map(([name, g]) => `<tr><th>${esc(name)}</th><td class="n">${g.all.cases}</td><td class="n"${heat(g.all.pass_rate)}>${show(g.all.pass_rate, '%')}</td>${sizes.map((s) => `<td class="n"${g[s].cases ? heat(g[s].pass_rate) : ''}>${g[s].cases ? show(g[s].pass_rate, '%') : ''}</td>`).join('')}<td class="n">${show(g.all.recall_at_1, '%')}</td><td class="n">${show(g.all.recall_at_5, '%')}</td><td class="n">${show(g.all.mrr)}</td><td class="n">${show(g.all.noise_per_find)}</td><td class="n">${show(g.all.quiet_rate, '%')}</td></tr>`).join('');
  return `<section><h2>${esc(title)}</h2><p class="hint">${esc(hint)}</p><div class="scroll"><table>${head}${body}</table></div></section>`;
}

function resultsHtml(row) {
  if (!row.results.length) return `<p class="hint">${row.gate ? 'The prompt hook skips this message: no recall ran.' : 'Nothing returned.'}</p>`;
  const rows = row.results.map((r) => `<tr class="${r.noise ? 'noise' : (row.required.includes(r.key) ? 'want' : '')}"><td class="n">${r.rank}</td><td><code>${esc(r.key)}</code></td><td>${esc(r.title)}${r.expired ? ' <span class="tag">expired</span>' : ''}${r.superseded ? ' <span class="tag">superseded</span>' : ''}</td><td class="n">${show(r.score)}</td><td class="n">${show(r.relevance)}</td><td class="n">${show(r.strength)}</td><td class="n">${show(r.context)}</td><td class="n">${show(r.spreading)}</td></tr>`).join('');
  return `<div class="scroll"><table class="results"><tr><th class="n">#</th><th>memory</th><th>title</th><th class="n">score</th><th class="n">relevance</th><th class="n">strength</th><th class="n">context</th><th class="n">spreading</th></tr>${rows}</table></div>`;
}

function caseHtml(id, rows, sizes) {
  const first = rows[0];
  const failed = rows.filter((r) => !r.pass);
  const cells = sizes.map((s) => {
    const r = rows.find((x) => x.size === s);
    return `<span class="dot ${r ? (r.pass ? 'ok' : 'bad') : 'na'}" title="${s}: ${r ? (r.pass ? 'pass' : 'fail') : 'not asked'}">${s[0].toUpperCase()}</span>`;
  }).join('');
  const query = first.query == null ? '(no query: by date)' : first.query;
  const details = rows.map((r) => `<div class="run"><h4>${r.size} · ${r.pass ? 'pass' : 'fail'} · ${r.returned} returned · ${r.ms} ms</h4>${r.reasons.map((x) => `<p class="reason">${esc(x)}</p>`).join('')}${resultsHtml(r)}</div>`).join('');
  return `<details class="case ${failed.length ? 'failed' : 'passed'}" data-cat="${esc(first.cat)}"><summary><span class="dots">${cells}</span><code>${esc(id)}</code><span class="cat">${esc(first.cat)} · ${esc(first.surface)} · ${esc(first.lang)}</span><span class="q">${esc(query.length > 110 ? `${query.slice(0, 110)}…` : query)}</span></summary><div class="body">${first.opts ? `<p class="hint">Options: <code>${esc(JSON.stringify(first.opts))}</code></p>` : ''}${first.note ? `<p class="hint">${esc(first.note)}</p>` : ''}${details}</div></details>`;
}

function diffHtml(diff) {
  if (!diff) return '<section><h2>Against the baseline</h2><p class="hint">No baseline to compare with. Run with <code>--update-baseline</code> to make this run the baseline.</p></section>';
  const moved = (list) => list.map((r) => `<li><code>${esc(r.key)}</code> ${r.moved.map((m) => `${esc(m.memory)} ${show(m.from)} → ${show(m.to)}`).join(', ')}</li>`).join('');
  const block = (title, items) => (items ? `<h3>${title}</h3><ul>${items}</ul>` : '');
  return `<section><h2>Against the baseline</h2><p class="hint">Baseline: brain-memory ${esc(diff.baseline_engine)}${diff.baseline_overall ? `, ${diff.baseline_overall.pass_rate}% passed` : ''}.</p>
<div class="cards"><div class="card ${diff.regressions.length ? 'bad' : ''}"><b>${diff.regressions.length}</b><span>regressions</span></div><div class="card"><b>${diff.fixes.length}</b><span>fixed</span></div><div class="card"><b>${diff.rank_worse.length}</b><span>ranked worse</span></div><div class="card"><b>${diff.rank_better.length}</b><span>ranked better</span></div><div class="card"><b>${diff.noisier.length}</b><span>noisier</span></div><div class="card"><b>${diff.quieter.length}</b><span>quieter</span></div></div>
${block('Regressions: passed before, fail now', diff.regressions.map((r) => `<li><code>${esc(r.key)}</code> ${esc(r.reasons.join('; '))}</li>`).join(''))}
${block('Fixed: failed before, pass now', diff.fixes.map((r) => `<li><code>${esc(r.key)}</code></li>`).join(''))}
${block('Ranked worse', moved(diff.rank_worse))}${block('Ranked better', moved(diff.rank_better))}
${block('Noisier', diff.noisier.map((r) => `<li><code>${esc(r.key)}</code> ${r.from} → ${r.to} unwanted results</li>`).join(''))}
${block('Quieter', diff.quieter.map((r) => `<li><code>${esc(r.key)}</code> ${r.from} → ${r.to} unwanted results</li>`).join(''))}</section>`;
}

function sweepHtml(sweep) {
  const part = (name, rows) => rows.map((r, i) => `<tr>${i === 0 ? `<th rowspan="${rows.length}">${name}</th>` : ''}<td class="n">${r.floor}</td><td class="n">${r.finds_lost} of ${r.finds_passing}</td><td class="n">${r.nones_fixed} of ${r.nones_noisy}</td><td class="n">${r.noise_removed} of ${r.noise_total}</td></tr>`).join('');
  return `<section><h2>The relevance floor: what a higher one would cost and buy</h2><p class="hint">Recall drops every memory whose relevance is under 0.05. Each row shows another floor with everything else unchanged: how many passing cases would lose a memory they need, how many noisy "nothing should come back" cases would fall silent, and how much noise would leave the cases that find something. Counted over all sizes.</p><div class="scroll"><table><tr><th>surface</th><th class="n">floor</th><th class="n">passing cases lost</th><th class="n">noisy quiet cases fixed</th><th class="n">noise removed</th></tr>${part('explicit', sweep.explicit)}${part('prompt', sweep.prompt)}</table></div></section>`;
}

function html(run, diff) {
  const s = run.summary;
  const o = s.overall.all;
  const byCase = new Map();
  for (const row of run.rows) byCase.set(row.id, [...(byCase.get(row.id) || []), row]);
  const entries = [...byCase.entries()];
  const failed = entries.filter(([, rows]) => rows.some((r) => !r.pass));
  const passed = entries.filter(([, rows]) => rows.every((r) => r.pass));
  const sizeCards = s.sizes.map((size) => `<div class="card"><b>${show(s.overall[size].pass_rate, '%')}</b><span>${size} · ${s.brains[size].memories} memories</span></div>`).join('');
  const latency = s.sizes.map((size) => `<tr><th>${size}</th><td class="n">${s.brains[size].memories}</td><td class="n">${show(s.latency_ms[size].p50)}</td><td class="n">${show(s.latency_ms[size].p95)}</td><td class="n">${show(s.latency_ms[size].max)}</td></tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brain recall evaluation</title>
<style>
:root { --bg: #F6F8F9; --surface: #FFFFFF; --ink: #0E1418; --muted: #5A6872; --border: #DDE3E7; --accent: #46C6FF; --link: #00729F; --bad: #D64045; --ok: #1E9E6A; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 "Space Grotesk", system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1180px; margin: 0 auto; padding: 32px 20px 80px; }
h1 { font-size: 28px; margin: 0 0 4px; letter-spacing: -0.01em; }
h2 { font-size: 19px; margin: 0 0 4px; }
h3 { font-size: 15px; margin: 18px 0 6px; }
h4 { font-size: 13px; margin: 14px 0 6px; font-family: "JetBrains Mono", ui-monospace, Menlo, monospace; font-weight: 600; }
code, .n, .label { font-family: "JetBrains Mono", ui-monospace, Menlo, monospace; font-size: 12.5px; }
.label { color: var(--link); text-transform: uppercase; letter-spacing: 0.08em; }
.hint { color: var(--muted); margin: 0 0 12px; max-width: 80ch; }
section { background: var(--surface); border: 1px solid var(--border); border-radius: 2px; padding: 20px; margin-top: 20px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 12px 0; }
.card { border: 1px solid var(--border); border-radius: 2px; padding: 12px 14px; background: var(--bg); }
.card b { display: block; font-size: 24px; font-variant-numeric: tabular-nums; }
.card span { color: var(--muted); font-size: 13px; }
.card.bad b { color: var(--bad); }
.card.lead { border-color: var(--ink); background: var(--ink); color: #F2F6F8; }
.card.lead span { color: #B8C4CC; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--border); white-space: nowrap; }
th { font-weight: 600; font-size: 13px; }
td.n, th.n { text-align: right; }
table.results td:nth-child(3) { white-space: normal; min-width: 260px; }
tr.want td { background: rgba(70, 198, 255, 0.16); }
tr.noise td { color: var(--muted); }
.tag { font-size: 11px; border: 1px solid var(--border); border-radius: 2px; padding: 0 5px; color: var(--muted); }
details.case { border-top: 1px solid var(--border); }
details.case summary { cursor: pointer; padding: 8px 4px; display: flex; gap: 12px; align-items: baseline; flex-wrap: wrap; }
details.case summary:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.dots { display: inline-flex; gap: 3px; }
.dot { width: 18px; height: 18px; border-radius: 2px; font: 600 11px/18px "JetBrains Mono", ui-monospace, monospace; text-align: center; color: #fff; }
.dot.ok { background: var(--ok); } .dot.bad { background: var(--bad); } .dot.na { background: var(--border); color: var(--muted); }
.cat { color: var(--muted); font-size: 13px; }
.q { flex: 1 1 320px; min-width: 0; overflow-wrap: anywhere; }
.body { padding: 4px 4px 18px 30px; }
.reason { color: var(--bad); margin: 2px 0; }
.run { margin-top: 8px; }
ul { margin: 0; padding-left: 20px; }
.filter { display: flex; gap: 8px; flex-wrap: wrap; margin: 8px 0 12px; }
.filter button { font: inherit; font-size: 13px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 2px; background: var(--surface); cursor: pointer; color: var(--ink); }
.filter button[aria-pressed="true"] { background: var(--ink); color: #F2F6F8; border-color: var(--ink); }
</style></head><body><main>
<p class="label">[ recall evaluation ]</p>
<h1>How well does recall find, and how well does it stay quiet?</h1>
<p class="hint">brain-memory ${esc(run.engine)} · ${run.rows.length} evaluations of ${byCase.size} cases on ${s.sizes.length} brain sizes · no model, no network${run.filters ? ' · <b>filtered run</b>' : ''}. Every brain is built through the real write path and asked at one fixed instant, so the same code gives the same numbers.</p>

<section><h2>Result</h2>
<div class="cards"><div class="card lead"><b>${show(o.pass_rate, '%')}</b><span>${o.passed} of ${o.cases} passed</span></div>${sizeCards}</div>
<div class="cards"><div class="card"><b>${show(o.recall_at_1, '%')}</b><span>wanted memory is first</span></div><div class="card"><b>${show(o.recall_at_5, '%')}</b><span>within the first 5</span></div><div class="card"><b>${show(o.recall_at_10, '%')}</b><span>within the first 10</span></div><div class="card"><b>${show(o.mrr)}</b><span>mean reciprocal rank</span></div><div class="card"><b>${show(o.quiet_rate, '%')}</b><span>quiet when it should be (${o.none_cases} cases)</span></div><div class="card"><b>${show(o.noise_per_find)}</b><span>unwanted results per finding case</span></div></div>
<p class="hint">A case passes when everything it states holds: the wanted memories within the first results, nothing forbidden returned, the right one on top, the right marks. "Noise" is a returned memory the case neither asks for nor names as related.</p></section>

${diffHtml(diff)}
${matrixHtml('By category', 'Pass rate per kind of question and brain size. Red is where recall fails; a row that gets redder to the right gets worse as the brain grows.', s.by_category, s.sizes)}
${matrixHtml('By language of the question', 'en English, tr Turkish, de German, es Spanish, ja Japanese, ru Russian.', s.by_language, s.sizes)}
${matrixHtml('By surface', 'explicit: the agent calls recall with a query it wrote. prompt: the hook sends the user\'s whole message, and three memories fit.', s.by_surface, s.sizes)}
${sweepHtml(s.floor_sweep)}
<section><h2>Latency</h2><p class="hint">One recall, in this process, reading the index from disk each time as the command does. Depends on the machine: compare runs from the same one only.</p><div class="scroll"><table><tr><th>brain</th><th class="n">memories</th><th class="n">p50 ms</th><th class="n">p95 ms</th><th class="n">max ms</th></tr>${latency}</table></div></section>

<section><h2>Failing cases (${failed.length})</h2><p class="hint">One square per brain size: T tiny, S small, M medium, L large, F the one-subject brain. Open a case for what came back and how each result was scored. Highlighted rows are the wanted memories; grey rows are noise.</p>
${failed.map(([id, rows]) => caseHtml(id, rows, s.sizes)).join('') || '<p class="hint">None.</p>'}</section>
<section><h2>Passing cases (${passed.length})</h2>
${passed.map(([id, rows]) => caseHtml(id, rows, s.sizes)).join('')}</section>
</main></body></html>
`;
}

module.exports = { terminal, html };
