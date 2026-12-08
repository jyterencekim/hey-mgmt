---
id: decision_adr-bounded-breadth-focus-and-fold
type: decision
title: "ADR: Bounded-breadth focus (B=2), non-destructive fold, and objective Where-Am-I locus"
created_at: 2026-11-26
updated_at: 2026-12-08
decision_status: superseded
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
  - type: follows
    target: decision_adr-loop-control-driver-surface
sources:
  - kind: doc
    ref: content/decisions/decision_adr-loop-control-driver-surface.md
    title: "ADR: Loop control is the driver surface; tasks, packets, and logs stay as ledgers"
  - kind: doc
    ref: ARCHITECTURE.md
    title: "Portable core and workspace focus ledger contract"
---

## Context

`decision_adr-loop-control-driver-surface` established `./hey loop` as a stateless projection over canonical ledgers (`content/` and `workspace/{member}/inbox/`). However, loop lanes and `/me/<member>` still render all open items simultaneously (unbounded fan-out), causing high context-switching cost and obscuring depth-first progress.

## Decision

1. **Dual Bounded Planes (`work` ∥ `inbox`)**: Execution (`work`: `task_*`, `initiative_*`, `goal_*`) and intake (`inbox`: `inbox_*`) MUST operate on separate planes, each with an independent configurable max breadth `B` (`focus_breadth_default: 2` in `content/vocab/members.yml`, overrideable per member and per plane in `1..8`, or via `--breadth`). Cross-plane jumps record a `bridge` frame.
2. **Symmetric Parallel Slots + Non-Slot Folded Shelf + Outer-Frame Fisheye Persistence**: At every depth, `Slot 1 .. Slot B` act as equal peer branches (`Pin-Until-Released`), while remaining candidates sit on a collapsed `Folded Shelf` with `Bubble-Up` urgency signals (`min_due_date`, `overdue_count`, `teammate_waiting`, `planned_today_count`, and inbox `direct_member_send` / linked-task deadlines). At `depth >= 1`, root `parallel_slots` and outer-frame urgent `preemption_alerts` (`scope: outer_frame`) MUST remain visible, and diving into a leaf node MUST surface `focused_leaf` context landmarks instead of an empty screen.
3. **Human-First Fold + Canonical Ontology Rollup (Zero Magic Weights)**: Humans MAY manually fold/unfold any items into personal `fold_<ulid>` envelopes (`./hey focus fold|unfold`) or overlay items (`--into`) without mutating canonical `content/` or `inbox/` files. Default rollups MUST follow canonical ontology (`Goal → Initiative → Area → Parent Task → Subtask`, resolving subtasks transitively into their ancestor Initiative, with single-child Goal elision, and deterministic inbox thread keys `x_task_ref`, `x_meeting_id`, `x_broadcast_id`). Heuristic clues MUST only appear in non-binding `./hey focus suggest` using high-signal clues (`entities`, graph `relations_out`, artifact mentions) and excluding broad generic tags.
4. **Git-Tracked Focus Event Ledger + Objective `"Where Am I?"` Locus**: Personal navigation and fold events append to `workspace/<member>/focus/events-YYYY-MM.jsonl` (`merge=union` in `.gitattributes`); `.hey/focus/<member>/state.json` is a derived, disposable cache. `./hey where` (and `./hey loop brief`) projects both structural lineage (`MAP`, including LCA for manual folds) and cycle-free DFS traversal spine (`PATH` with exact semantic edge relations, non-destructive `bridge` return state, goal-activation `staleness`, and objective `drift_status`: `at_root` | `aligned` | `detour`).

## Consequences

- Members keep cognitive width bounded to `B` (default `2`) while diving depth-first into subtasks, blockers, and linked inbox items.
- Canonical markdown ledgers remain untouched by fold/focus state; deleting `focus/` loses zero task or inbox truth.
- Multi-session concurrency is conflict-free via append-only JSONL with `merge=union` and ULID-keyed event deduplication.
