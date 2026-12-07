# Cross-Repo Bridge (`hey-mgmt` ↔ Working Repo)

Use this guide when you work primarily inside **another repository** (e.g., `backend`, `frontend`, `contracts`, `docs`) and want your AI agent to reference your `hey-mgmt` desk repository, report work back, activate `hey-mgmt` skills, and sync `hey-mgmt` git state automatically.

Instead of a rigid cross-repo installer script, `hey-mgmt` provides **two internal helpers** ([`hey`](../hey) and [`scripts/mgmt-sync.sh`](../scripts/mgmt-sync.sh)) plus the **Hard Rules (R1–R5)** and **Reference Points** below so any AI agent inside your working repo can adaptively wire itself up.

---

## One-Liner Prompt (Copy-Paste Into Your Working Repo's AI Agent)

If your team already has a `hey-mgmt` checkout, run `./scripts/mgmt-sync.sh prompt` (or check `bridge_prompt` in `./hey setup status --json`) to print your team's pre-filled URL prompt. Otherwise, paste one of these zero-placeholder lines (or replace the URL with `<your-mgmt-repo-url>`) into **any AI coding agent** (Claude Code, Codex, Antigravity, Cursor, Gemini CLI, OpenCode) opened inside **your working repository**:

- **Korean:**
  ```text
  https://github.com/jyterencekim/hey-mgmt/blob/main/docs/CROSS_REPO_BRIDGE.md 를 참고해서 (로컬에 mgmt repo가 없으면 먼저 클론하고) 지금 이 repo에 mgmt 브릿지를 셋업해줘.
  ```
- **English:**
  ```text
  Set up the mgmt cross-repo bridge in this repo following https://github.com/jyterencekim/hey-mgmt/blob/main/docs/CROSS_REPO_BRIDGE.md (find local mgmt repo or clone it first).
  ```

---

## Setup Procedure (For the Agent)

When a user asks you to set up the `hey-mgmt` bridge in their working repository, follow these 4 steps while strictly obeying **Hard Rules (R1–R5)** below:

1. **Locate or clone the mgmt repository:**
   - Scan sibling directories beside the current working repository (`../*`) for any directory containing `scripts/hey.mjs` and `content/vocab/members.yml` (e.g., `../hey-mgmt`, `../team-mgmt`), or ask the user where their local checkout lives if elsewhere.
   - If not found locally, ask briefly where to clone it (default recommendation: `../hey-mgmt` or `../<team>-mgmt`) and clone the team's mgmt URL (or `https://github.com/jyterencekim/hey-mgmt.git` when starting fresh) using whichever GitHub/Git authentication the user already has configured (`gh repo clone`, SSH, or HTTPS).

2. **Update mgmt repo & verify desk bootstrap (`init` vs `join`):**
   - Run `"$MGMT_DIR/scripts/mgmt-sync.sh" pull --force` (automatically skips cleanly when local-only without an `origin` remote). If `node_modules` is missing, run `pnpm --dir "$MGMT_DIR" install --frozen-lockfile` (or `npm --prefix "$MGMT_DIR" install`).
   - Run `"$MGMT_DIR/hey" setup status --json` (never print or overwrite existing `.env` secrets).
   - If `needs_bootstrap` is `true`:
     - When `is_starter_state` is `true` (brand-new desk), ask for `MEMBER` ID, `LANGUAGE`, `tone`, IANA timezone (`--tz`), primary `areas` (`--areas`), and whether to prune starter `lead`/`member` fixtures (`--prune-starters`), then run `"$MGMT_DIR/hey" setup apply --mode init --member <id> --lang <lang> --tone <tone> --tz "<iana>" --areas "<csv>" --prune-starters --sync-repos-vocab --json`.
     - When `is_starter_state` is `false` (existing team desk), ask for `MEMBER` ID (from `members.human` or new slug), `LANGUAGE`, and `tone`, then run `"$MGMT_DIR/hey" setup apply --mode join --member <id> --lang <lang> --tone <tone> --json`.
   - Confirm the current working repository appears in `"$MGMT_DIR/workspace/$MEMBER/repos.yml"` (or `"$MGMT_DIR/content/vocab/repos.yml"`).

