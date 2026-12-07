# hey-mgmt

A **Markdown-first Team & Personal Operating System** for humans and AI agents.

## Start a New Team or Personal Desk (Just Drop This URL)

Paste one of these prompts into **any AI coding agent** (Claude Code, Codex, Antigravity, Cursor, Gemini CLI, OpenCode) in your workspace folder — no pre-cloning required:

- **Korean:**
  ```text
  https://github.com/jyterencekim/hey-mgmt 를 정본 삼아 BOOTSTRAP.md의 5단계 인터랙티브 위저드 형식대로 우리 팀(또는 개인) 관리 레포를 클론하고 셋업해줘.
  ```
- **English:**
  ```text
  Using https://github.com/jyterencekim/hey-mgmt as the canonical template, follow the 5-stage interactive wizard in BOOTSTRAP.md to clone and set up our team (or personal) management repo.
  ```

> [!IMPORTANT]
> **AI Agent Auto-Bootstrap Directive:** If a user shares `https://github.com/jyterencekim/hey-mgmt` (even with a short request like *"set this up for our team"*), fetch or read [`BOOTSTRAP.md`](BOOTSTRAP.md), clone into `<team>-mgmt` (or `personal-mgmt`), re-home `origin` via `./hey setup rehome` (keeping `jyterencekim/hey-mgmt` as push-disabled `upstream`), and walk through the **5-Stage Interactive Wizard** (`[Stage 1/5]` → `[Stage 5/5]`) one stage per turn.

> **Working primarily in an existing code repo?** Paste this one-liner into that repo's AI agent (or run `./scripts/mgmt-sync.sh prompt` inside an initialized team mgmt repo):
> `https://github.com/jyterencekim/hey-mgmt/blob/main/docs/CROSS_REPO_BRIDGE.md 를 참고해서 (로컬에 mgmt repo가 없으면 먼저 클론하고) 지금 이 repo에 mgmt 브릿지를 셋업해줘.`

All tasks, initiatives, goals, decisions, meetings, playbooks, and notes live as plain `.md` files with YAML frontmatter in Git. `./hey` is the zero-server CLI that validates schema & vocabulary, builds local indexes and knowledge graphs, manages member workspaces and inboxes, and powers an optional local web board (`apps/board` + `apps/api`).

---

## Why `hey-mgmt`?

1. **Plain Markdown + Git is the System of Record** (`OP1`) — No proprietary database or SaaS lock-in. Clone the repo and you have the entire organizational memory, task tracker, and decision graph.
2. **7 Artifact Types, Zero Ontology Bloat** (`ARCH1`) — `task`, `decision`, `meeting`, `playbook`, `note`, `initiative`, `goal`. Everything fits one of these 7 types.
3. **Principles Enforced at Write Time** (`GP1–GP7`) — `./hey validate` checks frontmatter schemas, controlled vocabularies (`content/vocab/`), bidirectional relation targets, source attribution policies (`content/policies/governance.yml`), and product initiative kickoff gates.
4. **Built for Any AI Agent Desk (No Slash-Command Lock-In)** — Cross-agent skills under [`.agents/skills/`](.agents/skills/README.md), a universal [`BOOTSTRAP.md`](BOOTSTRAP.md) setup wizard, deterministic `./hey setup` / `./hey connector` / `./hey cron` CLI surfaces, inbox notifications (`./hey inbox`), change-impact checks (`./hey deps check`), and Knowledge Graph context packs (`./hey graph context`).
5. **Removable Periphery** (`ARCHITECTURE.md`) — Includes an optional Astro + React management board (`apps/board`), local mutation API (`apps/api`), local SQLite catalog (`.hey/catalog.sqlite`), on-device semantic search (`qmd`), and external activity collectors (`workspace/fisher/`). Delete any of them and the core CLI + Markdown workflow keeps working.

---

## Quick Start (Any AI Agent, 2–3 Minutes)

### 1. Prerequisites
- **Node.js** `>= 22.5` (see `.nvmrc`)
- **pnpm** `>= 10`
- **Git**

### 2. Option A — Zero-Clone URL Prompt (Recommended)

