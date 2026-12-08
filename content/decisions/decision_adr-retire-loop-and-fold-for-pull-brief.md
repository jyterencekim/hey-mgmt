---
id: decision_adr-retire-loop-and-fold-for-pull-brief
type: decision
title: "ADR: Retire Zipper/Fold focus navigation, scheduled packets, and loop board/horizon for v3 Pull Brief + Critical Chain"
created_at: 2026-12-08
updated_at: 2026-12-08
decision_status: accepted
owners:
  - team
area: Team
tags:
  - Operations
  - Design
  - UX
  - Automation
  - Documentation
relations:
  - type: supersedes
    target: decision_adr-bounded-breadth-focus-and-fold
  - type: supersedes
    target: decision_adr-loop-control-driver-surface
  - type: follows
    target: decision_adr-three-layer-task-timeline
sources:
  - kind: doc
    ref: content/decisions/decision_adr-bounded-breadth-focus-and-fold.md
    title: "ADR: Bounded-breadth focus (B=2), non-destructive fold, and objective Where-Am-I locus"
  - kind: doc
    ref: content/decisions/decision_adr-three-layer-task-timeline.md
    title: "ADR: Three-layer task timeline (iteration, planned_date, hard due_date)"
---

## Context

In practice, `./hey focus <14 cmds>`, `fold_<ulid>` envelopes, `workspace/<member>/focus/events-*.jsonl`, `./hey packet`, and the multi-surface `./hey loop board|horizon` projections went unused because manual tree navigation and separate lane projections added operational overhead rather than reducing decision load.

## Decision

1. **Retire Zipper/Fold Navigation and Scheduled Packets**: Delete `focus-locus.mjs`, `focus-fold.mjs`, `focus-events.mjs`, `scheduled-packets.mjs`, `./hey focus <14 cmds>`, `./hey packet <2 cmds>`, and the Board/API Focus Zipper UI (`FocusLocusBar`, `FocusPlaneView`, `FocusBreadthSettings`, `/api/focus*`, `focus/*` actions).
2. **Pull-Based WIP <= 2 Brief + 3-Day Appetite Scope-Cut**: Replace `loop-control.mjs`, `loop-digest.mjs`, `loop-health.mjs`, and `timeline-compass.mjs` with three focused modules (`critical-chain.mjs`, `daily-plan.mjs`, `task-brief.mjs`) powering `./hey task brief`, `./hey task health`, `GET /api/brief/:member`, and slim `./hey where` (`--snap`, `--plan-*`, Pull Brief fallback).
3. **Critical-Chain Buffer (`d <= 2k`) with Mere-Urgency Guard**: Normalize open task `blocks`, `blocked_by`, `follows`, and `followed_by` edges into a DAG with 3-color cycle detection. Surface `Red` (`d < k`) and `Amber` (`k <= d <= 2k`) chains leading to hard `due_date` anchors as actionable heads, while demoting `priority: routine` anchors (`INV-4`) so routine chores never crowd out non-routine `do`/`plan` work.
4. **Canonical Task State Remains Single Source of Truth**: `Now (<= 2 doing)` comes directly from `content/tasks/` `status: doing` without sidecar navigation ledgers, and closing a task (`done`) checks off matching items in today's `## Plan`.

## Consequences

- Removes ~4,800 LOC of unused state machinery, tests, and UI chrome while preserving core CONWIP (`doing <= 2`), 3-workday Scope-Cut prompts, Critical-Chain risk visibility, and daily log `## Plan`/`## Log` continuity.
- Team members and agents use `./hey task brief` (with `./hey loop brief|digest|health` kept as thin aliases) instead of `./hey focus`, `./hey packet`, `./hey loop board`, or `./hey loop horizon`.
