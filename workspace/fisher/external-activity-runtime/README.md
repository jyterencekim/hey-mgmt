# External Activity Runtime

> **Note:** Collector libraries in this directory power both **laptop-only execution** (`./hey activity poll <source>`, `./hey cron render`) and **optional shared runners** (GitHub Actions, Linux VM cron, or Hermes). See [`docs/EXTERNAL_ACTIVITY_RUNTIME.md`](../../../docs/EXTERNAL_ACTIVITY_RUNTIME.md) and [`docs/recipes/README.md`](../../../docs/recipes/README.md).

Collector libraries used by the `hey activity poll <source>` CLI command.

Nothing in this directory runs as a standalone daemon. Scheduling is handled either by each member's AI agent scheduler (`./hey cron render`) or, optionally, by Hermes on a shared host.

## Collectors

- `slack-collector.mjs` — polls Slack channels via Web API
- `confluence-collector.mjs` — polls Confluence pages
- `drive-collector.mjs` — polls Google Drive changes
- `github-collector.mjs` — polls GitHub activity

Drive them through `node scripts/hey.mjs activity poll <source>` (or `FISHER_ACTIVITY_BATCH_NO_GIT_SYNC=1 ./hey activity poll <source>` inside agent-managed cron turns).

## Conversational Ownership (Optional Shared Host)

When running Hermes on a shared host, free-form Slack conversation belongs to the Hermes Slack gateway and the repo-scoped `hey-mgmt` agent.

## Member Inbox Notifications

`node workspace/fisher/external-activity-runtime/inbox-slack.mjs notify` posts newly observed inbox items to
your configured Slack channel. It sends at most one message per member per run, mentions
that member, and adds Ack/Discard buttons to each item. Delivery state lives in
`.runtime/inbox-notify-state.json`; only successfully posted items are marked,
and overflow is left for the next run.

Before rollout, render the real open-inbox payload without Slack writes or
state changes:

```bash
node workspace/fisher/external-activity-runtime/inbox-slack.mjs notify --dry-run
```

The active Socket Mode owner is the Hermes Slack gateway. Its
`fisher-inbox-actions` Slack action plugin MUST route `fisher_inbox_ack` and
`fisher_inbox_discard` button actions to:

```bash
node workspace/fisher/external-activity-runtime/inbox-slack.mjs action \
  --action <ack-or-discard-from-action-value> \
  --member <member-from-action-value> \
  --item <item_id-from-action-value> \
  --actor-slack-user-id <payload.user.id>
```

The action bridge MUST use the button `value` JSON as the target and the
top-level Slack `user.id` as the actor; it MUST NOT substitute either from
message text. `lib/inbox-slack-action.mjs` is the shared parser for this
contract. The command enforces that the actor owns the addressed inbox and
rejects stale or already-processed items. The plugin source is tracked at
`plugins/fisher-inbox-actions/`; install its `__init__.py` and `plugin.yaml`
under `~/.hermes/plugins/fisher-inbox-actions/` and restart the Hermes gateway
to load a new version. After a successful Ack, it replaces only that item's
action block in the original threaded message and adds a `white_check_mark`
reaction. A failed/forbidden Ack leaves Slack untouched; an update or reaction
failure is reported ephemerally without rolling back the already-completed inbox
operation. The bot needs Slack `reactions:write` permission to add the emoji.
Return the command's `text` as an ephemeral Slack response. For full shared-runner
setup and Hermes `cron` examples, see
[`docs/recipes/hermes-shared-runner-advanced.md`](../../../docs/recipes/hermes-shared-runner-advanced.md).

## Local Testing

```bash
node --test scripts/lib/__tests__/activity.test.mjs workspace/fisher/external-activity-runtime/lib/*.test.mjs
```
