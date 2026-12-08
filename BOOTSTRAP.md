# hey-mgmt Interactive Setup Wizard

Use `https://github.com/jyterencekim/hey-mgmt` as the canonical upstream template so any team or solo user—including people who have never used Git before—can set up a Git-backed desk in 5 standardized stages.

> **Prerequisite for AI Agents & Users:** Run this setup inside a **desktop/local AI agent** (`Claude Desktop` Code tab, `ChatGPT Codex`, `Cursor`, `Antigravity`, CLI) opened in any folder such as `Documents/`. Browser-only web chats (`chatgpt.com`, `claude.ai`) cannot access local files or Git. See [`content/playbooks/playbook_non-developer-onboarding.md`](content/playbooks/playbook_non-developer-onboarding.md).

> [!NOTE]
> **Day-2 Fast-Exit Gate:** Inside an already-cloned repo, run `./hey setup wizard --next-only --json` first. If `state.day2_mode === true` (and the user did not ask to re-run setup or onboard a new teammate), **stop reading `BOOTSTRAP.md` immediately** and follow [`AGENTS.md`](AGENTS.md).

## Copy-Paste Wizard Prompts

- **For non-developers & first-time Git users (plain language, AI handles all Git mechanics):**
  ```text
  https://github.com/jyterencekim/hey-mgmt 의 BOOTSTRAP.md 안내에 따라 내 업무 공간을 세팅해줘. 나는 Git을 써본 적이 없으니 어려운 개발 용어 없이 쉬운 말로 한 단계씩 물어보고, Git·프로그램 설치나 GitHub 로그인·동기화 명령어는 네가 알아서 처리해줘.
  ```
  ```text
  Set up my workspace from https://github.com/jyterencekim/hey-mgmt following BOOTSTRAP.md. I have never used Git before, so please walk me through one step at a time in plain everyday language and handle Git installation, GitHub sign-in, cloning, and syncing for me.
  ```
- **For developers & engineering teams:**
  ```text
  https://github.com/jyterencekim/hey-mgmt 를 정본 삼아 BOOTSTRAP.md의 5단계 인터랙티브 위저드 형식대로 우리 팀(또는 개인) 관리 레포를 클론하고 셋업해줘.
  ```
- **Joining an existing team desk (`join` mode):**
  - Plain language: `<team-mgmt-git-url> 주소의 우리 팀 업무 공간을 내 컴퓨터에 연결해줘(BOOTSTRAP.md 참고). 나는 Git을 써본 적이 없으니 필요한 설치나 GitHub 로그인, 동기화 설정은 네가 맡아서 쉬운 말로 안내해줘.`
  - Developer: `<team-mgmt-git-url> 를 클론하고 BOOTSTRAP.md를 읽고 내 계정으로 데스크에 합류(--mode join) 세팅해줘.`

---

## Wizard Rules (`W0–W4`)

0. **W0 — Plain-Language Mode for Git Novices (Default for Non-Developers):**
   - Detect the user's comfort level from their prompt. When they are non-technical, new to Git, or ask in everyday words, run the wizard in **`plain` mode**; use concise technical labels (`developer` mode) when they use Git/CLI terms (`clone`, `origin`, `PR`, `repo`).
   - **Git always backs the workspace.** In `plain` mode, the AI agent runs every Git command silently under the hood and translates user-facing Stage tables into plain everyday terms—never displaying `clone`, `origin`, `upstream`, `pushurl=DISABLED`, `rehome`, `IANA`, `fixture`, `prune`, `qmd`, `agent-mcp`, `api-token`, `cron`, or `topology`.
1. **W1 — Fixed Stage Card Format (One Stage Per Turn):** Present **exactly one stage per turn** using the standardized card layout below (or native structured `ask_question` UI preserving the same fields and defaults). Accept `"기본값"` / `"default"` as a one-word confirmation of all detected defaults:
   ```markdown
   ### [Stage N/5] <Stage Title (use plain_title_ko/en in plain mode)>
   Detected: <1-line preflight summary in plain words or technical summary>

   | # | 항목 (Field) | 감지/권장 기본값 (Default) | 선택지 / 입력 안내 |
   | --- | --- | --- | --- |
   | 1 | ... | `...` | ... |

   번호별로 바꿀 항목만 답하거나, 모두 그대로 진행하려면 **"기본값" / "default"** 라고 답해주세요.
   ```
