---
name: where-am-i
description: Always-on passive rule adding a one-line cause/result summary and logging it to today's daily log.
owner: team
applies_to: [hey-mgmt, focus, planning, coding, ops]
updated: '2026-12-08'
---

# Where Am I (`where-am-i`)

Every substantive response includes a **single-line summary** (`**📝 한 줄 요약:**` in Korean or `**📝 One-Line Summary:**` in English) capturing `<원인·목적> → <결과·효과>` (`<cause & purpose> → <result & effect>`). That exact same summary is appended to the member's daily log under `## Log` as a timestamped entry (`- HH:MM — ...`, without a `Snap:` prefix).

Do **NOT** output a detailed multi-bullet status tree passively on every response. Explicit `./hey where` or `./hey task brief` commands remain available whenever the member asks to inspect their Pull Brief.

## When to Use (Always-On Passive Rule)

- **Always on** for substantive responses across `hey-mgmt` and sibling repositories (coding, planning, analysis, ops, task updates, ceremonies).
- **Skip only** for one-line mechanical acknowledgments, raw command/SQL dumps with no narrative, or trivial yes/no answers (matching `explanatory-integrity`).

## Three Core Rules

1. **Match the response language (NOT `.env`'s `LANGUAGE`).**
   - Korean response → `**📝 한 줄 요약:** <무엇을 왜 시켰는지> → <무엇이 이루어졌고 어떤 효과가 생겼는지>` (`--lang ko`).
   - English response → `**📝 One-Line Summary:** <what was asked & why> → <what was achieved & its impact>` (`--lang en`).
2. **Keep it strictly one line — concrete, plain, and non-jargon.**
   - State both what triggered the work / why it was done and what changed / what effect it produced using `→` in a single line (no `원인·목적:`/`결과·효과:` labels, no bullet trees, no code fences, no `(초점: ...)` breadcrumbs).
   - Include relevant `task_*` IDs in backticks when the turn directly advances a tracked task so `/night` and `log-compact` can link them automatically.
   - Never mutate `workspace/<member>/focus/` navigation events or canonical `content/` files.
3. **Record the exact same summary under `## Log` (without `Snap:` prefix):**
   - Every `where-am-i` run records `- HH:MM — <원인·목적> → <결과·효과>` under `## Log` in `workspace/<member>/logs/YYYY-MM-DD.md` (auto-enabled when `--cause`, `--result`, or `--summary` is passed; consecutive identical entries within 5 minutes are deduplicated).
   - **Privacy & case-by-case disclosure guardrail (`#prompt-privacy` / `OP7`):** Check `workspace/<member>/profile.md`. Never copy private prompt quotes for `outcomes-only` (`#prompt-privacy`) members, and for any member, ask and obtain explicit case-by-case permission before recording sensitive personal or confidential-looking details into shared logs (keeping undisclosed notes in gitignored `workspace/<member>/local/` or passing `--no-snap`).
   - **Git hygiene:** Do not auto-commit on every passive turn; let the daily log accumulate entries and commit/push during `/snap`, `/night`, or end-of-task closeout.

## How to Generate, Manage `## Plan`, & Log

1. **Inside `hey-mgmt`:** Run `./hey where` with `--lang`, `--cause`, `--result` (or `--summary`), `--repo`, and `--task <task_id>` when working on a tracked task:
   ```bash
   ./hey where --member "$MEMBER" --lang <ko|en> --cause "<원인·목적>" --result "<결과·효과>" [--task <task_id>] --repo "hey-mgmt" --snap
   ```
2. **Low-Friction Today Anchor (`## Plan` in `workspace/<member>/logs/YYYY-MM-DD.md`):**
   - Today's `## Plan` checklist is the single low-friction anchor for both tracked tasks (`task_*` auto-expands to `<Title> (\`<task_id>\`)`) and ad-hoc urgent items, without editing `content/tasks/`:
     - Lock/append item(s): `--plan-add "<task_id_or_text>"` (repeatable)
     - Swap open `- [ ]` items while keeping `- [x]` items: `--plan-replace "<task_id_or_text>"`
     - Check off item: `--plan-done "<task_id_or_substring>"`
     - Pause compass for today: `--snooze-compass`
3. **Sparse Event-Driven Timeline Compass (`🎯` / `🧭`):**
   - `./hey where` stays silent on 90%+ of turns to prevent habituation, and emits a single `🎯` or `🧭` compass line **only** on three boundaries:
     1. **First turn of the day when `## Plan` is empty:** surfaces the top `B=2` candidates from `YYYY-WNN` with parent Initiative timeline `D-day` (`x_timeline_end` / `x_target_date` / `due_date`) at most once per day.
     2. **Sustained off-plan drift (`>= 3` turns AND `>= 90m` elapsed, `120m` cooldown):** offers a conscious choice — return to Today's `## Plan` next turn, swap current work into `## Plan` (`--plan-replace`), or snooze (`--snooze-compass`).
     3. **`## Plan` update or completion:** confirms `done/total` progress and names the next anchor.
   - Preserve any `🎯` or `🧭` line printed by `./hey where` directly above `**📝 한 줄 요약:**` / `**📝 One-Line Summary:**`; never invent a compass line manually when `./hey where` omits it.
4. **Outside `hey-mgmt` (sibling repo without `./hey` in CWD):**
   - Run `/path/to/hey-mgmt/hey where --member "$MEMBER" --lang <ko|en> --cause "<...>" --result "<...>" [--task <task_id>] --repo "<repo-basename>" --snap` if reachable; otherwise output the same one-line summary directly in the response.

## Placement and Format

Place a single `---` divider at the end of the response, and put any sparse `🎯`/`🧭` compass line (only when emitted by `./hey where`), `**📝 한 줄 요약:**` / `**📝 One-Line Summary:**`, and `**👵 옆집 할머니도 알아들을 수 있게 요약**` / `**👵 Plain-Language Summary**` together **below** that divider (with no second `---` between them):

```markdown
---
**📝 한 줄 요약:** <원인·목적> → <결과·효과>

**👵 옆집 할머니도 알아들을 수 있게 요약**
<2–4 sentences>
```

## Examples

### Example 1 — Korean response (`--lang ko`)

- **Chat closing block:**
  ```markdown
  ---
  **📝 한 줄 요약:** 상세 지금 위치 출력이 번잡해 한 줄 요약과 daily log snap으로 교체 요청 → where-am-i 출력·스냅 형식을 `... → ...` 한 줄 요약으로 단순화함

  **👵 옆집 할머니도 알아들을 수 있게 요약**
  ...
  ```
- **Appended to `workspace/<member>/logs/YYYY-MM-DD.md` under `## Log`:**
  `- 18:15 — 상세 지금 위치 출력이 번잡해 한 줄 요약과 daily log snap으로 교체 요청 → where-am-i 출력·스냅 형식을 ... → ... 한 줄 요약으로 단순화함 (hey-mgmt)`

### Example 2 — English response (`--lang en`)

- **Chat closing block:**
  ```markdown
  ---
  **📝 One-Line Summary:** Users needed a lighter turn summary than the verbose focus tree → Replaced passive focus dumps with a single `... → ...` line logged to the daily log

  **👵 Plain-Language Summary**
  ...
  ```
- **Appended to `workspace/<member>/logs/YYYY-MM-DD.md` under `## Log`:**
  `- 18:15 — Users needed a lighter turn summary than the verbose focus tree → Replaced passive focus dumps with a single ... → ... line logged to the daily log (hey-mgmt)`
