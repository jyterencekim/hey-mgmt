---
name: initiative-clarity
description: Always-on passive protocol enforcing clear Why, Objective, How, timeline, and testable Definition of Done on initiatives.
owner: team
applies_to: [hey-mgmt, initiatives, product kickoff, weekly review]
updated: '2026-12-07'
---

# Initiative Clarity (`initiative-clarity`)

Every `initiative_*` is the team's strategic sign-post. When an initiative's `Why`, `Objective`, `How`, timeline, or `definition_of_done` is missing, vague, or contradicted by stale body notes, neither humans nor agents can tell why the work exists or when it is done. This is a **passive, always-on protocol** — agents MUST apply it automatically without waiting for a slash command.

## When to Trigger (Always-On)

1. **Creating or promoting an `initiative_*`:** Via `./hey new --type initiative` or `./hey inbox promote --type initiative`.
2. **Editing, kicking off, or walking up to an `initiative_*`:** When changing scope, status, or owner, running `./hey initiative kickoff`, or walking `child_of` / `parent_of` during `update-task-tree`.
3. **Answering initiative context/status questions or running ceremonies:** During morning briefs, status checks, weekly syncs, or roadmap reviews.

## The 5-Element Clarity Contract

Every `active` (or kicking-off) initiative MUST satisfy all five elements:

1. **`Why Now`:** State the concrete user, operational, risk, or partner bottleneck (with numbers and cited `sources`) and why status-quo workflows cannot solve it. Avoid administrative-only `## Context` notes.
2. **`Objective & Goal Anchor`:** State one falsifiable outcome sentence and link `contributes_to: goal_*` in `relations` (never edit human-set `goal_*` files; flag unanchored initiatives explicitly).
3. **`How & Scope Boundary`:** Name the chosen architecture/approach, `x_components` (for `product`), explicit **Out of Scope** boundaries, and the line between technical readiness and live rollout.
4. **`Timeline & Kind Honesty`:** Always set `x_initiative_kind: product | business | marketing | ops`. For `product` initiatives, enforce `decision_adr-product-initiative-kickoff` D2/D3 (`x_timeline_start`, `x_timeline_end`, `x_prd_doc`, `x_components`, `x_kickoff_date`, `x_baseline_tasks`, and child `x_component` / `x_start_date` / `x_target_date`). Never conflate internal planning targets with external hard `due_date` commitments.
5. **`Testable Definition of Done & Anti-Drift Hygiene`:** Write 2–4 receipt-verifiable `definition_of_done` criteria and purge contradicted body text whenever architecture or `status` (`plan -> active`) changes.

## Passive Smell-Check & Coaching Rule

When touching or answering about an initiative that fails any of the 5 checks:
1. Lead with grounded recognition of what is already verified (`playbook_interaction-tone`).
2. Surface a compact **Initiative Clarity Gap** callout naming the exact missing or stale element (`Why` / `Objective` / `How` / `Timeline` / `DoD` / `Stale Body`) and artifact path.
3. Backfill proven facts recorded in repo `sources` when authorized; ask the owner before setting undecided dates, `x_initiative_kind`, or external commitments.
