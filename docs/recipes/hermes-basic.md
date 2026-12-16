# Shared AI Agent Host Recipe (Basic): Core LLM Ingestion & Search

Use this **Basic** recipe when your team wants a minimal 24/7 AI agent host (running `hey-mgmt`'s built-in **Hermes** adapter on a Linux VM, cloud instance, container, or mini server) to collect external signals, classify & reflect knowledge with an LLM, and answer read-only Slack search queries — without setting up interactive Slack button plugins or ceremony scaffolds.

---

## 1. Built-in Hermes Touchpoints in `hey-mgmt`

| Component | Path | Purpose |
| --- | --- | --- |
| Gateway LLM Client | [`scripts/lib/hermes-client.mjs`](../../scripts/lib/hermes-client.mjs) | Calls `HERMES_BASE_URL` (default `http://localhost:18789`) using `HERMES_AUTH_TOKEN` or `~/.hermes/hermes.json` (`gateway.auth.token`) |
| Cron Token Loader | [`workspace/system/external-activity-runtime/lib/config.mjs`](../../workspace/system/external-activity-runtime/lib/config.mjs) | `loadHermesSlackToken()` loads `SLACK_BOT_TOKEN` from `~/.hermes/.env` for cron subprocesses without importing unrelated gateway secrets |
| Cron Renderer | [`scripts/lib/desk-cron.mjs`](../../scripts/lib/desk-cron.mjs) | `./hey cron render --job all --json` outputs `hermes cron` registration steps alongside desktop agent examples |

---

## 2. Host Preparation & Workspace Setup

1. Install **Git**, **Node.js** `>= 22.5`, **pnpm** `>= 10`, and **Hermes** (`hermes` CLI & gateway) on your always-on host.
2. Clone your team's management repository and install dependencies:
   ```bash
   git clone <your-team-mgmt-git-url> /srv/<team>-mgmt
   cd /srv/<team>-mgmt
   pnpm install
   ```
3. Configure Git author identity and push credentials on the host (`git config user.name "<bot-name>"`, `git config user.email "<bot-email>"`).
4. Place connector credentials (`SLACK_BOT_TOKEN`, `ATLASSIAN_*`, `NOTION_TOKEN`, etc.) in `~/.hermes/.env` outside Git.

---

## 3. Prevent Double-Polling Across Laptops

Set shared `api-token` sources to `execution_owner: "shared-host"` in `workspace/system/config/external-activity.yml` (or via `./hey connector configure <source> --execution-owner shared-host`). Member laptops automatically skip polling those shared feeds locally and receive updates via `git pull`.

---

## 4. Register the Core LLM `activity-sync` & Compaction Jobs

Render the exact stateless prompt and schedule from `hey-mgmt`:

```bash
./hey cron render --job activity-sync --member "<member-or-bot-id>" --json
```

Register two jobs in `hermes cron` (`deliver: local`, `cwd: /srv/<team>-mgmt`):

1. **`activity-sync` (every 30–120 minutes):**
   - `git pull --rebase origin main`
   - `FISHER_ACTIVITY_BATCH_NO_GIT_SYNC=1 ./hey activity poll <source>` for enabled connectors
   - `./hey activity prepare-candidates` → **LLM agent** classifies unmatched items (`match` | `distill` | `skip`) and reflects (`promote` | `observe` | `filter`) → `./hey activity finalize-reflections --data '{...}'`
   - `./hey validate`, scoped `git add content/ workspace/`, `git commit`, and `git push origin main`
2. **`auto-compact-knowledge` (daily):**
   - Run `node scripts/hey.mjs activity auto-compact-knowledge` to pull `main` and compact superseded rows in `workspace/system/knowledge/*.jsonl` when policy thresholds are met.

---

## 5. Optional Basic Slack Q&A

Bind allowlisted Slack channels (`groupPolicy: allowlist`, e.g. `C0123456789`) to the `/srv/<team>-mgmt` Hermes agent for read-only queries using `./hey db query` against `.hey/catalog.sqlite`.

> **Ready for interactive Slack inbox buttons (`Ack`/`Discard`), DM vs. channel write governance, and scheduled daily scaffolds?** Continue to [`hermes-advanced.md`](hermes-advanced.md).
