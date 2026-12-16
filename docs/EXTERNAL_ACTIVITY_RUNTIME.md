# External Activity Runtime

`hey-mgmt` bridges external activity from Slack, Google Drive, GitHub, Confluence, Notion, and Gmail into the markdown-first core.

## Core Contract

Canonical knowledge lives only in:

- `content/`
- `workspace/`

External ingestion always respects this contract:

- Only `./hey` commands mutate canonical artifacts
- `./hey validate` gates every write (and runs via `.githooks/pre-commit`)
- Ephemeral runtime state, watermarks, and lock files live under `.runtime/` and `.hey/`
- Source references use `x_external_refs`

---

## Three Supported Operating Topologies (With or Without a Shared Runner)

You do **not** need a dedicated always-on server to use external ingestion. Choose the topology that fits your team:

### Topology 1 — Zero-Scheduler / Session-Start Auto Catch-Up (No Cron, No Server)

Best for solo desks or lightweight teams that do not want background schedules:

1. Configure your connectors (`agent-mcp` or `api-token`) once via `./hey connector configure`.
2. Whenever a member opens their work desk (`desk-daily` `open` mode, e.g., *"Let's start the day"*), the agent runs `./hey connector status --json`.
3. Any enabled `local_runnable` connector with `"stale": true` (default threshold: `> 120` minutes since `last_polled_at`) triggers a one-shot catch-up pass (`FISHER_ACTIVITY_BATCH_NO_GIT_SYNC=1 ./hey activity poll <source>` or MCP fetch + `./hey activity push-events --stdin`) before compiling today's morning brief. Shared-host sources (`execution_owner: "shared-host"`) sync via local-only git pull/push rather than laptop polling.

### Topology 2 — Laptop AI Agent-Managed Cron (Default Without Dedicated Host)

No OS `launchd`, `crontab`, `pm2`, or dedicated server is required. Each member registers stateless scheduled turns inside **their own AI agent's native scheduler** (Antigravity `/automation`, Claude Scheduled Tasks/`CronCreate`, Codex Automations):

1. Render schedules & prompts:
   ```bash
   ./hey cron render --job all --member $MEMBER --json
   ```
2. Each scheduled turn executes:
   - `./hey cron preflight --job activity-sync --pull --json` (exits early with `"should_run": false` on cooldown or active PID lock)
   - For `api-token` sources: `FISHER_ACTIVITY_BATCH_NO_GIT_SYNC=1 ./hey activity poll <source>`
   - For `agent-mcp` sources: host agent reads via its connected MCP/plugin tools and pipes normalized JSON into `./hey activity push-events --stdin --owner $MEMBER`
   - `./hey activity prepare-candidates` → LLM classification & reflection → `./hey activity finalize-reflections --data '{...}'`
   - `./hey cron complete --job activity-sync --status ok` → `./hey validate` → scoped git commit & push
3. If a laptop sleeps past a scheduled window, opening the desk (`./hey connector status --json` / `./hey loop digest`) flags stale watermarks (`> 120m`) and catches up automatically.

#### Multi-Member Team Coordination Without a Dedicated Host

If multiple team members work on laptops without a shared 24/7 host, avoid having everyone poll the same shared Slack channels or Confluence spaces in `api-token` mode simultaneously (which causes unnecessary Git push races):

- **Option A (Recommended for mixed teams):** Each member enables `--mode agent-mcp` for their own relevant feeds and pushes to their own `workspace/$MEMBER/`.
- **Option B (Single designated poller):** Designate **one** member's desk to run `activity-sync` in `api-token` mode for shared channels/spaces and push to `main`; teammates receive updates via `git pull --rebase`.

### Topology 3 — Optional 24/7 Shared AI Agent Host (Bring Your Own Runtime)

Because external ingestion relies on an **LLM agent turn** (`./hey activity prepare-candidates` → 2-pass LLM `classify` + `reflect` → `./hey activity finalize-reflections`), a 24/7 shared runner MUST be an AI agent host (such as the built-in Hermes adapter):

| Responsibility | Owner |
| --- | --- |
| Scheduled polling + LLM classification & reflection | Team's shared AI agent host (`./hey activity poll`, `prepare-candidates`, `finalize-reflections`) |
| Optional chat Q&A or digest delivery | Team's own chat bot calling `./hey db query` / `./hey loop digest` |
| Canonical mutations | `node scripts/hey.mjs activity *` |

