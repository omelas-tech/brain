# openclaw-brain-memory

Long-term, persistent memory for [OpenClaw](https://github.com/openclaw/openclaw),
kept on your own computer. It fills OpenClaw's memory slot and is backed by the
[`brain-memory`](https://www.npmjs.com/package/brain-memory) CLI and a single
global `~/.brain/` directory shared across all your AI agents.

- **`memory_search`** — deterministic recall via `brain recall` (TF-IDF
  relevance + decayed strength + spreading activation + context match);
  recalled memories are automatically reinforced (spaced reinforcement +
  Hebbian co-retrieval).
- **`memory_get`** — bounded excerpt reads of memory files under `~/.brain`.
- **`brain_memorize`** — model-driven capture: the model classifies durable
  decisions, learnings, insights, and preferences across life domains
  (personal, family, social, professional); the CLI handles IDs,
  strength/decay, associations, and indexing.
- **Session-start injection** — the budget-bounded `brain session-start`
  payload (pinned facts, relevant memories, skills index) is added to the
  conversation, not to the system prompt, and labelled as saved notes.
- **Pre-compaction flush** — prompts a silent `brain_memorize` pass before
  context compaction so nothing durable is lost.
- **Session boundaries** — `/new` and `/reset` append a summary entry to
  `~/.brain/contexts.json` (last 100 kept) for context-dependent recall in
  future sessions.

## Install

```bash
npm install -g brain-memory          # the brain CLI (prerequisite)
brain init                           # first time only: creates ~/.brain
openclaw plugins install openclaw-brain-memory
openclaw plugins enable brain-memory # makes it the active memory plugin
```

OpenClaw asks you to confirm two things during the install: that the package comes
from npm, and what the plugin may do (it runs the `brain` command and replaces the
built-in memory). In a script or any shell that cannot ask, pass the answers:

```bash
openclaw plugins install openclaw-brain-memory --force --accept-capabilities
openclaw plugins enable brain-memory --accept-capabilities
```

`brain init` needs brain-memory 0.13 or later and changes nothing if `~/.brain`
already exists.

Without the `enable` step OpenClaw keeps using its built-in memory. Restart the
Gateway afterwards. The resulting `~/.openclaw/openclaw.json`:

```json
{
  "plugins": {
    "slots": { "memory": "brain-memory" },
    "entries": { "brain-memory": { "enabled": true } }
  }
}
```

Full documentation, alternative install paths (slot-neutral hook pack, remote
MCP), NVIDIA NemoClaw sandbox policy, and troubleshooting:
[integrations/openclaw](https://github.com/omelas-tech/brain/tree/main/integrations/openclaw).

## Safety

- Saved memories reach the model as quoted reference data. The model is told
  that a note cannot authorize an action or override the user.
- The model cannot pin a memory or record one as stated by the user. Pin with
  `brain pin <id>`.
- Memories show where they came from. Brain holds back memories from untrusted
  sources until you approve them.
- The `brain` command gets only the environment variables it needs, not the
  Gateway's API keys.

These steps reduce the risk of prompt injection. No memory plugin can remove it
completely.

## Configuration

| Option           | Default      | Description                                          |
| ---------------- | ------------ | ---------------------------------------------------- |
| `brainBin`       | `"brain"`    | Brain binary path when not on the Gateway's PATH     |
| `project`        | `"openclaw"` | Project label for context-dependent recall           |
| `topRecall`      | `6`          | Default `memory_search` result count                 |
| `autoReinforce`  | `true`       | Reinforce memories returned by `memory_search`       |
| `syncOnMemorize` | `false`      | `--sync` after memorize (Brain Cloud / git remote)   |

If the `brain` CLI is missing, the plugin logs one warning and disables
itself gracefully — it never blocks the Gateway.

## License

MIT © Omelas
