# Fisher's Workspace

> **Optional Topology 3 (Always-On Host):** A dedicated Mac Mini / Hermes host (`Fisher`) is **optional**. Teams without a dedicated machine can run external ingestion and daily routines directly from member laptops using `./hey connector`, `./hey activity poll <source>`, and `./hey cron render` — see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md).

Runtime workspace for **fisher**, the optional always-on team operations agent on a shared Hermes host.

## Authoritative Runtime (When Running Mode B / Topology 3)

Fisher runs on **Hermes** on a dedicated shared host (e.g., an office Mac Mini or VM):

- Hermes owns DMs and allowlisted-channel mentions
- the repo-scoped Fisher agent is `hey-mgmt`
- Hermes owns scheduled activity polling, classification, and reflection-based finalization
- Activity uses a **three-tier model**: raw events → observations → team knowledge (see [ARCHITECTURE.md](./ARCHITECTURE.md))

All legacy runtime code has been removed. Only collector libraries and config remain in `external-activity-runtime/lib/`.

## Runtime Surface

- [`external-activity-runtime/`](./external-activity-runtime/): collector libraries and config loader
- [`config/external-activity.yml`](./config/external-activity.yml): collector/member config plus optional Hermes ownership settings
- [`.agents/skills/desk-connectors/SKILL.md`](../../.agents/skills/desk-connectors/SKILL.md): connector setup & agent-managed cron skill
- [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md): full ingestion & topology guide

## Required Operator State (Shared Host Only)

If deploying Fisher on a shared Hermes host:

- Slack ingress for DMs plus the allowlisted team channels
- the repo-scoped `hey-mgmt` Fisher workspace at `/path/to/hey-mgmt`
- scheduled activity jobs configured in Hermes
- runtime secrets in `~/.hermes/.env`; repo-local `.env` files are for direct shell dry-runs or laptop-only execution

Digest and moderation delivery SHOULD use the button-based digest flow, not per-candidate approval polling.

## Knowledge Base

The activity pipeline captures external context from every poll or `push-events` cycle into a searchable knowledge index:

### How it works

The pipeline uses a two-pass AI gate (classify + reflect):

```
Scheduled or session-start trigger:
  1. ./hey activity poll <source>            ← polls Slack/Confluence/Drive/GitHub (or MCP push-events)
  2. ./hey activity prepare-candidates       ← reads recent events, searches artifacts
  3. Agent classifies + reflects             ← match/distill/skip + promote/observe/filter
  4. ./hey activity finalize-reflections     ← writes observations + auto-promotes
  5. git commit & push                       ← commits observations/ and knowledge/
```

In step 4, `finalizeReflectionDecisions()` routes each decision through the reflection gate:
- **filter** (skip or low confidence) → knowledge entry as `"indexed"` only
- **observe** (moderate confidence) → observation file + knowledge entry as `"indexed"`
- **promote** (high confidence) → observation file + content artifact updated + knowledge entry as `"linked"`

On a shared Hermes host, a batched digest can be posted twice daily (12:00, 18:00 KST) to `#<team>-internal` with reject/revoke/delete buttons.

### Storage

| Layer | Path | Git-tracked | Purpose |
|-------|------|-------------|---------|
| Observations | `workspace/fisher/observations/YYYY-MM-DD.md` | Yes | Daily staging area. Human-browsable, deletable. |
| Durable index | `workspace/fisher/knowledge/YYYY-MM.jsonl` | Yes | Append-only pointer entries. Written after reflection only when source, object id, title, date, and signature are present. |
| Search cache | `.hey/catalog.sqlite` `knowledge` table | No | Rebuilt by `./hey db build`; readers apply logical upsert by signature, and `./hey search --include-knowledge` rebuilds when tracked knowledge is newer. |

Each pointer entry contains: source, title, summary (raw, never agent-generated), URL, actors, workspace_owner, date, classification, status, relevance_score, signature. No raw message content — just enough to locate the original.

### Compaction

Normal pipeline writes are append-only to reduce Git conflicts between concurrent agents. Git uses union merge for `workspace/fisher/knowledge/*.jsonl`, so concurrent appended rows are retained during rebase instead of forcing one side to overwrite the other. Search and status readers deduplicate logically. If the durable files need physical cleanup, run compaction from a single owner context after pulling latest `main`:

```bash
./hey activity compact-knowledge
./hey db build
```

Scheduled compaction check:

```bash
./hey activity auto-compact-knowledge
```

The command pulls latest `main`, measures raw rows versus logical rows, and only rewrites JSONL when the policy thresholds in `content/policies/external-activity.yml` are met. By default it waits at least 24 hours between compactions and compacts when either 500+ superseded rows at 20%+ garbage are present, or a weekly periodic check sees 50+ superseded rows.

### Search (any team member)

```bash
# English search
./hey search "webhook retry" --include-knowledge

# Korean search (CJK-aware tokenization — 2-char Hangul tokens supported)
./hey search "웹훅 재시도" --include-knowledge

# Scoped to one member
./hey search "API schema" --include-knowledge --knowledge-owner alice

# All members
./hey search "API schema" --include-knowledge --knowledge-owner "*"

# Direct SQL
./hey db query "SELECT title, url, date FROM knowledge WHERE source='slack' ORDER BY date DESC LIMIT 10"
```

### Search via Slack (Optional Shared Host)

When running Hermes/Fisher, Fisher's tool registry includes `search_knowledge`:
- Ask Fisher on Slack: *"what did the team discuss about webhook retries last week?"*
- Retrieval-style Slack questions MUST follow [`playbook_retrieval-protocol`](../../content/playbooks/playbook_retrieval-protocol.md).

Expected answer shape:

```text
Retrieval proof: checked 5 candidates across content/tasks, content/notes, git log, and Fisher knowledge; disconfirmed the legacy retry path with backoff/jitter searches.
Winner: task_add-webhook-retry-gates because it contains the backoff gate plus default 30s retry cap.
```

### Verifying knowledge capture is working

```bash
# Check for knowledge entries (after a few poll cycles)
ls workspace/fisher/knowledge/
wc -l workspace/fisher/knowledge/2026-11.jsonl

# Rebuild search cache and query
./hey db build
./hey db query "SELECT count(*) FROM knowledge"
./hey db query "SELECT classification, count(*) as cnt FROM knowledge GROUP BY classification"
```

### Relevance scoring

Each entry carries a `relevance_score` that controls search ranking:
- High-confidence skip → low relevance (filtered out by default threshold 0.15)
- Match/distill → relevance proportional to agent confidence
- Linked (auto-promoted) entries → boosted relevance (1.2x)
- Revoked entries → boost removed, demoted to observation tier

Search results multiply knowledge scores by 0.8 when merged with artifact results, so canonical artifacts rank higher than external context pointers.

### Status and health

```bash
./hey activity status           # human-readable pipeline health
./hey activity status --json    # structured JSON
./hey activity post-status      # post to configured Slack channel
```

Or DM Fisher on Slack (if running Mode B): `status`, `health`, or `diagnose`.

## Verification

```bash
./hey validate
node --test scripts/lib/__tests__/activity.test.mjs workspace/fisher/external-activity-runtime/lib/*.test.mjs
```

## References

- [How to talk to Fisher](../../docs/FISHER_GUIDE.md) — optional Slack agent guide
- [External Activity Runtime docs](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md) — laptop-only topologies, Slack/Confluence setup, and shared host guide
- [Architecture](./ARCHITECTURE.md)