#### Shared AI Agent Host Recipes (Basic vs. Advanced)

- [`docs/recipes/README.md`](recipes/README.md) — Overview and selection table
- **Basic:** [`docs/recipes/hermes-basic.md`](recipes/hermes-basic.md) — 24/7 LLM activity collection, 2-pass knowledge reflection & compaction, and basic Slack search Q&A via the built-in Hermes adapter
- **Advanced:** [`docs/recipes/hermes-advanced.md`](recipes/hermes-advanced.md) — Interactive Slack inbox buttons (`Ack`/`Discard`), DM vs. channel write-safety governance, opt-in ceremony scaffolds, and SSH/Tailscale operator access

#### Scheduled maintenance (shared runner)

- Run `node scripts/hey.mjs activity auto-compact-knowledge` daily to pull `main` and compact `workspace/system/knowledge/*.jsonl` when thresholds in `content/policies/external-activity.yml` are met.
- Manual compaction remains available via `node scripts/hey.mjs activity compact-knowledge`.

### Laptop-Only (Topology 1 & 2) vs. Shared Runner (Topology 3)

| Capability | Topology 1 & 2 (Laptop-Only) | Topology 3 (Optional Shared Runner) |
| --- | --- | --- |
| **Offline / Sleep Recovery** | **No data loss within 7 days.** Collectors use a 7-day lookback window (`initial_lookback_hours: 168` for Slack/Confluence; `lookback_days: 7` for Drive/GitHub) plus saved cursors, catching up when the laptop wakes. | Continuous near-real-time polling even when all member laptops are closed. |
| **Inbox Notifications** | Delivered via Git in `workspace/<member>/inbox/open/` (surfaced on `git pull` via `.githooks/post-merge` and at session start). | Same Git inbox, plus optional chat-bot notifications if your team connects one (`inbox-slack.mjs notify`). |
| **Knowledge Queries & Q&A** | Local AI agent + `./hey db query` against `.hey/catalog.sqlite` `knowledge` table. | Same SQLite catalog query, plus any custom chat integration your team builds around it. |
| **Slack Image Attachment OCR** | macOS runs Swift Vision OCR automatically; Linux gracefully skips image OCR and keeps text/file attachments and message metadata. | Same (macOS host runs Swift Vision OCR; Linux VM skips image OCR). |

---

## Step-by-Step Connector Setup (`agent-mcp` vs. `api-token`)

### Track A — Host-Agent MCP / Plugin Bridge (`--mode agent-mcp`, Zero New Tokens)

Use this when your AI agent (Claude Code, Antigravity, Codex, Cursor, OpenCode) already has authenticated Slack, Google Drive, Gmail, Notion, or Atlassian/Confluence MCP plugins:

```bash
# 1. Register non-secret target metadata
./hey connector configure slack --mode agent-mcp --channels "C0123456789" --json
./hey connector configure confluence --mode agent-mcp --spaces "ENG,PROD" --json

# 2. Verify bridge readiness
./hey connector test slack --json
./hey connector test confluence --json

# 3. Smoke-test pushing normalized events from your agent MCP tool
echo '[{"source":"slack","object_id":"slack-msg-1","changed_at":"2026-11-16T01:00:00Z","title":"Thread in #eng","actor":"lead","summary":"Short grounded summary","url":"https://your-workspace.slack.com/archives/C0123456789/p1"}]' \
  | ./hey activity push-events --stdin --owner "$MEMBER" --prepare --json
```

### Track B — API Token / CLI Polling (`--mode api-token`)

Use this for unattended polling (`./hey activity poll <source>`) or headless cron runs.

#### 1. Slack (`SLACK_BOT_TOKEN`)

1. **Generate the Slack App manifest:**
   ```bash
   ./hey connector manifest slack --bot-name "hey-desk" --json
   ```
   Open the `create_app_url` (`https://api.slack.com/apps?new_app=1`), choose **"From an app manifest"**, paste the `manifest` JSON, install the app to your workspace, and copy the Bot User OAuth Token (`xoxb-...`).