3. **Inspect working repo & ask one short round of preferences:**
   - Run `"$MGMT_DIR/scripts/mgmt-sync.sh" skills` and inspect the working repo's existing instruction files (`AGENTS.md`, `CLAUDE.md`, `.cursor/`, `.agents/`).
   - Ask the user once:
     - **Skills to link:** propose `core` skills + any relevant domain/weekly skills for this repo (see *Harness Hints* below).
     - **Git push policy:** whether `"$MGMT_DIR/scripts/mgmt-sync.sh" push` should run **automatically** after mgmt edits or **ask first**.

4. **Wire adaptively & verify:**
   - Create the local bridge instruction file, optional skill symlinks, and `$(git rev-parse --git-path info/exclude)` entries strictly following **R1–R5** (never clobber or shadow existing `AGENTS.md`, `CLAUDE.md`, or colliding skills).
   - Verify all 3 checks and report results:
     1. `git status --short` in the working repo shows zero bridge files as untracked/modified.
     2. `"$MGMT_DIR/scripts/mgmt-sync.sh" status` succeeds.
     3. `"$MGMT_DIR/scripts/mgmt-sync.sh" run --no-pull stats` succeeds from the working repo CWD.
   - Print a short daily cheatsheet (querying, reporting work back, activating skills, and how to remove the local bridge).

---

## Hard Rules (R1–R5 — Non-Negotiable Invariants)

Any agent setting up or operating a cross-repo bridge MUST obey these 5 rules:

1. **R1 — Zero Git Pollution in the Working Repo:**
   Keep all local bridge instruction files and skill symlinks out of `git status` by adding their exact repo-relative paths to `$(git rev-parse --git-path info/exclude)` (this works for both normal clones and git worktrees; never exclude whole `.claude/` or `.agents/` directories if the repo tracks other files there). Only commit shared instructions if the user explicitly asks to check them into an internal repo.
2. **R2 — Additive Only, Never Clobber or Shadow:**
   The working repo's own `AGENTS.md` / `CLAUDE.md` governs code and conventions inside that repo. Always wire the bridge additively:
   - Never overwrite existing user content in `CLAUDE.local.md` (append/update a marked block).
   - Never create `AGENTS.override.md` when `AGENTS.md` already exists (Codex CLI shadows `AGENTS.md` with `AGENTS.override.md`).
   - Never overwrite an existing skill directory/symlink with the same name.
3. **R3 — Use `scripts/mgmt-sync.sh` for All mgmt CLI & Git Ops:**
   - **Reads / Queries:** Run `"$MGMT_DIR/scripts/mgmt-sync.sh" run <hey-subcommand>` (automatically pulls `origin/main` with a 5-minute cooldown and sets `HEY_REPO_ROOT="$MGMT_DIR"`). Before reading files directly under `content/` or `docs/` when freshness matters, run `"$MGMT_DIR/scripts/mgmt-sync.sh" pull --force`.
   - **Writes / Commits / Pushes:** After writing to `content/` or `workspace/`, ALWAYS use:
     ```bash
     "$MGMT_DIR/scripts/mgmt-sync.sh" push --message "<concise commit msg>" --paths "<content/...|workspace/...>"
     ```
     `mgmt-sync.sh push` runs `./hey validate`, commits **only** the listed `--paths` (`git commit --only`), uses a guarded stash for unrelated dirty files, rebases onto `origin/main`, and pushes. **Never** run `git add -A` or unguarded `git stash pop` in the mgmt repo.
4. **R4 — Skill Discovery, Passive Skills & CWD Translation:**
   List skills with `"$MGMT_DIR/scripts/mgmt-sync.sh" skills` (or `--json`) and read `"$MGMT_DIR/skills/<slug>/SKILL.md"` (mirrored at `.agents/skills/<slug>` and `.claude/skills/<slug>`) on demand or symlink selected skills into the harness skill directory. Always apply the core passive skills (`where-am-i`, `explanatory-integrity`, `tacit-distill`, `upstream-questions`, `update-task-tree`, `doc-sync-gate`) in desk/bridged turns, translating `./hey ...`, `content/...`, and `workspace/...` references to `"$MGMT_DIR/scripts/mgmt-sync.sh" run ...` and `"$MGMT_DIR/..."`.
5. **R5 — Sanitization & Canonical Boundaries:**
   - Never copy internal mgmt notes, partner names, or secrets into public/external repos, comments, or PRs.
   - Never print raw `.env` secrets.
   - Inside the mgmt repo, edit only `content/` and `workspace/` (never hand-edit `index/`, `.hey/`, `.runtime/`, or `content/goals/goal_*.md`), and honor `workspace/<member>/profile.md` privacy rules.

---

## Reference Points inside `hey-mgmt`

