---
name: desk-bootstrap
description: Interactive, command-free onboarding and setup wizard for hey-mgmt across any AI agent runtime. Triggers automatically when .env is missing or starter fixtures remain, when the user drops the hey-mgmt Git URL, or when the user asks to set up, initialize, join, or check desk health/upgrades.
---

# Desk Bootstrap Wizard

Guide the member through cloning, re-homing, and setting up `hey-mgmt` using the standardized **5-Stage Interactive Wizard** defined in [`BOOTSTRAP.md`](../../BOOTSTRAP.md). Always run `./hey` CLI subcommands instead of hand-editing `.env` or policy YAML files.

## Rules

1. **Follow `BOOTSTRAP.md` Stage-by-Stage (`[Stage 1/5]` → `[Stage 5/5]`):** Present one stage card per turn with numbered fields, detected defaults, and a `"기본값" / "default"` quick-reply option (or native structured `ask_question` UI).
2. **Protect Upstream Template:** Never push team/personal data to `jyterencekim/hey-mgmt`. Always run `./hey setup rehome` on new checkouts so `jyterencekim/hey-mgmt` becomes `upstream` with `pushurl=DISABLED` and `origin` points to the team's repo (or local-only).
3. **Zero Secret Echo & No OS Cron:** Never print raw `.env` values or instruct OS `launchd`/`crontab` setup.

## Execution Sequence

1. **Silent Preflight (Stage 1 prep):**
   - If not yet cloned inside `hey-mgmt`, clone `https://github.com/jyterencekim/hey-mgmt.git` into the chosen `<team>-mgmt` destination and run `pnpm install`.
   - Run `./hey setup wizard --json` to read `entry_mode` (`init` vs `join`), `preflight.needs_rehome`, `preflight.detected_timezone`, `preflight.tools`, and `preflight.sibling_git_repos`.
   - If `entry_mode === "join"`, skip Stage 1 remote re-homing and start at `[Stage 2/5]` (`--mode join`).
2. **`[Stage 1/5]` Clone & Re-home:** Confirm folder name, destination, `origin` target (`--create-gh` / `--origin` / `--local-only`), and optional initial teammates; run `./hey setup rehome ... --json`.
3. **`[Stage 2/5]` Identity, Taxonomy & Sibling Repos:** Confirm `member`, `role`, `language`, `tone`, `tz`, `areas`, `--prune-starters`, and `--sync-repos-vocab`; run `./hey setup apply ... --json` (plus `--mode join --no-env` for any extra initial teammates).
4. **`[Stage 3/5]` Search (`qmd`) & Connectors:** Offer optional `./hey upgrade --with-optional` and hand off any requested connectors to `.agents/skills/desk-connectors/SKILL.md` (preferring `--mode agent-mcp` when host plugins exist).
5. **`[Stage 4/5]` Scheduling & Cross-Repo Bridge:** Offer session-start catch-up vs `./hey cron render --job all --member $MEMBER --json`, and optionally wire sibling code repos per `docs/CROSS_REPO_BRIDGE.md`.
6. **`[Stage 5/5]` Verify, Commit/Push & Hand-off Card:** Run `./hey validate --with-kg`, commit/push initial desk if `origin` is set, print the **Completion & Team Hand-off Card** (`teammate_join_prompt` + `bridge_prompt`), and open the first desk via `.agents/skills/desk-daily/SKILL.md` (`./hey loop digest --member $MEMBER --record`).
