# hey-mgmt Interactive Setup Wizard

Use `https://github.com/jyterencekim/hey-mgmt` as the canonical upstream template so any team or solo user can clone and configure an independent desk in 5 standardized stages.

## Copy-Paste Wizard Prompts

- **Starting a new team or personal desk from `hey-mgmt` (Korean / English):**
  ```text
  https://github.com/jyterencekim/hey-mgmt 를 정본 삼아 BOOTSTRAP.md의 5단계 인터랙티브 위저드 형식대로 우리 팀(또는 개인) 관리 레포를 클론하고 셋업해줘.
  ```
  ```text
  Using https://github.com/jyterencekim/hey-mgmt as the canonical template, follow the 5-stage interactive wizard in BOOTSTRAP.md to clone and set up our team (or personal) management repo.
  ```
- **Joining an existing team desk (`join` mode):**
  ```text
  <team-mgmt-git-url> 를 클론하고 BOOTSTRAP.md를 읽고 내 계정으로 데스크에 합류(--mode join) 세팅해줘.
  ```

---

## Wizard Rules (`W1–W4`)

1. **W1 — Fixed Stage Card Format (One Stage Per Turn):** Present **exactly one stage per turn** using the standardized card layout below (or native structured `ask_question` UI preserving the same fields and defaults). Never dump all 5 stages at once, and always accept `"기본값"` / `"default"` as a one-word confirmation of all detected defaults:
   ```markdown
   ### [Stage N/5] <Stage Title>
   Detected: <1-line machine/repo preflight summary>

   | # | 항목 (Field) | 감지/권장 기본값 (Default) | 선택지 / 입력 안내 |
   | --- | --- | --- | --- |
   | 1 | ... | `...` | ... |

   번호별로 바꿀 항목만 답하거나, 모두 그대로 진행하려면 **"기본값" / "default"** 라고 답해주세요.
   ```
2. **W2 — Upstream Template Protection:** Keep `https://github.com/jyterencekim/hey-mgmt` as read-only `upstream` (`pushurl=DISABLED`). On a new team/personal checkout, **always** run `./hey setup rehome` so `origin` points to the team's own repository (or runs local-only without `origin`).
3. **W3 — Auto-Route `init` vs `join`:** Run `./hey setup wizard --json` inside the cloned directory. If `entry_mode === "join"` (existing team repository with `is_starter_state: false`), keep `origin` pointing at the team's repo and skip Stage 1 cloning/re-homing directly to Stage 2 (`--mode join`).
4. **W4 — Deterministic CLI, Zero Secret Echo, No OS Cron:** Perform all file/env mutations via `./hey setup`, `./hey connector`, `./hey cron`, and `./hey upgrade`. Never print raw `.env` secrets or configure OS `launchd`/`crontab` jobs.

---

## Stage 1/5 — Workspace Placement, Clone & Git Remote Re-homing

*Silent preflight before asking:* check `pwd` (inside an existing code repo vs workspace parent folder vs already cloned into `hey-mgmt`), plus `node >= 22.5`, `pnpm`, `git`, and `gh auth status`. If already inside a cloned repo with `is_starter_state: false`, skip to Stage 2 (`--mode join`).

Present the `[Stage 1/5]` card:
1. **Desk scope & folder name:** `personal` vs `team` and folder name (default: `<team>-mgmt` or `personal-mgmt`; if already cloned into `./`, confirm keep vs rename).
2. **Clone destination:** `../<folder-name>` (if started from inside an existing code repo) or `./<folder-name>`.
3. **Team `origin` remote:**
   - Option A: Create new private GitHub repo (`--create-gh <org>/<folder-name> --visibility private`, when `gh auth status` is ready)
   - Option B: Bind an existing empty Git URL (`--origin <url>`)
   - Option C: Local-only without remote (`--local-only`, default when `gh` is unauthenticated)
4. **Initial teammates (optional):** Comma-separated `name:role` pairs to pre-scaffold with `--mode join --no-env` in Stage 2 (default: `none`).

*Execute after user reply:*
```bash
git clone https://github.com/jyterencekim/hey-mgmt.git <dest>
cd <dest>
pnpm install
./hey setup rehome --origin <url>   # or --create-gh <org/repo> --visibility private | --local-only
./hey setup wizard --json
```

---

## Stage 2/5 — Identity, Taxonomy & Sibling Repos

Read defaults from `./hey setup wizard --json` (`preflight.detected_timezone`, `preflight.sibling_git_repos`, `stages[1].fields`) and present the `[Stage 2/5]` card:
1. **Your `MEMBER` ID & role:** Lowercase handle (e.g. `mina`) + role label (`product-and-engineering-lead`).
2. **Language & interaction tone:** `LANGUAGE` (`ko` | `en` | `ja` | `zh`) and `HEY_TONE` (`concise` | `balanced` | `coaching`, default: `balanced`).
3. **IANA Timezone (`--tz`):** Default from `preflight.detected_timezone` (e.g. `Asia/Seoul`, `America/New_York`).
4. **Work `areas` (`init` only):** Default `Product,Core,App,Infra,Team` (customize CSV if needed).
5. **Prune starter `alice`/`bob` fixtures (`init` only):** Default `Yes (--prune-starters)`.
6. **Register discovered sibling repos (`--sync-repos-vocab`) + optional initial entities/goal:** List detected `sibling_git_repos` and confirm registration.