| What you need | Where / Command |
| --- | --- |
| Cross-repo git sync & `hey` runner | `"$MGMT_DIR/scripts/mgmt-sync.sh"` (`status`, `pull`, `push`, `run`, `skills`) |
| CWD-independent `hey` CLI | `"$MGMT_DIR/hey"` (auto-exports `HEY_REPO_ROOT="$MGMT_DIR"`) |
| Team agent rules & conventions | `"$MGMT_DIR/AGENTS.md"` |
| Desk onboarding / `.env` setup | `"$MGMT_DIR/BOOTSTRAP.md"`, `"$MGMT_DIR/hey" setup status --json` |
| Shared skill registry | `"$MGMT_DIR/skills/<slug>/SKILL.md"` (mirrored at `.agents/skills/` & `.claude/skills`) |
| Cross-repo registry & routing | `"$MGMT_DIR/content/vocab/repos.yml"` · `mgmt-sync.sh run repos resolve "<topic>"` |
| Member profile & repo list | `"$MGMT_DIR/workspace/<member>/profile.md"` · `"$MGMT_DIR/workspace/<member>/repos.yml"` |

### Common Daily Commands (Run from Any Working Repo)

```bash
SYNC="$MGMT_DIR/scripts/mgmt-sync.sh"

# Reference team knowledge
"$SYNC" run search "<query>"
"$SYNC" run repos resolve "<topic>"
"$SYNC" run deps check "<change intent>"
"$SYNC" run task list --owner "$MEMBER"

# Report work back
"$SYNC" run where --member "$MEMBER" --lang "$LANG" --cause "<why>" --result "<what>" --repo "<repo>" --snap
"$SYNC" run task status <task_id> done
"$SYNC" run new --type note --title "..." --owner "$MEMBER"
"$SYNC" run inbox send --to <member> --title "..." --body "..."
"$SYNC" run inbox flag-gap --title "..." --kind <stale-doc|missing-rule|schema-drift|skill-fix> --target <id-or-path> --observed "..."

# Commit & push scoped mgmt changes
"$SYNC" push --message "<concise summary>" --paths "workspace/$MEMBER/logs/YYYY-MM-DD.md"
```

---

## Harness Hints (Fuzzy Guide for the Agent)

Use the active harness's additive local entrypoint and skill path (all excluded via `$(git rev-parse --git-path info/exclude)`):

| Harness | Local Rule / Pointer Location | Skill Symlink Dir | Notes |
| --- | --- | --- | --- |
| **Claude Code** | `CLAUDE.local.md` (marked block `@.mgmt-bridge.md`) | `.claude/skills/<slug>` | Claude Code automatically loads `CLAUDE.local.md` without touching tracked `CLAUDE.md`. |
| **Antigravity** | `.agents/rules/mgmt-bridge.md` | `.agents/skills/<slug>` | Add short YAML `description:` frontmatter pointing to `.mgmt-bridge.md`. |
| **Cursor** | `.cursor/rules/mgmt-bridge.mdc` | `.agents/skills/<slug>` | Set `alwaysApply: true` in frontmatter pointing to `.mgmt-bridge.md`. |
| **Codex CLI** | `AGENTS.md` (only if absent); if `AGENTS.md` exists, add a 3-line conditional pointer to `~/.codex/AGENTS.md` (`If .mgmt-bridge.md exists at repo root, read it`) | `.agents/skills/<slug>` | **Never** create `AGENTS.override.md` when `AGENTS.md` exists (it shadows `AGENTS.md`). |
| **Gemini CLI** | `GEMINI.md` (only if absent) | `.agents/skills/<slug>` | If `GEMINI.md` already exists, use `.agents/rules/` or ask user before appending. |
| **OpenCode** | `AGENTS.md` (only if absent) | `.agents/skills/<slug>` | Same `AGENTS.md` non-shadowing rule as Codex. |

### Suggested Skill Groups (Propose Based on Repo)

- **`core` (default for any repo):** `desk-daily`, `update-task-tree`, `where-am-i`, `explanatory-integrity`, `doc-sync-gate`, `initiative-clarity`, `plain-tech-copy`, `ship-verify-retire`, `shared-libs`, `upstream-questions`, `tacit-distill`, `long-run-discipline`, `mgmt-principles`
- **`ops-weekly` (ceremonies, setup & connectors):** `desk-bootstrap`, `desk-weekly`, `desk-connectors`, `adversarial-design-review`
