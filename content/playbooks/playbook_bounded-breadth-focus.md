---
id: playbook_bounded-breadth-focus
type: playbook
title: "Pull Brief, WIP <= 2, 3-Day Scope-Cut, and Critical Chain"
created_at: 2026-11-26
updated_at: 2026-12-08
playbook_version: "2.0.0"
owner: team
area: Team
status: active
tags:
  - Operations
  - UX
  - Documentation
relations:
  - type: implements
    target: decision_adr-retire-loop-and-fold-for-pull-brief
sources:
  - kind: doc
    ref: content/decisions/decision_adr-retire-loop-and-fold-for-pull-brief.md
    title: "ADR: Retire Zipper/Fold focus navigation, scheduled packets, and loop board/horizon for v3 Pull Brief + Critical Chain"
  - kind: doc
    ref: content/decisions/decision_adr-three-layer-task-timeline.md
    title: "ADR: Three-layer task timeline (iteration, planned_date, hard due_date)"
---

# Pull Brief, WIP <= 2, 3-Day Scope-Cut, and Critical Chain

## Purpose

Keep simultaneous execution bounded to `WIP <= 2` directly from canonical `content/tasks/` (`status: doing`) without sidecar navigation ledgers, catch multi-step deadline risks early with Critical-Chain buffers (`d <= 2k`), and prompt Scope-Cut reviews when a `doing` task stalls past 3 workdays.

## Core Commands

```bash
./hey task brief [--member $MEMBER] [--today YYYY-MM-DD] [--json]   # 4-section Pull Brief (Now, Must-Pull/Risk, Next 3, Inbox)
./hey task health [--member $MEMBER] [--iteration YYYY-WNN] [--json]  # CONWIP (doing <= 2), iteration cap (<= 10), 3d+ & chain summary
./hey where [--member $MEMBER] [--plan-add|--plan-replace|--plan-done "..."] [--cause "..." --result "..." --snap]
```

(`./hey loop brief|digest|health` remain as thin aliases for scheduled automation and existing ceremonies.)

## Four Sections of the Pull Brief

1. **Now (`doing <= 2`):** Lists active `doing` tasks for `$MEMBER`. Flags `[OVER WIP]` if `doing > 2`, and `[Scope-Cut check: Nd in doing]` when a task has been `doing` for more than 3 workdays.
2. **Must-Pull / Risk:** Surfaces actionable Red (`d < k`) and Amber (`k <= d <= 2k`) Critical-Chain head tasks leading to hard `due_date` anchors, blocked/overdue tasks, cross-owner handoff risks, and dependency cycles. `priority: routine` anchors are demoted below non-routine `do`/`plan` chains (`INV-4`).
3. **Next 3:** Top unblocked `ready` tasks for `$MEMBER`, prioritizing current-iteration work, priority, and upstream chain urgency. Also displays open `- [ ]` items from today's `## Plan`.
4. **Inbox:** Open teammate/broadcast inbox items (and open `system` items for `@lead` and `@operator`).
