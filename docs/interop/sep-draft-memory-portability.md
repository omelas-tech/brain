# Draft: memory portability with provenance, as an MCP extension

**Status:** working draft, not submitted. Written December 2026 to be proposed to the Model Context
Protocol as an extension (`io.modelcontextprotocol/memory`). Field names follow the shared
agent-memory record (see [agent-memory-format.md](agent-memory-format.md)) where one exists.

## Why another attempt

The last proposal, [RFC #2043](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/2043)
(January 2026), suggested two tools, `export_memory` and `import_memory`, and an interchange format
(MIF). It is closed. It asked the community one open question it did not answer: *"What additional
considerations for security/privacy?"*

That question is the reason portability has not happened. Every assistant now offers to *import*
memory from its rivals: Claude, Gemini and Mistral all ship prompt-paste or chat-history import. None
of them *exports* structured memory, and a memory store that accepts imports without knowing where
they came from is a poisoning channel. The 2026 security results are blunt about it:

- Writes from outside content persist and get acted on. MemSecBench (arXiv 2607.27080): poison
  persisted in 84% of cases, and selective repair worked in only 56%.
- Down-weighting untrusted memories does not defend; excluding them does. In brain's own run on
  LongMemEval-S, a planted wrong answer ranked first for 90% of questions when untrusted memories
  were down-weighted, and 0% when they were excluded until reviewed.
- Signing provenance at write time stops unsigned injection outright. SMSR (arXiv 2606.12703) cut it
  from 93–100% success to 0%, and proved no retrieval filter without provenance can be certified.

So this draft standardises the part RFC #2043 left open. Moving bytes is easy. The receiver has to
know **who wrote each memory, where its content came from, and whether that is provable**, and an
import has to be able to arrive *held for review*, not live.

## Scope

In scope:
- a record envelope with provenance and an optional signature;
- two methods, `memory/export` and `memory/import`;
- what a receiver must do with an imported record.

Out of scope: retrieval, ranking, embeddings, graphs, consolidation. Those differ per product and
should.

## Capability

```json
{
  "capabilities": {
    "extensions": {
      "io.modelcontextprotocol/memory": { "export": true, "import": true, "signatures": ["ed25519"] }
    }
  }
}
```

## The record

The shared agent-memory envelope, plus a `provenance` block:

```yaml
---
spec: agent-memory/0.1
id: 7f0c6c1e-…                # stable across exports
key: deploy-target
kind: decision
written_by: { type: agent, name: claude-code }
content_type: text/markdown
lifecycle: { expires_at: null, extended_by: none }
provenance:
  origin: user                 # user | agent-inferred | tool-output | external
  recorded_at: 2026-11-30T10:12:00Z
  valid_from: 2026-11-01T00:00:00Z     # optional; when the fact became true
  valid_until: null
  source: "episode:claude-code/aaa-111#L42"   # optional; what the memory was distilled from
  signature:                    # optional
    alg: ed25519
    key_id: 3f9a…               # first 16 hex of sha256(SPKI DER)
    public_key: MCowBQYDK2VwAyEA…   # base64 SPKI DER
    value: base64…              # over the canonical payload below
supersedes: [ "1b2c…" ]
---
We deploy to Fly.io.
```

`origin` says where the content came from. `written_by` says who wrote the record. They are
different claims, and only `origin` decides trust.

### Canonical payload

The signature covers this JSON, with this key order and no whitespace:

```json
{"v":1,"id":"…","type":"decision","origin":"user","created":"…","title":"…","body":"<sha256 hex of the trimmed body>","authorization":false}
```

This is the payload brain signs today (`src/signing.js`). `authorization` marks a memory that grants
the agent a permission ("you may deploy without asking"). It is signed, so a record cannot gain or
lose that marker without breaking the signature.

## Methods

### `memory/export`

Params: `{ cursor?, since?, include_pending?: false }`. Result: `{ records: [...], nextCursor? }`.

A server MUST NOT export memories it is holding for review unless `include_pending` is set. When it
is set, those records carry `provenance.pending_review: true`. A server SHOULD NOT export memories it
would not show in its own recall, such as consent-hidden sensitive memories.

### `memory/import`

Params: `{ records: [...], trust?: "verify" | "user" }`. Result:
`{ stored: n, held_for_review: n, rejected: [{ id, reason }] }`.

## Receiver rules (the part that matters)

1. **Origin is never upgraded by import.** An imported record's origin is at most what its
   signature proves. A record that is unsigned, or whose signer the receiver does not trust, is
   stored as `external`, whatever it claims.
2. **Untrusted imports are held, not live.** A record stored as `external` or `tool-output` MUST be
   held for review and left out of recall until the user approves it. Down-weighting it is not
   enough (see above).
3. **`trust: "user"` is the user's statement, not the sender's.** A host may offer it when the user
   is importing their own export. It MUST come from the user, never from a model or a record.
4. **Authorization records are always held.** A record with `authorization: true` MUST be held for
   review regardless of signature, and MUST NOT be pinned or loaded automatically.
5. **Signatures are checked against the receiver's own trust list.** A public key carried inside a
   record is a claim. It identifies the signer; it does not make the signer trusted.
6. **Supersession waits for review.** A held record's `supersedes` MUST NOT demote existing memories
   until the record is approved. Otherwise a poisoned import can hide a true memory without anyone
   reviewing anything.

## What brain implements today

| Piece | Status |
|---|---|
| Record export/import (`brain port --format agent-memory`) | Shipped (unreleased) |
| Imports held for review unless `--trust` | Shipped (0.5.0) |
| Ed25519 signatures on every write, local trust list, `brain keys` | Shipped (unreleased); not yet written into exported records |
| Supersession deferred for held writes | Shipped (0.5.0) |
| `memory/export` / `memory/import` as MCP methods | Not built |

## Open questions

- Should `origin` stay four-valued, or should hosts be able to add values (for example `email`)?
- Key discovery: should a server publish its public key in its MCP Server Card, so a user can trust
  a connector's key without copying it by hand?
- Who signs memories that a host writes on the model's behalf? Brain's position is that the host
  should set `origin` from what the agent actually read during the turn, then sign. A signature
  proves who wrote a memory, not whether the writer told the truth about where it came from.
