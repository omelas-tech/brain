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
| The brains | One invented person (`corpus/core.js`, about 100 memories in English, Turkish, German, Spanish, Japanese and Russian). `tiny` is 22 of them, `small` is all of them, `medium` and `large` add generated memories from other projects and other corners of life up to 1,000 and 5,000 (`corpus/filler.js`). |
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

1. Run the suite; open the report; pick a category.
2. Change the engine (`src/tfidf.js`, `src/scorer.js`, `bin/recall.js`).
3. Run again. The comparison with the baseline shows what the change fixed and
   what it broke elsewhere. That second half is the point: a higher floor
   quiets the prompt surface and loses paraphrases; a stronger context match
   helps inside a project and hides the global preference.
4. When the trade is one you want, `--update-baseline` and commit
   `baseline.json` with the change.

`--label before` keeps a run as `results/before.json`; `--baseline
results/before.json` compares with it instead of the committed baseline.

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
