# Shared Runner Recipes (Optional)

Most individuals and teams can run `hey-mgmt` directly from desktop AI apps (`README.md`, `docs/ONBOARDING.md`) with zero servers (`Topology 1` or `Topology 2` in [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../EXTERNAL_ACTIVITY_RUNTIME.md)).

When your team wants unattended background sync, scheduled digests, or a 24/7 conversational chat bot, pick the tier that matches your infrastructure:

| Tier | Recipe | What You Get | Infrastructure Required |
| --- | --- | --- | --- |
| **Default (No Recipe Needed)** | [`docs/ONBOARDING.md`](../ONBOARDING.md) | Session-start catch-up or desktop AI agent schedule (`./hey cron render`) | Member laptops only |
| **Basic** | [`shared-runner-basic.md`](shared-runner-basic.md) | Scheduled external polling, knowledge compaction, initiative alerts, and optional daily scaffolds | GitHub Actions **or** any Linux VM / container cron (zero bot daemons) |
| **Advanced** | [`hermes-shared-runner-advanced.md`](hermes-shared-runner-advanced.md) | 24/7 conversational Slack bot (`@<your-bot>`), interactive Slack inbox buttons (`Ack`/`Discard`), and scheduled AI reflection via `hey-mgmt`'s built-in **Hermes** adapter | Always-on Linux VM, cloud instance, container, or mini server running Hermes |
