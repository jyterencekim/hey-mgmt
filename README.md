# hey-mgmt

A **Markdown + Git Team & Personal Operating System** for humans and AI agents.

## Start Here — Even If You've Never Used Git

`hey-mgmt` stores all tasks, meeting notes, and decisions as plain Markdown files backed by **Git** version history. You do **not** need to memorize Git commands or open a terminal manually — paste one of the prompts below into **a desktop AI app** in your workspace folder, and the agent handles software checks, GitHub sign-in, cloning, and daily syncing for you.

> [!NOTE]
> **AI 앱이 처음이거나 코드 폴더(`repo`)를 안 쓰는 분 — 시작 전 3단계:**
> 1. **데스크톱 AI 앱 열기:** 웹 브라우저 채팅창(`chatgpt.com`, `claude.ai`)은 내 컴퓨터 폴더·Git 접근 권한이 없어 동작하지 않습니다. **Claude 데스크톱 앱(`Code` 탭)**, **ChatGPT Codex 앱**, **Cursor**, **Antigravity** 중 1개를 설치해 여세요 (왼쪽 파일 목록 창은 닫고 채팅창만 쓰면 됩니다).
> 2. **기본 `문서(Documents)` 폴더 열기:** 코드 폴더 대신 앱의 `폴더 열기(Open Folder)`에서 내 컴퓨터의 `문서(Documents)` 폴더를 선택하세요.
> 3. **아래 문장 붙여넣기:** 셋업 중 *"폴더 선택 없이 바로 대화 연결(`global-link`)"*을 켜 두면, 다음 날부터는 폴더를 고르지 않고 앱만 켜서 *"출근했어"*, *"회의 내용 정리해줘"*, *"퇴근할게"*라고 말해도 바로 작동합니다.
> 자세히 보기: [`docs/ONBOARDING.md`](docs/ONBOARDING.md) · [`playbook_non-developer-onboarding`](content/playbooks/playbook_non-developer-onboarding.md)

### For Non-Developers & First-Time Git Users (Plain Language Guide)

- **Korean:**
  ```text
  https://github.com/jyterencekim/hey-mgmt 의 BOOTSTRAP.md 안내에 따라 내 업무 공간을 세팅해줘. 나는 Git을 써본 적이 없으니 어려운 개발 용어 없이 쉬운 말로 한 단계씩 물어보고, Git·프로그램 설치나 GitHub 로그인·동기화 명령어는 네가 알아서 처리해줘.
  ```
- **English:**
  ```text
  Set up my workspace from https://github.com/jyterencekim/hey-mgmt following BOOTSTRAP.md. I have never used Git before, so please walk me through one step at a time in plain everyday language and handle Git installation, GitHub sign-in, cloning, and syncing for me.
  ```

### For Developers & Engineering Teams

- **Korean:**
  ```text
  https://github.com/jyterencekim/hey-mgmt 를 정본 삼아 BOOTSTRAP.md의 5단계 인터랙티브 위저드 형식대로 우리 팀(또는 개인) 관리 레포를 클론하고 셋업해줘.
  ```
- **English:**
  ```text
  Using https://github.com/jyterencekim/hey-mgmt as the canonical template, follow the 5-stage interactive wizard in BOOTSTRAP.md to clone and set up our team (or personal) management repo.
  ```

> [!IMPORTANT]
> **AI Agent Auto-Bootstrap Directive:** If a user shares `https://github.com/jyterencekim/hey-mgmt` (even with a short request like *"set this up for our team"*), fetch or read [`BOOTSTRAP.md`](BOOTSTRAP.md). Default to **plain everyday language (`plain` mode)** for users unfamiliar with Git, install missing prerequisites (`git`, `node`, `pnpm`, `gh`) with one confirmation, use browser-based `gh auth login --web` for GitHub sign-in (never asking novices for SSH keys or tokens), re-home `origin` via `./hey setup rehome` (keeping `jyterencekim/hey-mgmt` as push-disabled `upstream`), and walk through `[Stage 1/5]` → `[Stage 5/5]` one stage per turn.

> **Working primarily in an existing code repo?** Paste this one-liner into that repo's AI agent (or run `./scripts/mgmt-sync.sh prompt` inside an initialized team mgmt repo):
> `https://github.com/jyterencekim/hey-mgmt/blob/main/docs/CROSS_REPO_BRIDGE.md 를 참고해서 (로컬에 mgmt repo가 없으면 먼저 클론하고) 지금 이 repo에 mgmt 브릿지를 셋업해줘.`

All tasks, initiatives, goals, decisions, meetings, playbooks, and notes live as plain `.md` files with YAML frontmatter in Git. `./hey` is the zero-server CLI that validates schema & vocabulary, builds local indexes and knowledge graphs, manages member workspaces and inboxes, and powers an optional local web board (`apps/board` + `apps/api`).

---

## Why `hey-mgmt`?

