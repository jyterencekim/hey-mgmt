---
name: doc-sync-gate
description: Always-on passive DoD check syncing repo docs, mgmt cross-links, API specs, and external sanitization after changes.
owner: team
applies_to: [hey-mgmt, docs, api-docs, sibling-repos]
updated: '2026-12-07'
---

# Doc Sync Gate (`doc-sync-gate`)

Run automatically as part of Definition of Done whenever code, schemas, APIs, or infrastructure change.

## 1. Sync Checklist

1. **Target repo docs:** Update README, architecture notes, and OpenAPI/API request-response descriptions (concise, unit-explicit).
2. **Mgmt links & notes:** Verify `workspace/` and `content/notes/` pointers match current endpoints, commands, and topology (investigate via `./hey deps list` and `content/notes/dependencies/`).
3. **Playbook freshness:** Check if any referenced playbook has stale versions or commands and update it.
4. **Deprecation hygiene:** Mark superseded notes/docs clearly as deprecated and point to the canonical replacement instead of deleting context silently.
5. **KG freshness:** Whenever playbooks, accepted ADRs, owned skills, or dependency/`x_change_contract` notes change, rebuild/validate via `./hey graph build && ./hey validate --with-kg` (and stamp `index/kg-encoded/*.yml` if used).

## 2. External-Exposure Sanitization (Hard Gate)

Before committing or publishing to public docs or external bundles:
- **Strip internal/partner names** unless explicitly approved for public release.
- **Block internal files:** Never expose internal approval/config artifacts or `.env` secrets in public build outputs.
- **Sync locales:** Check all supported doc trees (e.g., English and Korean) for parity.