2. **Invite the bot** to every channel you want to monitor (`/invite @hey-desk`).
3. **Store the token safely and discover channels & members:**
   ```bash
   ./hey connector configure slack --mode api-token --set-env SLACK_BOT_TOKEN=xoxb-...
   ./hey connector discover slack --json
   ```
   `discover` returns invited channel IDs and `suggested_member_mappings` matching `content/vocab/members.yml`.
4. **Set target channels and run a smoke test:**
   ```bash
   ./hey connector configure slack --mode api-token --channels "C0123456789,C0987654321"
   ./hey connector test slack --json
   ```
5. **Attribution mapping (if needed):** If a member's Slack username/email prefix differs from their slug in `content/vocab/members.yml`, set `members.<id>.slack_user_id` in [`workspace/system/config/external-activity.yml`](../workspace/system/config/external-activity.yml).

#### 2. Confluence (`ATLASSIAN_EMAIL`, `ATLASSIAN_API_TOKEN`, `ATLASSIAN_BASE_URL`)

1. Create an API token at <https://id.atlassian.com/manage-profile/security/api-tokens>.
2. **Configure spaces and credentials via CLI:**
   ```bash
   ./hey connector configure confluence --mode api-token \
     --spaces "ENG,PROD" \
     --set-env ATLASSIAN_EMAIL=you@company.com \
     --set-env ATLASSIAN_API_TOKEN=your-atlassian-api-token \
     --set-env ATLASSIAN_BASE_URL=https://your-domain.atlassian.net
   ./hey connector test confluence --json
   ```
   > **Important:** Always set `--spaces` via `./hey connector configure` rather than hand-writing `spaces: ["ENG", "PROD"]` in `workspace/system/config/external-activity.yml`. `ConfluenceCollector` requires space objects (`{ key: "ENG", include_recent_pages: 25 }`) to search recently modified pages; bare strings cause it to poll 0 pages (`no_pages`).
3. **Attribution mapping:** Add each member's Confluence display name (including localized full names) to `members.<id>.confluence_names` in [`workspace/system/config/external-activity.yml`](../workspace/system/config/external-activity.yml).

#### 3. GitHub, Google Drive, Notion & Gmail

- **GitHub:** Reuses `gh auth status` (or `GITHUB_TOKEN`):
  ```bash
  ./hey connector discover github --org your-org --json
  ./hey connector configure github --mode api-token --repos "your-org/core-service,your-org/app-frontend"
  ./hey connector test github --json
  ```
- **Google Drive:** Create a GCP Service Account JSON key (Drive API enabled), share target folders with `client_email` as **Viewer** (no Workspace domain-wide delegation required for shared folders), and configure:
  ```bash
  ./hey connector configure drive --mode api-token \
    --folders "https://drive.google.com/drive/folders/1AbCdEf..." \
    --set-env GOOGLE_SERVICE_ACCOUNT_JSON_PATH=/absolute/path/to/service-account.json
  ./hey connector discover drive --json
  ./hey connector test drive --json
  ```
- **Notion & Gmail (Meeting Imports):**
  ```bash
  ./hey connector configure notion --mode api-token --set-env NOTION_TOKEN=ntn_...
  ./hey connector discover notion --json
  ./hey connector configure notion --mode api-token --databases "<32-char-db-id>"
  ./hey connector test notion --json
  ```
  For Gmail + Google Docs meeting imports:
  ```bash
  ./hey connector configure gmail --mode api-token --set-env GMAIL_CLIENT_ID=... --set-env GMAIL_CLIENT_SECRET=...
  ./hey connector gmail oauth-url --json
  ./hey connector gmail oauth-exchange --code "<auth-code>" --json
  ./hey connector test gmail --json
  ```

---

## Manual Polling & Verification Commands

`<source>` is a **positional argument** (do not pass `--source`):

```bash
# Poll individual sources manually
./hey activity poll slack
./hey activity poll confluence
./hey activity poll drive
./hey activity poll github
./hey activity poll meeting

# Check connector health, cron schedules, and repo integrity
./hey connector status --json
./hey cron list --json
./hey validate
node --test scripts/lib/__tests__/activity.test.mjs scripts/lib/__tests__/desk-connectors.test.mjs scripts/lib/__tests__/desk-cron.test.mjs workspace/system/external-activity-runtime/lib/*.test.mjs
```