1. **Plain Markdown + Git is the System of Record** (`OP1`) — No proprietary database or SaaS lock-in. Clone the repo and you have the entire organizational memory, task tracker, and decision graph.
2. **7 Artifact Types, Zero Ontology Bloat** (`ARCH1`) — `task`, `decision`, `meeting`, `playbook`, `note`, `initiative`, `goal`. Everything fits one of these 7 types.
3. **Principles Enforced at Write Time** (`GP1–GP7`) — `./hey validate` checks frontmatter schemas, controlled vocabularies (`content/vocab/`), bidirectional relation targets, source attribution policies (`content/policies/governance.yml`), and product initiative kickoff gates.
4. **Built for Any AI Agent Desk (No Slash-Command Lock-In)** — Canonical cross-agent skills under [`skills/`](skills/README.md) (mirrored in `.agents/skills/` and `.claude/skills`), a universal [`BOOTSTRAP.md`](BOOTSTRAP.md) setup wizard, deterministic `./hey setup` / `./hey connector` / `./hey cron` CLI surfaces, inbox notifications (`./hey inbox`), structured change-impact contracts (`./hey deps list`), and Knowledge Graph context packs (`./hey graph context`).
5. **Removable Periphery** (`ARCHITECTURE.md`) — Includes an optional Astro + React management board (`apps/board`), local mutation API (`apps/api`), local SQLite catalog (`.hey/catalog.sqlite`), and external activity collectors (`workspace/system/`). Delete any of them and the core CLI + Markdown workflow keeps working.

---

## Quick Start (Any AI Agent, 2–3 Minutes)

### 1. Prerequisites
- **Git** (version history & team sync — if missing, the AI agent installs it with you during Stage 0)
- **Node.js** `>= 22.5` (see `.nvmrc`) and **pnpm** `>= 10`
- **GitHub CLI (`gh`)** *(recommended for Git novices)* — enables 1-click browser login (`gh auth login --web`) without SSH keys or manual tokens

### 2. Option A — URL Prompt (Recommended for Everyone)

Open any AI agent in your workspace folder (for example `Documents/`) and paste either the **First-Time Git User** prompt or **Developer** prompt from the top of this README. The agent handles installation, cloning into `<team>-mgmt`, re-homing `origin` (`./hey setup rehome`), Git author identity setup, and the 5-Stage Wizard in [`BOOTSTRAP.md`](BOOTSTRAP.md).

### 3. Option B — Manual Clone & Direct CLI
```bash
git clone https://github.com/jyterencekim/hey-mgmt.git my-team-mgmt
cd my-team-mgmt
pnpm install
./hey setup wizard --next-only --json
./hey setup rehome --origin <your-team-git-url>   # or --create-gh <org/repo> --visibility private | --local-only
./hey setup apply --mode init --member yourname --lang en --tone balanced --tz Asia/Seoul --prune-starters --sync-repos-vocab --json
./hey connector status --json
./hey cron render --job all --json
./hey validate --with-kg
# Later: pull engine/skill updates from upstream without touching content/ or workspace/
./hey upgrade --from-upstream --dry-run && ./hey upgrade --from-upstream
```

### 4. Operating Topologies (Laptop-First or Optional Shared Runner)
`hey-mgmt` works **without** any always-on server:
- **Zero-Scheduler (Session-Start Catch-Up):** Opening your daily desk automatically checks `./hey connector status --json` and catches up any stale connector (within the 7-day lookback window).
- **Laptop Agent-Managed Cron:** Register `./hey cron render --job all --json` inside your AI agent's native scheduler (Antigravity, Claude, Codex) — no OS `launchd`/`crontab` required. For multi-member teams without a shared runner, either use per-member `agent-mcp` mode or designate one member's desk for shared `api-token` polling.
- **Optional Shared AI Agent Host:** Teams that want 24/7 LLM activity classification/reflection or custom chat-bot Q&A (Slack, Discord, Teams, etc.) can run an always-on AI agent host. See [`docs/ONBOARDING.md`](docs/ONBOARDING.md) and [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](docs/EXTERNAL_ACTIVITY_RUNTIME.md).

### 5. Working in Another Repo? (Cross-Repo Bridge)

If you work mainly inside another repository (`backend`, `frontend`, `contracts`, `docs`) and want your AI agent there to reference `hey-mgmt`, report work back, activate skills, and sync git via [`scripts/mgmt-sync.sh`](scripts/mgmt-sync.sh), run `./scripts/mgmt-sync.sh prompt` in your team mgmt checkout or paste either one-liner into that repo's AI agent (replacing `<your-mgmt-repo-url>` with your team's repo URL, or using the upstream template URL directly):

- **Korean:** `<your-mgmt-repo-url>/blob/main/docs/CROSS_REPO_BRIDGE.md 를 참고해서 (로컬에 mgmt repo가 없으면 먼저 클론하고) 지금 이 repo에 mgmt 브릿지를 셋업해줘.`
- **English:** `Set up the mgmt cross-repo bridge in this repo following <your-mgmt-repo-url>/blob/main/docs/CROSS_REPO_BRIDGE.md (find local mgmt repo or clone <your-mgmt-repo-url> first).`

