# Onboarding Checklist

Welcome to `hey-mgmt`. Follow this guide to spin up your Git-backed desk with **any AI agent** (Claude Code, Codex, Antigravity, Cursor, OpenCode).

---

## 0. Git이 처음인 분 · 비개발자용 3분 시작 가이드 (For First-Time Git Users)

`hey-mgmt`는 모든 업무 문서를 **Git**으로 안전하게 기록하고 팀원과 공유합니다. 사용자가 터미널 명령어를 외울 필요는 없으며, AI가 뒤에서 모든 Git 작업을 자동으로 처리합니다:

- **자동 타임머신 (`commit`):** 문서가 바뀔 때마다 시점별 스냅샷을 남겨 실수로 지워도 언제든 되돌릴 수 있습니다.
- **팀 공유함 (`push` / `pull`):** 출근할 때 팀원이 올린 최신 내용을 자동으로 받아오고, 내 작업이 끝나면 팀 공유함(GitHub)에 올립니다.
- **웹 로그인 1회로 끝:** SSH 키나 토큰 발급 대신 웹 브라우저에서 8자리 코드만 입력하는 방식(`gh auth login --web`)으로 GitHub를 연결합니다.

### 시작하는 법 (3단계)

> [!IMPORTANT]
> **웹 브라우저 채팅창(`chatgpt.com`, `claude.ai`)에서는 동작하지 않습니다.** 내 컴퓨터 폴더와 Git에 접근할 수 있는 **데스크톱 AI 앱**(**Claude Desktop** `Code` 탭, **ChatGPT Codex** 앱, **Cursor**, **Antigravity** 중 1개)을 설치해서 사용하세요. 왼쪽 파일 목록은 닫아 두고 채팅창만 띄워 쓰면 됩니다.

1. 데스크톱 AI 앱에서 **`폴더 열기(Open Folder)`**를 눌러 내 컴퓨터의 **`문서(Documents)`** 폴더를 엽니다(특정 코드 폴더가 필요 없습니다).
2. 아래 문장을 그대로 붙여넣고, AI가 묻는 5단계 질문에 답합니다(추천값 그대로 진행하려면 **"기본값"**이라고만 답하면 됩니다):
   > `https://github.com/jyterencekim/hey-mgmt 의 BOOTSTRAP.md 안내에 따라 내 업무 공간을 세팅해줘. 나는 Git을 써본 적이 없으니 어려운 개발 용어 없이 쉬운 말로 한 단계씩 물어보고, Git·프로그램 설치나 GitHub 로그인·동기화 명령어는 네가 알아서 처리해줘.`
3. *(팀원 초대 시)* 셋업이 끝나면 GitHub 저장소의 `Settings → Collaborators → Add people`에서 팀원을 추가한 뒤, 아래 초대 안내문을 복사해 팀원에게 전달하세요.

### 'repo(저장소)' 개념 없이 평소에 쓰는 3가지 방법

1. **만들어진 `문서/<팀이름>-mgmt` 창을 전용 업무 채팅방처럼 고정해 쓰기 (기본):** 그 창만 열어 두고 아래 표처럼 일상어로 대화하면 됩니다.
2. **폴더를 고르지 않고 아무 화면에서나 바로 말 걸기 (`./hey setup global-link --apply`):** 셋업 4단계에서 *"폴더 선택 없이 바로 대화 연결"*을 켜거나 AI에게 *"폴더 안 골라도 바로 연결되게 해줘"*라고 말하면, AI 앱 전역 지침(`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md` 등)에 업무 공간 위치가 자동 등록됩니다. 이후에는 앱을 새로 켜서 홈(`~`)이나 바탕화면 상태여도 바로 일할 수 있습니다.
3. **데스크톱 AI 앱을 안 쓰는 팀원:** 공용 머신의 Slack `@Fisher` 봇([`EXTERNAL_ACTIVITY_RUNTIME.md`](EXTERNAL_ACTIVITY_RUNTIME.md))이나 로컬 웹 보드(`pnpm dev` → `http://localhost:4321`)로 참여할 수 있습니다.

### 팀장용: 비개발자 팀원 초대 복붙 안내문 (Slack · 카카오톡용)

