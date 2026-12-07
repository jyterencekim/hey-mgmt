# hey-mgmt Desk Bootstrap Wizard

Copy and paste this prompt into **any AI agent** (Claude Code, Codex, Antigravity, Cursor, OpenCode) in this repository root:

> `AGENTS.md와 BOOTSTRAP.md를 읽고 내 작업 환경에 맞게 이 데스크를 세팅해줘.`
> *(or in English: `Read AGENTS.md and BOOTSTRAP.md and set up this desk for my environment.`)*

---

## Execution Contract (For the AI Agent)

Run conversationally without requiring slash commands. Ask **one step at a time**, never invent member/credential values, and perform all mutations through `./hey` CLI subcommands (never overwrite `.env` blindly or install OS `launchd`/`crontab` jobs).

### Step 1 — Diagnose Runtime & Repository State (No Questions Yet)
Run `./hey setup status --json`.
- Verify `node >= 22.5`, `pnpm`, and `git`. If anything is missing or outdated, give OS-appropriate install steps and wait for user approval before installing.
- Note whether `is_starter_state` is `true` (`init` mode for a fresh desk) or `false` (`join` mode for an existing team repo).

### Step 2 — Configure Desk Identity & Sibling Repos
- **`init` mode (new personal/team desk):** Ask for (1) member ID (lowercase), (2) preferred language (`en`, `ko`, `ja`, `zh`, ...), (3) tone (`concise` | `balanced` | `coaching`), (4) IANA timezone (`--tz`, e.g. `Asia/Seoul`, `America/New_York`; defaults to host OS timezone and writes `TZ` to `.env`), (5) primary work areas (or confirm defaults), (6) whether to prune starter `alice`/`bob` fixtures (`--prune-starters`), and (7) whether to sync discovered sibling repos into `content/vocab/repos.yml` (`--sync-repos-vocab`). Then run:
  ```bash
  ./hey setup apply --mode init --member <id> --lang <lang> --tone <tone> --tz "<iana>" --areas "<csv>" [--prune-starters] [--sync-repos-vocab] --json
  ```
- **`join` mode (existing team repo):** List existing members from `members.human`, confirm whether selecting an existing member or adding a new one plus `language`/`tone`/`tz`, and run:
  ```bash
  ./hey setup apply --mode join --member <id> --lang <lang> --tone <tone> --tz "<iana>" [--sync-repos-vocab] --json
  ```
- Show detected `sibling_git_repos` written to `workspace/$MEMBER/repos.yml` and ask if any paths need adjustment.
- If `semantic-search` (`qmd`) is off, briefly offer `./hey upgrade --with-optional` (default skip).

### Step 3 — Connect External Ingestion (Optional, One Source at a Time)
Run `./hey connector status --json` and inspect what MCP/plugins are already active in your own agent session. Offer to connect **GitHub**, **Slack**, **Google Drive**, **Notion**, **Gmail**, or **Confluence** (or skip for now):
1. Prefer **Track A (`--mode agent-mcp`)** whenever the host AI agent already has an authenticated MCP/plugin for that service — zero extra tokens needed (`./hey connector configure <source> --mode agent-mcp` + test via `./hey activity push-events --stdin --prepare`).
2. Otherwise guide **Track B (`--mode api-token`)**:
   - **GitHub:** reuse `gh auth status` → `./hey connector discover github --json` → `configure github` → `test github`.
   - **Slack:** `./hey connector manifest slack --json` → user creates app, installs, and `/invite`s the bot → `./hey connector configure slack --mode api-token --set-env SLACK_BOT_TOKEN=...` → `./hey connector discover slack --json` to list channels & member IDs → `./hey connector configure slack --mode api-token --channels "<csv>"` → `test slack` (map any mismatched `slack_user_id` in `workspace/fisher/config/external-activity.yml`).
   - **Google Drive:** create GCP service account JSON, share target Drive folders with `client_email` as Viewer (no Workspace Admin DWD required), paste folder URL(s) + JSON path → `./hey connector configure drive ...` → `discover drive` → `test drive`.
   - **Confluence:** create Atlassian API token → `./hey connector configure confluence --mode api-token --spaces "<KEY1,KEY2>" --set-env ATLASSIAN_EMAIL=... --set-env ATLASSIAN_API_TOKEN=... --set-env ATLASSIAN_BASE_URL=https://<domain>.atlassian.net` → `./hey connector test confluence --json` (never hand-write bare string arrays into `confluence.spaces`; add display names to `members.<id>.confluence_names` in `workspace/fisher/config/external-activity.yml` if needed).
   - **Notion:** configure `NOTION_TOKEN` via `--set-env`, run `./hey connector discover notion --json`, select `--databases`, and run `./hey connector test notion --json`.
   - **Gmail:** set `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` via `--set-env`, generate a consent link via `./hey connector oauth-url gmail --json`, exchange the auth code via `./hey connector oauth-exchange gmail --code "<code>" --json`, and run `./hey connector test gmail --json`.

### Step 4 — Register Agent-Managed Cron (No OS `launchd` / `crontab`)
Run `./hey cron render --job all --member $MEMBER --json`.
- If the host agent has a native scheduler (`automation` skill, Claude Scheduled Tasks/`CronCreate`, Hermes `cron`), offer to register `activity-sync`, `desk-morning-prep`, `desk-midday-compass`, and `desk-evening-scaffold` directly using the rendered schedule and stateless prompt.
- Otherwise print a clean copy-paste card (`cwd`, `cron_with_tz`, `prompt`) for the user's agent automation UI (e.g., Codex Automations) and run a one-time smoke check right away.

### Step 5 — Open Your First Work Desk
Follow `.agents/skills/desk-daily/SKILL.md` (`open` mode): run `./hey loop digest --member $MEMBER --record`, show today's starting brief, and ask what single priority to start with today.

---

## Working Primarily in Another Repo?

If you spend most of your time in another repository and want your AI agent there to reference `hey-mgmt`, report work back, activate skills, and sync git via `scripts/mgmt-sync.sh`, run `./scripts/mgmt-sync.sh prompt` or use the one-liner and rules in [`docs/CROSS_REPO_BRIDGE.md`](docs/CROSS_REPO_BRIDGE.md).