See [`docs/CROSS_REPO_BRIDGE.md`](docs/CROSS_REPO_BRIDGE.md) for the Hard Rules (R1–R5) and agent setup procedure.

---

## Core CLI (`./hey`)

```bash
# Validate all artifacts, vocabularies, relations, and governance policies
./hey validate

# Create artifacts (task, decision, meeting, playbook, note, initiative, goal)
./hey new --type task --title "Implement webhook signature check" --area Core --owner lead --priority do
./hey new --type decision --title "Adopt SQLite for local catalog" --area Core
./hey new --workspace lead --type note --title "2026-11-05 Worklog"

# List and manage tasks
./hey task list --status ready
./hey task plan task_complete-team-onboarding --date today

# Query, Repo Routing & Self-Contained Knowledge Graph (v3.1)
./hey db query "SELECT id, title, status FROM items WHERE title LIKE '%onboarding%'"
./hey repos list
./hey repos resolve "metrics audit"
./hey deps list
./hey graph build                 # alias: ./hey kg build
./hey kg search "onboarding"
./hey graph context task_complete-team-onboarding
./hey graph guidance "commit and push changes"

# Member Inbox & Knowledge Gaps
./hey inbox list --workspace lead
./hey inbox send --to member --title "Review API schema" --body "See [[decision_simplify-frontmatter]]"
./hey inbox flag-gap --title "Update stale doc" --kind stale-doc --target docs/ONBOARDING.md --observed "..."

# One-Line Turn Summary, ## Plan Compass, Questions & Tacit Taste Loop
./hey where --member lead --lang en --cause "..." --result "..." --plan-add task_complete-team-onboarding --snap
./hey question log --member lead --kind premise --question "..." --background "..."
./hey tacit capture --member lead --kind taste --pattern "..." --evidence "..."

# Loop Control & Hygiene
./hey loop brief
./hey loop board
./hey hygiene check
```

---

## Management Web Board (`apps/board` + `apps/api`)

`hey-mgmt` ships with an optional local web UI (Astro + React + Tailwind) and a local mutation API for inline task updates, workspace views, roadmap tracking, and interactive graph exploration:

```bash
# Install app dependencies once, then start both the local API (port 4317) and Board UI (port 4321)
pnpm --dir apps/api install && pnpm --dir apps/board install
pnpm dev
```

Or use `/launch-frontend` in Claude Code. See [`content/playbooks/playbook_launch-management-frontend.md`](content/playbooks/playbook_launch-management-frontend.md) for details.

---

## Core Operating Principles

All contributors (human and AI) follow three foundational documents:
- **Golden Principles (`GP1–GP7`)**: [`content/playbooks/playbook_golden-principles.md`](content/playbooks/playbook_golden-principles.md)
- **Operating Philosophy (`OP1–OP4`)**: [`content/playbooks/playbook_operating-philosophy.md`](content/playbooks/playbook_operating-philosophy.md) ([Korean](content/playbooks/playbook_operating-philosophy.ko.md))
- **Architecture Constraints (`ARCH1–ARCH3`)**: [`ARCHITECTURE.md`](ARCHITECTURE.md)

## Directory Structure

```text
.
├── AGENTS.md                 # Cross-agent operating contract, first-run gate & intent routing
├── BOOTSTRAP.md              # Universal copy-paste bootstrap wizard prompt
├── CLAUDE.md                 # Thin Claude Code entrypoint (@AGENTS.md)
├── GEMINI.md                 # Thin Gemini CLI entrypoint (@AGENTS.md)
├── SOUL.md                   # Agent identity, values, and boundaries
├── ARCHITECTURE.md           # Portable core vs optional periphery
├── WORKFLOW.md               # Autonomous task runner template
├── hey                       # CLI entrypoint wrapper
├── skills/                   # Canonical cross-agent skills (mirrored to .agents/skills/ & .claude/skills)
├── content/                  # Canonical shared artifacts (7 types + vocab + policies)
│   ├── decisions/            # Architectural & team decisions (ADRs)
│   ├── goals/                # Company/team goals (human-set)
│   ├── initiatives/          # Strategic initiatives (product, business, marketing, ops)
│   ├── meetings/             # Meeting notes
│   ├── notes/                # Specs, findings, iteration logs, dependency contracts
│   ├── playbooks/            # Runbooks, principles, and style guides
│   ├── policies/             # Governance, meeting ingestion, external activity policies
│   ├── tasks/                # Actionable deliverables (plan/ready/doing/blocked/done/archived)
│   └── vocab/                # Controlled registries (members, areas, repos, tags, entities)
├── workspace/                # Per-member workspaces + system collector runtime
│   ├── lead/                # Starter member workspace (profile, inbox, logs, ideas)
│   ├── member/                  # Starter second member workspace
│   └── system/               # Built-in external activity collector & pipeline workspace
├── scripts/                  # CLI implementation & unit tests
├── apps/                     # Optional web frontend (apps/board) & local API (apps/api)
├── docs/                     # Operating guides, templates, and specs
└── .claude/                  # Optional slash command wrappers & .claude/skills -> ../skills symlink
```
