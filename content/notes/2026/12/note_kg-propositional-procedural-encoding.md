---
id: note_kg-propositional-procedural-encoding
type: note
title: "Knowledge Graph v3.1–v3.2: AI-Encoded YAML IR for Propositional, Procedural, and Frame Knowledge"
created_at: '2026-12-03'
updated_at: '2026-12-08'
owner: lead
status: active
x_kind: design
tags:
  - Engineering
  - Operations
  - Documentation
  - Automation
relations:
  - type: supports
    target: decision_adr-mgmt-self-contained-knowledge-graph
sources:
  - kind: doc
    ref: content/decisions/decision_adr-mgmt-self-contained-knowledge-graph.md
    title: "ADR: Self-contained hey-mgmt Knowledge Graph (v3)"
  - kind: paper
    ref: "arXiv:2609.09153v1"
    title: "Procedural Graphs: Self-Evolving Execution Structures for LLM Agents"
---

# Knowledge Graph v3.1–v3.2: AI-Encoded YAML IR for Propositional, Procedural, and Frame Knowledge

## 1. Diagnosis of v3.0 and v2

1. **KG v3.0 was routing-only:** After discarding external-repo coupling in `decision_adr-mgmt-self-contained-knowledge-graph`, most `.kg/graph.sqlite` nodes were `episodic` (`task`, `note`, `meeting`, `ext:*`). Propositional knowledge (`x_change_contract` triggers/obligations, ADR invariants) collapsed into single `governs` edges, and procedural knowledge (`x_procedure_graph`) was removed, leaving `playbook` and `skill` nodes as document pointers only.
2. **Why v2 `x_procedure_graph` stalled:** Heavy `proposals/*.yml` + `./hey procedure gate` ceremony saw little live adoption, `./hey validate` did not validate inline `x_procedure_graph`, and downstream consumers (`hey context compile`, `hey deps check`, `/graph/` UI) did not read `proc:*` or `rule:*` nodes.

## 2. Core Principle: Strict Role Boundary

`hey-mgmt` separates semantic interpretation from deterministic validation and graph projection:

1. **Markdown in Git remains the human source of truth** (`content/`, `skills/`). Humans and agents author readable Markdown without duplicating 80-line frontmatter graphs by hand.
2. **AI Agents own semantic mapping (`Markdown → YAML IR`):** Reading Markdown prose, separating background rationale from active invariants, extracting preconditions/obligations/verification rules, and modeling procedural DAGs (`start → action/check/branch → end` with `condition`, `tool`, `guidance`, `pitfalls`) require judgment and are performed **exclusively by AI agents** writing `index/kg-encoded/<key>.yml`. Programmatic code MUST NOT convert Markdown prose into YAML via regex/AST heuristics, and `./hey` MUST NOT invoke external LLM APIs.
3. **Deterministic Code (`./hey`) owns mechanics (`YAML IR → Validation → Sanitization → SQLite KG`):**
   - **Discovery & Freshness (`hey graph pending`, `hey graph stamp`):** Compute metadata-resilient `source_sha256` over normalized Markdown body + `x_change_contract` so frontmatter date/tag edits stay fresh while prose/contract changes flag `stale`.
   - **Structural & Referential Validation (`./hey validate`):** Enforce `kg-encoded/v1` schema, unique IDs, resolvable `vocab:`/`mgmt:`/`skill:` targets, secret-pattern blocking, `start`/`end` reachability, and DAG acyclicity (`cycle_policy: acyclic`).
   - **Sanitization (`sanitize.mjs`):** Enforce `#prompt-privacy` and external-exposure sanitization on `scope: public` exports.
   - **Deterministic Projection (`./hey graph build`):** Materialize `rule:*` and `proc:*` subgraphs into `.kg/graph.sqlite` in `<0.5s` for CLI (`guidance`, `rules`, `deps check`, `context compile`) and Web Board (`/graph/`).

## 3. Target Corpus & Placement (`decision_no-separate-kb-dir`)

To avoid creating a separate top-level `kb/` directory while still tracking vetted YAML IR in git across machines, encoded files live under `index/kg-encoded/`:

- `mgmt:<id>` (`decision_*` with `decision_status: accepted`, active `playbook_*`, `content/notes/dependencies/*`, and `x_change_contract` notes) → `index/kg-encoded/<id>.yml`
- `skill:<slug>` (repo-owned `skills/<slug>/SKILL.md` with `owner:`) → `index/kg-encoded/skill__<slug>.yml`

## 4. `kg-encoded/v1` Schema & Graph Namespaces

