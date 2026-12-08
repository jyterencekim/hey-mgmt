---
name: upstream-questions
description: Always-on passive capture for substantive member questions and weekly context-origin curation.
owner: team
applies_to: [hey-mgmt, passive capture, weekly ritual, weekly-report]
updated: '2026-12-08'
---

# Upstream Questions (`upstream-questions`)

Agents make answers abundant; human questions are scarce. A member's question carries problem framing, skepticism, taste, and the **upstream origin of context** — why an assumption is suddenly suspect, which trade-off matters now, or what risk nobody wrote into a task file yet. Recording only answers, tasks, and decisions discards the upstream inquiry that forced the shift.

This skill operates in **two coupled modes**:
1. **Passive Capture (Always-On):** During everyday `hey-mgmt` work, non-intrusively log genuine human questions together with the background context that triggered them.
2. **Weekly Question Ritual (`weekly` / `ritual`):** Review, star, connect, and distill the week's questions per member so the team sees where context originated.

Trigger phrases (ritual / explicit mode): `"질문 리추얼"`, `"이번 주 질문 정리"`, `"질문 모아봐"`, `"upstream questions"`, `"weekly questions"`, `"question ritual"`, `"누가 어떤 질문 했지"`.

---

## Storage & Architecture Contract

- **Append-only union-merged ledger:** `workspace/<member>/questions/events-YYYY-MM.jsonl` (`merge=union` in `.gitattributes`). Never hand-write raw JSON; always use `./hey question ...`.
- **Event-sourced reduction:** `log` creates `q_<ulid>`; `curate` stars, refines origin/outcome, links downstream artifacts, or archives without mutating history; `promote` scaffolds a canonical `note | task | decision | playbook | initiative` and links `led_to`.
- **Auto-locus binding:** When `--locus` is omitted (and `--off-spine` / `--no-locus` is not passed), `./hey question log` binds only to the member's live non-empty focus spine (`workspace/<member>/focus/`) or an unambiguous single fresh `doing` task (updated within 7 days) — never to completed/empty containers or stale `doing` tasks. Pass `--off-spine` (or `--no-locus`) when the question is raised outside the current focus spine.
- **24-hour deduplication:** Re-logging the same normalized question for the same member within 24 hours is a safe no-op (`deduped: true`).

---

## Mandatory Privacy Gate (`#prompt-privacy`)

Before logging any question, check `workspace/<member>/profile.md`:

- If the member has **Prompt Privacy** enabled (`private by default; sharing is opt-in`), **MUST NOT** run `./hey question log` passively.
- `./hey question log` enforces this mechanically and rejects writes without `--consent`. Pass `--consent` ONLY when that member explicitly authorizes recording that specific question to the shared repository.
- Never quote or reconstruct an opt-in private member's unconsented prompts in weekly rituals or reports.
- **Case-by-Case Sensitive Disclosure (`OP7`):** Even when `outcomes-only` (`#prompt-privacy`) is not set, if a question contains sensitive personal information or confidential-looking details, ask first and record only what is explicitly permitted case by case (keeping undisclosed drafts in gitignored `workspace/<member>/local/`).

---

## Mode 1: Passive Capture (Always-On)

Whenever a human member asks a **substantive question** in `hey-mgmt` (outside ceremony-only status dumps), capture it silently in parallel with answering — **never interrupt the conversation to ask permission** (unless `#prompt-privacy` applies, in which case skip passive capture entirely).

### 1. Signal vs Noise Filter

**LOG (`substantive upstream inquiry`):**
- `why` — Causal or diagnostic inquiry (*"Why did the ledger reconciliation status drift from the live metric?"*)
- `premise` — Challenging a standing assumption (*"Are we verifying against live state or stale task files?"*)
- `tradeoff` — Weighing competing paths (*"What is the maintenance cost of manual execution vs automation risk?"*)
- `counterfactual` — Stress-testing scenarios (*"If 10x concurrent withdrawals hit at once, does the liquidity buffer hold?"*)
- `architecture` — Boundary or design inquiry (*"Should this live in the core markdown contract or a peripheral app?"*)
- `priority` — Goal alignment & resource allocation (*"Which of these 7 tasks actually move a top-level goal?"*)
- `risk` — Blind-spot or failure-mode probe (*"Where is the single point of failure we haven't tested?"*)

**SKIP (`operational / mechanical commands`):**
- Action requests phrased politely as questions (*"Can you commit this?"*, *"Could you open a PR?"*, *"Run validation?"*)
- Trivial lookups or navigation (*"Where is this file?"*, *"How many inbox items are open?"*, *"Show yesterday's log"*)
- Formatting, typo, or tool-flag clarifications

### 2. Capture Command (Always Include Background!)

A bare question without its trigger loses half its value. Always capture **both** the question (preserving the member's own framing and language) and **why it was asked right now**:

```bash
./hey question log \
  --member "$MEMBER" \
  --source agent-passive \
  --kind <why|premise|tradeoff|counterfactual|architecture|risk|priority> \
  --question "<the human's core question in their own language>" \
  --background "<1–2 factual sentences: what artifact, live metric discrepancy, meeting, or tension prompted this question right now>" \
  --origin "<short 3–8 word upstream theme>" \
  [--locus <task_or_initiative_id>] \
  [--off-spine] \
  [--ref <related_artifact_id>]
```

When answering the member led directly to a concrete conclusion or new artifact in the same turn, also pass `--outcome "..."` and/or `--led-to <artifact_id>`.

---

## Mode 2: Weekly Question Ritual (`weekly` / `ritual`)

Run this ritual during weekly prep, Friday/night reflection, Monday `/sync`, or whenever a member asks to review the week's questions:

1. **Pull the deterministic weekly question ledger:**
   ```bash
   ./hey question weekly --json
   ```
   Optionally scan the window's `content/meetings/` and `workspace/$MEMBER/logs/` for high-leverage human questions raised live in meetings that were not yet logged, and offer them as candidates.

2. **Synthesize Upstream Context Origins (Recognition First):**
   Group the week's questions by **what upstream reality forced them**:
   - **Shifted premises:** Which assumptions broke or got questioned this week?
   - **Per-member inquiry lens:** What is each internal human member probing from their vantage point?
   - **Unanswered high-leverage questions:** Open questions (`status: open`) with no `--led-to` artifact yet.

3. **Curate interactively with the member:**
   - **Star 1–3 defining questions** for weekly review:
     ```bash
     ./hey question curate <q_id> --star --origin "..." [--outcome "..."] [--led-to <artifact_id>]
     ```
   - **Promote an open strategic question** into a canonical `note`, `decision`, or `task`:
     ```bash
     ./hey question promote <q_id> --type <note|decision|task> [--area <Area>] [--priority <do|plan|routine|drop>]
     ```
   - **Archive accidental noise:**
     ```bash
     ./hey question curate <q_id> --status archived
     ```

4. **Validate & sync:** Run `./hey validate` after any promotion, commit scoped files in `workspace/` / `content/`, and push.
