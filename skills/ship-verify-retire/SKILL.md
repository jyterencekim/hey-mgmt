---
name: ship-verify-retire
description: Complete end-to-end delivery from merge and deploy to live verification and legacy resource or worktree retirement.
owner: team
applies_to: [deploy, infra, git-hygiene, sibling-repos]
updated: '2026-12-07'
---

# Ship, Verify, Retire (`ship-verify-retire`)

Use when taking an approved change all the way through release, live verification, and cleanup.

## 1. Merge & Deploy

- Respect repo release ownership and branch protection rules before merging.
- Confirm target environment (`qa` vs `prod`) and required config/secrets before deploying.

## 2. Live & Operational Verification

- **Verify against live surfaces:** Query deployed API endpoints, staging/prod URLs, or runtime logs after deployment — do not stop at green unit tests.
- **Ops safety check:** Confirm fallback paths, graceful error handling on already-processed items, and observability work as intended.

## 3. Explicit Retirement & Git Cleanup

- **Retire replaced resources:** Remove deprecated routes, stale configs, and legacy workers once the new version is verified.
- **Clean git state:** Sync local primary checkout (`0 ahead / 0 behind`), run `git worktree remove` and `git worktree prune`, delete merged local/remote branches, and report the final commit hash.
