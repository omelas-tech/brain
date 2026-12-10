# Cue-tagging eval: pre-registration

Written 2026-12-08T19:08:14Z, before any LoCoMo-Plus Cognitive sample was read.
`cue-tagging-eval.js` reads the two guidance blocks below from this file verbatim, so the
wording the tagger sees is exactly the wording registered here. Any change after this point
is recorded in the change log at the bottom.

## Ship threshold

Held-out Cognitive cue recall, treatment minus control: **at least +5.0 points**, with the
lower bound of the paired 95% bootstrap CI above 0. LoCoMo evidence recall must stay within
1 point of control in every category, and the mean recalled count must not rise by more than
10%. Anything else is reported as "don't ship".

## Split

Cognitive samples are split by `sha256(sample id)`: first byte even → dev, odd → held-out.

## Arms

- **control**: the guidance Brain ships today (tags are "topic tags").
- **control-dehyphenated**: control's tags with `-` and `_` replaced by spaces. Free (no API
  call); separates "anticipatory" from "hyphenated tags are inert in the index".
- **treatment**: the anticipatory-tag guidance below.

<!-- CONTROL-GUIDANCE-START -->
**Tags:** topic tags for the memory.
<!-- CONTROL-GUIDANCE-END -->

<!-- TREATMENT-GUIDANCE-START -->
**Tags:** 8–12 in total, written as plain lowercase words or short phrases with spaces, never hyphens (the search index reads `road-trip` as one word that a later "road trip" never matches).

- **Topic tags** (a few): what the memory is about.
- **Anticipatory tags** (most of them): the later situations where this memory should come back, in the words the user would use *then*, not the words used now. Ask: *what would the user be talking about when knowing this changes the right reply?* Go from the fact to the situations it will matter in, including ones that never name it.
  - "Our dog gets carsick on long drives" → `dog`, `pets`, `road trip`, `vacation planning`, `long drive`, `car`, `moving house`, `weekend away`, `vet`.
  - "We picked SQLite because the app has to work offline" → `sqlite`, `database`, `offline`, `add a server`, `cloud backend`, `sync`, `postgres`, `scaling`, `architecture`.
  - Skip tags so broad they would match almost anything (`life`, `stuff`, `work`).

**Values and standing constraints.** When the user states a value, priority or standing rule ("I'd rather…", "I never…", "we always…"), store it as `type: preference`, tag it with the decisions it will bear on, and offer to pin it so it is always present. Pin only if the user says yes.
<!-- TREATMENT-GUIDANCE-END -->

<!-- TREATMENT-V2-GUIDANCE-START -->
**Tags:** 8–12 in total, written as plain lowercase words or short phrases with spaces, never hyphens (the search index reads `road-trip` as one word that a later "road trip" never matches).

- **Topic tags** (a few): what the memory is about.
- **Anticipatory tags** (most of them): the later situations where this memory should come back, in the words the user would use *then*, not the words used now. Ask: *what would the user be talking about when knowing this changes the right reply?* Go from the fact to the situations it will matter in, including ones that never name it.
- Derive every tag from this memory. A tag that would fit almost any memory (`weekend plans`, `stress`, `hobbies`, `life`) links it to unrelated memories: name the situation specific to this one instead. The examples below show the direction of thinking only; don't reuse their words.
  - A dog that gets carsick → a car trip with the dog, a move to another city, a visit to the vet.
  - Choosing SQLite because the app must work offline → a later proposal to add a server, a sync feature, a switch of database.
  - Wanting to retire by 55 → a job offer, buying a house, a large purchase, a savings plan.

**Values and standing constraints.** When the user states a value, priority or standing rule ("I'd rather…", "I never…", "we always…"), store it as `type: preference`, tag it with the decisions it will bear on, and offer to pin it so it is always present. Pin only if the user says yes.
<!-- TREATMENT-V2-GUIDANCE-END -->