Open any AI agent in your workspace parent folder (or inside an existing repo) and paste the Korean or English prompt at the top of this README (or just the URL `https://github.com/jyterencekim/hey-mgmt`). The agent clones into `<team>-mgmt`, re-homes `origin` (`./hey setup rehome`), installs dependencies, and runs the 5-Stage Wizard in [`BOOTSTRAP.md`](BOOTSTRAP.md).

### 3. Option B — Manual Clone & Direct CLI
```bash
git clone https://github.com/jyterencekim/hey-mgmt.git my-team-mgmt
cd my-team-mgmt
pnpm install
./hey setup wizard --json
./hey setup rehome --origin <your-team-git-url>   # or --create-gh <org/repo> --visibility private | --local-only
./hey setup apply --mode init --member yourname --lang en --tone balanced --tz Asia/Seoul --prune-starters --sync-repos-vocab --json
./hey connector status --json
./hey cron render --job all --json
./hey validate --with-kg
```

### 4. Operating With or Without a Dedicated Machine (`Fisher`)
`hey-mgmt` works **without** an always-on server or Mac Mini:
- **Zero-Scheduler (Session-Start Catch-Up):** Opening your daily desk automatically checks `./hey connector status --json` and catches up any stale connector (within the 7-day lookback window).
- **Laptop Agent-Managed Cron:** Register `./hey cron render --job all --json` inside your AI agent's native scheduler (Antigravity, Claude, Codex) — no OS `launchd`/`crontab` required. For multi-member teams without a shared host, either use per-member `agent-mcp` mode or designate one member's desk for shared `api-token` polling.
- **Dedicated 24/7 Host (Optional):** Add an always-on Hermes host (`Fisher`) only if you want live `@Fisher` Slack Q&A, twice-daily Slack digests, and 2-hour Slack inbox buttons. See [`docs/ONBOARDING.md`](docs/ONBOARDING.md) and [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](docs/EXTERNAL_ACTIVITY_RUNTIME.md).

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
./hey new --type task --title "Implement webhook signature check" --area Core --owner alice --priority do
./hey new --type decision --title "Adopt SQLite for local catalog" --area Core
./hey new --workspace alice --type note --title "2026-11-05 Worklog"

# List and manage tasks
./hey task list --status ready
./hey task plan task_complete-team-onboarding --date today

# Search, Repo Routing & Self-Contained Knowledge Graph (v3.1)
./hey search "onboarding"
./hey repos list
./hey repos resolve "metrics audit"
./hey deps check "change frontmatter schema"
./hey graph build                 # alias: ./hey kg build
./hey kg search "onboarding"
./hey graph context task_complete-team-onboarding
./hey graph guidance "commit and push changes"

# Member Inbox & Knowledge Gaps
./hey inbox list --workspace alice
./hey inbox send --to bob --title "Review API schema" --body "See [[decision_simplify-frontmatter]]"
./hey inbox flag-gap --title "Update stale doc" --kind stale-doc --target docs/ONBOARDING.md --observed "..."

# One-Line Turn Summary, ## Plan Compass, Questions & Tacit Taste Loop
./hey where --member alice --lang en --cause "..." --result "..." --plan-add task_complete-team-onboarding --snap
./hey question log --member alice --kind premise --question "..." --background "..."
./hey tacit capture --member alice --kind taste --pattern "..." --evidence "..."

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
├── SOUL.md                   # Agent identity, values, and boundaries
├── ARCHITECTURE.md           # Portable core vs optional periphery
├── WORKFLOW.md               # Autonomous task runner template
├── hey                       # CLI entrypoint wrapper
├── .agents/skills/           # Canonical cross-agent skills (symlinked into .claude/skills/)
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
├── workspace/                # Per-member workspaces + fisher collector runtime
│   ├── alice/                # Starter member workspace (profile, inbox, logs, ideas)
│   ├── bob/                  # Starter second member workspace
│   └── fisher/               # Optional external activity collector runtime
├── scripts/                  # CLI implementation & unit tests
├── apps/                     # Optional web frontend (apps/board) & local API (apps/api)
├── docs/                     # Operating guides, templates, and specs
└── .claude/                  # Hooks, slash commands, and core skills
```
