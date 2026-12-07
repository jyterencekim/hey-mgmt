# Ceremony Crons (Optional Scheduled Pipeline)

Reference runbook for running scheduled ceremony jobs (`loop digest`, `log scaffold`, `iteration prepackage`, `initiative alert`) via your desktop AI agent scheduler (`./hey cron render --job all --json`) or an optional always-on AI agent host (see [`docs/recipes/hermes-advanced.md`](../../docs/recipes/hermes-advanced.md)).

## Boundary

The background runner sets the table; the member commits to the plan. All ceremony commands are mechanical projections — no judgment, no archiving, no reflections. The only canonical writes are due-packet surfaced-markers (`loop digest --record`) and the marker-scoped `## Auto scaffold` section (`log scaffold`). `workspace/<member>/logs/` is the sole repo-managed daily record.

## Opt-in

Per-member jobs run only for members with `x_ceremony_cron: true` in `content/vocab/members.yml`. `iteration prepackage` is team-level and runs while at least one member is opted in.

## Standard Jobs

- **Morning digest (`loop digest --member <id> --record`):** Pulls `main`, rebuilds index/db, writes `<!-- system:digest:start --> ... <!-- system:digest:end -->` in `workspace/<id>/logs/YYYY-MM-DD.md` without writing `## Plan`, commits, and pushes.
- **Evening scaffold (`log scaffold --member <id>`):** Captures today's commits, agent runs, and touched tasks inside `<!-- system:scaffold:start --> ... <!-- system:scaffold:end -->`.
- **Iteration prepackage (`./hey iteration prepackage`):** Prepares weekly iteration rollover when configured.
- **Initiative alerts (`./hey initiative alert`):** Surfaces stale or missing kickoff/deadline fields on active initiatives.

To generate stateless schedules and prompts for your own AI agent scheduler or shared runner, run:

```bash
./hey cron render --job all --member "$MEMBER" --json
```
