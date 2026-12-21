/**
 * Dry-run tests for the sleep A/B harness (harness/e2e/sleep-eval.js).
 *
 * No model, no network, no dataset: a six-memory brain in a temp dir, a scripted
 * stand-in for a sleep cycle (merge two memories and lose a detail of one), and
 * the free `review-auto` arm. They check that scoring follows a memory through
 * consolidation, tells "the answer was destroyed" from "the answer is there but
 * was not recalled", and that the paid arm cannot start by accident.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const S = require('../harness/e2e/sleep-eval');
const indexManager = require('../../src/index-manager');

const BRAIN_BIN = path.join(__dirname, '..', '..', 'bin', 'brain.js');
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

function mem(id, title, body, days, extra = {}) {
  return {
    id, type: 'experience', cognitive_type: 'episodic', title, content: `# ${title}\n\n${body}`,
    path: `social/conversations/${id}.md`, strength: 0.75, decay_rate: 0.985, salience: 0.5, confidence: 0.8,
    tags: [], cues: [], created: daysAgo(days), last_accessed: daysAgo(days), access_count: 0,
    encoding_context: { project: 'fixture', topics: [], task_type: 'conversation' }, ...extra,
  };
}
const MEMORIES = [
  mem('mem_t_pottery', 'Pottery class', 'Melanie signed up for a pottery class on Thursdays and made a blue bowl.', 3),
  mem('mem_t_camping', 'Camping trip', 'Caroline went camping at Lake Tahoe and saw a meteor shower.', 4),
  mem('mem_t_adoption', 'Adoption agency', 'Caroline contacted an adoption agency in Sacramento about the paperwork.', 5),
  mem('mem_t_violin', 'Violin recital', 'Melanie played the violin at the school recital in March.', 6),
  // 400 days old and never recalled: 0.75 * 0.985^400 is far below the faded threshold
  mem('mem_t_marathon', 'Charity marathon', 'Caroline ran the charity marathon in Boston and finished in four hours.', 400),
  mem('mem_t_recipe', 'Lasagna recipe', 'Melanie shared a lasagna recipe that uses ricotta and spinach.', 2),
];
const q = (id, query, gold, evidence, conv = 'A') => ({ id, conv, category: 'single-hop', gold, evidence, plan: { query, also: [], all: false } });
const QUESTIONS = [
  q('q_bowl', 'What did Melanie make in pottery class?', 'blue bowl', ['mem_t_pottery']),
  q('q_lake', 'Where did Caroline go camping?', 'Lake Tahoe', ['mem_t_camping']),
  q('q_agency', 'Which city is the adoption agency in?', 'Sacramento', ['mem_t_adoption']),
  q('q_marathon', 'Where did Caroline run the charity marathon?', 'Boston', ['mem_t_marathon'], 'B'),
  q('q_absent', 'What instrument does Caroline play?', 'cello', [], 'B'), // the gold word is nowhere in the brain
];

/** A scripted sleep cycle: merge camping + adoption into one consolidated memory that drops "Sacramento", archive both sources. */
function mockSleep(homeDir) {
  const brainDir = path.join(homeDir, '.brain');
  const index = indexManager.readIndex(homeDir);
  const id = 'mem_t_consolidated';
  const rel = '_consolidated/caroline.md';
  fs.mkdirSync(path.join(brainDir, '_consolidated'), { recursive: true });
  fs.writeFileSync(path.join(brainDir, rel), [
    '---', `id: ${id}`, 'type: consolidated', 'derived_from:', '  - "mem_t_camping"', '  - "mem_t_adoption"', '---', '',
    '# Caroline: outdoors and adoption', '', 'Caroline went camping at Lake Tahoe. She also contacted an adoption agency about paperwork.', '',
  ].join('\n'));
  // derived_from is deliberately left out of the index entry: the frontmatter fallback must find it
  indexManager.addMemory(index, id, { ...index.memories.mem_t_camping, type: 'consolidated', path: rel, title: 'Caroline: outdoors and adoption', strength: 0.9 });
  indexManager.writeIndex(index, homeDir);
  for (const old of ['mem_t_camping', 'mem_t_adoption']) {
    execFileSync('node', [BRAIN_BIN, 'forget', old], { env: { ...process.env, HOME: homeDir, BRAIN_DIR: brainDir }, stdio: 'pipe' });
  }
}

