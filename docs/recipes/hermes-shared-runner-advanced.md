# Shared Runner Recipe (Advanced): Built-in Hermes Adapter

Use this **Advanced** recipe when your team wants a 24/7 conversational Slack assistant (`@<your-bot>`), AI-driven candidate classification & reflection, scheduled ceremony digests, and interactive Slack inbox buttons (`Ack` / `Discard` / `Reject` / `Revoke`).

`hey-mgmt` already ships with built-in Hermes integration hooks — teams can enable them on any Linux VM, cloud instance, Docker container, or always-on mini server.

---

## 1. Built-in Hermes Adapter Touchpoints in `hey-mgmt`

| Component | Path | Purpose |
| --- | --- | --- |
| Gateway LLM Client | [`scripts/lib/hermes-client.mjs`](../../scripts/lib/hermes-client.mjs) | Calls `HERMES_BASE_URL` (default `http://localhost:18789`), authenticating via `HERMES_AUTH_TOKEN` or `~/.hermes/hermes.json` (`gateway.auth.token`), using `HERMES_MODEL` and `HERMES_BACKEND_MODEL` |
| Cron Token Loader | [`workspace/fisher/external-activity-runtime/lib/config.mjs`](../../workspace/fisher/external-activity-runtime/lib/config.mjs) | `loadHermesSlackToken()` loads `SLACK_BOT_TOKEN` from `~/.hermes/.env` for cron subprocesses without importing unrelated gateway secrets |
| Cron Renderer | [`scripts/lib/desk-cron.mjs`](../../scripts/lib/desk-cron.mjs) | `./hey cron render --job all --json` emits `hermes cron` registration guidance alongside desktop agent examples |
| Slack Inbox Notifier | [`workspace/fisher/external-activity-runtime/inbox-slack.mjs`](../../workspace/fisher/external-activity-runtime/inbox-slack.mjs) | Posts per-member Block Kit inbox notifications (`notify`, `notify --dry-run`) and processes button callbacks (`action`) |

---

## 2. Host Preparation & Workspace Setup

On your always-on runner host (Linux VM, container, or mini server):

1. Install **Git**, **Node.js** `>= 22.5`, **pnpm** `>= 10`, and **Hermes** (`hermes` CLI & gateway).
2. Clone your team's management repository and install dependencies:
   ```bash
   git clone <your-team-mgmt-git-url> /srv/<team>-mgmt
   cd /srv/<team>-mgmt
   pnpm install
   ```
3. Configure Git author identity and push credentials on the host (`git config user.name "<bot-name>"`, `git config user.email "<bot-email>"`).
4. Place runtime secrets (`SLACK_BOT_TOKEN`, `ATLASSIAN_*`, `NOTION_TOKEN`, etc.) in `~/.hermes/.env` so they stay outside Git.

---

## 3. Bind the Repo-Scoped Slack Agent & Write Safety Rules

In your Hermes gateway configuration:

- Bind Slack ingress (DMs + allowlisted channels via `groupPolicy: allowlist`, e.g. `C0123456789`) to a repo-scoped agent pointing at `/srv/<team>-mgmt`.
- Map team members in `workspace/fisher/config/external-activity.yml` (`collector.dm_allowlist` and `members.<id>.slack_user_id`) so Slack threads resolve to canonical `content/vocab/members.yml` IDs.
- Apply clear write boundaries:
  - **Authenticated team member DMs:** ordinary updates inside `content/` and `workspace/` may proceed with `./hey validate`.
  - **Shared channels & unmatched senders:** require explicit human confirmation before writing artifacts.
  - **Retrieval questions:** follow [`playbook_retrieval-protocol.md`](../../content/playbooks/playbook_retrieval-protocol.md) (`RP5`) with short 1–2 line source proofs.

---

## 4. Register Scheduled Jobs in `hermes cron`

Generate stateless prompts and cron expressions with:

```bash
./hey cron render --job all --member "<member-id>" --json
```

Typical jobs to register in `hermes cron` (`deliver: local`, `cwd: /srv/<team>-mgmt`):

1. **`activity-sync` (every 30–120m):**
   - `git pull --rebase origin main`
   - `FISHER_ACTIVITY_BATCH_NO_GIT_SYNC=1 ./hey activity poll <source>` for enabled sources
   - `./hey activity prepare-candidates` → classify (`match`/`distill`/`skip`) + reflect (`promote`/`observe`/`filter`) → `./hey activity finalize-reflections --data '{...}'`
   - `./hey validate`, scoped `git commit`, and `git push origin main`
2. **`member-inbox-notify` (every 2h):**
   - Preview first with `node workspace/fisher/external-activity-runtime/inbox-slack.mjs notify --dry-run`.
   - Schedule: `git pull --rebase origin main && node workspace/fisher/external-activity-runtime/inbox-slack.mjs notify` (never commit `.runtime/`).
   - Route Slack `Ack` / `Discard` button callbacks to `node workspace/fisher/external-activity-runtime/inbox-slack.mjs action --action <ack|discard> --member <member> --item <item_id> --actor-slack-user-id <user_id>`.
3. **`auto-compact-knowledge` (daily):**
   - Run `node scripts/hey.mjs activity auto-compact-knowledge` to compact `workspace/fisher/knowledge/*.jsonl` when policy thresholds are met.
4. **Optional Ceremony Scaffolds:**
   - For members opted in via `x_ceremony_cron: true` in `content/vocab/members.yml`, run `./hey loop digest --member <id> --record` in the morning and `./hey log scaffold --member <id>` in the evening.

---

## 5. Remote Operator Access (Optional)

Keep the Hermes gateway bound to `127.0.0.1:18789` on the runner host. Operators can inspect status (`hermes status`, `hermes cron list`) over an SSH tunnel or private mesh (such as Tailscale):

```bash
ssh -N -L 18789:127.0.0.1:18789 <operator>@<runner-host>
```
