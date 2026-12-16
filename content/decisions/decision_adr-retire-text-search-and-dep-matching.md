---
id: decision_adr-retire-text-search-and-dep-matching
type: decision
title: "ADR: Retire local text-search optimization (qmd / hey search) and programmatic dependency matching"
created_at: '2026-12-16'
updated_at: '2026-12-16'
status: active
decision_status: accepted
owner: team
owners:
  - team
area: Team
tags:
  - Engineering
  - Infrastructure
  - Operations
relations:
  - type: mentions
    target: decision_adr-kb-wide-change-contracts
sources:
  - kind: doc
    ref: ARCHITECTURE.md
    title: "Portable core, derived indexes, and document hierarchy"
  - kind: doc
    ref: content/decisions/decision_adr-kb-wide-change-contracts.md
    title: "ADR: KB-wide change contracts via ChangeImpact"
  - kind: code
    ref: scripts/lib/deps.mjs
    title: "Structured dependency catalog (listDependencies, showDependency)"
---

## Context

The repository previously maintained two custom text-retrieval and matching layers:

1. Local RAG / text-search optimization: `qmd` (`@tobilu/qmd` + GGUF embedding model), `index/search.flex.json`, `./hey search`, bilingual synonym groups, RRF fusion, and search evaluation/benchmark harnesses.
2. Programmatic dependency matching: `./hey deps check` scoring intent strings against contracts using Levenshtein distance, trigram Jaccard similarity, path-glob matching, and token coverage.

Maintaining these layers added native-runtime fragility, embedding/index build overhead, and brittle keyword-matching heuristics.

## Decision

1. **Remove local text-search optimization and programmatic dependency matching.**
   Delete `qmd`, `./hey search`, `index/search.flex.json`, and programmatic matching (`./hey deps check` / `checkDependencies`).
2. **Retain structured derived indexes and document hierarchy.**
   Keep `content/` and `workspace/` as the canonical hierarchy, along with structured derived indexes (`index/manifest.jsonl`, `by_*.json`, `backlinks.json`, `dependencies.json`, `.hey/catalog.sqlite`, `.kg/graph.sqlite`, `index/kg-encoded/*.yml`) and structured catalog/graph commands (`./hey db query`, `./hey graph *`, `./hey deps list|show`, `./hey context compile`).
3. **Replace programmatic dependency matching with an agentic investigation instruction.**
   Before planning or running cross-component, contract, schema, manifest, config, or deploy changes, agents investigate whether dependencies or `ChangeImpact` contracts apply (reading `content/notes/dependencies/`, `./hey deps list`, `./hey deps show <id>`, `./hey graph rules`, and related repo/playbook docs) and surface applicable obligations.

## Rationale

Frontier LLM models are already quite capable at text search, query formulation, filesystem navigation (`rg`), and context retrieval on their own. Rather than building and maintaining custom RAG/text-search optimization or brittle word-level programmatic matchers, the repository focuses on clean document hierarchy, structured metadata/graph indexes, and clear agentic investigation instructions.

## Consequences

- **Simpler tooling:** Zero embedding model downloads, zero native SQLite-vec build issues, and smaller CLI/test surface.
- **Higher-judgment dependency discovery:** Agents inspect structured contracts and related docs directly instead of relying on token-overlap thresholds.
- **Preserved structure:** `ChangeImpact` + `x_change_contract` frontmatter, `index/dependencies.json`, `.hey/catalog.sqlite`, and `.kg/graph.sqlite` continue to provide deterministic catalog and graph structure.
