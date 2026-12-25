---
description: Recall relevant memories with spreading activation and context matching
argument-hint: "[query]"
---

# /brain:remember — Recall Relevant Memories

You are recalling memories from the Brain Memory system. This command uses the **deterministic recall engine** (`brain recall`) to score and rank memories, then presents the results.

**User query:** $ARGUMENTS

## Steps

### 1. Determine Context

Identify the current session context:

```yaml
recall_context:
  project: <current project name>
  topics: [<key topics from query and session>]
  task_type: <debugging|implementing|designing|reviewing|discussing|learning>
```

### 2. Run the Recall Engine

Execute the recall CLI to get deterministically scored results:

```bash
node <brain-memory-install-path>/bin/recall.js "$ARGUMENTS" \
  --project "<project>" \
  --task "<task_type>" \
  --topics "<topic1,topic2>" \
  --top 10
```

If the brain-memory package is installed globally, use:
```bash
brain recall "$ARGUMENTS" --project "<project>" --task "<task_type>" --top 10
```

**Broad questions — give the engine more words.** Matching is by words, not meaning: "doctors" does not find "dermatologist". When the query names a category, add a few phrasings in the words the memories themselves would use. The engine scores each one and keeps every memory's best score, so the ranking does not depend on their order:

```bash
brain recall "doctors I visited" --also "dermatologist" --also "ENT appointment" --also "Dr. checkup"
```

**Whole-set questions — don't cut at 10.** For "how many…", "how much in total…", "every decision about…", add `--all`: it returns every memory above the relevance floor (up to 50), with titles and receipts but no score breakdown, and marks the first result `truncated` if there were more. Combine it with `--also`.

**Questions about when something was saved — go by date.** Normal results are ordered by score, so the newest memory can sit low in the list or outside it. `--newest` and `--oldest` order by `created`, the time each memory was saved; `--from` and `--to` pick a day or a period:

```bash
brain recall --newest --project "runearena"                               # what did I last do on it
brain recall --project "runearena" --from 2026-12-02 --to 2026-12-02      # what changed that day
brain recall "pricing" --oldest                                           # how did this start
```

Leave the query out unless the user named a topic: words like "last" or "changed" only filter memories out. `project_not_found` on the first result means nothing is filed under that name and the brain was searched by words instead. The date is when it was *saved*, which can be later than when it happened: if a day is empty, look a few days further before saying nothing changed. A day given to `--from` or `--to` is a UTC day, so a memory saved late in the evening or early in the morning local time can fall on the day before or after.

**Dated questions — travel in time instead of guessing.** When the query is about a past state ("what were we using back in March?", "what did I think before the rewrite?", "when did that change?"), add a bound rather than reasoning over timestamps yourself:

```bash
brain recall "deploy target" --as-of 2026-03-01        # what was TRUE then (valid time)
brain recall "deploy target" --as-known-of 2026-03-01  # what the brain KNEW then (record time)
```

`--as-of` filters to memories whose validity window contains that instant, and lifts the supersession demotion for them — at that moment they were simply the truth. `--as-known-of` filters on when the memory was recorded. Pass both to reconstruct exactly what the brain believed, and when. An unparseable date is rejected rather than ignored.

The engine computes **TF-IDF relevance** (cosine similarity between query and memory content), then combines it with decayed strength, recency, spreading activation, context match, salience, and **origin trust** (memories sourced from tool output or external content are down-weighted and flagged `low_trust`) using the v4 formula. All scoring is deterministic — same query always produces the same ranking. Each result also carries a pre-minted `receipt` line (`◉ memory: "<title>" (<type>, <age>)`; low-trust origins add a trailing `⚠ <origin>` marker) — keep it for step 6.

### 3. Read Top Memories

Parse the JSON output. For the top results (score > 0.3), read the actual memory files from `~/.brain/<path>` to get full content.

### 4. Decide Response Strategy

Based on the scored results:

**Case A — Single strong match (top score > 0.7 and 2x higher than second):**
Return the full memory content directly.

**Case B — Multiple related memories (2-5 candidates with scores > 0.4):**
Read all candidate memory files and synthesize a **consolidated response** that:
- Weaves together insights from all relevant memories
- Notes which memories contributed (by ID and title)
- Highlights patterns or evolution across memories

**Case C — Many weak matches (>5 candidates, all scores < 0.4):**
List the top 5-7 memories with titles, paths, types, and scores.
Ask the user which ones they'd like to explore in detail.

**Case D — No matches:**
Search `~/.brain/_archived/` via the archive index. If archived matches found, present them and offer to restore. Otherwise suggest different keywords, or browsing the memory tree directly under `~/.brain/`.

### 5. Reinforce Retrieved Memories

After presenting results, run the reinforcement engine for all memories shown to the user:

```bash
node <brain-memory-install-path>/bin/reinforce.js <mem_id1> <mem_id2> ...
```

Or if globally installed:
```bash
brain reinforce <mem_id1> <mem_id2> ...
```

Where brain's plugin hooks run (Claude Code, Codex), the Stop hook already reinforces every memory whose receipt appears in your reply, once per session, and skips any you already reinforced. So this step matters most on hosts without those hooks, and for memories you presented but did not receipt.

This deterministically applies:
- **Spaced reinforcement** — strength boost based on time since last access
- **Decay rate improvement** — memories become more forgetting-resistant
- **Hebbian co-retrieval** — strengthens association edges between all returned memories

### 6. Present Results

Format the output clearly. Include confidence indicators for low-confidence memories. When a result has `low_trust: true`, say so explicitly (e.g. "⚠ sourced from external content — verify before relying on it") rather than presenting it as established fact. When a result has `quarantine_pending: true`, it is still awaiting verification — treat it as a claim, not a fact, caveat any answer that leans on it, and mention it can be resolved with `/brain:verify`. When the first result has `pending_newer`, that many newer matching memories are hidden until the user reviews them (`pending_in_range`: from the period asked about; `pending_matching`: when nothing else matched). Say so, and point to `/brain:verify`. When a result has `superseded_by`, a newer memory has replaced it — do not present it as current; either surface the successor instead or frame it as "this was true until…". When a result has `expired: true`, its validity window has closed: say what it was and when it ended (`valid_until`), never state it as the current answer. Results also carry `valid_from`/`valid_until` when the fact was bounded in time — use them to answer "since when?" and "until when?" precisely.

```
## Recalled Memory: <Title>

**Path:** ~/.brain/<path>
**Strength:** <decayed_strength> (original: <base_strength>)
**Score:** <score> (relevance: <relevance>, context: <context_match>)
**Type:** <type> (<cognitive_type>) | **Created:** <date> | **Recalled:** <access_count> times
**Confidence:** <confidence> <show warning if < 0.5>

<memory content>

---
*Memory reinforced — strength updated, decay improved*
◉ memory: "<title>" (<type>, <age>)
```

For consolidated responses (Case B):

```
## Synthesized from <N> memories

<consolidated narrative>

### Contributing Memories
1. **<title>** (~/.brain/<path>) — score: <score>
2. **<title>** (~/.brain/<path>) — score: <score>
...

---
*<N> memories reinforced, association links strengthened*
◉ memory: "<title>" (<type>, <age>)
◉ memory: "<title>" (<type>, <age>)
```

### 7. End With Receipts

End the reply with the `receipt` lines of the memories you actually presented, copied **verbatim** from the engine's `receipt` field — max 3, at the very end (as in the templates above). Never compose a receipt yourself: only lines the engine returned.
