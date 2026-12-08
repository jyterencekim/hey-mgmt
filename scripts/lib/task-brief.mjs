import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadManifest } from './indexer.mjs';
import { listInboxItems } from './inbox.mjs';
import { currentIteration } from './iteration.mjs';
import {
  listMemberEntries,
  resolveFocusBreadth,
  resolveMemberAlias,
  resolveSystemMember,
  shouldSurfaceSystemInbox,
} from './members.mjs';
import { computeCriticalChains, workdaysBetween } from './critical-chain.mjs';
import { buildMemberTimelineContext, formatTaskTimelineBadge, readDailyPlanAndLog } from './daily-plan.mjs';
import { rankFocusTasks } from './task-ranking.mjs';
import { formatTimeZoneLabel, resolveRepoTimezone, todayInTz } from './timezone.mjs';

export const ITERATION_CAP = 10;
export const DOING_WIP_CAP = 2;
export const SLIP_THRESHOLD = 3;
export const APPETITE_WORKDAYS = 3;

export const DIGEST_START = '<!-- hey:loop-digest:start -->';
export const DIGEST_END = '<!-- hey:loop-digest:end -->';

const OPEN_STATUSES = new Set(['plan', 'ready', 'doing', 'blocked']);

function dateOnly(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function shiftDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Determine whether a daily log contains a scheduled digest section.
 */
export function hasDigestMarker(text) {
  return String(text ?? '')
    .split('\n')
    .some((line) => line.trim() === DIGEST_START);
}

export function lastDigestDate(repoRoot, member) {
  const logDir = resolve(repoRoot, 'workspace', member, 'logs');
  if (!existsSync(logDir)) return null;
  const dates = readdirSync(logDir)
    .filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
    .sort()
    .reverse();
  for (const name of dates) {
    if (hasDigestMarker(readFileSync(resolve(logDir, name), 'utf8'))) {
      return name.slice(0, 10);
    }
  }
  return null;
}

export function checkDigestHeartbeat(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const tz = options.tz ?? resolveRepoTimezone(root, options);
  const today = dateOnly(options.today) ?? todayInTz(tz);
  const oldestAcceptable = shiftDays(today, -1);

  const stale = [];
  const optedInMembers = [];
  for (const entry of listMemberEntries(root)) {
    if (entry?.x_ceremony_cron !== true) continue;
    optedInMembers.push(entry.name);
    const last = lastDigestDate(root, entry.name);
    if (last === null) {
      stale.push({ member: entry.name, last_digest: null, days_stale: null });
    } else if (last < oldestAcceptable) {
      const days = Math.round(
        (new Date(`${today}T00:00:00Z`) - new Date(`${last}T00:00:00Z`)) / 86_400_000,
      );
      stale.push({ member: entry.name, last_digest: last, days_stale: days });
    }
  }
  return { today, oldest_acceptable: oldestAcceptable, opted_in_members: optedInMembers, stale };
}

export function formatHealthBanner({ heartbeat }) {
  const lines = [];
  if (heartbeat?.stale?.length > 0) {
    lines.push('!! NO SCHEDULED PASS ON RECORD');
    for (const row of heartbeat.stale) {
      lines.push(
        row.last_digest === null
          ? `   ${row.member}: no daily log has ever carried a digest section`
          : `   ${row.member}: last digest ${row.last_digest} (${row.days_stale}d ago, budget 1d)`,
      );
    }
    lines.push('   Treat this as the automation not reporting, rather than a day being');
    lines.push('   skipped. Check your scheduled runner or agent scheduler:');
    lines.push('   workspace/system/ceremony-crons.md (./hey cron render).');
  }
  return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * Three-layer + CONWIP health report per member:
 * - committed vs iteration cap (10)
 * - doing vs WIP cap (2)
 * - 3+ workday doing tasks needing Scope Cut
 * - Red/Amber critical-chain counts
 */
export function buildTaskHealth(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const tz = options.tz ?? resolveRepoTimezone(root, options);
  const today = dateOnly(options.today) ?? todayInTz(tz);
  const iteration = options.iteration ?? currentIteration(new Date(`${today}T12:00:00Z`));
  const manifest = loadManifest(root);
  const chains = computeCriticalChains(manifest, { today });
  const members = options.member ? [{ name: resolveMemberAlias(root, options.member) }] : listMemberEntries(root);

  const rows = [];
  for (const entry of members) {
    const mine = manifest.filter(
      (item) => item.type === 'task' && item.owner === entry.name && OPEN_STATUSES.has(item.status),
    );
    const committed = mine.filter((item) => item.iteration === iteration);
    const doing = mine.filter((item) => item.status === 'doing');
    const wipCap = resolveFocusBreadth(root, entry.name, { plane: 'work' }) || DOING_WIP_CAP;
    const planned = committed.filter((item) => item.planned_date);
    const slipped = committed.filter((item) => Number(item.slip_count ?? 0) >= SLIP_THRESHOLD);
    const appetiteChecks = doing.filter((item) => {
      const refDate = dateOnly(item.updated_at ?? item.created_at);
      const wd = refDate ? workdaysBetween(refDate, today) : null;
      return wd !== null && wd >= APPETITE_WORKDAYS;
    });

    let criticalRed = 0;
    let criticalAmber = 0;
    for (const item of mine) {
      const alert = chains.alertByTaskId.get(item.id);
      if (!alert || !alert.is_actionable_head) continue;
      if (alert.zone === 'red') criticalRed += 1;
      else if (alert.zone === 'amber') criticalAmber += 1;
    }

    rows.push({
      member: entry.name,
      committed: committed.length,
      cap: ITERATION_CAP,
      over_cap: Math.max(0, committed.length - ITERATION_CAP),
      within_cap: committed.length <= ITERATION_CAP,
      doing: doing.length,
      wip_cap: wipCap,
      over_wip: Math.max(0, doing.length - wipCap),
      appetite_checks: appetiteChecks.length,
      critical_red: criticalRed,
      critical_amber: criticalAmber,
      backlog: mine.length - committed.length,
      planned_coverage: committed.length === 0 ? null : planned.length / committed.length,
      slipped_at_threshold: slipped.length,
    });
  }

  rows.sort((a, b) => b.committed - a.committed || b.doing - a.doing || a.member.localeCompare(b.member));
  return {
    today,
    iteration,
    cap: ITERATION_CAP,
    wip_cap: DOING_WIP_CAP,
    rows: rows.filter((row) => row.committed > 0 || row.backlog > 0 || row.doing > 0),
  };
}

export const buildBacklogHealth = buildTaskHealth;

/**
 * v3 Pull Brief (`Now <= 2`, `Must-Pull / Risk`, `Next 3`, `Inbox`).
 * Pure read-only projection over canonical `content/tasks/`, `workspace/<member>/logs/`, and `inbox/`.
 */
export function buildTaskBrief(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const member = options.member ? resolveMemberAlias(root, options.member) : null;
  const tz = options.tz ?? resolveRepoTimezone(root, options);
  const today = dateOnly(options.today) ?? todayInTz(tz);
  const iter = options.iteration ?? currentIteration(new Date(`${today}T12:00:00Z`));
  const nextLimit = Number(options.limit ?? 3);

  const manifest = loadManifest(root);
  const chains = computeCriticalChains(manifest, { today });
  const timelineCtx = member ? buildMemberTimelineContext(root, { member, today, iteration: iter, manifest }) : null;

  const myOpen = manifest
    .filter((item) => item.type === 'task' && OPEN_STATUSES.has(item.status))
    .filter((item) => !member || item.owner === member);

  const enrichBriefTask = (item) => {
    const rich = timelineCtx ? timelineCtx.enrich_task(item) : null;
    const alert = chains.alertByTaskId.get(item.id) ?? null;
    const openBlockers = chains.dag.blockersById.get(item.id) ?? [];
    const updatedDate = dateOnly(item.updated_at ?? item.created_at);
    const doingWorkdays = item.status === 'doing' && updatedDate ? workdaysBetween(updatedDate, today) : null;
    return {
      id: item.id,
      title: item.title,
      status: item.status,
      owner: item.owner ?? null,
      priority: item.priority ?? null,
      due_date: dateOnly(item.due_date),
      iteration: item.iteration ?? null,
      planned_date: dateOnly(item.planned_date),
      path: item.path,
      doing_workdays: doingWorkdays,
      appetite_check: doingWorkdays !== null && doingWorkdays >= APPETITE_WORKDAYS,
      timeline_badge: rich ? formatTaskTimelineBadge(rich, today, { lang: 'en', includeInitiative: true }) || null : null,
      chain_alert: alert,
      open_blockers: openBlockers,
    };
  };

  const wipCap = member ? resolveFocusBreadth(root, member, { plane: 'work' }) : DOING_WIP_CAP;
  const nowTasks = myOpen
    .filter((item) => item.status === 'doing')
    .sort((a, b) => (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99') || a.id.localeCompare(b.id))
    .map(enrichBriefTask);

  const nowIds = new Set(nowTasks.map((t) => t.id));

  // Actionable Red/Amber critical-chain heads owned by member (not already doing)
  const mustPullHeads = myOpen
    .filter((item) => !nowIds.has(item.id))
    .map(enrichBriefTask)
    .filter((t) => t.chain_alert && t.chain_alert.is_actionable_head && t.chain_alert.zone !== 'green')
    .sort((a, b) => {
      const zr = (z) => (z === 'red' ? 0 : 1);
      return zr(a.chain_alert.zone) - zr(b.chain_alert.zone)
        || Number(a.chain_alert.routine_anchor) - Number(b.chain_alert.routine_anchor)
        || a.chain_alert.workdays_left - b.chain_alert.workdays_left
        || a.id.localeCompare(b.id);
    });

  const mustPullHeadIds = new Set(mustPullHeads.map((t) => t.id));

  // Blocked or overdue tasks not already surfaced as actionable heads
  const blockedOrOverdue = myOpen
    .filter((item) => !mustPullHeadIds.has(item.id))
    .map(enrichBriefTask)
    .filter((t) => t.status === 'blocked' || t.open_blockers.length > 0 || (t.due_date && t.due_date < today))
    .sort((a, b) => (a.due_date ?? '9999-99-99').localeCompare(b.due_date ?? '9999-99-99') || a.id.localeCompare(b.id));

  const crossOwnerRisks = chains.crossOwnerRisks.filter(
    (r) => !member || r.head_owner === member || r.anchor_owner === member,
  );
  const cycles = chains.cycles.filter(
    (cycle) => !member || cycle.some((id) => chains.dag.openById.get(id)?.owner === member),
  );

  // Next 3: unblocked ready tasks (preferring current iteration, excluding Now & Must-Pull heads)
  const readyCandidates = myOpen.filter(
    (item) =>
      item.status === 'ready'
      && !nowIds.has(item.id)
      && !mustPullHeadIds.has(item.id)
      && (chains.dag.blockersById.get(item.id)?.length ?? 0) === 0,
  );
  const currentIterReady = readyCandidates.filter((t) => t.iteration === iter);
  const poolForNext = currentIterReady.length > 0 ? currentIterReady : readyCandidates;
  const rankedNext = rankFocusTasks({
    tasks: poolForNext,
    today,
    member,
    includeBlocked: false,
    chainAlertById: chains.alertByTaskId,
    limit: nextLimit,
  }).map(({ task, reasons }) => ({ ...enrichBriefTask(task), reasons }));

  const dailyPlan = member ? readDailyPlanAndLog(root, member, today) : null;

  const inboxOpen = member
    ? listInboxItems({ repoRoot: root, workspace: member, status: 'open', includeAll: false })
    : [];
  const systemInboxMember = resolveSystemMember(root);
  const systemInboxOpen = shouldSurfaceSystemInbox(root, member)
    ? listInboxItems({ repoRoot: root, workspace: systemInboxMember, status: 'open', includeAll: false })
    : [];

  return {
    generated_at: new Date().toISOString(),
    member,
    tz,
    today,
    iteration: iter,
    now: {
      tasks: nowTasks,
      count: nowTasks.length,
      wip_cap: wipCap,
      over_wip: Math.max(0, nowTasks.length - wipCap),
    },
    must_pull: {
      heads: mustPullHeads,
      blocked_or_overdue: blockedOrOverdue,
      cross_owner_risks: crossOwnerRisks,
      cycles,
    },
    next: {
      tasks: rankedNext,
      today_plan: dailyPlan?.open_plan_items ?? [],
    },
    inbox: {
      open: inboxOpen,
      system_member: systemInboxMember,
      system_open: systemInboxOpen,
    },
  };
}

export const buildLoopBrief = buildTaskBrief;

export function formatTaskBrief(brief) {
  const lines = [];
  const who = brief.member ? ` for ${brief.member}` : '';
  lines.push('', `Task brief${who} — ${brief.today} (${brief.iteration})`, '');

  lines.push(`Now (${brief.now.count}/${brief.now.wip_cap}${brief.now.over_wip > 0 ? ` — OVER WIP by ${brief.now.over_wip}` : ''})`);
  if (brief.now.tasks.length === 0) {
    lines.push('  (empty — pull 1 from Must-Pull or Next)');
  } else {
    for (const t of brief.now.tasks) {
      const scopeHint = t.appetite_check ? ` [Scope-Cut check: ${t.doing_workdays}d in doing]` : '';
      const badge = t.timeline_badge ? ` · ${t.timeline_badge}` : '';
      lines.push(`  - ${t.title} (${t.id}${badge}${scopeHint})`);
    }
  }
  lines.push('');

  const mpCount = brief.must_pull.heads.length + brief.must_pull.blocked_or_overdue.length + brief.must_pull.cross_owner_risks.length + brief.must_pull.cycles.length;
  lines.push(`Must-Pull / Risk (${mpCount})`);
  for (const t of brief.must_pull.heads) {
    const a = t.chain_alert;
    const tag = a.zone === 'red' ? 'RED' : 'AMBER';
    const routineNote = a.routine_anchor ? ' [routine]' : '';
    lines.push(`  - [${tag}${routineNote}] ${t.title} (${t.id} → ${a.anchor_id}, d=${a.workdays_left}, k=${a.chain_depth})`);
  }
  for (const t of brief.must_pull.blocked_or_overdue) {
    const dueStr = t.due_date ? `due ${t.due_date}` : 'blocked';
    const blkStr = t.open_blockers.length > 0 ? `, waiting on ${t.open_blockers.join(', ')}` : '';
    lines.push(`  - [RISK] ${t.title} (${t.id}, ${dueStr}${blkStr})`);
  }
  for (const r of brief.must_pull.cross_owner_risks) {
    lines.push(`  - [CROSS-OWNER ${r.zone.toUpperCase()}] ${r.head_title} (${r.head_id}, ${r.head_owner}) → ${r.anchor_title} (${r.anchor_id}, ${r.anchor_owner}, due ${r.due_date})`);
  }
  for (const c of brief.must_pull.cycles) {
    lines.push(`  - [CYCLE] ${c.join(' -> ')}`);
  }
  if (mpCount === 0) {
    lines.push('  (none)');
  }
  lines.push('');

  lines.push(`Next ${brief.next.tasks.length}`);
  if (brief.next.tasks.length === 0) {
    lines.push('  (no unblocked ready tasks)');
  } else {
    for (const t of brief.next.tasks) {
      const badge = t.timeline_badge ? ` · ${t.timeline_badge}` : '';
      lines.push(`  - ${t.title} (${t.id}, ${t.priority ?? 'none'}${badge})`);
    }
  }
  if (brief.next.today_plan.length > 0) {
    lines.push('  Today ## Plan:');
    for (const p of brief.next.today_plan) {
      lines.push(`    - [ ] ${p.text}`);
    }
  }
  lines.push('');

  lines.push(`Inbox (${brief.inbox.open.length}${brief.inbox.system_open.length > 0 ? ` + ${brief.inbox.system_open.length} ${brief.inbox.system_member}` : ''})`);
  for (const item of brief.inbox.open.slice(0, 5)) {
    const from = item.metadata?.x_from ? ` from ${item.metadata.x_from}` : '';
    lines.push(`  - ${item.title} (${item.id}${from})`);
  }
  if (brief.inbox.open.length === 0 && brief.inbox.system_open.length === 0) {
    lines.push('  (empty)');
  }
  lines.push('');
  return lines.join('\n');
}

export const formatLoopBrief = formatTaskBrief;

export function buildDailyDigest(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const tz = options.tz ?? resolveRepoTimezone(root, options);
  const today = dateOnly(options.today) ?? todayInTz(tz);
  const brief = buildTaskBrief(root, { ...options, today, tz });
  const tzLabel = formatTimeZoneLabel(new Date(), tz);
  return {
    generated_at: new Date().toISOString(),
    member: brief.member,
    tz,
    timezone: tz,
    tz_label: tzLabel,
    today,
    brief,
  };
}

export const buildLoopDigest = buildDailyDigest;

export function formatDailyDigest(digest) {
  const heading = `### Daily Digest (${digest.today}${digest.tz_label ? ` ${digest.tz_label}` : ''})`;
  const body = formatTaskBrief(digest.brief).trim();
  return `${heading}\n\n${body}\n`;
}

export const formatLoopDigest = formatDailyDigest;

export function buildDigestLogSection(digest) {
  const body = formatDailyDigest(digest).trimEnd();
  return `${DIGEST_START}\n${body}\n${DIGEST_END}`;
}

export function recordDailyDigest(repoRoot, digest) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!digest?.member) throw new Error('recordDailyDigest requires digest.member');
  const logDir = resolve(root, 'workspace', digest.member, 'logs');
  mkdirSync(logDir, { recursive: true });
  const logPath = resolve(logDir, `${digest.today}.md`);
  const section = buildDigestLogSection(digest);

  if (!existsSync(logPath)) {
    const initial = [
      `# ${digest.today}`,
      '',
      '## Plan',
      '',
      section,
      '',
      '## Log',
      '<!-- Time-stamped entries in KST. Format: "- HH:MM — description" -->',
      '',
    ].join('\n');
    writeFileSync(logPath, initial, 'utf8');
  } else {
    const raw = readFileSync(logPath, 'utf8');
    const startIdx = raw.indexOf(DIGEST_START);
    const endIdx = raw.indexOf(DIGEST_END);
    let next;
    if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
      next = `${raw.slice(0, startIdx)}${section}${raw.slice(endIdx + DIGEST_END.length)}`;
    } else {
      const sep = raw.endsWith('\n') ? '\n' : '\n\n';
      next = `${raw}${sep}${section}\n`;
    }
    writeFileSync(logPath, next, 'utf8');
  }

  return { log_path: `workspace/${digest.member}/logs/${digest.today}.md` };
}

export const recordLoopDigest = recordDailyDigest;
