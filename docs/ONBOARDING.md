# Onboarding Checklist

Welcome to `hey-mgmt`. Follow these steps to spin up your desk with **any AI agent** (Claude Code, Codex, Antigravity, Cursor, OpenCode).

---

## 1. Zero-Clone URL Wizard (Recommended)

Open **any AI agent** (Claude Code, Codex, Antigravity, Cursor, OpenCode) in your workspace folder and paste:

> `https://github.com/jyterencekim/hey-mgmt 를 정본 삼아 BOOTSTRAP.md의 5단계 인터랙티브 위저드 형식대로 우리 팀(또는 개인) 관리 레포를 클론하고 셋업해줘.`
> *(English: `Using https://github.com/jyterencekim/hey-mgmt as the canonical template, follow the 5-stage interactive wizard in BOOTSTRAP.md to clone and set up our team (or personal) management repo.`)*

The agent will clone into `<team>-mgmt`, re-home `origin` (`./hey setup rehome` with `jyterencekim/hey-mgmt` kept as push-disabled `upstream`), and walk through `[Stage 1/5]` → `[Stage 5/5]` cleanly.

---

## 2. Manual Clone & Direct CLI Path

Prerequisites:
- **Node.js** `>= 22.5` & **pnpm** `>= 10`
- **Git** (and `gh` CLI optional for GitHub repo creation/sync)
- (macOS) `brew install sqlite` (optional, for local semantic search `qmd`)

```bash
git clone https://github.com/jyterencekim/hey-mgmt.git my-team-mgmt
cd my-team-mgmt
pnpm install
```

Run the deterministic CLI directly:

- **Inspect wizard state & defaults:** `./hey setup wizard --json`
- **Re-home `origin` to your team repo (keeps `jyterencekim/hey-mgmt` as push-disabled `upstream`):**
  ```bash
  ./hey setup rehome --origin <your-team-git-url>   # or --create-gh <org/repo> --visibility private | --local-only
  ```
- **Starting a brand-new team or personal desk (`init`):** Use `--prune-starters` to reassign starter artifacts and remove `alice`/`bob` sample workspaces, `--tz` to set `TZ` in `.env`, and `--sync-repos-vocab` to sync discovered sibling repos into `content/vocab/repos.yml`:
  ```bash
  ./hey setup status --json
  ./hey setup apply --mode init --member <you> --lang en --tone balanced --tz "Asia/Seoul" --areas "Product,Core,App,Infra,Team" --prune-starters --sync-repos-vocab --json
  ```
- **Joining an existing team repository (`join`):**
  ```bash
  ./hey setup status --json
  ./hey setup apply --mode join --member <you> --lang en --tone balanced --tz "Asia/Seoul" --json
  ```

This safely updates `.env` (preserving existing secrets), registers your member entry in `content/vocab/members.yml`, scaffolds `workspace/$MEMBER/`, scans sibling git clones for `workspace/$MEMBER/repos.yml`, configures `.githooks/` (`pre-commit` validation), builds indexes + SQLite catalog + Knowledge Graph, and runs `./hey validate`.

Afterward, customize [`content/vocab/repos.yml`](../content/vocab/repos.yml) (`orgs`, `repos`, `situations`) so `./hey repos resolve` and GitHub collection target your team's real repositories.

---

## 3. Connect External Ingestion (Optional)

Link **GitHub**, **Slack**, **Google Drive**, **Notion**, **Gmail**, or **Confluence** via either:
- **Track A (`--mode agent-mcp`, zero new tokens):** Reuse MCP/plugins already authenticated in your AI agent.
- **Track B (`--mode api-token`):** Direct CLI polling (`./hey activity poll <source>`).

```bash
# Inspect current state
./hey connector status --json

# Example A: Agent MCP bridge (no API tokens needed)
./hey connector configure slack --mode agent-mcp --channels "C0123456789" --json
./hey connector configure confluence --mode agent-mcp --spaces "ENG,PROD" --json

# Example B1: Slack via Bot Token
./hey connector manifest slack --json         # Prints Slack App Manifest + setup URL
./hey connector configure slack --mode api-token --set-env SLACK_BOT_TOKEN=xoxb-...
./hey connector discover slack --json         # Lists channels & member ID suggestions
./hey connector configure slack --mode api-token --channels "C0123456789"
./hey connector test slack --json

# Example B2: Confluence via Atlassian API Token (always pass --spaces via CLI)
./hey connector configure confluence --mode api-token \
  --spaces "ENG,PROD" \
  --set-env ATLASSIAN_EMAIL=you@company.com \
  --set-env ATLASSIAN_API_TOKEN=your-token \
  --set-env ATLASSIAN_BASE_URL=https://your-domain.atlassian.net
# Example B3: Gmail via OAuth
./hey connector configure gmail --mode api-token --set-env GMAIL_CLIENT_ID=... --set-env GMAIL_CLIENT_SECRET=...
./hey connector oauth-url gmail --json
./hey connector oauth-exchange gmail --code "<auth-code>" --json
./hey connector test gmail --json
```

