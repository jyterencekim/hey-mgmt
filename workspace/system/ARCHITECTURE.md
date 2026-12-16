# External Activity Pipeline Architecture (`workspace/system/`)

This document describes the architecture of the built-in external activity collector and knowledge pipeline (`workspace/system/`). Teams can run it on member laptops (`./hey cron render`, session-start catch-up) or on their own shared runner / custom chat bot — see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md).

## Ownership & Pipeline Flow

1. **Connectors (`./hey connector`):** Support both `--mode agent-mcp` (host AI agent MCP/plugin tools -> `./hey activity push-events --stdin`) and `--mode api-token` (`./hey activity poll <source>`).
2. **Candidate Prep & Reflection:** `./hey activity prepare-candidates` -> agent classify + reflect -> `./hey activity finalize-reflections`.
3. **Canonical Core:** Only `./hey` commands mutate canonical artifacts, gated by `./hey validate`. Ephemeral watermarks and lock files live under `.runtime/` and `.hey/`.

## Three-Tier Activity Model

| Tier | Gate | Storage | Human role |
| --- | --- | --- | --- |
| Raw events | None (free collection) | Daily logs (`External Signals` section) | — |
| Observations | AI reflection (second pass) | `workspace/system/observations/{YYYY-MM-DD}.md` | Delete noise |
| Team knowledge | AI auto-promotion | `workspace/system/knowledge/{YYYY-MM}.jsonl` + `content/` artifacts | Revoke bad promotions |

## Optional Shared AI Agent Host Integration

Teams that choose to run an always-on AI agent host (such as the built-in Hermes adapter; see [`docs/recipes/README.md`](../../docs/recipes/README.md)) can invoke:
- `./hey activity poll <source>` + `prepare-candidates` + `finalize-reflections`
- `./hey query items "SELECT id, source, title, date FROM knowledge WHERE status IN ('indexed','linked') ORDER BY date DESC LIMIT 20"`
- `./hey activity auto-compact-knowledge`
- `node workspace/system/external-activity-runtime/inbox-slack.mjs notify` (optional Slack Block Kit inbox notifications)
