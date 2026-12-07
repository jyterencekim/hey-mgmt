# Shared AI Agent Host Recipe (Advanced): Interactive Slack Ops & Ceremonies

Use this **Advanced** recipe on top of [`hermes-basic.md`](hermes-basic.md) when your team wants interactive Slack Block Kit inbox notifications (`Ack`/`Discard`), digest moderation buttons, governed Slack write access, opt-in daily ceremony scaffolds, and remote operator gateway access.

---

## 1. Conversational Write-Safety Governance (DM vs. Channel)

Map team members in `workspace/system/config/external-activity.yml` (`collector.dm_allowlist` and `members.<id>.slack_user_id`) so Slack threads resolve to canonical `content/vocab/members.yml` identities:

- **Authenticated Member DMs:** Ordinary artifact writes inside `content/` and `workspace/` may proceed when validated by `./hey validate`.
- **Allowlisted Channels & Unmatched Senders:** Require explicit human confirmation (`Strict Confirm`) before mutating `content/` or `workspace/`.
- **Retrieval Questions:** Apply [`playbook_retrieval-protocol.md`](../../content/playbooks/playbook_retrieval-protocol.md) (`RP5`) with short 1–2 line source proofs in Slack replies.

---

## 2. Interactive Slack Inbox Notifications & Buttons

`hey-mgmt` ships [`workspace/system/external-activity-runtime/inbox-slack.mjs`](../../workspace/system/external-activity-runtime/inbox-slack.mjs) to post newly arrived `workspace/<member>/inbox/open/` items to your team's internal Slack channel with `Ack` and `Discard` buttons:

1. **Dry-run before enabling:**
   ```bash
   node workspace/system/external-activity-runtime/inbox-slack.mjs notify --dry-run
   ```
2. **Register a 2-hour `hermes cron` job (`deliver: local`, `cwd: /srv/<team>-mgmt`):**
   - Execute `git pull --rebase origin main && node workspace/system/external-activity-runtime/inbox-slack.mjs notify`.
   - Keep `.runtime/inbox-notify-state.json` untracked on the host.
3. **Wire Slack Button Callbacks:**
   - Route button actions (`Ack` / `Discard`) from your Hermes Slack action plugin (using `reactions:write` permission for checkmarks) directly to:
     ```bash
     node workspace/system/external-activity-runtime/inbox-slack.mjs action \
       --action <ack-or-discard> \
       --member <member> \
       --item <item_id> \
       --actor-slack-user-id <payload.user.id>
     ```

---

## 3. Opt-In Daily Ceremony Scaffolds

For members who opt in with `x_ceremony_cron: true` in `content/vocab/members.yml` (see [`workspace/system/ceremony-crons.md`](../../workspace/system/ceremony-crons.md)):

- **Morning Digest:** `git pull --rebase && ./hey index build && ./hey db build && ./hey loop digest --member <id> --record` (writes `<!-- system:digest:start -->` without touching `## Plan`) → commit & push `workspace/<id>/logs/`.
- **Evening Scaffold:** `./hey index build && ./hey log scaffold --member <id>` → commit & push `workspace/<id>/logs/`.
- **Team Ceremonies:** `./hey iteration prepackage` (weekly) and `./hey initiative alert` (weekdays).

---

## 4. Remote Operator Gateway Access

Keep the Hermes gateway bound to `127.0.0.1:18789` on the host. Operators can inspect `hermes status` and `hermes cron list` over an SSH tunnel or private mesh (such as Tailscale):

```bash
ssh -N -L 18789:127.0.0.1:18789 <operator>@<runner-host>
```