describe('sleep-eval', () => {
  let root; const home = (arm) => path.join(root, arm);
  let control;
  const realBrainDir = process.env.BRAIN_DIR;

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-eval-test-'));
    S.buildBrain(home('control'), MEMORIES);
    control = S.scoreBrain(home('control'), QUESTIONS);
  });
  after(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('builds a real brain and leaves BRAIN_DIR as it found it', () => {
    assert.equal(Object.keys(indexManager.readIndex(home('control')).memories).length, 6);
    assert.equal(process.env.BRAIN_DIR, realBrainDir);
    const st = S.brainStats(home('control'));
    assert.equal(st.live, 6);
    assert.equal(st.tiers.fading, 1, 'the 400-day-old memory is in the fading tier');
    assert.equal(st.tiers.strong, 5);
  });

  it('control: evidence and answers are recalled; an answer that never existed is not "alive"', () => {
    const r = Object.fromEntries(control.map((x) => [x.id, x]));
    for (const id of ['q_bowl', 'q_lake', 'q_agency', 'q_marathon']) {
      assert.equal(r[id].ev_strict, 1, id); assert.equal(r[id].ev_lineage, 1, id); assert.equal(r[id].aic, 1, id); assert.equal(r[id].alive, 1, id);
    }
    assert.equal(r.q_absent.alive, 0);
    assert.equal(r.q_absent.ev_strict, null, 'no evidence labelled: not scored, not zero');
  });

  it('after a merge: lineage finds the evidence, and a dropped detail is counted as destroyed', () => {
    fs.cpSync(home('control'), home('mock'), { recursive: true });
    mockSleep(home('mock'));
    const src = S.lineage(home('mock'));
    assert.deepEqual([...src.get('mem_t_consolidated')].sort(), ['mem_t_adoption', 'mem_t_camping', 'mem_t_consolidated']);

    const rows = S.scoreBrain(home('mock'), QUESTIONS);
    const r = Object.fromEntries(rows.map((x) => [x.id, x]));
    assert.equal(r.q_lake.ev_strict, 0, 'the original id is gone');
    assert.equal(r.q_lake.ev_lineage, 1, 'but the memory derived from it is recalled');
    assert.equal(r.q_lake.aic, 1, 'and still holds the answer');
    assert.equal(r.q_agency.ev_lineage, 1);
    assert.equal(r.q_agency.aic, 0, 'the merge dropped "Sacramento"');
    assert.equal(r.q_agency.alive, 0);
    assert.equal(r.q_bowl.aic, 1, 'untouched memories are unaffected');

    const d = S.diffBrains(home('control'), home('mock'));
    assert.deepEqual({ removed: d.removed, added: d.added, rewritten: d.rewritten }, { removed: 2, added: 1, rewritten: 0 });

    const c = S.compare(control, rows);
    assert.equal(c.answer_in_context.n, 4, 'q_absent is outside the extractive subset');
    assert.equal(c.answer_in_context.lost, 1);
    assert.equal(c.answer_in_context.gained, 0);
    assert.equal(c.answer_in_context.diff_pts, -25);
    assert.deepEqual(c.answer_losses, { total: 1, destroyed: 1, present_but_not_recalled: 0 });
    assert.equal(c.evidence_lineage.diff_pts, 0);
    assert.equal(c.evidence_strict.lost, 2);
    assert.equal(c.answer_in_context.clusters, 2);
    assert.equal(c.answer_in_context.per_cluster_pts.B, 0);
  });

  it('review-auto (free arm): archives the faded memory, and the loss shows up as evidence gone from the brain', () => {
    fs.cpSync(home('control'), home('review-auto'), { recursive: true });
    const applied = S.applyReviewAuto(home('review-auto'));
    assert.equal(applied.forget, 1);
    assert.equal(applied.failed, 0);
    const rows = S.scoreBrain(home('review-auto'), QUESTIONS);
    const r = Object.fromEntries(rows.map((x) => [x.id, x]));
    assert.equal(r.q_marathon.ev_lineage, 0);
    assert.equal(r.q_marathon.ev_live, 0);
    assert.equal(r.q_marathon.aic, 0);
    assert.equal(r.q_bowl.aic, 1);
    const c = S.compare(control, rows);
    assert.equal(c.evidence_still_in_brain.lost, 1);
    assert.equal(c.answer_in_context.per_cluster_pts.B, -100);
    assert.equal(S.applyReviewAuto(home('review-auto')).forget, 0, 'a second pass finds nothing left to do');
  });

  it('reads derived_from from frontmatter, inline or as a block list', () => {
    assert.deepEqual(S.frontmatterSources('---\nid: x\nderived_from: ["mem_a", \'mem_b\']\n---\nbody'), ['mem_a', 'mem_b']);
    assert.deepEqual(S.frontmatterSources('---\nid: x\nconsolidated_from:\n  - mem_a\n  - "mem_b"\ntags: []\n---\n'), ['mem_a', 'mem_b']);
    assert.deepEqual(S.frontmatterSources('---\nid: x\n---\nderived_from: [mem_z]'), [], 'only the frontmatter counts');
  });

  it('clusterPaired resamples conversations and is deterministic', () => {
    const items = [...Array(20)].map((_, i) => ({ conv: i % 4, a: 1, b: i % 4 === 0 ? 0 : 1 }));
    const x = S.clusterPaired(items); const y = S.clusterPaired(items);
    assert.deepEqual(x, y);
    assert.equal(x.diff_pts, -25);
    assert.equal(x.clusters, 4);
    assert.equal(x.clusters_down, 1);
    assert.ok(x.ci95_pts[0] <= -25 && x.ci95_pts[1] >= -25);
    assert.equal(S.clusterPaired([]), null);
  });

  it('the paid arm cannot start without an explicit flag, and its plan spawns nothing', () => {
    assert.throws(() => S.runSleepAgent(home('control')), /paid/);
    assert.throws(() => S.runSleepAgent(home('control'), { paid: 'yes' }), /paid/);
    const p = S.sleepAgentPlan(home('control'));
    assert.equal(p.command, 'claude');
    assert.ok(p.args.includes('--max-budget-usd'));
    assert.match(p.args[1], /approve all/);
    assert.match(p.args[1], /Phase 6: Consolidate/);
    assert.ok(!p.args[1].includes('$ARGUMENTS'));
    assert.equal(p.env.HOME, home('control'));
    assert.match(p.sleep_md_sha256, /^[0-9a-f]{64}$/);
    assert.ok(p.estimate.low.usd > 0 && p.estimate.high.usd > p.estimate.low.usd);
    assert.ok(!fs.existsSync(path.join(home('control'), '.bench-bin')), 'planning writes nothing into the brain home');
  });
});
