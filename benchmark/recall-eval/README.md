# Recall evaluation

A fixed set of questions with known answers, asked of brains of four sizes. It
measures two things: how often recall brings back the memory it should, and how
often it stays quiet when the brain knows nothing about the question.

It runs in about a minute, uses no model and no network, and costs nothing. The
same code always gives the same numbers, so a changed number means changed
behaviour.

```bash
npm run eval:recall                       # every case, every size
npm run eval:recall -- --quick            # tiny and small brains only (seconds)
npm run eval:recall -- --cat temporal     # one category
npm run eval:recall -- --case para-bread  # one case in full, with every score part
npm run eval:recall -- --update-baseline  # accept this run as the new baseline
```

The run prints a summary, and writes `results/latest.html` (the full report) and
`results/latest.json` (every result of every case). Exit code 1 means a case
that passed in `baseline.json` fails now: a deploy or release script can stop on
that.

## What is measured

| Part | What it is |
|---|---|
| The brains | One invented person (`corpus/core.js`, about 115 memories in English, Turkish, German, Spanish, Japanese and Russian). `tiny` is 22 of them, `small` is all of them, `medium` and `large` add generated memories from other projects and other corners of life up to 1,000 and 5,000 (`corpus/filler.js`). |
| The one-subject brain | `focus`: a second invented person whose 598 memories are all about one product (`corpus/focus.js`). Every memory there says "recipe", "household" and "app", so a real question is made of words that are common in the brain. Its own cases (`cases/focus.js`, marked `only: ['focus']`) are asked only there; every "nothing should come back" case of the suite is asked there too. |
| How they are built | Through the real write path: `bin/memorize.js` for every memory, `src/reinforce.js` for recalls, `supersedes` for replacements. Quarantine, sensitive topics, signatures and links are whatever the product does. |
| The clock | Fixed. Every memory is stored at "15 January 2027 minus its age" and every case is asked on that day, so decay, validity windows and date order never drift (`lib/clock.js`). |
| What is asked | `computeRecall` in `bin/recall.js`, the function behind `brain recall`, the prompt hook and the connector's recall tool. |
| Two surfaces | `explicit`: a query an agent wrote, ten results. `prompt`: the user's whole message as the UserPromptSubmit hook sends it, three results, with the hook's own skip rules. |

## Categories

| Category | The question it answers |
|---|---|
| `exact`, `keyword` | Are memories found by their own words? |
| `paraphrase` | By other words for the same thing ("bread recipe" for the sourdough note)? |
| `morphology` | By another form of the word, in five languages? |
| `typo` | With a misspelling? |
| `identifier` | By an error code, a flag, a path, a version, a colour, a number? |
| `length` | Is a fact inside a long memory found, and does a long memory stay out of the way? |
| `native`, `cjk`, `diacritics` | Do Turkish, German, Spanish, Russian and Japanese work, with and without their marks? |
| `cross-language` | Is a Turkish memory found by an English question? |
| `also` | Does `--also` bridge what the words cannot? |
| `disambiguation`, `people` | The right one of two meanings; everything about a name. |
| `context` | The same word asked from inside a project. |
| `temporal` | The current fact above the replaced one, expired marks, `--as-of`, `--as-known-of`, date order, date ranges, faded memories. |
| `associative` | A memory reached through its link, not its words. |
| `set` | Questions that need every memory of a kind (`--all`). |
| `negative`, `near-miss` | Nothing should come back: the subject is unknown, or only one word is shared. |
| `quiet` | Everyday prompts that should bring no memory along. |
| `question`, `noisy-prompt` | Real prompts that should bring the right memory along, also inside a stack trace or a long message. |
| `working`, `working-topic` | Messages from the middle of a job. Without a subject ("ok, continue", "did it work?") they must bring nothing, although the brain's work notes share their words. With a subject ("continue with the bank import") they must still find its note. |
| `focus-ask`, `focus-quiet` | In the one-subject brain: a question about the product must find its memory although all its words are common there, and a message with no subject must bring nothing. |
| `safety` | Memories held back for review or as sensitive topics never appear. |
| `robustness` | Odd input: upper case, emoji, 4,000 characters, `__proto__`, full-width letters. |

## Reading the report

- **Pass rate** by category, language and surface, for each brain size. A row
  that gets worse to the right gets worse as the brain grows.
- **recall@1 / @3 / @5 / @10** and **MRR**: where the wanted memory lands, also
  for cases that fail.
- **Quiet rate**: the share of "nothing should come back" cases that return
  nothing.
- **Noise**: returned memories that a case neither asks for nor names as
  related (`ok`).
- **The relevance floor table**: what a higher floor would cost (passing cases
  that lose a memory they need) and buy (noisy cases that fall silent, noise
  removed), other things unchanged. It is the first place to look before
  changing a threshold.
- **Against the baseline**: regressions, fixes, memories that moved up or down,
  cases that got noisier or quieter.
- **Every case**: what came back, in order, with score, relevance, strength,
  context match and spreading bonus for each result.

Many cases fail on purpose. The baseline is the honest state of the engine,
not a list of things that work: "bread recipe" does not find the sourdough note
today, and the case says so until it does.

## Using it to improve recall

The method, in the order it is done. Each step exists because the one before
it can fool you.