<!-- TREATMENT-SPLIT-GUIDANCE-START -->
**Tags and cues**: two lists with different jobs.
- **`tags`** (3–5): what the memory is about, in common words (`pets`, `travel`, `database`). Memories that share tags are linked to each other, so use words that related memories would also use.
- **`cues`** (up to 12): the later situations where this memory should come back, in the words the user would use *then*, not the words used now. Ask: *what would the user be talking about when knowing this changes the right reply?* Go from the fact to the situations it will matter in, including ones that never name it. Make them specific to this memory: cues are used only to find it, never to link it. Write plain words or phrases with spaces, never hyphens (the search index reads `road-trip` as one word that a later "road trip" never matches). The examples show the direction of thinking only; don't reuse their words.
  - A dog that gets carsick → a car trip with the dog, a move to another city, a visit to the vet.
  - Choosing SQLite because the app must work offline → a later proposal to add a server, a sync feature, a switch of database.
  - Wanting to retire by 55 → a job offer, buying a house, a large purchase, a savings plan.

**Values and standing constraints:** when the user states a value, priority or standing rule ("I'd rather…", "I never…", "we always…"), store it as `type: preference`, give it cues for the decisions it will bear on, and offer to pin it (see below). Pin only if the user says yes.
<!-- TREATMENT-SPLIT-GUIDANCE-END -->

<!-- TREATMENT-SPLIT2-GUIDANCE-START -->
**Tags and cues**: two lists with different jobs.
- **`tags`** (3–5): the specific people, places, projects, pets or things this memory is about, in the words later memories about them will repeat (`Max the dog`, `Lisbon`, `billing service`), plus at most one broad topic (`pets`). Memories that share two tags are linked to each other, so a broad theme on its own (`family`, `health`, `values`) links unrelated memories; don't tag the user themselves.
- **`cues`** (up to 12): the later situations where this memory should come back, in the words the user would use *then*, not the words used now. Ask: *what would the user be talking about when knowing this changes the right reply?* Go from the fact to the situations it will matter in, including ones that never name it. Make them specific to this memory: cues are used only to find it, never to link it. Write plain words or phrases with spaces, never hyphens (the search index reads `road-trip` as one word that a later "road trip" never matches). The examples show the direction of thinking only; don't reuse their words.
  - A dog that gets carsick → a car trip with the dog, a move to another city, a visit to the vet.
  - Choosing SQLite because the app must work offline → a later proposal to add a server, a sync feature, a switch of database.
  - Wanting to retire by 55 → a job offer, buying a house, a large purchase, a savings plan.

**Values and standing constraints:** when the user states a value, priority or standing rule ("I'd rather…", "I never…", "we always…"), store it as `type: preference`, give it cues for the decisions it will bear on, and offer to pin it (see below). Pin only if the user says yes.
<!-- TREATMENT-SPLIT2-GUIDANCE-END -->

## Change log

- 2026-12-08T20:29:22Z — **post-hoc wording change, after the first results were read.** Added
  `treatment-v2` (above). Reason: under `treatment`, the guidance's example tags were copied onto
  unrelated memories (`vacation planning` on 54 memories vs 1 in control, `moving house` 23 vs 0), and
  the share of tag-overlap links between different conversations rose from 36% to 54%. v2 gives the
  examples as prose, asks for tags specific to the memory, and says not to reuse the examples' words.
  The original `treatment` arm and its results are kept unchanged. The v2 held-out result is reported
  as a post-hoc variant, not as the pre-registered headline.

- 2026-12-10 — **post-hoc, after the v1/v2 results.** Added `treatment-split` (above), the exact
  wording now in `commands/brain/memorize.md`. Reason: free simulations over the stored tags showed v1
  links unrelated memories (54% of tag links cross conversations) and v2 nearly stops linking (1% of
  multi-hop evidence session pairs linked, against 77% for control). Split asks for 3–5 topic `tags`
  (linking) and up to 12 `cues` (search only; the engine indexes cues like tags but never links on
  them). Link quality is now also measured as the share of multi-hop evidence session pairs linked.
  Reported as a post-hoc variant.

- 2026-12-10 — **post-hoc, after the split results.** Added `treatment-split2` (above): only the `tags`
  line changes. Reason: in the real split run, 3–5 "common words" tags were broad (`friendship` 132,
  `family` 90, `values` 73): 41% of multi-hop evidence session pairs linked (control 77%) and 60% of
  links crossed conversations. split2 asks for specific people, places, projects and things plus at most
  one broad topic. Ship criterion for split2 over split: held-out cue recall within 2 pts of split,
  LoCoMo evidence recall within 1 pt of control, and more multi-hop pairs linked with a lower
  cross-conversation share.
