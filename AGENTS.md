# AGENTS.md

`hey-mgmt` is a markdown-first team and personal operations repo. Markdown + frontmatter + git is the system of record; `./hey` is the CLI. Agent identity lives in [`SOUL.md`](SOUL.md); core vs. optional periphery lives in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Style & Interaction Tone

Follow `content/playbooks/playbook_style-guide.md` (English) and `content/playbooks/playbook_style-guide.ko.md` (Korean): short sentences, active voice, capitalized `MUST`/`SHOULD`/`MAY`. All **member-facing** replies MUST follow `content/playbooks/playbook_interaction-tone.md`:
- **Fact-based encouragement:** Cite a concrete artifact (`id`, commit hash, or log entry) for every positive point; stay neutral when nothing is citable. Lead with recognition, then reminders.
- **Language & Tone:** Follow `LANGUAGE` in `.env` and `HEY_TONE` / `content/vocab/members.yml` `interaction_preference` (`concise` | `balanced` | `coaching`, default `balanced`). Exclude mechanical logs, code/security reviews, commits, and artifact bodies.

## Repository Structure & Artifact Model

Only `content/` and `workspace/` are canonical. Never hand-edit `index/`, `.hey/`, `.kg/`, or `.runtime/` (rebuild via CLI).

| Path | Role | Editable? |
| --- | --- | --- |
| `content/` | Shared artifacts + vocab (`members`, `areas`, `repos`, `tags`, `entities`) + `policies/` | Yes |
| `skills/` | Canonical cross-agent skills (`skills/<slug>/SKILL.md`), mirrored to `.agents/skills/` & `.claude/skills` | Yes |
| `workspace/{name}/` | Personal artifacts, `memory/MEMORY.md`, `inbox/`, `logs/`, `ideas/`, `local/` (gitignored), `.omc/` (gitignored) | Yes |
| `workspace/system/` | Optional external activity collector runtime & config | Yes |
| `index/` · `.hey/` · `.kg/` | Derived indexes (`./hey index build`), SQLite DB (`./hey db build`), KG (`.kg/graph.sqlite`) | No |

### 7 Artifact Types (`docs/TEMPLATES.md`, external docs in `docs/references/`)

| Type | Placement & Use |
| --- | --- |
| `task` | `content/tasks/` — Actionable work (`task` → `initiative`) |
| `decision` | `content/decisions/` — ADRs and proposals (`decision_status: proposed → accepted`) |
| `meeting` | `content/meetings/` — Meeting notes + action items |
| `playbook` | `content/playbooks/` — Runbooks, principles, and style guides |
| `note` | `content/notes/` — Specs, findings, reports, iteration logs (`tags: [IterationLog]`, `x_iteration: YYYY-WNN`), change contracts (`notes/dependencies/`) |
| `initiative` | `content/initiatives/` — Strategic effort grouping tasks (`initiative` → `goal`) |
| `goal` | `content/goals/` — Team/company outcome; **HUMAN-SET ONLY** |

Every artifact requires `id`, `type`, `title`, `created_at`, `updated_at`, `status`, and `owner` (`MEMBER` in `.env`, checked against `members.yml`). Optional core fields: `area`, `priority` (`do | plan | routine | drop`), `tags`, `entities`, `relations`, `sources`, `due_date`, `iteration`, `watchers`. Custom fields MUST use `x_*`.

```bash
./hey validate [--with-kg]                                        # validate artifacts, schemas & KG
./hey new --type <type> --title "..." --area Core --owner $MEMBER # create artifact (--workspace $MEMBER for personal)
./hey task list [--status ready] [--area Core]                    # list tasks
./hey db query "<sql>" && ./hey repos resolve "query"          # query catalog DB & route repos
./hey deps list && ./hey deps show <id>                          # inspect change-impact contracts
./hey index build && ./hey db build && ./hey graph build          # rebuild indexes, SQLite DB & KG v3.1
./hey task <brief|health> [--member $MEMBER]                      # v3 Pull Brief (WIP <= 2, Must-Pull, Next 3, Inbox) & CONWIP health
./hey where [--member $MEMBER] [--lang ko|en] [--cause "..." --result "..." | --summary "..."] [--plan-add|--plan-replace|--plan-done "..."] [--snap|--no-snap]
./hey question <log|list|show|curate|promote|weekly>              # human question ledger
./hey tacit <capture|list|show|promote|evaluate|mine|weekly>      # tacit standard & taste loop
./hey work <candidates|claim --next|complete --task ID|fail --task ID --reason "..."|status|runs>
./hey setup <status|wizard --next-only|rehome|apply> · ./hey connector <status|secret --web|configure|test> · ./hey upgrade [--from-upstream]
```