```yaml
schema: kg-encoded/v1
source_id: mgmt:playbook_governing-artifact-maintenance   # or skill:desk-daily
source_path: content/playbooks/playbook_governing-artifact-maintenance.md
source_sha256: sha256:...
encoded_by: member:lead                                  # agent:<name> or member:<name>
encoded_at: 2026-12-08
summary: "One-line summary of what this artifact enforces or executes."

propositions:
  - id: co_update_governing_artifacts
    kind: rule                                           # invariant | rule | claim
    statement: "Update governing artifacts in the same work whenever behavior, schema, or routing changes."
    when: "Changing CLI behavior, validation rules, or team workflows"
    must_not: "Ship behavior changes while leaving governing playbooks or ADRs stale"
    verify: "./hey validate passes and governing playbook/decision reflects the new behavior"
    severity: required                                   # required | recommended | info
    governs: [vocab:repo:hey-mgmt]

procedure:
  cycle_policy: acyclic                                  # acyclic | bounded_retry
  nodes:
    - id: start
      kind: start                                        # start | action | check | branch | end
      title: "Identify governing artifacts affected by planned change"
    - id: update_docs
      kind: action
      title: "Implement behavior change and update governing artifact together"
      tool: "./hey validate"
    - id: end
      kind: end
      title: "Behavior and documentation verified in sync"
  edges:
    - src: start
      rel: leads_to                                      # leads_to | triggers | provides_input_for | converges_to
      dst: update_docs
      condition: "Change alters team behavior, routing, or schema"
      guidance: "Update the canonical playbook or ADR in the same commit; use ./hey inbox flag-gap for out-of-scope drift."
      pitfalls: "Never promise to update governing docs in a later follow-up."
```

Projected KG namespaces and relations:
- `rule:<localKey>/<prop.id>` (`memory: semantic`, `kind: invariant | rule | claim`) linked via `source_id --encodes--> rule:*` and `rule:* --governs--> vocab:*|mgmt:*|skill:*`.
- `proc:<localKey>/<step.id>` (`memory: procedural`, `kind: start | action | check | branch | end`) linked via `source_id --encodes--> proc:<start>` and `proc:src --leads_to|triggers|provides_input_for|converges_to--> proc:dst`.

## 5. Consumer Surfaces

1. **CLI (`./hey graph` / `./hey kg`):** `pending`, `stamp`, `guidance <id> [--at <step>] [--hops 2]`, `rules [target]`, plus integration in `./hey deps check` and `./hey context compile`.
2. **Board (`/graph/`):** Macro views (`Backbone`, `Governance`, `Execution`, `All`) keep micro-nodes collapsed for legibility; a dedicated `Rules` perspective surfaces active `rule:*` invariants and `DetailPanel` renders structured Propositions and Procedure DAGs.

## 6. Ongoing Maintenance Lifecycle

1. **Creation & Promotion Hints + Scaffold (`./hey`):** `./hey new`, `./hey inbox promote`, and `./hey question promote` emit `kg_encoding_required` when an active target needs `index/kg-encoded/<key>.yml`. `./hey graph scaffold <id>` generates a schema-valid skeleton, and `./hey graph prune-orphans` (also invoked by `./hey setup apply --prune-starters`) cleans retired entries.
2. **Pre-Commit Gate (`.githooks/pre-commit`):** `./hey validate` blocks malformed YAML, schema/DAG errors, and secret leaks (`encodedErrors`), while treating `missing`, `stale`, and `orphan` entries as non-blocking warnings (`encodedWarnings`) so normal Markdown commits never deadlock; `./hey graph validate --strict` enforces full completeness.
3. **Live App Auto-Refresh (`apps/api`, `apps/board`):** `/api/kg/graph` and `/api/kg/node/:id` check source and `index/kg-encoded/` mtimes and rebuild `.kg/graph.sqlite` automatically when stale.

## 7. KG v3.2: Faceted Vocabulary & Domain-Agnostic N-ary Grammatical Frames

To support paradigmatic (slot-substitution / minimal-pair) and syntagmatic (multi-leg composition / proportional analogy) queries across all domains without ontology bloat:

1. **Faceted Vocabulary & Role Restoration (`vocab.mjs`):** `vocab:repo:*` preserves `role` and `aliases`, while `content/vocab/entities.yml`, `repos.yml`, `external-dependencies.yml`, and `kg-encoded/v1` `open_entities[]` / `entity_facets` project normalized kebab-case attributes into `node_facets(node_id, facet, origin)`.
2. **Domain-Agnostic N-ary Grammatical Frames (`frames` + `frame_args`):**
   - `kg-encoded/v1` optionally accepts `open_entities[]`, `concepts[]` (`concept:<slug>`), and `frames[]` (`frame:<local_key>/<id>`).
   - Each frame uses an open `predicate` paired with a closed epistemic `stance` (`active | pilot | candidate | superseded | rejected | observed`), and binds 2+ arguments using 10 universal grammatical case roots (`subject`, `object`, `source`, `target`, `instrument`, `locus`, `reference`, `criterion`, `condition`, `result`), optionally refined via `theta:subrole`.
3. **Anti-Crystallization Guards (`encoded-schema.mjs`):**
   - `validatePredicateAtomicity` enforces atomic verb lemmas (1 token) or `verb + closed_particle` (2 tokens).
   - `validateConceptSlug` enforces `<= 2` token `@concept:<slug>` nodes and blocks `[carrier]_[evaluative_dimension]` fusions, keeping `lit_val` strictly for quantitative scalars/thresholds.
4. **Deterministic Query Operators (`./hey graph`):** `frames`, `analogues`, and `analogy` (`A : B :: C : ?`).
5. **Dual Web Visualization Surfaces (`/graph/` & `/graph/cosmos/`):** Serious View (`/graph/`) and 3D Relationship Observatory (`/graph/cosmos/` & `./hey graph cosmos [--port 4390]`).
