---
id: playbook_non-developer-onboarding
type: playbook
title: 'Playbook: Non-Developer & First-Time User Onboarding'
created_at: '2026-12-07'
updated_at: '2026-12-08'
playbook_version: 0.3.0
owner: team
status: active
tags:
  - Onboarding
  - Operations
  - UX
  - Documentation
relations:
  - type: implements
    target: playbook_operating-philosophy
---

# Playbook: Non-Developer & First-Time User Onboarding

This playbook defines the standard path for **first-time installers and non-developer teammates** (PM, BD, Ops, Design, Founders, Writers) who have never used Git and do not work inside code repositories.

## 1. Critical Prerequisite Boundary: Desktop AI App vs Browser Web Chat

Browser-only AI chats (`chatgpt.com`, `claude.ai`) run inside a web sandbox and **cannot** open local folders, run Git, or save Markdown files on the member's machine.

Every non-developer member MUST start with **one desktop/local AI agent app**:
- **Claude Desktop** (`Code` tab)
- **ChatGPT Codex** desktop app
- **Cursor** (hide the left file sidebar and use the chat pane)
- **Antigravity** (hide the file tree and use the chat pane)

## 2. First-Time Install in 3 Steps (No Repo Concept Required)

1. **Install and sign in** to one desktop AI app above.
2. **Open the default `Documents` (`문서`) folder** via `Open Folder` (`폴더 열기`) inside the app.
3. **Paste one prompt and reply `"기본값"` / `"default"`** to accept recommended choices:
   - **Starting a brand-new desk:**
     ```text
     https://github.com/jyterencekim/hey-mgmt 의 BOOTSTRAP.md 안내에 따라 내 업무 공간을 세팅해줘. 나는 Git을 써본 적이 없으니 어려운 개발 용어 없이 쉬운 말로 한 단계씩 물어보고, Git·프로그램 설치나 GitHub 로그인·동기화 명령어는 네가 알아서 처리해줘.
     ```
   - **Joining an existing team desk:** Open the GitHub invite email (or click **"Continue with Google"** if creating an account for the first time), open `Documents` in the desktop AI app, and paste `teammate_join_prompt.plain_ko` (or `plain_en`).

During setup, the agent checks `git`, `node`, `pnpm`, and `gh`, installs missing tools after one confirmation, runs `./hey setup github-auth --complete` (which copies the 8-digit device code to the clipboard, runs browser sign-in without SSH keys or manual tokens, sets Git author identity from GitHub, and auto-accepts pending org/repo invitations), and initializes Git history.

## 2.1 Team Admin 1-Time Pre-Setup (Eliminating Signup & `Grant` Friction)

Before inviting non-developer teammates on GitHub:
1. **Keep Team Repositories Private:** All team and personal desks created via `./hey setup rehome --create-gh` default to **`private`** (and `--visibility public` is blocked unless `--allow-public` is explicitly passed; `.githooks/pre-push` also blocks accidental pushes to public team remotes).
2. **Pre-approve `GitHub CLI` and `Git Credential Manager`:** Under `Organization Settings → Third-party Access → OAuth application policy`, mark **`GitHub CLI`** (and `Git Credential Manager` if used) as **Approved**. Without this, non-developers often miss the small `Grant` button during sign-in and hit `403/404` on private team repos.
3. **Invite via work Google/Microsoft email:** Send GitHub Organization / Collaborator invitations to the teammate's work email first so clicking **"Continue with Google"** merges account signup, email verification, and login into one step.
4. **4-Layer Local Secret Protection + Free Personal Push Protection:** `.gitignore`, `.githooks/pre-commit`, `.githooks/pre-push`, and inbox/activity redaction block private keys, seed phrases, `.env` files, and API tokens before they reach GitHub. For an extra server-side safety net on free plans, each member can enable *Push protection for yourself* at `https://github.com/settings/security_analysis`.

## 2.2 Public Team Interface & Sensitive-Item Confirmation

`hey-mgmt` stays a plain shared document folder without complex per-folder read walls:
1. **Always-Public Team Space:** Everything committed to `content/` or tracked `workspace/` is visible to teammates who have access to the repository.
2. **Ask-Then-Permit by Case (`ask-sensitive` default):** During Stage 2 onboarding, choose how your AI assistant handles sensitive personal info or confidential-looking details. Under the default `ask-sensitive` setting, the assistant asks you case by case before writing potentially sensitive items to shared files; anything kept private stays in gitignored `workspace/<member>/local/`.
3. **Public-Good Artifacts & Opt-In Lock (`x_lock`):** Shared tasks and notes are public goods that teammates can update and improve freely. Only when a specific file requires restricted edits does its frontmatter declare `x_lock: owner-only` or `x_lock: human-only`.

## 3. Three Daily Operating Patterns for Non-Repo Users

1. **Pattern A — Pinned Chat Window (Simplest):**
   Keep the `Documents/<team>-mgmt` window open like a dedicated work assistant chat room and talk naturally (*"출근했어"*, *"방금 회의 내용 정리해줘"*, *"퇴근할게"*).
2. **Pattern B — Folder-Free Global Routing (`./hey setup global-link --apply`):**
   During Stage 4 (or anytime via `./hey setup global-link --apply`), the agent writes a `<!-- hey-mgmt:global-desk:start -->` pointer block into the member's global AI instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.agents/AGENTS.md`). Afterwards, opening the AI app from `~` or `Desktop` still routes daily work, tasks, and meeting notes straight to `hey-mgmt`.
3. **Pattern C — Local Web Board or Shared AI Agent / Chat Integration:**
   Members or external collaborators who prefer a visual UI over an AI chat window can use the built-in **Web Board** (`pnpm dev` → `http://localhost:4321`) for Kanban, roadmaps, and document editing. Teams that operate their own always-on AI agent host or team chat bot (Slack, Discord, Microsoft Teams) can connect those workflows to `./hey` commands (see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../docs/EXTERNAL_ACTIVITY_RUNTIME.md)).

## 4. Ready-to-Send Teammate Invitation Template (For Team Leads)

When inviting a non-developer teammate, add them under GitHub `Settings → Collaborators → Add people`, then send `teammate_join_prompt.onboarding_message_ko` (from `./hey setup status --json`), or customize:

```text
[우리 팀 업무 공간 시작하기 — 3단계]
1. 컴퓨터용 AI 앱 설치: Claude Desktop(Code 탭), ChatGPT Codex 앱, Cursor, Antigravity 중 1개를 설치하고 로그인하세요. (웹 브라우저 chatgpt.com / claude.ai 창에서는 내 컴퓨터 폴더와 Git에 접근할 수 없어 동작하지 않습니다.)
2. 초대 메일 확인 & 문서 폴더 열기: 회사 이메일로 온 GitHub 초대 링크를 열고 계정이 없다면 "Continue with Google"로 바로 가입·로그인하세요(별도 초대 수락 버튼을 못 눌러도 AI가 로그인 뒤 자동으로 마무리합니다). 그다음 AI 앱에서 '폴더 열기(Open Folder)'를 눌러 '문서(Documents)' 폴더를 여세요.
3. 아래 문장을 AI 채팅창에 그대로 붙여넣고 질문에 답하세요 (잘 모르겠으면 "기본값"이라고 답하면 됩니다):
   "<team-git-url> 주소의 우리 팀 업무 공간을 내 컴퓨터에 연결해줘(BOOTSTRAP.md 참고). 나는 Git을 써본 적이 없으니 필요한 설치나 GitHub 로그인, 동기화 설정은 네가 맡아서 쉬운 말로 한 단계씩 안내해줘."
```