## Notifications & Domain Routing

`./hey inbox send --to <member|@alias> --title "..." [--body "..."] [--task <taskId>]` (`kind: "member-send"`). Conceptual aliases (`system`, `curator`, `lead`, `operator`) resolve via `aliases:` in `content/vocab/members.yml` (system notifications such as `flag-gap` and `initiative alert` route to `system`/`curator` and surface in `./hey loop brief` for `@lead`/`@curator`/`@operator` when no dedicated bot handles them). Manage items with `./hey inbox <list|promote|discard|flag-gap>`.
- **Send automatically:** User requests it; task created with `owner != $MEMBER`; work falls outside `workspace/$MEMBER/profile.md` domain; blocker needs another member; or new/imported `meeting` in `content/meetings/` (MUST run `./hey meeting notify <meeting-id-or-path>`).
- **Do NOT send:** Routine updates, owners who already know, or copying iteration logs.

## Core Rules & Session Workflows

1. **Portable Core (`ARCH1–3`, `OP1`):** Keep artifacts as plain markdown + frontmatter + git with no runtime lock-in; prefix custom fields with `x_*`.
2. **Validation & Principles (`GP1–7`, `OP2–7`):** Use `content/vocab/` values (`GP2`, `GP7`), cite `sources` (`GP1`, `GP6`), check existing artifacts via `./hey db query` or `./hey graph search` before creating (`GP3`), keep 1-week scope (`GP4`, `OP2`), link via `relations` (`GP5`), route raw intake to `inbox/` (`OP3`), and run `./hey validate` after edits (`skills/mgmt-principles/SKILL.md`).
   - **Public Interface & Case-by-Case Disclosure (`OP7`):** `mgmt` is an always-public team document space without RBAC read walls. Check `workspace/$MEMBER/profile.md` (`## Disclosure Policy`, default `ask-sensitive`); whenever input looks like sensitive personal data, private DMs/prompts, or confidential material, ask first and record only what is explicitly permitted case by case (`--consent`), keeping unpermitted notes in gitignored `workspace/$MEMBER/local/`.
   - **Public-Good Artifacts & Opt-In Lock (`OP7`):** Shared `content/` artifacts are team public goods (`owner` marks accountability, leaving edits open to teammates and agents). Restrict edits only when frontmatter explicitly declares `x_lock: owner-only` or `x_lock: human-only` (alongside human-set `goal`s).
3. **Task Status & Tree Hygiene:** Keep task/initiative statuses current and walk connected items (`### Task Status Hygiene`).
4. **Explanatory Integrity:** End non-trivial responses with a 2–4 sentence plain-language summary (`**👵 옆집 할머니도 알아들을 수 있게 요약**` or `**👵 Plain-Language Summary**`) below a single `---` divider (`skills/explanatory-integrity/SKILL.md`).
5. **Turn Summary & Daily Log (`where-am-i`):** Omit passive multi-bullet focus trees. Below the single `---` divider, output any sparse `🎯`/`🧭` compass line and `**📝 한 줄 요약:** ... → ...` (`**📝 One-Line Summary:** ... → ...`), logging `- HH:MM — ...` under `## Log` in `workspace/$MEMBER/logs/YYYY-MM-DD.md` via `./hey where ... --snap` (honoring `#prompt-privacy`, `skills/where-am-i/SKILL.md`).

### Always-On Passive Skills (All AI Environments)

