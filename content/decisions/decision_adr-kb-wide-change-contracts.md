---
id: decision_adr-kb-wide-change-contracts
type: decision
title: 'ADR: KB-wide change contracts via ChangeImpact'
created_at: '2026-08-10'
updated_at: '2026-12-16'
decision_status: accepted
status: active
owner: team
owners:
  - team
tags:
  - Engineering
  - Infrastructure
  - Operations
area: Team
sources:
  - kind: doc
    ref: docs/TEMPLATES.md
    title: Dependency note template (x_change_contract shape)
  - kind: doc
    ref: scripts/lib/deps.mjs
    relations:
  - type: mentions
    target: decision_adr-retire-text-search-and-dep-matching
---

## Context

The dependency knowledge base started as nine hand-authored notes under
`content/notes/dependencies/`, each carrying an `x_change_contract`
(triggers → obligations → verification). `./hey deps check` — a MUST-run gate
before change-intent work (`AGENTS.md` Dependency Checks) — matched only those
nine records, out of ~2,560 content artifacts.

Two structural problems surfaced (investigation 2026-08-10):

1. **Coverage cannot scale by hand.** Obligation-bearing knowledge already
   lives across the KB — playbooks with checklists, decisions with
   consequences, notes with "Required Follow-Ups" — but none of it entered the
   gate unless someone duplicated it into a dedicated dependency note.
2. **The authoring burden was mostly retrieval plumbing.** Requiring hand-enumerated `triggers.terms[]` taxed every new contract; matching against full title and body text removes that friction.

## Decision

1. **The contract pool is KB-wide.** Any non-workspace content artifact
   (note, decision, playbook, task) may opt in with the `ChangeImpact` tag +
   `x_change_contract` frontmatter and joins the `deps check` pool.
   `notes/dependencies/` remains a valid home for standalone dependency
   knowledge, but is no longer the only one. Terminal-status artifacts
   (`done`/`archived`/`cancelled`) drop out of the pool: their obligations are
   historical record, not binding checks on new work.
2. **Agentic investigation over the structured catalog (`./hey deps list`, `./hey deps show`).** Programmatic matching (`deps check`) and `qmd` semantic recall were retired on 2026-12-16 (`decision_adr-retire-text-search-and-dep-matching`). Agents investigate whether dependencies or `ChangeImpact` contracts apply directly using `./hey deps list`, `./hey deps show <id>`, `content/notes/dependencies/`, and `./hey graph rules`.
3. **`triggers.terms[]` and `intents[]` are optional structured metadata.**
   The validator requires at least one trigger signal of *any* kind
   (repo/path/area/entity/intent/term) plus obligations.
4. **The deterministic obligation layer stays.** Obligations with severity
   (`required`/`recommended`/`watch`), verification checks, Non-Trigger
   Records, and the aggregation consumed by `hey mission compile` remain
   structured and code-evaluated.
5. **Contracts are distilled, not hand-authored, going forward.** The `/clean`
   hygiene checklist gains a distillation step: scan recently updated
   artifacts for obligation-bearing sections lacking a contract and propose
   `x_change_contract` frontmatter as a reviewable diff. The agent extracts;
   the human approves; code checks.

## Alternatives Considered

1. **Status quo (nine notes + mandatory terms).** Rejected: coverage stuck at
   nine records and every new dependency taxed authors with retrieval plumbing.
2. **Pure retrieval — retire contracts, let the agent read top-k and infer
   obligations.** Rejected: turns a MUST-run gate probabilistic, loses
   severity semantics, Non-Trigger Records, and the deterministic obligation
   aggregation `mission compile` depends on. If code can answer, code answers.

## Consequences

### Positive

- Any existing decision/playbook can start binding obligations with a
  frontmatter block — no parallel note to author or keep in sync.
- New contracts need no `terms[]` enumeration; structured triggers and body-text
  matching carry recall.

### Negative

- Pool membership is broader, so `deps check` precision depends more on the
  acceptance thresholds in `scripts/lib/deps.mjs`; watch for noisy matches as
  contracts spread beyond curated notes.
- Two artifacts can now carry overlapping contracts for the same change
  surface; the `/clean` distillation step is the place to spot and merge
  duplicates.
