---
name: desk-bootstrap
description: Interactive, command-free onboarding and setup wizard for hey-mgmt across any AI agent runtime.
owner: team
applies_to: [hey-mgmt, onboarding, setup, upgrade]
updated: '2026-12-08'
---

# Desk Bootstrap Wizard

Guide the member through cloning, re-homing, and setting up a Git-backed `hey-mgmt` workspace using the standardized **5-Stage Interactive Wizard** defined in [`BOOTSTRAP.md`](../../BOOTSTRAP.md). Always run `./hey` CLI subcommands instead of hand-editing `.env` or policy YAML files.

## Rules

0. **Adaptive Plain-Language Mode (`plain` default for Git novices):**
   - If the user is a non-developer or has never used Git, keep every Stage card, explanation, and status message in plain everyday language. Handle all Git/CLI installation, browser GitHub login, cloning, commits, and pushes behind the scenes.
   - Never expose raw jargon (`origin`, `upstream`, `pushurl=DISABLED`, `rehome`, `IANA`, `fixture`, `prune`, `qmd`, `agent-mcp`, `api-token`, `cron`, `topology`) in `plain` mode.
   - Never ask a Git novice to generate SSH keys or Personal Access Tokens—use `./hey setup github-auth --complete [--repo <url>] --json` (auto-copies the 8-digit code to clipboard via `gh auth login --web --clipboard`, wires `gh auth setup-git`, fills `git user.name/email`, and auto-accepts pending org/repo invites).
1. **Follow `BOOTSTRAP.md` Stage-by-Stage (`[Stage 1/5]` → `[Stage 5/5]`):** Present one stage card per turn with numbered fields, detected defaults, and a `"기본값" / "default"` quick-reply option (or native structured `ask_question` UI).
2. **Protect Upstream Template:** Never push team/personal data to `jyterencekim/hey-mgmt`. Always run `./hey setup rehome` on new checkouts so `jyterencekim/hey-mgmt` becomes `upstream` with `pushurl=DISABLED` and `origin` points to the team's repo (or `--local-only` Git history).
3. **Zero In-Chat Secrets & No OS Cron:** Never ask users to paste API tokens, client secrets, or keys in chat, never pass user secrets via `--set-env`, and never print raw `.env` values or configure OS `launchd`/`crontab` setup. Launch the ephemeral local web UI via `./hey connector secret <source> --web --json` (or `custom --key ... --question "..." --web --json`), surface its `url` in chat, and verify boolean `credentials_ready` via `./hey connector secret <source> --check --json`.

## Execution Sequence

1. **Silent Preflight (Stage 0 + Stage 1 prep):**
   - Check `git --version`, `node -v`, `pnpm -v`, `gh auth status`, and `git config user.name` / `user.email`. If `git`, `node`, or `pnpm` is missing, explain in one plain sentence and install after 1 confirmation.
   - If not yet cloned inside `hey-mgmt`, clone `https://github.com/jyterencekim/hey-mgmt.git` into the chosen `<team>-mgmt` (or `personal-mgmt`) destination and run `pnpm install`.
   - Run `./hey setup wizard --next-only --json` to inspect `state.day2_mode`, `state.next_stage_number`, `entry_mode` (`init` vs `join`), `preflight.needs_rehome`, `preflight.git_identity_configured`, `preflight.detected_timezone`, `preflight.tools`, and `preflight.sibling_git_repos`.
   - If `state.day2_mode === true` (and the user did not ask to re-run setup or onboard a teammate), exit `BOOTSTRAP.md` immediately and route to `AGENTS.md`.
   - If `entry_mode === "join"`, skip Stage 1 remote re-homing and start at `[Stage 2/5]` (`--mode join`).
2. **`[Stage 1/5]` Clone, GitHub Login & Re-home:** Confirm folder name, destination, sharing choice (`./hey setup github-auth --complete --json` if GitHub auth or invite acceptance is needed, then `--create-gh` / `--origin` / `--local-only`), and optional initial teammates; run `./hey setup rehome ... --json`.
3. **`[Stage 2/5]` Profile, Git Author, Disclosure, Taxonomy & Sibling Repos:** Confirm `member`, `role`, Git author `--git-name`/`--git-email` (when `git_identity_configured === false`), `language`, `tone`, `--disclosure` (`ask-sensitive` default — explain that `mgmt` is a team-public document interface and sensitive/confidential details are asked and permitted case by case), `tz`, `areas`, `--teammates`, `--prune-starters`, and `--sync-repos-vocab`; run `./hey setup apply ... --json`.
4. **`[Stage 3/5]` Connectors & Search:** Offer connectors via `.agents/skills/desk-connectors/SKILL.md` (preferring `--mode agent-mcp`, or `./hey connector secret <source> --web --json` for `api-token`), optional `./hey upgrade --with-optional` (`qmd`), and advance with `./hey setup wizard --complete-stage 3 --json` (or `--skip-stage 3 --json`).
5. **`[Stage 4/5]` Schedule, Global Desk Link & Surrounding Repos:** Offer session-start catch-up vs `./hey cron render --job all --member $MEMBER --json`, and offer `./hey setup global-link --apply --json` (recommended in `plain` mode so non-repo users can chat from any window without opening the folder). Only offer `docs/CROSS_REPO_BRIDGE.md` wiring when `sibling_git_repos.length > 0` (or in `developer` mode). Advance with `./hey setup wizard --complete-stage 4 --json` (or `--skip-stage 4 --json`).
6. **`[Stage 5/5]` Verify, Initial Commit/Push & Invite Card:** Run `./hey validate --with-kg`, run `./hey setup wizard --complete-stage 5 --json`, commit/push initial desk (never `.env`), print the **Completion & Team Invite Card** (`teammate_join_prompt.onboarding_message_ko/en` + `teammate_join_prompt.admin_checklist_ko/en` when the team remote is a GitHub Org), and open the first desk via `.agents/skills/desk-daily/SKILL.md` (`./hey loop digest --member $MEMBER --record`).

## Upgrading From Upstream

To pull new CLI, skill, hook, or board updates into an initialized team repo without conflicting with `content/`, `workspace/`, or `index/`, run `./hey upgrade --from-upstream --dry-run` and `./hey upgrade --from-upstream`.