Regardless of whether the session runs in **Claude Code**, **Codex**, **Antigravity**, **Gemini CLI**, **Cursor**, **OpenCode**, or a **bridged working repo**, apply these passive skills automatically without slash commands or Claude hooks:

| Passive Skill | Always-On Trigger | Canonical Path & CLI |
| --- | --- | --- |
| `explanatory-integrity` | End of every substantive response | `skills/explanatory-integrity/SKILL.md` |
| `where-am-i` | End of every substantive response (`## Log` snap) | `skills/where-am-i/SKILL.md` · `./hey where ... --snap` |
| `tacit-distill` | Reusable user correction, preference, or rule | `skills/tacit-distill/SKILL.md` · `./hey tacit list\|capture\|mine` |
| `upstream-questions` | Substantive strategic, diagnostic, or premise question | `skills/upstream-questions/SKILL.md` · `./hey question log --source agent-passive` |
| `update-task-tree` | Task completion, status change, or session closeout | `skills/update-task-tree/SKILL.md` |
| `initiative-clarity` | Creating, editing, kicking off, or reviewing `initiative_*` | `skills/initiative-clarity/SKILL.md` |
| `mgmt-principles` | Creating or editing any artifact under `content/` | `skills/mgmt-principles/SKILL.md` · `./hey validate` |
| `doc-sync-gate` | Code, schema, API, or infra changes (DoD check) | `skills/doc-sync-gate/SKILL.md` · `./hey deps list` |

### Session Start

0. **First-Run Bootstrap Gate:** Check `.env` or run `./hey setup wizard --next-only --json`. If `.env` is missing, `MEMBER` is `your-name`, or `state.day2_mode === false`, load [`skills/desk-bootstrap/SKILL.md`](skills/desk-bootstrap/SKILL.md) + [`BOOTSTRAP.md`](BOOTSTRAP.md). Once `state.day2_mode === true`, skip `BOOTSTRAP.md`.
1. **Identity & memory:** Read `MEMBER`/`LANGUAGE` from `.env` and `workspace/$MEMBER/memory/MEMORY.md` when needed.
2. **Ceremony / planning start (skip for standalone Q&A or single-file review):** Check `./hey inbox list --workspace $MEMBER`, resolve overdue hard deadlines (`./hey db query "SELECT id, title, priority, due_date FROM items WHERE type='task' AND owner='$MEMBER' AND status IN ('ready','doing','blocked') AND due_date < '$TODAY' ORDER BY due_date ASC"` — `due_date` is for hard external deadlines only), and catch up any `stale: true` connector from `./hey connector status --json`.

### Retrieval, Display & Passive Capture

- **Retrieval (`playbook_retrieval-protocol` RP1–5):** For recall questions, gather `>=3` candidates via `>=2` queries and show `Retrieval proof:` (skip when given an exact path/ID).
- **Task Display:** Lead member-facing replies with `title`, not `id` — e.g. `Fix webhook retry backoff (\`task_fix-webhook-retry-backoff\`, \`do\`)`.
- **Passive Detection (free conversation only):** Offer `/idea`, `/promote`, or `/task` (only with clear commitment + deliverable/deadline) at most once; log doc/skill drift via `./hey inbox flag-gap`, substantive questions via `./hey question log --source agent-passive`, and reusable taste/rules via `./hey tacit capture --source agent-passive` (honoring `#prompt-privacy`). Keep rhetorical taste as guidelines, never regex lints.
- **Human-Only Goals:** Never create, edit, or `/promote` `content/goals/goal_*.md`.
- **Cross-Repo & Change Contracts:** Run `./hey repos resolve "<topic>"`, check `../<shared-libs-repo>/INDEX.md` before writing shared helpers (`skills/shared-libs/SKILL.md`), and before cross-component/schema/config changes investigate whether dependencies or `ChangeImpact` contracts apply (`./hey deps list`, `./hey deps show <id>`, `content/notes/dependencies/`, `./hey graph rules`).

### Git Worktrees, Commit Hygiene & Codex Closeout