If a member's Slack user ID or Confluence display name differs from their `members.yml` slug, add `slack_user_id` or `confluence_names` under `members.<id>` in [`workspace/fisher/config/external-activity.yml`](../workspace/fisher/config/external-activity.yml). Full details for all 6 sources live in [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](EXTERNAL_ACTIVITY_RUNTIME.md).

Note: `hey-mgmt` uses local-only git sync (`git pull --rebase` / `git push`) and a self-contained Knowledge Graph v3.1 (`./hey graph build` / `./hey kg search`), plus passive `./hey where` (`## Plan` compass), `./hey question`, `./hey tacit`, and `./hey inbox flag-gap`.

---

## 4. Choose Your Scheduling Topology (No Dedicated Machine Required)

You do **not** need a Mac Mini or 24/7 server (`Fisher`):

1. **Zero-Scheduler (Session-Start Catch-Up):** Do nothing extra. Opening your desk (`desk-daily` `open` mode) checks `./hey connector status --json` and automatically catches up any `stale: true` connector (up to 7 days of missed activity).
2. **Laptop AI Agent-Managed Cron (Recommended without a server):** Render stateless schedules and prompts for your AI agent's built-in scheduler (`automation`, Claude Scheduled Tasks, Codex Automations) — never OS `launchd` or `crontab`:
   ```bash
   ./hey cron render --job all --member $MEMBER --json
   ```
   `./hey cron preflight` prevents duplicate runs across laptop sleep. For multi-member teams without a shared host, either have each member use `agent-mcp` mode or designate **one** member's desk to run `api-token` polling for shared channels/spaces.
3. **Dedicated 24/7 Host (Optional):** Teams that want live `@Fisher` Slack Q&A and 2-hour interactive Slack inbox notifications can run Hermes on a shared Mac Mini or Linux VM. See [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](EXTERNAL_ACTIVITY_RUNTIME.md).

---

## 5. Fill in Profile & Verify Sibling Repos

- Review `workspace/$MEMBER/profile.md` (domains, repos, preferences) — see [`workspace/alice/profile.md`](../workspace/alice/profile.md).
- Verify `workspace/$MEMBER/repos.yml` (auto-populated from sibling clones beside this repo) and [`content/vocab/repos.yml`](../content/vocab/repos.yml) (`./hey repos list`, `./hey repos resolve "<topic>"`).

---

## 6. Start Your Daily Loop (No Slash Commands Needed)

Talk naturally to your agent — `.agents/skills/desk-daily/SKILL.md` handles the lifecycle automatically:

| Natural Prompt | What Happens |
| --- | --- |
| *"Let's start the day"* / *"출근했어"* | Syncs git, catches up stale connectors, compiles `./hey loop digest --record`, checks inbox & overdue deadlines |
| *"Status check"* / *"진행 기록 남기자"* | Surveys local & GitHub repos, updates `## Plan` checkboxes, logs a timestamped snapshot |
| *"What should I work on next?"* | Inspects loop lanes and claims the next task via `./hey work claim --next` |
| *"Wrap up the day"* / *"퇴근할게"* | Runs `./hey log scaffold`, surveys repos, resolves open threads, validates, commits, and pushes |

---

## 7. Optional Web Board & Reference Guides

- **Optional Web Board (`apps/board` + `apps/api`):** Install app dependencies once before running `pnpm dev`:
  ```bash
  pnpm --dir apps/api install && pnpm --dir apps/board install
  pnpm dev
  ```
- [`docs/OPERATING_GUIDE.md`](OPERATING_GUIDE.md) — daily workflow and workspace governance
- [`docs/WORKFLOW_GUIDE.md`](WORKFLOW_GUIDE.md) — ceremonies (weekly sync, standups, retros)
- [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](EXTERNAL_ACTIVITY_RUNTIME.md) — Slack/Confluence setup, laptop-only topologies, and optional shared Hermes host
- [`docs/REMOTE_ACCESS.md`](REMOTE_ACCESS.md) — optional shared Mac Mini SSH / Hermes remote access (`bash scripts/remote-access-setup.sh`)
- [`docs/CROSS_REPO_BRIDGE.md`](CROSS_REPO_BRIDGE.md) — connect another working repo to `hey-mgmt` (`./scripts/mgmt-sync.sh prompt`, Hard Rules R1–R5, and `scripts/mgmt-sync.sh`)
