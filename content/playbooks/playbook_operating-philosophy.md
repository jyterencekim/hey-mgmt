---
id: playbook_operating-philosophy
type: playbook
title: "Operating Philosophy: Why This System Exists"
created_at: '2026-03-06'
updated_at: '2026-12-08'
playbook_version: 2.2.0
owner: team
status: active
tags:
  - Operations
  - Product
relations:
  - type: supports
    target: playbook_golden-principles
  - type: supports
    target: decision_deflate-ontology
  - type: supports
    target: decision_adr-goal-as-seventh-type
  - type: supports
    target: decision_adr-three-layer-task-timeline
  - type: supports
    target: playbook_governing-artifact-maintenance
sources:
  - kind: doc
    ref: content/playbooks/playbook_golden-principles.md
    title: "Golden Principles — codebase hygiene rules that follow from this philosophy"
  - kind: doc
    ref: content/decisions/decision_deflate-ontology.md
    title: "ADR: Deflate ontology — evidence of Principle 2 in practice"
  - kind: doc
    ref: content/decisions/decision_adr-goal-as-seventh-type.md
    title: "ADR: Add goal as the 7th artifact type"
  - kind: doc
    ref: content/decisions/decision_adr-three-layer-task-timeline.md
    title: "ADR: Three-layer task timeline"
---

# Operating Philosophy: Why This System Exists

Golden Principles keep the repo clean. This playbook explains why the repo exists and how work flows.

## Manifesto

This repo is the team's operating system. It records what is done, what is in flight, what is next, and who owns it.

The shared contract is Markdown + frontmatter + relations + git. Tools (agents, CLIs, editors, dashboards) remain replaceable around that contract.

Shared truth pairs with personal interfaces: people may use different tools as long as they read and write the same contract.

## Principle 1: Shared Ledger, Personal Agents (Minimal Style-Agnostic Protocol)

> Replace single-tool lock-in with personal agents reading and writing a shared ledger.

Work through any agent, editor, or CLI; all read and write the same ledger in `content/`. Keep the contract machine-readable and tool-agnostic.

- **Do not mandate a single entry point:** Members may work via desktop AI desks, editors, terminals, or web views. The repo acts as a minimal protocol over shared interfaces and commitments rather than forcing one personal workflow.
- **Keep the 3-layer boundary clear:**
  1. **Layer 1 (Core Contract):** 7 canonical artifact types in `content/` (`goal`, `initiative`, `task`, `decision`, `meeting`, `playbook`, `note`) plus controlled vocabularies in `content/vocab/`.
  2. **Layer 2 (Operational Ledgers):** `workspace/{member}/` (`inbox/`, `logs/`, `focus/`, `questions/`, `tacit/`) for personal continuity and raw intake.
  3. **Layer 3 (Derived Projections):** Disposable `index/`, `.hey/catalog.sqlite`, and `.kg/graph.sqlite` rebuilt deterministically from Layers 1–2.
- **Separate Team Dogma from Personal Know-How:** Mandatory team invariants and schema contracts (`MUST`) live in shared playbooks and ADRs; personal time-blocking or focus tips (`Know-how`) are shared voluntarily and never mandated.

## Principle 2: Fixed Cadence, Three-Tier Work Model

> Humans estimate work size poorly. Fix the cadence and split work to fit it.

Three work layers keep strategy, outcome, and execution distinct:

1. **`goal` = outcome (human-set only).** Measurable or qualitative company/team outcomes with optional `target`, `metric`, and `target_date`. Goals never nest.
2. **`initiative` = strategy.** Multi-task, multi-month efforts with a `definition_of_done` that link to goals via `contributes_to`. They provide context outside weekly sprints.
3. **`task` = execution.** Bounded deliverables that fit a 1-week iteration (`iteration: YYYY-WNN`). Split larger work and link tasks to their initiative via `child_of`.

Pair fixed weekly cadence with the **three-layer task timeline** (`decision_adr-three-layer-task-timeline`):

- `due_date`: hard external deadline (alarm and daily triage).
- `iteration`: weekly commitment (cap 10 per member; `x_slip_count >= 3` forces a scope/archive decision).
- `x_planned_date`: lightweight weekday schedule inside the iteration.

See `decision_deflate-ontology`, `decision_linear-ontology-adoption`, and `decision_adr-goal-as-seventh-type` for the full rationale.

## Principle 3: Inbox-First Chaos Containment

