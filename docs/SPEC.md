# SPEC Status

This repository implements the Markdown-first Agentic Team OS spec with a **portable core** and optional local runtime modules:

- **Layer 1 — Canonical shared artifacts:** `content/` (`goal`, `initiative`, `task`, `decision`, `meeting`, `playbook`, `note`) + controlled vocabularies (`content/vocab/`)
- **Layer 2 — Personal & operational ledgers:** `workspace/{member}/` (`inbox/`, `logs/`, `focus/`, `questions/`, `tacit/`, `memory/`) + optional collector runtime (`workspace/system/`)
- **Layer 3 — Disposable derived projections:** `index/`, `.hey/catalog.sqlite`, `.hey/qmd/`, and `.kg/graph.sqlite` (Knowledge Graph v3.2)
- **Single CLI:** `./hey`

Intentional simplification:
- No mandatory API/web app runtime (`apps/board` and `apps/api` are optional periphery)
- Workspaces: `workspace/{member}/` for personal worklogs, notes, progress
- Script-only tooling for portability and low maintenance
- Extension fields MUST use `x_*` so optional modules do not mutate the portable schema

## ID Format

Artifacts use slug-based IDs: `{prefix}_{slug}`

- Prefix: full type name (`goal`, `initiative`, `task`, `decision`, `meeting`, `playbook`, `note`)
- Slug: 2–50 chars, lowercase alphanumeric + hyphens (`^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$`), auto-derived from title
- Examples: `goal_team-os-adoption`, `initiative_team-workspace-onboarding`, `decision_deflate-ontology`, `task_complete-team-onboarding`, `meeting_weekly-sync`
- Filenames: `{id}.md` (e.g. `decision_deflate-ontology.md`)
- Uniqueness enforced by `./hey validate`

## Relation Format

- New relations MUST use typed `{type, target}` objects (`supports`, `implements`, `blocked_by`, `parent_of`, `child_of`, `contributes_to`, `follows`, `supersedes`, `mentions`, `evidenced_by`, etc.).
- Bare-string / untyped `links_to` relations on archived pre-2026-09-15 artifacts are grandfathered as historical records; post-2026-09-15 artifacts MUST use typed relations.