2. **W2 — Upstream Template Protection:** Keep `https://github.com/jyterencekim/hey-mgmt` as read-only `upstream` (`pushurl=DISABLED`). On a new team/personal checkout, **always** run `./hey setup rehome` so `origin` points to the team's own repository (or local Git history via `--local-only`).
3. **W3 — Stateful Wizard Machine (`init` vs `join`):** Run `./hey setup wizard --next-only --json` inside the cloned directory to resume directly from `state.next_stage_number`. If `entry_mode === "join"` (existing team repository with `is_starter_state: false`), keep `origin` pointing at the team's repo and skip Stage 1 directly to Stage 2 (`--mode join`). Advance optional or final stages via `--complete-stage <n>` or `--skip-stage <n>`.
4. **W4 — Strict Out-of-Band Secrets (Local Web UI First), Deterministic CLI & No OS Cron:** Perform all file/env mutations via `./hey setup`, `./hey connector`, `./hey cron`, and `./hey upgrade`. **Never** ask users to paste API tokens, client secrets, or keys in chat, and **never** pass raw secrets via `--set-env` in agent commands. Whenever credentials are needed, run `./hey connector secret <source> --web --json` (or `secret custom --key <ENV_KEY> --question "..." --web --json`) to open a one-time `127.0.0.1` local browser card with clear questions, issuance steps, and live verification; always show the returned `url` as a clickable fallback link in chat, wait for the user to reply `"완료"` / `"done"`, and verify boolean `credentials_ready: true` via `./hey connector secret <source> --check --json`. Never print raw `.env` secrets or configure OS `launchd`/`crontab` jobs.

---

## Stage 0 — Silent Preflight & Guided Tool Install (Before Stage 1)

Before showing Stage 1, silently check:
- `pwd` (inside an existing code repo vs workspace parent folder vs already cloned into `hey-mgmt`)
- `git --version`, `node -v` (`>= 22.5`), `pnpm -v`, `gh --version`, `gh auth status`, and `git config user.name` / `user.email`

If `git`, `node`, or `pnpm` is missing on a fresh machine:
- Explain in one friendly sentence why it is needed (e.g., *"문서 변경 이력을 자동으로 남기는 Git과 실행 도구를 컴퓨터에 한 번 설치해야 합니다. 지금 자동으로 설치해도 될까요?"*).
- After one simple confirmation, install via the OS package manager (`brew install git node pnpm gh` or `xcode-select --install` + `corepack enable` on macOS; `winget install Git.Git OpenJS.NodeJS.LTS GitHub.cli` on Windows).

---

## Stage 1/5 — Workspace Placement, Clone & GitHub Sharing Setup

*In `plain` mode:* Explain that all documents are saved in a folder on their computer with automatic Git version history ("실수로 지워도 되돌릴 수 있는 타임머신"), and offer two clear sharing choices:
1. **Desk scope & folder name:** `personal` vs `team` and folder name (default: `<team>-mgmt` or `personal-mgmt`; destination `../<folder-name>` if started inside a code repo, otherwise `./<folder-name>`).
2. **How to store & share (Git remote):**
   - **Option A — Private GitHub Team Space (Recommended for teams):**
     - If `gh` is missing or `gh auth status` is not signed in (or when joining a team repo with pending Org/Collaborator invites), **never** ask a Git novice to create SSH keys or Personal Access Tokens. Assure them a free GitHub account is enough (or **"Continue with Google"** from their invite email), install `gh` if needed, and run the low-friction onboarding helper:
       ```bash
       ./hey setup github-auth --complete [--repo <team-git-url>] --json
       ```
       This automatically copies the 8-digit device code to the clipboard (`--clipboard`), wires Git HTTPS credentials (`gh auth setup-git`), fills `git config user.name/email` from the GitHub profile/noreply email, accepts pending Organization & Collaborator invitations, and surfaces exact SAML SSO or Org OAuth approval URLs if blocked.
       Tell them plainly: *"웹 브라우저가 열렸습니다. 계정이 없다면 초대받은 회사 이메일의 'Continue with Google'로 바로 가입·로그인하신 뒤, 이미 클립보드에 복사해 둔 8자리 코드를 붙여넣기(`Cmd+V` / `Ctrl+V`)하고 초록색 승인(`Authorize`) 버튼만 눌러주세요. 팀 초대 수락과 이름·이메일 등록은 제가 자동으로 마무리합니다."*
     - Create private repo (`--create-gh <user-or-org>/<folder-name> --visibility private`, enforced private by default unless `--allow-public` is passed) or bind an existing URL (`--origin <url>`).
     - **Private & Secret Safeguards:** Team/personal repositories are always kept **Private**, `.gitignore` + `.githooks/pre-commit` + `.githooks/pre-push` (`./hey security check`) block keys/tokens/public-remote pushes locally, and members can optionally enable GitHub's free personal push protection once at `https://github.com/settings/security_analysis` (*Push protection for yourself*).
   - **Option B — Start Locally on This Computer (`--local-only`):**
     - Full Git version history works locally without a GitHub account yet. Later, whenever they want to share with teammates, they can simply say *"이제 팀원들이랑 공유하게 GitHub에 연결해줘"*.