> Confine raw chaos to `inbox/` and let agents classify it.

Send raw input (requests, bugs, rough ideas, Slack threads) to `inbox/` first. Agents classify, tag, link, and promote items to `content/` or discard them. Humans review sorted proposals instead of raw noise.

Flow: Raw input → `inbox/` → AI triage → `content/` (or discard)

## Principle 4: Instructing the Repo Is Teaching Ourselves

> Writing instructions into the repo records and accelerates team learning.

Playbooks, decisions, and tasks capture lessons. Improving an artifact improves both human alignment and agent execution.

- **Context Poisoning Asymmetry:** Stale or contradictory docs degrade AI output quality far more severely than human work. When behavior changes, update the governing artifact in the same work (`playbook_governing-artifact-maintenance`); delegate incidental out-of-scope drift via `./hey inbox flag-gap`.
- **Closed-Loop Carryover & Concrete Shutdown:** Daily closeout (`/night`) records one concrete verb-first next action (Hemingway bridge) for the next morning. Weekly retro (`/iteration-close`) verbalizes root causes for tasks carried `>= 2` weeks and patches 1–2 governing rules/playbooks or files a `flag-gap`.

## Principle 5: Deterministic Floor, Human Judgment Ceiling

> Automate machine-checkable verification as the floor; reserve human attention for judgment and irreversible authority.

- **Deterministic Floor (`MUST`):** Automate schema validation (`./hey validate`), lints, tests, invariant/conservation checks, and secret guards (`./hey security check`) in deterministic pipelines so baseline quality is enforced without human policing.
- **Human Judgment Ceiling (`SHOULD`/`MUST`):** Focus human cognitive bandwidth on architecture fit, business context, trade-offs, upstream inquiry, and **irreversible change authority** (production deploys, financial transfers, external commitments, and human-set `goal`s).
- **Safety Boundary:** Green automated checks establish the deterministic floor; they never replace live safety verification or explicit human approval for irreversible actions.

## Principle 6: Command-Free Execution — Agent Delegation, External Cron, and Passive Skills

> Retire manual command invocation; route execution by cadence and context.

Humans forget or abandon workflows that require memorizing CLI flags or slash commands. Execution splits cleanly by who runs it and when:

- **Retire Direct Human Command Invocation (`MUST`):** Humans state intent in natural language; personal AI agents invoke `./hey` commands behind the scenes as the deterministic substrate (`AGENTS.md`).
- **Route Periodic External & Team Jobs to Shared Agent Cron (`MUST`):** Time-scheduled jobs that monitor external channels or run team-wide routines (external activity ingestion, morning/night briefings, periodic index/KG sweeps) run as scheduled cron jobs on a shared always-on agent (e.g., an `agent-runtime` host), outside the static `mgmt` core.
- **Enact Situational Local Rules as Passive Skills (`MUST`):** Local session behaviors triggered by context (`where-am-i`, `explanatory-integrity`, `tacit-distill`, `upstream-questions`, `update-task-tree`, `doc-sync-gate`) run automatically as always-on **passive skills** without manual invocation.

## Principle 7: Public Document Ledger — Case-by-Case Sensitive Disclosure and Public-Good Artifacts

> Keep the repository a plain shared document space; gate sensitive context before commit and lock artifacts only by exception.

`mgmt` is a plain document bundle (`Markdown + Git`). Entangling RBAC or read-wall security apparatus into the repository turns a lightweight, replaceable document template into a rigid centralized software product.

- **Always-Public Shared Interface & Case-by-Case Sensitive Disclosure (`MUST`):** Everything committed to `mgmt` is readable across the team. During onboarding (`BOOTSTRAP.md` Stage 2), members confirm their disclosure mode (`ask-sensitive` default). Whenever input looks like sensitive personal data, private DMs/conversations, or confidential material, agents MUST ask first and record only what is explicitly permitted case by case (`--consent`), keeping unpermitted notes in gitignored `workspace/<member>/local/` while `./hey security check` blocks secrets.
- **Public-Good Artifacts & Explicit Lock by Exception (`MUST`):** Shared `content/` artifacts are team public goods (`owner` denotes accountability, never an implicit edit barrier). Teammates and agents MAY update unlocked artifacts freely; restrict edits ONLY when frontmatter explicitly sets `x_lock: owner-only` or `x_lock: human-only` (alongside human-set `goal`s).