1. **Say what you expect before you run.** One change, one sentence: the
   mechanism, the cases it should fix, the cases it puts at risk, and the
   result that would make you drop it. ("A floor of 0.2 for prompts silences
   at least 40 quiet cases and loses at most 7 finds.")
2. **Try it as a setting, not as an edit.** The numbers recall is tuned by
   live in `src/tuning.js`. The suite can run with other values without the
   engine changing for anyone:

       node benchmark/recall-eval/run.js --set ambient_relevance_floor=0.2
       node benchmark/recall-eval/sweep.js --param ambient_relevance_floor --values 0.1,0.15,0.2,0.25,0.3 --surface prompt

   `sweep.js` prints one line per value: pass rate, finds, quiet, and how many
   evaluations it fixed and broke against the defaults (`--verbose` names the
   broken ones). Finds and quiet pull against each other; pick the value from
   that table, not from one number. A change that is not a number (a stemmer,
   a new rule) is an edit to the engine, judged the same way from step 3 on.
3. **Judge by the cases that flipped.** The suite gives the same result on
   every run, so every flip is real. Read the broken ones: a fix that breaks a
   case in a category that stood at 100% is rarely worth it. Held-back
   memories must never appear, and latency on the large brain must not jump.
4. **Ask the held-out person once.** `run.js --holdout --set name=value` (or
   plain `--holdout` after an edit) asks another invented person, with other
   words and other languages, whose cases nobody tunes on. A change that helps
   the main suite and not this one was fitted to the main suite. Read the
   result to decide; do not go back and adjust the value to it.
5. **Look at a real brain.** The corpus is invented. Before a default
   changes, ask the old and the new engine the same real questions of a real
   brain and read the answers that differ.
6. **Ship one change, then move both baselines.** Make the value the default
   in `src/tuning.js`, run `--update-baseline` and `--holdout
   --update-baseline`, and commit them with the change and its numbers.

`--label before` keeps a run as `results/before.json`; `--baseline
results/before.json` compares with it instead of the committed baseline.

### The settings

| Setting | Default | What it does |
|---|---|---|
| `relevance_floor` | 0.05 | below this relevance a memory is not returned for a query |
| `ambient_relevance_floor` | 0.15 | the floor for the prompt hook, where nobody asked (`null`: the same as `relevance_floor`) |
| `ambient_min_match_mass` | 0.6 | for the prompt hook: the words a memory shares with the prompt must carry this much information, where 1 is one word that a single memory uses (0: off; brains under 50 memories are exempt) |
| `w_relevance`, `w_strength`, `w_recency`, `w_salience` | 0.38, 0.18, 0.08, 0.08 | weights of the base score |
| `w_context`, `w_spreading` | 0.14 | bonus for a matching context, and for a link to what was found |
| `context_project`, `context_topics`, `context_task` | 0.3, 0.4, 0.3 | what a context match is made of |
| `bm25_k1`, `bm25_b` | 1.5, 0.75 | word-frequency saturation and length normalization |
| `coverage_power` | 1 | above 1, matching a small part of the query counts for less |
| `query_stopwords` | none | words dropped from a query (`--set query_stopwords=de,la,el`) |

Nothing reads these from a config file, an environment variable or a
command-line flag of `brain`: users always get the defaults.

### The held-out set

`corpus/holdout.js` is a physics teacher with a pottery web shop, in English,
Dutch, French, Portuguese, Korean, German and Turkish; `cases/holdout.js` asks
her questions on a brain of 84 memories and one of 1,000
(`corpus/holdout-filler.js` supplies the rest, in words the main filler does
not use). A third person, who runs a campsite, is the held-out one-subject
brain (`corpus/holdout-focus.js`, 576 memories). Its baseline is `baseline-holdout.json`. `sweep.js` refuses
`--holdout`. A held-out case is corrected only when its label is wrong.

The subjects of "nothing should come back" cases are listed as `RESERVED` in
`corpus/filler.js` and `corpus/holdout-filler.js`; the tests in
`benchmark/test/` check that no generated memory touches them.

## Writing a case

Cases are plain objects in `cases/*.js`:

```js
c('time-current-host', 'temporal', 'where is Tidepool deployed',
  { first: 'tp-host-new', before: [['tp-host-new', 'tp-host-old']] })
```

| Field | Meaning |
|---|---|
| `expect` | every one of these within the first `k` results |
| `any` | at least one of these within the first `k` |
| `first` | this one is result number 1 |
| `before` | `[[a, b]]`: a is returned, and above b when b is returned too |
| `order` | the first results are exactly these, in this order |
| `absent` | none of these anywhere in the results |
| `none` | nothing comes back |
| `flags` | `{ key: { expired, superseded } }`: how the result must be marked |
| `ok` | related memories: neither asked for nor counted as noise |
| `only` | the brains a case is asked of, when not all (`['focus']`) |
| `k` | default 5 on the explicit surface, 3 on the prompt surface |
| `opts` | `project`, `also`, `all`, `asOf`, `asKnownOf`, `order`, `from`, `to`, `top` |
| `surface` | `explicit` (default) or `prompt` |
| `lang` | language of the question, for the report (default `en`) |
| `note` | why the case exists, shown in the report |

Write the case from what the user means, not from what the engine can do. If it
fails, that is a finding. A case runs on every brain that holds the memories it
names.

For a new memory add it to `corpus/core.js` (the brains rebuild by themselves).
The subjects of "nothing should come back" cases are listed as `RESERVED` in
`corpus/filler.js`; `benchmark/test/recall-eval.test.js` checks that no
generated memory touches them.

## What it does not measure

- Whether a model answers well with what recall returned: that is
  LongMemEval and LoCoMo-Plus (`../README.md`).
- The session-start payload and the connector's own handling around recall.
- What sleep does to a brain over months: these brains never sleep.
- Real brains. The corpus is one invented person; a rate here is a baseline to
  move, not a promise about any user's brain.
- Latency in absolute terms: compare runs from the same machine only.

Built brains are kept under the system's temp folder (`brain-recall-eval`, or
`RECALL_EVAL_CACHE`) and reused until the corpus or the engine's code changes.
