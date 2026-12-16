---
id: decision_adr-retire-sqlite-and-slim-knowledge-graph
type: decision
title: "ADR: Retire SQLite runtime dependencies and slim Knowledge Graph to JSONL-only"
created_at: 2026-12-16
updated_at: 2026-12-16
status: active
decision_status: accepted
owner: lead
owners:
  - lead
area: Infra
tags:
  - Engineering
  - Infrastructure
  - Operations
relations:
  - type: supersedes
    target: decision_adr-mgmt-self-contained-knowledge-graph
  - type: supports
    target: decision_adr-retire-text-search-and-dep-matching
sources:
  - kind: doc
    ref: content/decisions/decision_adr-retire-text-search-and-dep-matching.md
    title: "ADR: Retire local text-search optimization (qmd / hey search) and programmatic dependency matching"
  - kind: code
    ref: scripts/lib/catalog-query.mjs
    title: "Pure-JSON structured query engine (queryItems, queryRelations, queryKnowledge, queryWeeklyRollup)"
  - kind: code
    ref: scripts/lib/intelligence/lib/query.mjs
    title: "Pure-JSONL Knowledge Graph reader (openGraph)"
---

## Context

Following the retirement of local text-search optimization and programmatic dependency matching (`decision_adr-retire-text-search-and-dep-matching`), two derived SQLite databases (`.hey/catalog.sqlite` and `.kg/graph.sqlite` via `node:sqlite`) and the v3.1 YAML IR layer (`index/kg-encoded/*.yml`, `hey graph pending|stamp|scaffold|guidance|rules`) remained in the repository.

At markdown-repo scale, parsing `index/manifest.jsonl` and `.kg/graph.jsonl` directly in memory takes tens of milliseconds, no SQLite-specific features (such as FTS5 or multi-writer transactions) were used, and SQLite auto-rebuilds under parallel agent execution caused lock errors. Meanwhile, `index/kg-encoded/*.yml` required continuous re-encoding whenever Markdown changed.

## Decision

1. **Remove all `node:sqlite` runtime dependencies:**
   - Retire `.hey/catalog.sqlite`, `.kg/graph.sqlite`, `scripts/lib/catalog-db.mjs`, and `./hey db build|query|shell`.
   - Replace `./hey db query` with pure-JSON structured CLI commands in `scripts/lib/catalog-query.mjs`: `./hey query items`, `./hey query relations`, `./hey query knowledge`, and `./hey query rollup`.
   - Use atomic temp-file + `renameSync` writes in `scripts/lib/indexer.mjs` and `scripts/lib/intelligence/lib/build.mjs`.
   - Migrate `assess.mjs`, `apps/api/src/search.ts`, `deps.mjs`, `context-pack.mjs`, `activity-candidates.mjs`, and `apps/board/src/pages/graph/data.json.ts` to read `index/manifest.jsonl` and `.kg/graph.jsonl` directly.
2. **Slim Knowledge Graph to JSONL-only structural traversal:**
   - Remove `index/kg-encoded/*.yml`, `encoded.mjs`, `encoded-schema.mjs`, `serve.mjs`, `hey graph search|pending|stamp|scaffold|prune-orphans|guidance|rules|frames|analogues|analogy`.
   - Retain `.kg/graph.jsonl` and `.kg/report.json` with core structural traversal (`hey graph build|stats|node|neighborhood|backlinks|children|path|isolated|export|validate`).

## Consequences

- **Zero SQLite runtime dependency:** No `node:sqlite` imports anywhere in `scripts/` or `apps/`, and no concurrent SQLite lock errors.
- **Simpler tooling:** Eliminates derived SQLite caches and external YAML IR maintenance while keeping deterministic structured queries via `./hey query`.