Full guide: `content/playbooks/playbook_agent-commit-and-shell-hygiene.md`.
1. **Validate & Commit Scoped Files:** Run `./hey validate`. Auto-set repo-local `git config user.name`/`user.email` from `MEMBER` if unset. Stage only changed files by name (`git add <files>`, never `git add -A`), commit, and push when `origin` is configured (or keep committed locally on `--local-only` desks).
2. **Guarded Stash, Rebase & Conflict Rescue:** `git stash` before `git pull --rebase` only if unrelated dirty files exist, pop only if saved, inspect conflicts before resolving (resolve plainly for non-developers).
3. **Worktrees & Cleanup:** Use primary checkout for `hey-mgmt`; use fresh `origin/<base>` worktrees (`git -C <path>`) for other repos and clean up merged branches/worktrees afterward.

## Work Management

### Initiative Kickoff, Task Scope & Status Hygiene

- **Initiatives (`D1–D6`, `playbook_product-initiative-kickoff`):** Set `x_initiative_kind: product | business | marketing | ops`. `product` initiatives start in `plan` and require `x_timeline_start`, `x_timeline_end`, `x_prd_doc`, `x_components`, `x_kickoff_date`, and `x_baseline_tasks` (`./hey initiative kickoff <id>`) before `active`; child tasks need `child_of`, `x_component`, `x_start_date`, `x_target_date` (`due_date` is external-only). Check drift via `./hey initiative check | alert`.
- **Task Lifecycle & Priority:** Statuses: `plan` | `ready` (`./hey new` default) | `doing` | `blocked` (`relations: [{type: blocked_by, target: ...}]`) | `done` | `archived` (non-tasks use `status: active`). Priorities (Eisenhower): `do` (Important+Urgent) | `plan` (Important+Not Urgent) | `routine` (Not Important+Urgent) | `drop` (Neither). Replace legacy `p0–p3` on sight.

### Task Status Hygiene

Follow `skills/update-task-tree/SKILL.md`: update `status` + `updated_at` immediately after verifying `definition_of_done`, unblock `blocked` tasks to `ready` (notify via `./hey inbox send` if `owner != $MEMBER`), mark parent `initiative` `done` when all child tasks and DoD complete (never edit `goal_*`), run `./hey validate`, and emit `🌳 Task Tree Update` leading with titles.

## Command-Free Desk Routing & Agent-Managed Cron

Users interact in natural language across any agent; canonical skills live in [`skills/`](skills/README.md) (mirrored in `.agents/skills/` and `.claude/skills`):

| Natural Intent | Canonical Skill & CLI Primitives | Optional Alias |
| --- | --- | --- |
| First-time setup, join team, upstream upgrade | `skills/desk-bootstrap/SKILL.md` (`BOOTSTRAP.md`) · `./hey setup`, `./hey upgrade [--from-upstream]` | `/setup`, `/upgrade` |
| Start day (`logs/YYYY-MM-DD.md` missing `## Plan`) | `skills/desk-daily/SKILL.md` (`open`) · `./hey loop digest --record`, `./hey inbox list` | `/morning` |
| Mid-day status, checkpoint, claim next, standup | `skills/desk-daily/SKILL.md` (`flow`) · `./hey work current\|claim`, `repo-survey.sh` | `/check`, `/snap`, `/whatnext`, `/standup` |
| End of day wrap-up, reflection, push | `skills/desk-daily/SKILL.md` (`close`) · `./hey log scaffold`, `./hey validate` | `/night` |
| Connect external tools & agent-managed cron | `skills/desk-connectors/SKILL.md` · `./hey connector secret\|configure\|test`, `./hey cron render` (never OS cron) | — |
| Weekly iteration rotation & hygiene | `skills/desk-weekly/SKILL.md` · `./hey iteration prepackage`, `./hey hygiene`, `./hey assess` | `/sync`, `/clean`, `/review-roadmap` |
| Create/query/validate artifacts & web board | `./hey new`, `./hey db query`, `./hey validate` · `pnpm dev` (`apps/board` + `apps/api`) | `/task`, `/idea`, `/promote`, `/launch-frontend` |
