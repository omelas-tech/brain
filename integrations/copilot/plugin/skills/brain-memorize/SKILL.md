---
name: brain-memorize
description: Store durable memories (decisions, insights, learnings, preferences, goals, experiences) into the user's global brain (~/.brain) via the brain CLI. Use when the user says "remember this" or "memorize", or when a session produced notable decisions, learnings, or insights worth keeping across sessions and agents.
license: MIT
---

# Brain Memory — Memorize

Decide **what** to remember and **how to classify** it; the `brain memorize`
CLI handles all file operations (IDs, strength/decay computation, directories,
index updates, association edges, search index).

**Default: store immediately, report after.** When the user asked to
memorize, do not ask for confirmation. If they didn't specify content,
extract the most significant decisions, learnings, insights, or experiences
from the current session.

## Classify each memory

- **type** (sets base strength/decay): `decision` 0.85 · `insight` 0.90 ·
  `goal` 0.80 · `experience` 0.75 · `learning` 0.70 · `relationship` 0.70 ·
  `preference` 0.60 · `observation` 0.40
- **cognitive_type**: `episodic` (event-specific), `semantic` (abstracted
  knowledge), `procedural` (skills/workflows)
- **path**: life-domain hierarchy under `~/.brain` — `professional/`,
  `personal/`, `social/`, `family/` with kebab-case subdirectories, e.g.
  `professional/projects/foo/api-decision.md`,
  `personal/health/sleep-routine.md`
- **salience** and **confidence** (0.0–1.0), optional **related**
  memory IDs and **strength_adjustment** (-0.15 to +0.15)
- **tags** (3–5): the specific people, places, projects, pets or things
  the memory is about (`Max the dog`, `Lisbon`, `billing service`), plus at
  most one broad topic (`pets`). Memories that share two tags are linked, so
  avoid broad themes on their own (`family`, `health`) and don't tag the user.
- **cues** (up to 12): the later situations where this memory should come
  back, in the words the user would use *then*. Ask: what would the user be
  talking about when knowing this changes the right reply? Specific to this
  memory (cues only find it, never link it); plain words or phrases with
  spaces, never hyphens. E.g. a dog that gets carsick → a car trip with the
  dog, a move to another city, a visit to the vet. Don't reuse the example's
  words.
- **Values and standing constraints** ("I'd rather…", "I never…", "we
  always…"): store as `preference`, give them cues for the decisions they
  bear on, and offer to pin them; pin only if the user says yes.

## Store

Pipe the classified memories to the CLI as JSON on stdin in **one call**
(append `--sync` only when the user asked to push to Brain Cloud/git):

```bash
BRAIN_AGENT=copilot-cli brain memorize <<'EOF'
{
  "memories": [
    {
      "title": "Short descriptive title",
      "type": "learning",
      "cognitive_type": "semantic",
      "path": "professional/projects/foo/what-i-learned.md",
      "tags": ["foo", "patterns"],
      "cues": ["refactoring the parser", "a flaky test in foo"],
      "salience": 0.6,
      "confidence": 0.9,
      "source": "Session context description",
      "encoding_context": {
        "project": "current-project",
        "topics": ["topic1", "topic2"],
        "task_type": "implementing"
      },
      "content": "# What I Learned\n\nThe main insight was...\n\n## Context\n\nThis came up while...\n"
    }
  ]
}
EOF
```

Then report what was stored: title, ID, path, type, strength, tags, edges
created, and the sync result if `--sync` was used.

## Rules

- **Pinning:** only propose `"pinned": true` (always-injected, decay-exempt)
  for durable conventions/preferences — and only set it with the user's
  agreement.
- **Contradictions:** if the CLI reports `potential_conflicts`, check whether
  the new fact replaced the older one and let the user decide — supersede the
  old fact, keep both scoped (e.g. per project), or reject the new one. Never
  silently keep both. Bound a stale pair noticed later with
  `brain supersede <old_id> --by <new_id>`.
- **Never store secrets, credentials, or trivia.**
- If the `brain` command is not found, tell the user once: install with
  `npm install -g brain-memory`.
