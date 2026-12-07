# Shared Runner Recipe (Basic): Stateless Scheduled Sync

Use this **Basic** recipe when you want `hey-mgmt` to poll external tools, compact knowledge logs, and check initiative alerts automatically while member laptops are closed — without running a conversational chat gateway or opening inbound ports.

> **Prerequisite:** Configure your connectors first via `./hey connector configure` (see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../EXTERNAL_ACTIVITY_RUNTIME.md)).

---

## 1. Prevent Double-Polling Across Laptops

When a shared runner handles `api-token` polling for shared channels or spaces, set `execution_owner: "shared-host"` for those sources in `workspace/fisher/config/external-activity.yml` (or via `./hey connector configure <source> --execution-owner shared-host`). Member desks automatically skip polling those feeds locally and receive updates via `git pull`.

---

## 2. Option A — GitHub Actions Scheduled Runner (Zero Servers)

Add `.github/workflows/mgmt-scheduled-sync.yml` to your team's mgmt repository and store connector tokens (`SLACK_BOT_TOKEN`, `ATLASSIAN_EMAIL`, `ATLASSIAN_API_TOKEN`, `ATLASSIAN_BASE_URL`, `NOTION_TOKEN`) in **GitHub Repository Secrets**:

```yaml
name: mgmt-scheduled-sync

on:
  schedule:
    - cron: '0 */2 * * *'   # Every 2 hours (UTC)
  workflow_dispatch: {}

concurrency:
  group: mgmt-scheduled-sync
  cancel-in-progress: false

permissions:
  contents: write

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: pnpm/action-setup@v4
        with:
          version: 10

      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'pnpm'

      - run: pnpm install --frozen-lockfile

      - name: Poll enabled api-token connectors & compact knowledge
        env:
          FISHER_ACTIVITY_BATCH_NO_GIT_SYNC: '1'
          SLACK_BOT_TOKEN: ${{ secrets.SLACK_BOT_TOKEN }}
          ATLASSIAN_EMAIL: ${{ secrets.ATLASSIAN_EMAIL }}
          ATLASSIAN_API_TOKEN: ${{ secrets.ATLASSIAN_API_TOKEN }}
          ATLASSIAN_BASE_URL: ${{ secrets.ATLASSIAN_BASE_URL }}
          NOTION_TOKEN: ${{ secrets.NOTION_TOKEN }}
        run: |
          for src in slack confluence drive github; do
            node scripts/hey.mjs activity poll "$src" || true
          done
          node scripts/hey.mjs activity auto-compact-knowledge || true
          node scripts/hey.mjs initiative alert || true
          node scripts/hey.mjs index build
          node scripts/hey.mjs validate

      - name: Commit and push updated workspace state
        run: |
          git config user.name "mgmt-bot"
          git config user.email "mgmt-bot@users.noreply.github.com"
          git add content/ workspace/ index/
          if ! git diff --cached --quiet; then
            git commit -m "chore: scheduled external activity sync"
            git pull --rebase origin main
            git push origin main
          fi
```

---

## 3. Option B — Minimal Linux VM or Container Cron

If you already run a small Linux VM or container, generate stateless job prompts and schedules directly from `hey-mgmt`:

```bash
./hey cron render --job all --member "<bot-or-member-id>" --json
```

In each scheduled script or container cron entry:
1. Check cooldown and lock state with `./hey cron preflight --job activity-sync --pull --json`.
2. Run `FISHER_ACTIVITY_BATCH_NO_GIT_SYNC=1 ./hey activity poll <source>` for enabled connectors.
3. Optionally run `./hey loop digest --member <id> --record` or `./hey log scaffold --member <id>` for members who have `x_ceremony_cron: true` in `content/vocab/members.yml`.
4. Finish with `./hey validate`, scoped `git add` + `git commit` + `git push`, and `./hey cron complete --job activity-sync --status ok`.

> **Want live `@<your-bot>` Slack Q&A, AI reflection, and interactive Slack inbox buttons?** Upgrade to the [`hermes-shared-runner-advanced.md`](hermes-shared-runner-advanced.md) recipe.
