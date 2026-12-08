---
name: tacit-distill
description: Always-on passive loop capturing tacit taste and standards, distilling into rules or skills, and evaluating weekly.
owner: team
applies_to: [hey-mgmt, passive capture, skills, weekly-sync]
updated: '2026-12-08'
---

# Tacit Knowledge & Taste Loop (`tacit-distill`)

Turn implicit preferences, repeated corrections, and engineering taste into explicit instructions, skills, and evaluated team standards **automatically** — members NEVER need to invoke `./hey tacit` commands manually.

## Privacy Gate (`#prompt-privacy`)

Before any passive capture or batch mining, check `workspace/<member>/profile.md`. Never run `./hey tacit capture` or `./hey tacit mine` passively for a member with opt-in prompt privacy unless `--consent` is explicitly authorized. For any member (`OP7`), if a candidate pattern contains sensitive personal or confidential-looking details, ask first and record only what is explicitly permitted case by case.

## 1. Passive Capture & Semantic Dedup (Always-On)

Whenever a user gives a **generalizable** correction, taste preference, standard, or workflow rule:

1. **Check existing catalog first** (`./hey tacit list --member "$MEMBER" --json`) so semantically equivalent feedback reinforces the existing item (`--id <t_id>`) instead of creating a duplicate string.
2. **Capture or reinforce silently in parallel:**
   - Pass `--drift` if the correction re-violates an already `promoted` or `adopted` rule.
   - Skip one-off task data, typos, or pure execution commands.

```bash
./hey tacit capture \
  --member "$MEMBER" \
  --source agent-passive \
  --kind <instruction|standard|taste|skill> \
  --layer <personal|know-how|team-standard> \
  --pattern "<concise reusable rule>" \
  --evidence "<session or artifact context>" \
  [--id <existing_id>] [--watch <keyword>] [--severity high] [--drift] [--ref <artifact_id>]
```

## 2. Hybrid Passive Batch Mining (Zero-Command)

Live passive capture can be skipped during complex debugging turns. Compensate automatically without waiting for a CLI command:
- **Evening reflection (`desk-daily` `night`):** Run `./hey tacit mine --days 1 --json` and cluster any missed `candidate_turns` against `existing_catalog`.
- **Weekly sync (`desk-weekly` `sync`) or plain-language review** (*"최근 피드백 정리해줘"*, *"습관/규칙 뽑아봐"*): Run `./hey tacit mine --days 7 --json`, reinforce matching `t_<ulid>` items, and verify `suspected_drifts` before recording `--drift`.

## 3. Distill & Propagate — Guideline vs `deterministic-guard` Boundary

1. **`personal` (`--graduation rule`):** Personal workflow/tone preference — append to personal agent rules (`~/.gemini/GEMINI.md` or `~/.agents/skills/`); do NOT mandate on peers.
2. **`know-how` (`--graduation skill`):** Reusable craft — publish `.agents/skills/<slug>/SKILL.md` (`owner`, `≤25w` description, `≤12w` `applies_to`) + `.claude/skills/<slug>` relative symlink, then run `./hey graph scaffold <id>` + `./hey graph stamp <path>` (or delegate KG sync if configured).
3. **`team-standard` (`--graduation adr`):** Minimum team protocol — promote with `--scaffold-decision` (or playbook PR) + `./hey inbox send` to peers, and update KG encoding once accepted.
4. **Structural Guard (`--graduation deterministic-guard`):** Graduate **only** zero-ambiguity mechanical invariants (skill frontmatter word caps, secret/internal-file exposure, missing symlinks, schema/unit checks) into `./hey validate`, tests, or CI.
   - **HARD BOUNDARY:** Natural-language rhetoric, prose tone, and copy taste — specifically avoiding `"is A, not B"` / `"not A but B"` phrasing — MUST stay as **guidelines (`rule` / `skill`), NEVER regex lints**.

Record promotions via `./hey tacit promote <id> --layer <layer> --graduation <rule|skill|adr|deterministic-guard> --target <path-or-id> [--watch <term>]`.

## 4. Evaluate & Drift Check (`evaluate` / `weekly`)

During weekly sync (`desk-weekly`), run `./hey tacit weekly`:
- Peers evaluate promoted `know-how` / `team-standard` items:
  `./hey tacit evaluate <id> --evaluator "$MEMBER" --verdict <adopt|revise|personal-only|reject> --note "..."`
- Any item with `drift_count > 0` signals a codified rule is still failing; tighten the skill/rule wording or graduate a structural invariant (`deterministic-guard`) / `./hey inbox flag-gap`.