```text
[우리 팀 업무 공간 시작하기 — 3단계]
1. 컴퓨터용 AI 앱 설치: Claude Desktop(Code 탭), ChatGPT Codex 앱, Cursor, Antigravity 중 1개를 설치하고 로그인하세요. (웹 브라우저 chatgpt.com / claude.ai 창에서는 내 컴퓨터 폴더와 Git에 접근할 수 없어 동작하지 않습니다.)
2. GitHub 초대 수락 & 문서 폴더 열기: 이메일로 온 GitHub Collaborator 초대를 수락한 뒤, AI 앱에서 '폴더 열기(Open Folder)'를 눌러 내 컴퓨터의 '문서(Documents)' 폴더를 여세요.
3. 아래 문장을 AI 채팅창에 그대로 붙여넣고 질문에 답하세요 (잘 모르겠으면 "기본값"이라고 답하면 됩니다):
   "<팀 GitHub 주소> 주소의 우리 팀 업무 공간을 내 컴퓨터에 연결해줘(BOOTSTRAP.md 참고). 나는 Git을 써본 적이 없으니 필요한 설치나 GitHub 로그인, 동기화 설정은 네가 맡아서 쉬운 말로 한 단계씩 안내해줘."
```

### 매일 이렇게 말하면 됩니다

| 하고 싶은 일 | AI에게 이렇게 말해보세요 | 뒤에서 자동으로 일어나는 일 |
| --- | --- | --- |
| 하루 시작 | *"출근했어"* / *"오늘 뭐 할까"* | 팀 최신 변경 내용 받아오기, 밀린 알림 확인, 오늘 할 일 브리핑 |
| 회의·메모 정리 | *"방금 회의 내용 정리해서 할 일 뽑아줘"* | 회의록·할 일 문서 자동 생성 및 형식 검증 |
| 중간 기록 남기기 | *"지금까지 진행 상황 기록해줘"* | 오늘 로그 업데이트 + Git 버전 기록 + 팀 공유 공간 업로드 |
| 과거 내용 찾기 | *"저번에 결정한 가격 정책 찾아줘"* | 문서·지식 그래프 검색 및 근거 링크 제시 |
| 하루 마무리 | *"퇴근할게"* | 오늘 한 일 정리, 미완료 항목 확인, 최종 검증 및 Git 저장·동기화 |
| 혼자 쓰다가 팀 공유로 전환 | *"이제 팀원들이랑 공유하게 GitHub에 올려줘"* | GitHub 비공개 저장소 연결 및 팀원 초대 문구 생성 |

---

## 1. URL Wizard (Developer Quick Path)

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

- **Inspect wizard state & next pending stage:** `./hey setup wizard --next-only --json` (or `--complete-stage <n>` / `--skip-stage <n>`)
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

# Example B1: Slack via Bot Token (keep secrets out of AI chat)
./hey connector secret slack --web            # Opens guided 127.0.0.1 browser card (with Manifest copy & live check)
./hey connector discover slack --json         # Lists channels & member ID suggestions
./hey connector configure slack --mode api-token --channels "C0123456789"
./hey connector test slack --json

# Example B2: Confluence via Atlassian API Token (always pass --spaces via CLI)
./hey connector secret confluence --web       # Prompts email/base URL/token in browser card
./hey connector configure confluence --mode api-token --spaces "ENG,PROD"

# Example B3: Gmail via OAuth
./hey connector secret gmail --web            # Enter GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in browser card
./hey connector oauth-url gmail --json
./hey connector oauth-exchange gmail --code "<auth-code>" --json
./hey connector test gmail --json

# Example B4: Any custom secret key via local browser card
./hey connector secret custom --key MY_WEBHOOK_SECRET --question "Enter the webhook signing secret" --web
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

## 7. Keeping Your Team Repo Updated From Upstream

Pull future `hey-mgmt` CLI, skill, hook, and board updates without touching your team's `content/`, `workspace/`, or `index/`:

```bash
./hey upgrade --from-upstream --dry-run   # Preview engine-only changes
./hey upgrade --from-upstream             # Sync engine paths, rebuild indexes, and validate
```

## 8. Optional Web Board & Reference Guides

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
