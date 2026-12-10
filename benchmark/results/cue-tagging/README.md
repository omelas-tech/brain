# Cue-tagging eval: write-time anticipatory tags and cues

Brain 0.10.0's recall engine with stored titles, tags and (split arm) cues written by `claude-sonnet-5-5`
on the Batches API. Recall replays the stored plans of the full LoCoMo-Plus 0.10.0 run, so only what was
stored at write time differs between arms. The v1 guidance and the ship threshold were fixed in
`PREREGISTRATION.md` before any sample was read. v2 and split were added later and are **post-hoc**; their
guidance wording is in the same file.

Arms:

- **baseline**: no title, no tags (the 0.10.0 run).
- **control**: today's guidance, "topic tags".
- **treatment (v1, pre-registered)**: one tag list holding both topics and the later situations where the memory matters.
- **treatment-v2**: v1 with different examples, to stop the examples being copied.
- **treatment-split (option 3)**: 3–5 topic `tags` in common words, which link memories, plus up to 12 `cues`. Cues are the later situations, used only for search and never for linking. The engine indexes cues at tag weight.
- **treatment-split2 (what ships)**: split with one change: tags name the specific people, places, projects or things, with at most one broad topic.

Reproduce: `node harness/e2e/cue-tagging-eval.js` from `benchmark/` (free; re-analyses the stored tags).
Cost: tagging $5.85 for all five arms, plus $2.22 for the split arm's answer-and-judge run.

## Cognitive cue recall (401 samples; held-out half = 187)

| Arm | Held-out | Dev | All | causal | state | goal | value |
|---|---|---|---|---|---|---|---|
| baseline | 49.2 | 47.7 | 48.4 | 57.6 | 55.8 | 51.2 | 29.5 |
| control | 63.1 | 59.3 | 61.1 | 71.2 | 72.1 | 63.4 | 43.2 |
| treatment (v1) | 77.5 | 79.0 | 78.3 | 83.1 | 86.0 | 73.2 | 65.9 |
| treatment-v2 | 75.4 | 80.8 | 78.3 | 79.7 | 86.0 | 73.2 | 61.4 |
| **treatment-split** | **83.4** | 82.2 | 82.8 | 86.4 | 88.4 | 90.2 | 68.2 |
| **treatment-split2** | **81.8** | 83.6 | 82.8 | 86.4 | 86.0 | 82.9 | 70.5 |

By-relation figures are held-out. Paired comparisons, held-out:

- v1 vs control: **+14.4 pts [9.1, 19.8]**, 28 gained and 1 lost. This meets the pre-registered threshold (+5, CI above 0).
- split vs control: **+20.3 pts [14.4, 26.7]**, 39 gained and 1 lost (post-hoc).
- split vs v1: +5.9 pts [1.1, 10.7], 16 gained and 5 lost, McNemar p = 0.027 (post-hoc).
- v2 vs v1: −2.1 pts [−6.4, 2.1], not significant.
- split2 vs control: **+18.7 pts [13.4, 24.6]**, 35 gained and 0 lost (post-hoc).
- split2 vs split: −1.6 pts [−5.9, 2.7], not significant. Over all 401 samples it is exactly 0.0 (18 gained, 18 lost).

## End to end: answer and judge, held-out half (split arm)

This was run on `treatment-split`, before split2 existed. split2's cue recall matches split's (82.8 on all 401 samples for both), but split2 has not been answered and judged.

Same reader and judge as the full run (`claude-sonnet-5-5`, official prompts), on the 187 held-out Cognitive samples:

| | Score | causal | state | goal | value |
|---|---:|---:|---:|---:|---:|
| 0.10.0 run, same samples | 61.5 | 67.8 | 65.1 | 58.5 | 52.3 |
| **treatment-split** | **83.4** | 84.7 | 90.7 | 87.8 | 70.5 |

Paired: **+21.9 pts, 95% CI [15.5, 28.3]**, 44 samples gained and 3 lost, McNemar p < 0.001. When the cue was
recalled the answer scored 96.8%; when it was missed, 16.1%. No answers were truncated.

## Regression checks

LoCoMo evidence recall over all 1,986 questions:

| Arm | single-hop | multi-hop | temporal | common-sense | adversarial | recalled per query |
|---|---:|---:|---:|---:|---:|---:|
| control | 96.8 | 82.6 | 94.4 | 72.8 | 95.7 | 10.42 |
| treatment (v1) | 96.3 | 84.0 | 95.0 | 73.9 | 97.1 | 10.45 |
| treatment-v2 | 96.4 | 84.4 | 94.1 | 71.7 | 96.6 | 10.51 |
| treatment-split | 96.9 | 83.0 | 94.4 | 75.0 | 96.9 | 10.61 |
| treatment-split2 | 96.9 | 84.8 | 95.0 | 76.1 | 97.3 | 10.57 |

Both split arms are at or above control in every category, and the number of memories recalled per query rises by under 2%.

## Linking (`tag_overlap` edges, ≥2 shared tags, over 673 memories)

| Arm | Edges per memory | Same-conversation links | Cross-conversation links | Multi-hop evidence pairs linked |
|---|---:|---:|---:|---:|
| control | 28.8 | 6,200 | 3,502 (36%) | 77% |
| treatment (v1) | 15.4 | 2,398 | 2,771 (54%) | 58% |
| treatment-v2 | 0.6 | 62 | 128 (67%) | 1% |
| treatment-split | 8.7 | 1,164 | 1,775 (60%) | 41% |
| treatment-split2 | 5.9 | 1,966 | 28 (1.4%) | 28% |

A cross-conversation link joins memories about different people, so in this dataset it is almost always
wrong. With split's broad tags (`friendship` 132, `family` 90, `values` 73), 60% of links were wrong. With
split2 the top tags are people (`john`, `joanna`, `caroline`), and 1.4% of links are wrong while correct
links rise from 1,164 to 1,966.

The criterion set in advance for split2 asked for both a lower cross-conversation share **and** more
multi-hop evidence pairs linked. The second part failed: 28% against split's 41%. Multi-hop questions
often join sessions about different subjects of the same person, which share one tag (the person), not two.
We shipped split2 anyway: it has far fewer wrong links and more right ones, and wrong links feed spreading
activation and contradiction candidates. Its link coverage is below today's tags (77%), whose broad tags
link both right and wrong. Recall in this harness doesn't depend on links, so the recall numbers are not
affected.

## Cost per memorize

The split arms add about 100 tokens per memorize call (4.4–4.9 tags plus 12.0 cues), against 28 for control and 44 for v1.

## Caveats

- One LoCoMo session (many topics) is one memory, as in the e2e harness. A real memorize stores one distilled
  fact, so the absolute gain may not transfer. The arm comparison is fair.
- v2, split and split2 were designed after the v1 results. The held-out half was not used to pick between them,
  but they are post-hoc all the same.
- The reader and judge are both Sonnet. The end-to-end run covers the held-out half only (187 samples).
- The pinned tier is not simulated, so the "values become pinned preferences" half of the guidance is not measured.
- Example copying is low in the split arm: `road trip` 10 (control 12) and `vacation planning` 3 (v1 54).
