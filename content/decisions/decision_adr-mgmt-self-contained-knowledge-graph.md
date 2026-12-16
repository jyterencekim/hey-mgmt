---
id: decision_adr-mgmt-self-contained-knowledge-graph
type: decision
title: "ADR: Self-contained hey-mgmt Knowledge Graph (v3) — discard external repo coupling, unify internal stores, and wire consumers"
created_at: '2026-12-03'
updated_at: '2026-12-16'
owner: lead
status: active
decision_status: superseded
owners:
  - lead
tags:
  - Engineering
  - Operations
  - Documentation
  - Automation
relations:
  - type: superseded_by
    target: decision_adr-retire-sqlite-and-slim-knowledge-graph
  - type: supersedes
    target: decision_adr-consolidate-intelligence-graph-into-mgmt
  - type: supersedes
    target: decision_adr-kg-v2-operating-decisions
  - type: supports
    target: decision_linear-ontology-adoption
  - type: supports
    target: decision_no-separate-kb-dir
sources:
  - kind: doc
    ref: ARCHITECTURE.md
    title: "hey-mgmt Portable Core and Knowledge Placement"
  - kind: code
    ref: scripts/lib/intelligence/lib/model.mjs
    title: "KG v3 ontology, namespaces, relations, and reciprocals"
  - kind: code
    ref: scripts/kg.mjs
    title: "KG v3 CLI, staleness auto-rebuild, and validation"
  - kind: code
    ref: scripts/lib/context-pack.mjs
    title: "compileContextPack KG integration"
---

# ADR: Self-Contained hey-mgmt Knowledge Graph (v3)

## Context

Knowledge Graph v2 (`decision_adr-kg-v2-operating-decisions`, `decision_adr-consolidate-intelligence-graph-into-mgmt`) attempted to bridge `hey-mgmt` with external sibling-repo adapters and `x_procedure_graph` YAML blocks in playbooks. In practice:

1. **External coupling went stale:** Static JSONL imports from external repos drifted without automatic refresh, and sibling-repo lookups depended on local checkout state.
2. **Procedure graphs were unmaintained:** Inline `x_procedure_graph` + `proposals/*.yml` (`hey procedure check|gate`) saw no sustained adoption while playbooks accumulated schema drift. Meanwhile, team tacit knowledge and doc/skill drift moved to `workspace/<member>/tacit/` and `./hey inbox flag-gap`.
3. **Internal mgmt stores were unjoined and consumers were unwired:** `skills/`, `content/vocab/{entities,repos,external-dependencies}.yml`, `workspace/<member>/questions/`, and `workspace/<member>/tacit/` were not projected into `.kg/graph.sqlite`, and `hey validate`, `compileContextPack`, `deps check`, and `apps/board /graph` did not consume the graph.

## Decisions

### 1. Discard External Repo Coupling and Inline `x_procedure_graph`
- Remove external-repo adapter coupling and static external JSONL imports.
- Remove `x_procedure_graph` from playbooks and retire `hey procedure check|gate`, `proposals/*.yml`, and legacy procedure proposal gates. Operational procedures stay in plain Markdown playbooks and `skills/`, governed by `tacit:` and `./hey inbox flag-gap`.

### 2. Project All Native `hey-mgmt` Knowledge Stores (`12` Namespaces)
`.kg/graph.sqlite` and `.kg/graph.jsonl` remain disposable, gitignored, fast (<0.5s) derived projections over:
- `mgmt:<id>` — `content/` and `workspace/` artifacts (`task`, `initiative`, `goal`, `decision`, `playbook`, `note`, `meeting`)
- `skill:<slug>` — owned skills in `skills/<slug>/SKILL.md`
- `vocab:entity:<canonical>`, `vocab:repo:<name>`, `vocab:situation:<id>`, `vocab:dep:<id>` — registries in `content/vocab/`
- `question:<id>` — upstream question ledger (`workspace/*/questions/events-*.jsonl`)
- `tacit:<id>` — tacit instruction/standard/taste/skill ledger (`workspace/*/tacit/events-*.jsonl`)
- `mem:<member>/<stem>` — member memory notes (`workspace/*/memory/*.md`)
- `ext:<id>` — system external activity (`workspace/system/knowledge/*.jsonl`)
- `src:arxiv:<id>` — paper citations in `sources:`
- `rule:<key>/<id>` — propositional invariants, rules, and claims (`invariant`, `rule`, `claim`) projected from `index/kg-encoded/*.yml`
- `proc:<key>/<step>` — procedural DAG steps (`start`, `action`, `check`, `branch`, `end`) projected from `index/kg-encoded/*.yml`
- `concept:<slug>` — canonical reusable domain concepts, components, mechanisms, and evaluative criteria (`node_facets` + `frame_args`)
- `frame:<key>/<id>` — domain-agnostic N-ary grammatical frames (`frames` + `frame_args` over 10 universal case roots + anti-crystallized atomic predicates)

Prompt-privacy opt-in (`workspace/<member>/profile.md` `#prompt-privacy`) is enforced across `questions`, `tacit`, and `mem` adapters.

### 3. AI-Encoded YAML IR for Propositions & Procedures (v3.1–v3.2)
Canonical design: `content/notes/2026/12/note_kg-propositional-procedural-encoding.md`.
- **AI Agents** read active `playbook_*`, owned `skills/*/SKILL.md`, accepted `decision_*`, and dependency/`x_change_contract` `note_*` Markdown files and emit structured `kg-encoded/v1` YAML into `index/kg-encoded/<key>.yml`. Programmatic code never parses prose into YAML, and `./hey` makes no external LLM calls.
- **Programmatic Code (`./hey`)** computes metadata-resilient `source_sha256` (`hey graph pending` / `stamp`), enforces schema, referential integrity, secret blocking, and DAG reachability/acyclicity in `./hey validate`, sanitizes public exports, and projects `rule:*`, `proc:*`, `concept:*`, and `frame:*` into `.kg/graph.sqlite` in `<0.5s`.

### 4. Enforce Validation & Wire All Consumers
- `./hey validate` validates the KG and `index/kg-encoded/*.yml` by default (`--skip-kg` escape hatch).
- `./hey index build`, `./hey db build`, and `./hey upgrade` rebuild `.kg/graph.sqlite` automatically.
- `compileContextPack` (`hey context compile`), `showDependency` (`hey deps show`), `hey graph search|guidance|rules|frames|analogues|analogy`, `activity-candidates.mjs`, and `apps/board` `/graph` all read `.kg/graph.sqlite` directly.
- `hey graph path` skips intermediate `vocab:` hub nodes by default (`--via-vocab` opt-in), and `hey graph node|neighborhood|backlinks|children|path|guidance|rules` accept bare IDs (`task_...`).
- Ongoing `Markdown → index/kg-encoded/*.yml` maintenance is tool-agnostic and agent-assisted: normal `./hey validate` emits non-blocking warnings for `missing`/`stale`/`orphan` targets while `./hey graph validate --strict` enforces full completeness.
- Web exploration exposes two synchronized surfaces backed by `.kg/graph.sqlite`: `/graph/` (`Frames`, `has_arg` role edges, `facets`, `analogues`) and the standalone 3D relationship observatory at `/graph/cosmos/` (`./hey graph cosmos [--port 4390]`).
