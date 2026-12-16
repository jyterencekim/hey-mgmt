# External Activity Pipeline Workspace (`workspace/system/`)

`workspace/system/` is the built-in external activity collector and background-pipeline workspace (`role: agent-runtime` in `content/vocab/members.yml`).

> **Teams Operate Differently:** Teams without a dedicated server run external ingestion and daily routines directly from member laptops using `./hey connector`, `./hey activity poll <source>`, and `./hey cron render` (see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md)). Teams that run an always-on AI agent host (such as the built-in Hermes adapter) can wire it to the same `./hey` commands.

## Runtime Surface

- [`external-activity-runtime/`](./external-activity-runtime/): collector libraries and config loader
- [`config/external-activity.yml`](./config/external-activity.yml): collector and member-mapping config
- [`.agents/skills/desk-connectors/SKILL.md`](../../.agents/skills/desk-connectors/SKILL.md): connector setup & agent-managed cron skill
- [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md): full ingestion & topology guide

## Knowledge Base

The activity pipeline captures external context from every poll or `push-events` cycle into a searchable knowledge index using a two-pass AI gate (classify + reflect):

```text
Scheduled or session-start trigger:
  1. ./hey activity poll <source>            <- polls Slack/Confluence/Drive/GitHub (or MCP push-events)
  2. ./hey activity prepare-candidates       <- reads recent events, searches artifacts
  3. Agent classifies + reflects             <- match/distill/skip + promote/observe/filter
  4. ./hey activity finalize-reflections     <- writes observations + auto-promotes
  5. git commit & push                       <- commits observations/ and knowledge/
```

In step 4, `finalizeReflectionDecisions()` routes each decision through the reflection gate:
- **filter** (skip or low confidence) -> knowledge entry as `"indexed"` only
- **observe** (moderate confidence) -> observation file + knowledge entry as `"indexed"`
- **promote** (high confidence) -> observation file + content artifact updated + knowledge entry as `"linked"`

### Storage

| Layer | Path | Git-tracked | Purpose |
| --- | --- | --- | --- |
| Observations | `workspace/system/observations/YYYY-MM-DD.md` | Yes | Daily staging area. Human-browsable, deletable. |
| Durable index | `workspace/system/knowledge/YYYY-MM.jsonl` | Yes | Append-only pointer entries written after reflection. |
| Search cache | `.hey/catalog.sqlite` `knowledge` table | No | Rebuilt by `./hey db build`; queryable via `./hey db query`. |

### Compaction

Normal pipeline writes are append-only to reduce Git conflicts between concurrent agents. Git uses union merge for `workspace/system/knowledge/*.jsonl`. Run compaction when needed:

```bash
./hey activity compact-knowledge
./hey db build
```

Or run the threshold-gated check:

```bash
./hey activity auto-compact-knowledge
```

### Search

```bash
./hey db query "SELECT title, url, date FROM knowledge WHERE status IN ('indexed','linked') AND (title LIKE '%webhook%' OR summary LIKE '%webhook%') ORDER BY date DESC LIMIT 20"
./hey db query "SELECT title, url, date FROM knowledge WHERE source='slack' AND (title LIKE '%accounting%' OR summary LIKE '%accounting%') ORDER BY date DESC LIMIT 20"
./hey activity status
```
