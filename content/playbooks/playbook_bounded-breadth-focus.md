---
id: playbook_bounded-breadth-focus
type: playbook
title: "Bounded-Breadth Focus, Non-Destructive Fold, and Where-Am-I"
created_at: 2026-11-26
updated_at: '2026-12-08'
playbook_version: "1.4.0"
owner: team
area: Team
status: active
tags:
  - Operations
  - UX
  - Documentation
relations:
  - type: implements
    target: decision_adr-bounded-breadth-focus-and-fold
  - type: supports
    target: playbook_loop-control-usage-guide
sources:
  - kind: doc
    ref: content/decisions/decision_adr-bounded-breadth-focus-and-fold.md
    title: "ADR: Bounded-breadth focus (B=2), non-destructive fold, and objective Where-Am-I locus"
  - kind: doc
    ref: content/playbooks/playbook_loop-control-usage-guide.md
    title: "Loop Control Usage Guide"
---

# Bounded-Breadth Focus, Non-Destructive Fold, and Where-Am-I

## Purpose

Keep simultaneous attention width bounded to `B` (default `2`) across both `work` and `inbox` planes without mutating canonical tasks or inbox items, while preserving an objective `"Where Am I?"` map during depth-first work.

## Configuration

Set team default or per-member breadth in `content/vocab/members.yml`:

```yaml
focus_breadth_default: 2
members:
  - name: @lead
    role: product-and-engineering-lead
    focus_breadth: 2        # optional override (1..8)
    focus_breadth_work: 2   # optional plane override
    focus_breadth_inbox: 2  # optional plane override
```

Precedence: `--breadth <k>` → `HEY_FOCUS_BREADTH` → `focus_breadth_<plane>` → `focus_breadth` → `focus_breadth_default` → `2`.

## Daily Commands

```bash
# Check where you are (MAP, PATH, 2 parallel slots, Folded Shelf, opposite-plane badge)
./hey where --member $MEMBER
./hey where --member $MEMBER --plane inbox

# Depth-first navigation
./hey focus dive <slot-or-id>                  # push onto DFS spine, auto-fold siblings
./hey focus ascend [--hint "..."]              # pop back one level, optionally saving a resume hint
./hey focus ascend --to <depth|nodeId|root>    # unwind multiple levels (or --root)
./hey focus swap <slot> <target-id>            # swap a Folded Shelf item into Slot 1 or Slot 2
./hey focus park <slot-or-id> [--hint "..."]

# Non-destructive human fold (never edits content/ or inbox/ files)
./hey focus fold <id1> <id2> --title "Bundle label"
./hey focus fold <id> --into <fold-or-initiative-id>
./hey focus unfold <fold-id> [--item <id>]

# Cross-plane jump & clue-assisted suggestions
./hey focus bridge --to work|inbox --target <id>
./hey focus plane work|inbox
./hey focus suggest --plane inbox
```

## Rules

1. **Non-Destructive**: Folding MUST NOT alter `status`, `priority`, `due_date`, or markdown bodies.
2. **Pin-Until-Released & Outer-Frame Visibility**: Active slots stay pinned until completed, parked, or swapped. Urgent items in the `Folded Shelf` (including outer frames at `depth >= 1`) surface as `preemption_alerts` rather than silently overwriting active slots.
3. **Dual Coordinates & Resumption Cues**: Always inspect both `MAP` (canonical `Goal → Initiative → Area → Task` lineage) and `PATH` (cycle-free DFS `spine` + `aligned | detour` status + `parallel_slots`) before switching branches, and leave a short `--hint` when parking or ascending from deep work.
4. **Async Batch Verification & Deep/Low-Load Pairing:**
   - Avoid live-watching multiple background agents simultaneously (which causes attention residue). Let agent outputs queue in `inbox`/`loop` for batched review, interrupting in real time only for `preemption_alerts` (incidents, irreversible approvals, imminent hard deadlines).
   - As personal know-how (never mandated), treat `B=2` as `1 Active Deep + 1 Async/Low-load` interleaving rather than two concurrent deep-focus streams.