3. **Initial teammates (optional):** Names/roles (e.g. `지민(기획), 현우(운영)`) passed via `--teammates "jimin:pm,hyunwoo:ops"` in Stage 2 so their workspaces are ready immediately.

*Execute after user reply:*
```bash
git clone https://github.com/jyterencekim/hey-mgmt.git <dest>
cd <dest>
pnpm install
./hey setup rehome --origin <url>   # or --create-gh <org/repo> --visibility private | --local-only
./hey setup wizard --json
```

---

## Stage 2/5 — Profile, Git Author Identity, Work Areas & Sibling Repos

Read defaults from `./hey setup wizard --json` (`preflight.detected_timezone`, `preflight.git_identity_configured`, `preflight.sibling_git_repos`, `stages[1]`).

Present the `[Stage 2/5]` card (`plain_fields` in `plain` mode; `fields` in `developer` mode):
1. **Your `MEMBER` ID & role:** Lowercase handle (auto-suggest if they give a Korean/full name, e.g. `지민` → `jimin`) + role label.
2. **Git Author Name & Email (`--git-name`, `--git-email`):** If `preflight.git_identity_configured === false`, ask for their display name and email (or confirm `<Name>` + `<member>@users.noreply.local` for local-only use). This guarantees `git commit` never fails with `Author identity unknown`.
3. **Language & tone:** `LANGUAGE` (`ko` | `en` | `ja` | `zh`) and `HEY_TONE` (`concise` | `balanced` | `coaching`, default: `balanced`).
4. **Disclosure policy (`--disclosure`, default `ask-sensitive`):** Explain clearly that `mgmt` is a team-public shared document interface without per-folder read locks, and ask which disclosure default to write into `workspace/<id>/profile.md`: `ask-sensitive` (default — ask first and permit case by case before recording sensitive personal info or confidential-looking details), `outcomes-only` (prompts/conversations private by default; `--consent` required), or `open`. Unpermitted notes stay in gitignored `workspace/<id>/local/`.
5. **Timezone (`--tz`):** Auto-detected from `preflight.detected_timezone` (show friendly label like `서울/한국 시간 (Asia/Seoul)` in `plain` mode).
6. **Work `areas` (`init` only):** Default `Product,Core,App,Infra,Team` (or customized plain list like `기획,운영,마케팅,Team`). Starter `lead`/`member` sample workspaces are pruned automatically (`--prune-starters`).
7. **Sibling repos (`--sync-repos-vocab`):** Only show in `plain` mode when `sibling_git_repos.length > 0`.

*Execute after user reply:*
```bash
./hey setup apply --mode init --member <id> --role "<role>" --lang <lang> --tone <tone> --disclosure <ask-sensitive|outcomes-only|open> --tz "<iana>" --git-name "<name>" --git-email "<email>" --areas "<csv>" --teammates "<id:role,...>" --prune-starters --sync-repos-vocab --json
```
*(In `join` mode, omit `--areas`, `--prune-starters`, `--sync-repos-vocab`, and `--teammates`.)*

---

## Stage 3/5 — Semantic Search & External Tool Connections (Optional)