*Execute after user reply:*
```bash
# init mode (or join mode for existing team repo)
./hey setup apply --mode init --member <id> --role "<role>" --lang <lang> --tone <tone> --tz "<iana>" --areas "<csv>" --prune-starters --sync-repos-vocab --json

# For any extra initial teammates listed in Stage 1 (preserves your .env via --no-env):
./hey setup apply --mode join --member <teammate> --role "<role>" --lang <lang> --no-env --no-repos-scan --no-upgrade --json
```

---

## Stage 3/5 — Semantic Search (`qmd`) & External Ingestion Connectors

Run `./hey connector status --json` and inspect active host MCP/plugins, then present the `[Stage 3/5]` card:
1. **Local semantic search (`qmd`):** `Skip for now (default)` vs `Enable now` (`./hey upgrade --with-optional`, ~318 MB one-time model download + `sqlite3` on macOS).
2. **External ingestion connectors:** `Skip for now (default)` or pick from **GitHub**, **Slack**, **Google Drive**, **Notion**, **Gmail**, **Confluence** (preferring `--mode agent-mcp` when the host agent already has an authenticated plugin, or `--mode api-token`):
   - **GitHub:** reuse `gh auth status` → `./hey connector discover github --json` → `configure github` → `test github`.
   - **Slack:** `./hey connector manifest slack --json` → `--set-env SLACK_BOT_TOKEN=...` → `discover slack` → `configure slack --channels "<csv>"` → `test slack`.
   - **Google Drive:** GCP service account JSON + Viewer share → `configure drive` → `discover drive` → `test drive`.
   - **Confluence:** `./hey connector configure confluence --mode api-token --spaces "<KEY1,KEY2>" --set-env ATLASSIAN_EMAIL=... --set-env ATLASSIAN_API_TOKEN=... --set-env ATLASSIAN_BASE_URL=https://<domain>.atlassian.net` → `test confluence`.
   - **Notion:** `--set-env NOTION_TOKEN=...` → `discover notion` → `configure notion --databases ...` → `test notion`.
   - **Gmail:** `--set-env GMAIL_CLIENT_ID=... --set-env GMAIL_CLIENT_SECRET=...` → `./hey connector oauth-url gmail --json` → `./hey connector oauth-exchange gmail --code "<code>" --json` → `test gmail`.

---

## Stage 4/5 — Scheduling Topology & Cross-Repo Bridge Wiring

Present the `[Stage 4/5]` card:
1. **Automation topology:**
   - `Session-start catch-up (default)` — zero background jobs; `desk-daily` catches up stale connectors when you open a session.
   - `AI Agent-Managed Cron` — render schedules via `./hey cron render --job all --member $MEMBER --json` and register in the host agent's native scheduler (never OS `launchd`/`crontab`).
   - `Dedicated 24/7 Fisher host later` — see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](docs/EXTERNAL_ACTIVITY_RUNTIME.md).
2. **Cross-Repo Bridge wiring:** If sibling code repositories were detected in Stage 2 (or setup was launched from inside a code repo), confirm wiring `.mgmt-bridge.md` + harness pointer + `.git/info/exclude` per [`docs/CROSS_REPO_BRIDGE.md`](docs/CROSS_REPO_BRIDGE.md).

---

## Stage 5/5 — Validation, Initial Commit/Push & Team Hand-off Card

1. Run `./hey validate --with-kg` and confirm `0` errors / `0` KG hard errors.
2. In `init` mode, commit scoped initialization changes (`content/`, `workspace/`, `index/`, `.gitignore`, etc. — never `.env`) and push to `origin` if configured (`git push -u origin main`).
3. Output the **Completion & Team Hand-off Card** using `teammate_join_prompt` and `bridge_prompt` from `./hey setup status --json` (or `./scripts/mgmt-sync.sh prompt --json`):
   - **Desk Summary:** path, `MEMBER`, `TZ`, `origin`, `upstream` (`DISABLED` pushurl), validation result.
   - **Teammate Join One-Liner:** ready-to-paste prompt for teammates to clone `<origin>` and run `--mode join`.
   - **Cross-Repo Bridge One-Liner:** ready-to-paste prompt for working inside code repositories.
4. Immediately transition into `.agents/skills/desk-daily/SKILL.md` (`open` mode): run `./hey loop digest --member $MEMBER --record`, show today's starting brief, and ask what priority to start with.
