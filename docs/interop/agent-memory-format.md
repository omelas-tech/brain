# Brain and the shared agent-memory record

In November 2026 the LoreKit project proposed a shared record format for agent memory
([post](https://www.lorekit.io/blog/open-agent-memory-format)): a small envelope in frontmatter, a
Markdown body, a handful of operations, and conformance tests instead of a reference implementation.

`brain port` reads and writes that record as the `agent-memory` format:

```bash
brain port export --format agent-memory --out ./records    # one Markdown file per memory
brain port import --from agent-memory ./records            # imports wait for review
```

This page says how each field maps, what does not map, and where brain would fail the conformance
checks the post describes.

## Status

The proposal is a draft by one project. Its post says the example record illustrates the data model
and that the field names are not themselves proposed. There is no spec document, no version beyond
the `agent-memory/0.1` string in the example, and no published test suite. Types, required fields and
allowed values below are read off that one example. Expect this adapter to change when the format
does.

## Export: brain to record

| Record field | What brain writes | Notes |
|---|---|---|
| `spec` | `agent-memory/0.1` | The string from the example. |
| `id` | A UUID derived from the brain id | Deterministic, so exporting twice gives the same id. The brain id is kept in `brain.id`. |
| `address` | `{ level: global, value: "" }` | A brain belongs to one person and has no repo or team address. The project a memory was written in is a recall signal, not an address, so it is not exported as one. |
| `key` | A slug of the title, made unique | Also the file name. |
| `kind` | The brain type (`decision`, `insight`, `goal`, `experience`, `learning`, `relationship`, `preference`, `observation`) | The proposal lists no vocabulary for `kind`. |
| `version` | `1` | Brain does not count corrections to a memory. |
| `supersedes` | The id of the memory this one replaced | Written only when that memory is in the same export. See below. |
| `written_by` | `{ type: person, name: user }` for `origin: user`, otherwise `{ type: agent, name: brain }` | Who wrote the record. Where the content came from is a separate field in brain; see `brain.origin`. |
| `content_type` | `text/markdown` | |
| `lifecycle.expires_at` | The memory's `valid_until`, or `null` | The nearest fit. See "Three clocks" below. |
| `lifecycle.extended_by` | `none` | Nothing extends a validity window in brain. Recall slows decay, which is a different mechanism. |
| `attributes` | `brain.id`, `brain.title`, `brain.type`, `brain.origin`, `brain.created`, `brain.tags`, `brain.valid_from`, `brain.valid_until` | Everything the envelope has no place for. Scalars only; tags are comma-joined. |
| body | The memory's Markdown content | |

Export writes only what recall could show. Memories pending verification, consent-hidden sensitive
memories and expired memories are left out, and the command counts each kind it skipped.

## Import: record to brain

| Brain field | Read from | Fallback |
|---|---|---|
| title | `attributes.brain.title` | `key`, with dashes as spaces |
| type | `attributes.brain.type`, then `kind` | `learning` when neither is a brain type |
| content | body | Records with an empty body are skipped |
| tags | `attributes.brain.tags` | none |
| `valid_from` | `attributes.brain.valid_from` | unset |
| `valid_until` | `attributes.brain.valid_until`, then `lifecycle.expires_at` | unset |
| origin | never read from the record | `external`, or `user` with `--trust` |

Every import goes through `brain memorize`, so origin policy, content lint and quarantine apply. A
record's `written_by` is a claim made by a file, so it never decides trust: it is kept as a note in
the memory's `source` and nothing more.

Not imported: `id`, `address`, `version`, `supersedes`, and any attribute outside `brain.*`.

## What survives brain → record → brain

| Survives | Does not survive |
|---|---|
| title, content, type, tags | strength, decay rate, salience, confidence |
| validity window (`valid_from`, `valid_until`) | associations and recall history |
| the recorded date, as a note in `source` | pins |
| | origin: a re-import is `external` or `user`, whatever it was before |
| | the exact creation time |

## Against the proposal's conformance checks

The post names four checks. Brain passes none of them cleanly, and the reasons are design choices
rather than gaps to close quickly.

| Check | Result | Why |
|---|---|---|
| A record round-trips with nothing lost | Partial | The envelope fields brain uses come back. `id`, `address`, `version` and `supersedes` are not kept on import. |
| Unknown attributes survive a rewrite | No | A brain memory has no open attribute bag. Attributes from other tools are dropped on import. |
| Expiry behaves as declared | Partial | `expires_at` becomes `valid_until`. After that instant brain demotes the memory and marks it expired; it does not delete it. |
| A superseded record reads as superseded | No, across an export | Inside brain a superseded memory is marked and demoted. Export leaves expired memories out, and superseding closes the old memory's window, so the old record is not in the export for the new one to point at. |

## Where the record is narrower than brain

These are the places the mapping had to bend. They are offered as input to the format.

**Writer and source are two questions.** `written_by` records who wrote the record. Brain's `origin`
records where the content came from: the user said it, the agent inferred it, it was read out of a
tool result, or it came from an email or web page. An agent writes all of the last three, and they
deserve different trust. The post names shared memory as a prompt-injection channel; the field that
defends against it is the source of the content, and the example has only the writer.

**Three clocks, one field.** Brain keeps when a fact was recorded (`created`), when it was true
(`valid_from` / `valid_until`), and neither of those is a storage expiry. The example record has
`lifecycle.expires_at` and no timestamps at all. "Delete this after March" and "this stopped being
true in March" need different handling by a reader: the first should vanish, the second should be
shown as history.

**No review state.** Brain holds writes from untrusted sources until a person approves them. A record
has no way to say "nobody has reviewed this yet", so a reader cannot tell a reviewed memory from an
unreviewed one. Brain's answer on export is to leave unreviewed memories out.

**Personal memory has no address.** `address` assumes a memory belongs to a repo, project or branch.
One person's memory across all their projects fits only as `global` with an empty value.

**`kind` has no vocabulary.** Two tools can both write `kind` and mean unrelated things. Brain writes
its own type and also repeats it under `brain.type` so it can read it back with certainty.