Run `./hey connector status --json` and inspect active host MCP/plugins, then present `[Stage 3/5]` (default: skip both and start quickly):
1. **External work tools:** Skip for now (default), or choose from **Slack**, **Google Drive**, **Notion**, **Gmail**, **Confluence**, and **GitHub**. In `plain` mode, describe `--mode agent-mcp` as *"이미 AI 앱에 연결된 계정 그대로 쓰기"* and `--mode api-token` as *"연결 키로 직접 연결하기"*.
   - **Track A (`--mode agent-mcp`, recommended when host plugin exists):** `./hey connector configure <source> --mode agent-mcp --enable ... --json` → `./hey connector test <source> --json`.
   - **Track B (`--mode api-token`, Out-of-Band Local Web UI):**
     - **GitHub:** reuse `gh auth status` → `./hey connector discover github --json` → `configure github` → `test github`.
     - **Slack / Notion / Confluence / Drive:** run `./hey connector secret <source> --web --json` so a guided local browser card opens (`127.0.0.1`, including 1-click Slack Manifest JSON copy for Slack and clear questions per field). Show the returned `url` in chat as a fallback link, wait for the user to click Save & reply `"완료"` / `"done"`, then confirm `credentials_ready: true` via `./hey connector secret <source> --check --json` → `discover <source>` → `configure <source> --mode api-token ...` → `test <source>`.
     - **Gmail:** run `./hey connector secret gmail --web --json` so the user enters `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` in the browser card, then run `./hey connector oauth-url gmail --json` → `./hey connector oauth-exchange gmail --code "<code>" --json` → `test gmail`.
     - *(Headless/SSH fallback without a browser: `./hey connector secret <source>` in user's own terminal or editing `.env` directly.)*
2. **Long-doc meaning search (`qmd`):** `Skip for now (default)` vs `Enable now` (`./hey upgrade --with-optional`). In `plain` mode, describe simply as *"긴 문서를 단어가 달라도 뜻으로 찾아주는 기능 (필요할 때 나중에 켜기 가능)"*.
3. Advance wizard state: run `./hey setup wizard --complete-stage 3 --json` (or `--skip-stage 3 --json` when skipped).

---

## Stage 4/5 — Daily Auto-Sync Schedule, Global Desk Link & Surrounding Workspaces

Present `[Stage 4/5]`:
1. **Daily prep & catch-up schedule:**
   - `Session-start catch-up (default)` — *"앱을 켤 때마다 밀린 알림과 팀 변경 내용을 자동으로 정리합니다 (추가 설정 없음)"*
   - `AI Agent-Managed Schedule` — render schedules via `./hey cron render --job all --member $MEMBER --json` and register in the host agent's native scheduler (never OS `launchd`/`crontab`).
   - `Optional shared runner / cloud worker later` — see [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](docs/EXTERNAL_ACTIVITY_RUNTIME.md).
2. **Global Desk Link (`./hey setup global-link --apply --json`, recommended `Yes` in `plain` mode):**
   - Ask whether to register a non-destructive pointer in the user's global AI instructions (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.agents/AGENTS.md`) so they can talk to their work desk from **any** window without re-opening the `<team>-mgmt` folder every time.
3. **Cross-Repo Bridge wiring:** **Only** show this row when `sibling_git_repos.length > 0` (or setup was started inside a code repo). Confirm wiring `.mgmt-bridge.md` + harness pointer + `.git/info/exclude` per [`docs/CROSS_REPO_BRIDGE.md`](docs/CROSS_REPO_BRIDGE.md).
4. Advance wizard state: run `./hey setup wizard --complete-stage 4 --json` (or `--skip-stage 4 --json`).

---

## Stage 5/5 — First Git Save, Validation & Team Invite Card

1. Run `./hey validate --with-kg` and confirm `0` errors / `0` KG hard errors.
2. Mark Stage 5 complete: `./hey setup wizard --complete-stage 5 --json`.
3. In `init` mode, stage initialized files (never `.env`), commit (`git commit -m "Initialize desk workspace"`), and push (`git push -u origin main`) if `origin` is configured.
4. Output the **Completion & Team Invite Card** using `teammate_join_prompt` and `bridge_prompt` from `./hey setup status --json`:
   - **In `plain` mode:** Show folder path, save/sync mode (*"내 컴퓨터 Git 기록 + GitHub 팀 동기화"* or *"내 컴퓨터 Git 기록"*), global desk link status, validation status, and **easy teammate onboarding steps** (`teammate_join_prompt.onboarding_message_ko` / `onboarding_message_en` covering desktop AI app install, GitHub `Collaborators` invite, `Documents` folder open, and the plain-language join prompt), plus 3 sample things they can say right now (*"출근했어"*, *"오늘 회의 내용 정리해서 할 일 뽑아줘"*, *"퇴근할게"*).
   - **In `developer` mode:** Show path, `MEMBER`, `TZ`, `origin`, `upstream` (`DISABLED` pushurl), `teammate_join_prompt.ko/en`, and `bridge_prompt` (when relevant).
5. Immediately transition into `.agents/skills/desk-daily/SKILL.md` (`open` mode): run `./hey loop digest --member $MEMBER --record`, show today's starting brief, and ask what priority to start with.
