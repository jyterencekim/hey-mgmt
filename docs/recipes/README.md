# Shared AI Agent Host Recipes (Optional)

Most individuals and teams can run `hey-mgmt` directly from desktop AI apps (`README.md`, `docs/ONBOARDING.md`) with zero servers (`Topology 1` or `Topology 2` in [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../EXTERNAL_ACTIVITY_RUNTIME.md)).

**Why an AI agent runtime is required for scheduled ingestion:**
`./hey activity poll <source>` only fetches raw events (`candidate_count: 0`). Filtering noise, matching signals to existing tasks/decisions, distilling observations, and updating durable knowledge (`workspace/system/observations/` and `workspace/system/knowledge/*.jsonl`) run inside an **LLM agent turn** (`./hey activity prepare-candidates` → 2-pass LLM `classify` + `reflect` → `./hey activity finalize-reflections`, paired with `auto-compact-knowledge`). Because of that, scheduled shared-host runs always use an AI agent host (or each member's desktop AI agent scheduler) rather than bare shell scripts.

Choose the tier that fits your team:

| Tier | Guide | What You Get | Runtime |
| --- | --- | --- | --- |
| **Default (No Shared Host Needed)** | [`docs/ONBOARDING.md`](../ONBOARDING.md) | Session-start auto catch-up or desktop AI agent scheduler (`./hey cron render`) | Member laptops (Claude, Codex, Antigravity) |
| **Basic Shared Host** | [`hermes-basic.md`](hermes-basic.md) | 24/7 LLM activity collection, 2-pass knowledge reflection & compaction, `execution_owner: "shared-host"` dedup, and basic Slack search Q&A | Always-on host running Hermes (built-in adapter) |
| **Advanced Shared Host** | [`hermes-advanced.md`](hermes-advanced.md) | Everything in Basic, plus 2-hour interactive Slack inbox buttons (`Ack`/`Discard`), moderation buttons, DM vs. channel write-safety rules, opt-in ceremony scaffolds (`x_ceremony_cron`), and SSH/Tailscale operator access | Always-on host running Hermes + Slack Block Kit plugin |
