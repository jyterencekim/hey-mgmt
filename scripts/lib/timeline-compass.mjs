import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { loadManifest } from './indexer.mjs';
import { currentIteration, iterationWeekRange } from './iteration.mjs';
import { parseEnvFile } from './desk-setup.mjs';

const OPEN_TASK_STATUSES = new Set(['plan', 'ready', 'doing', 'blocked']);
const COMMITTED_TASK_STATUSES = new Set(['ready', 'doing', 'blocked']);
const TERMINAL_STATUSES = new Set(['done', 'archived', 'cancelled']);

export const DEFAULT_ANCHOR_BREADTH = 2;
export const DEFAULT_DRIFT_TURN_THRESHOLD = 3;
export const DEFAULT_DRIFT_WINDOW_MINUTES = 90;
export const DEFAULT_COMPASS_COOLDOWN_MINUTES = 120;

function dateOnly(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

export function resolveTimeZone(repoRoot = null) {
  const envTz = process.env.HEY_TZ || process.env.TZ;
  if (envTz && String(envTz).trim()) return String(envTz).trim();
  if (repoRoot) {
    try {
      const dotEnv = parseEnvFile(resolve(repoRoot, '.env'));
      if (dotEnv?.TZ && String(dotEnv.TZ).trim()) return String(dotEnv.TZ).trim();
    } catch {
      // Ignore missing or unreadable .env
    }
  }
  return 'Asia/Seoul';
}

export function kstNowParts(nowInput = null, overrideDate = null, timeZone = resolveTimeZone()) {
  const dateObj = nowInput ? new Date(nowInput) : new Date();
  const safeDate = Number.isNaN(dateObj.getTime()) ? new Date() : dateObj;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(safeDate);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hh = map.hour === '24' ? '00' : map.hour;
  const mm = map.minute;
  return {
    iso: safeDate.toISOString(),
    ms: safeDate.getTime(),
    date: overrideDate ?? `${map.year}-${map.month}-${map.day}`,
    time: `${hh}:${mm}`,
    minutes: Number(hh) * 60 + Number(mm),
  };
}

export function daysUntilDate(todayIso, targetIso) {
  const t0 = dateOnly(todayIso);
  const t1 = dateOnly(targetIso);
  if (!t0 || !t1) return null;
  const a = Date.parse(`${t0}T00:00:00.000Z`);
  const b = Date.parse(`${t1}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

export function formatDDayBadge(todayIso, targetIso, { lang = 'ko' } = {}) {
  const diff = daysUntilDate(todayIso, targetIso);
  if (diff === null) return null;
  const isKo = String(lang ?? 'ko').toLowerCase().startsWith('ko');
  if (diff === 0) return 'D-Day';
  if (diff > 0) return `D-${diff}`;
  return isKo ? `D+${Math.abs(diff)} 초과` : `D+${Math.abs(diff)} overdue`;
}

export function shortMonthDay(dateIso, todayIso = null) {
  const clean = dateOnly(dateIso);
  if (!clean) return null;
  const year = todayIso ? String(todayIso).slice(0, 4) : null;
  if (year && clean.startsWith(`${year}-`)) {
    return clean.slice(5);
  }
  return clean;
}

function truncateClean(text, maxLen = 68) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function extractTaskIds(text) {
  const raw = String(text ?? '');
  const matches = raw.match(/\btask_[a-z0-9_-]+\b/gi) ?? [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

function extractInitiativeIds(text) {
  const raw = String(text ?? '');
  const matches = raw.match(/\binitiative_[a-z0-9_-]+\b/gi) ?? [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

function extractMeaningfulTokens(text) {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/`[^`]+`/g, ' ')
    .replace(/[^\p{L}\p{N}\s_-]+/gu, ' ');
  const stop = new Set([
    'task', 'plan', 'today', 'done', 'ready', 'doing', 'update', 'check', 'fix', 'add',
    '오늘', '이번', '작업', '확인', '수정', '반영', '구현', '검토', '정리', '완료', '진행', '요청', '추가',
  ]);
  return [...new Set(
    cleaned
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !stop.has(t) && !/^\d+$/.test(t))
  )];
}

/**
 * Parse `## Plan` and `## Log` entries from `workspace/<member>/logs/YYYY-MM-DD.md`.
 */
export function readDailyPlanAndLog(repoRoot, member, dateIso) {
  const root = resolve(repoRoot ?? process.cwd());
  const date = dateOnly(dateIso) ?? kstNowParts(null, null, resolveTimeZone(root)).date;
  const relPath = `workspace/${member}/logs/${date}.md`;
  const absPath = resolve(root, relPath);

  if (!existsSync(absPath)) {
    return {
      exists: false,
      path: relPath,
      abs_path: absPath,
      plan_items: [],
      open_plan_items: [],
      done_plan_items: [],
      log_entries: [],
      snap_entries: [],
    };
  }

  const raw = readFileSync(absPath, 'utf8');
  const lines = raw.split('\n');
  const planItems = [];
  const logEntries = [];
  const snapEntries = [];

  let section = null;
  let inComment = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (/^##\s+Plan\s*$/i.test(trimmed)) {
      section = 'plan';
      continue;
    }
    if (/^##\s+Log\s*$/i.test(trimmed)) {
      section = 'log';
      continue;
    }
    if (/^##\s+/.test(trimmed) || /^<!--\s*(?:system:|external-activity:)/i.test(trimmed)) {
      section = null;
      continue;
    }

    if (trimmed.startsWith('<!--') && !trimmed.includes('-->')) {
      inComment = true;
      continue;
    }
    if (inComment) {
      if (trimmed.includes('-->')) inComment = false;
      continue;
    }
    if (!trimmed || trimmed.startsWith('<!--')) continue;

    if (section === 'plan') {
      const checkMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+)$/);
      if (checkMatch) {
        const done = checkMatch[1].toLowerCase() === 'x';
        const text = checkMatch[2].trim();
        planItems.push({
          line_index: idx,
          done,
          text,
          task_ids: extractTaskIds(text),
          initiative_ids: extractInitiativeIds(text),
        });
        continue;
      }
      const plainBullet = line.match(/^\s*[-*]\s+(.+)$/);
      if (plainBullet) {
        const text = plainBullet[1].trim();
        planItems.push({
          line_index: idx,
          done: false,
          text,
          task_ids: extractTaskIds(text),
          initiative_ids: extractInitiativeIds(text),
        });
      }
    } else if (section === 'log') {
      const bulletMatch = line.match(/^-\s+(?:(\d{2}):(\d{2})\s+—\s+)?(.+)$/);
      if (bulletMatch) {
        const hh = bulletMatch[1] ?? null;
        const mm = bulletMatch[2] ?? null;
        const body = bulletMatch[3].replace(/^Snap:\s+/, '').trim();
        const entry = {
          line_index: idx,
          time: hh && mm ? `${hh}:${mm}` : null,
          minutes: hh && mm ? Number(hh) * 60 + Number(mm) : null,
          body,
          is_snap: Boolean(hh && mm),
          task_ids: extractTaskIds(body),
          initiative_ids: extractInitiativeIds(body),
        };
        logEntries.push(entry);
        if (entry.is_snap) snapEntries.push(entry);
      }
    }
  }

  return {
    exists: true,
    path: relPath,
    abs_path: absPath,
    plan_items: planItems,
    open_plan_items: planItems.filter((p) => !p.done),
    done_plan_items: planItems.filter((p) => p.done),
    log_entries: logEntries,
    snap_entries: snapEntries,
  };
}

function formatPlanEntryInput(rawItem, manifestById) {
  const trimmed = String(rawItem ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/^[-*]\s*(?:\[[ xX]\]\s*)?/, '').trim();
  if (!cleaned) return null;

  if (/^task_[a-z0-9_-]+$/i.test(cleaned)) {
    const task = manifestById?.get(cleaned.toLowerCase()) ?? manifestById?.get(cleaned);
    if (task) {
      return `${task.title} (\`${task.id}\`)`;
    }
    return `\`${cleaned}\``;
  }
  return cleaned;
}

/**
 * Low-friction `## Plan` mutator in `workspace/<member>/logs/YYYY-MM-DD.md`.
 * Never mutates `content/tasks/` so ad-hoc and tracked items work identically without conflicts.
 */
export function mutateDailyPlan(
  repoRoot,
  { member, today = null, add = [], replace = [], done = [], manifest = null } = {}
) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!member) throw new Error('mutateDailyPlan requires member');
  const timeZone = resolveTimeZone(root);
  const date = dateOnly(today) ?? kstNowParts(null, null, timeZone).date;
  const relPath = `workspace/${member}/logs/${date}.md`;
  const absPath = resolve(root, relPath);
  mkdirSync(dirname(absPath), { recursive: true });

  const addList = (Array.isArray(add) ? add : [add]).map((s) => String(s ?? '').trim()).filter(Boolean);
  const replaceList = (Array.isArray(replace) ? replace : [replace]).map((s) => String(s ?? '').trim()).filter(Boolean);
  const doneList = (Array.isArray(done) ? done : [done]).map((s) => String(s ?? '').trim()).filter(Boolean);

  if (addList.length === 0 && replaceList.length === 0 && doneList.length === 0) {
    return { changed: false, path: relPath, plan: readDailyPlanAndLog(root, member, date) };
  }

  const needsManifest = [...addList, ...replaceList].some((v) => /^task_[a-z0-9_-]+$/i.test(v));
  const resolvedManifest = manifest ?? (needsManifest ? loadManifest(root) : []);
  const manifestById = new Map((resolvedManifest ?? []).map((item) => [item.id, item]));

  if (!existsSync(absPath)) {
    const initial = [`# ${date}`, '', '## Plan', '', '## Log', `<!-- Time-stamped entries (${timeZone}). Format: "- HH:MM — description" -->`, ''];
    writeFileSync(absPath, initial.join('\n'), 'utf8');
  }

  const raw = readFileSync(absPath, 'utf8');
  const lines = raw.split('\n');
  let planIdx = lines.findIndex((l) => /^##\s+Plan\s*$/i.test(l.trim()));

  if (planIdx === -1) {
    const titleIdx = lines.findIndex((l) => /^#\s+/.test(l.trim()));
    const insertAt = titleIdx !== -1 ? titleIdx + 1 : 0;
    lines.splice(insertAt, 0, '', '## Plan', '');
    planIdx = lines.findIndex((l) => /^##\s+Plan\s*$/i.test(l.trim()));
  }

  let planEndIdx = lines.length;
  for (let i = planIdx + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^##\s+/.test(trimmed) || /^<!--\s*(?:system:|external-activity:)/i.test(trimmed)) {
      planEndIdx = i;
      break;
    }
  }

  let sectionLines = lines.slice(planIdx + 1, planEndIdx);
  let changed = false;

  // 1. Mark matching items done (`- [ ]` -> `- [x]`)
  if (doneList.length > 0) {
    sectionLines = sectionLines.map((line) => {
      if (!/^\s*[-*]\s+\[\s\]\s+/.test(line)) return line;
      const lower = line.toLowerCase();
      const hit = doneList.some((needle) => lower.includes(needle.toLowerCase()));
      if (!hit) return line;
      changed = true;
      return line.replace(/^(\s*[-*]\s+)\[\s\](\s+)/, '$1[x]$2');
    });
  }

  // 2. Replace open `- [ ]` items while preserving already completed `- [x]` items and comments
  if (replaceList.length > 0) {
    const kept = sectionLines.filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/^\s*[-*]\s+\[[xX]\]\s+/.test(line)) return true;
      if (trimmed.startsWith('<!--')) return true;
      return false;
    });
    for (const rawItem of replaceList) {
      const formatted = formatPlanEntryInput(rawItem, manifestById);
      if (!formatted) continue;
      kept.push(`- [ ] ${formatted}`);
    }
    sectionLines = kept;
    changed = true;
  }

  // 3. Append new `- [ ]` items (deduplicating against existing items)
  if (addList.length > 0) {
    const existingLower = new Set(
      sectionLines
        .map((l) => l.replace(/^\s*[-*]\s*(?:\[[ xX]\]\s*)?/, '').trim().toLowerCase())
        .filter(Boolean)
    );
    const trimmedSection = [...sectionLines];
    while (trimmedSection.length > 0 && trimmedSection.at(-1).trim() === '') {
      trimmedSection.pop();
    }
    for (const rawItem of addList) {
      const formatted = formatPlanEntryInput(rawItem, manifestById);
      if (!formatted) continue;
      const taskIds = extractTaskIds(formatted);
      const duplicateByTaskId = taskIds.length > 0 && trimmedSection.some((line) =>
        taskIds.some((tid) => line.toLowerCase().includes(tid))
      );
      if (existingLower.has(formatted.toLowerCase()) || duplicateByTaskId) continue;
      trimmedSection.push(`- [ ] ${formatted}`);
      existingLower.add(formatted.toLowerCase());
      changed = true;
    }
    sectionLines = trimmedSection;
  }

  if (changed) {
    const cleanSection = [...sectionLines];
    while (cleanSection.length > 0 && cleanSection[0].trim() === '') cleanSection.shift();
    while (cleanSection.length > 0 && cleanSection.at(-1).trim() === '') cleanSection.pop();
    const updatedLines = [
      ...lines.slice(0, planIdx + 1),
      ...(cleanSection.length > 0 ? [...cleanSection, ''] : ['']),
      ...lines.slice(planEndIdx),
    ];
    writeFileSync(absPath, `${updatedLines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
  }

  return {
    changed,
    path: relPath,
    plan: readDailyPlanAndLog(root, member, date),
  };
}

/**
 * Build Goal <- Initiative (with timeline_start..end & D-day) <- Task context for a member.
 */
export function buildMemberTimelineContext(
  repoRoot,
  { member, today = null, iteration = null, manifest = null, breadth = DEFAULT_ANCHOR_BREADTH } = {}
) {
  const root = resolve(repoRoot ?? process.cwd());
  const todayStr = dateOnly(today) ?? kstNowParts(null, null, resolveTimeZone(root)).date;
  const iter = iteration ?? currentIteration(new Date(`${todayStr}T12:00:00+09:00`));
  const weekRange = iterationWeekRange(iter);
  const weekEnd = weekRange?.end ?? null;
  const items = manifest ?? loadManifest(root);
  const byId = new Map(items.map((item) => [item.id, item]));

  const taskToInitIds = new Map();
  const initToTaskIds = new Map();
  const initToGoalIds = new Map();

  const linkTaskInit = (taskId, initId) => {
    if (!taskId || !initId) return;
    if (!taskToInitIds.has(taskId)) taskToInitIds.set(taskId, new Set());
    taskToInitIds.get(taskId).add(initId);
    if (!initToTaskIds.has(initId)) initToTaskIds.set(initId, new Set());
    initToTaskIds.get(initId).add(taskId);
  };

  for (const item of items) {
    if (item.type === 'task') {
      for (const rel of item.relations_out ?? []) {
        if (byId.get(rel.target)?.type === 'initiative') {
          linkTaskInit(item.id, rel.target);
        }
      }
    } else if (item.type === 'initiative') {
      for (const baseId of item.baseline_tasks ?? []) {
        if (byId.get(baseId)?.type === 'task') linkTaskInit(baseId, item.id);
      }
      for (const rel of item.relations_out ?? []) {
        const target = byId.get(rel.target);
        if (target?.type === 'task') linkTaskInit(target.id, item.id);
        else if (target?.type === 'goal') {
          if (!initToGoalIds.has(item.id)) initToGoalIds.set(item.id, new Set());
          initToGoalIds.get(item.id).add(target.id);
        }
      }
    } else if (item.type === 'goal') {
      for (const rel of item.relations_out ?? []) {
        if (byId.get(rel.target)?.type === 'initiative') {
          if (!initToGoalIds.has(rel.target)) initToGoalIds.set(rel.target, new Set());
          initToGoalIds.get(rel.target).add(item.id);
        }
      }
    }
  }

  const enrichInitiative = (init) => {
    if (!init || init.type !== 'initiative') return null;
    const timelineStart = dateOnly(init.timeline_start);
    const timelineEnd = dateOnly(init.timeline_end);
    const dDay = timelineEnd ? daysUntilDate(todayStr, timelineEnd) : null;
    const taskIds = [...(initToTaskIds.get(init.id) ?? [])];
    const childTasks = taskIds.map((id) => byId.get(id)).filter(Boolean);
    const doneCount = childTasks.filter((t) => t.status === 'done').length;
    const closedCount = childTasks.filter((t) => TERMINAL_STATUSES.has(t.status)).length;
    const goals = [...(initToGoalIds.get(init.id) ?? [])]
      .map((gid) => byId.get(gid))
      .filter(Boolean)
      .map((g) => ({ id: g.id, title: g.title }));
    return {
      id: init.id,
      title: init.title,
      status: init.status ?? null,
      kind: init.initiative_kind ?? null,
      timeline_start: timelineStart,
      timeline_end: timelineEnd,
      days_until_end: dDay,
      done_count: doneCount,
      closed_count: closedCount,
      total_count: childTasks.length,
      goals,
    };
  };

  const enrichTask = (task) => {
    const initIds = [...(taskToInitIds.get(task.id) ?? [])];
    const initiatives = initIds
      .map((id) => enrichInitiative(byId.get(id)))
      .filter(Boolean)
      .sort((a, b) => (a.timeline_end ?? '9999-99-99').localeCompare(b.timeline_end ?? '9999-99-99'));
    const goalMap = new Map();
    for (const init of initiatives) {
      for (const g of init.goals) goalMap.set(g.id, g);
    }
    for (const rel of task.relations_out ?? []) {
      const target = byId.get(rel.target);
      if (target?.type === 'goal') goalMap.set(target.id, { id: target.id, title: target.title });
    }
    const dueDate = dateOnly(task.due_date);
    const targetDate = dateOnly(task.target_date);
    const plannedDate = dateOnly(task.planned_date);
    const primaryInit = initiatives[0] ?? null;
    const nearestInitEnd = primaryInit?.timeline_end ?? null;

    // Score for Today Anchor recommendation (B=2)
    let score = 0;
    if (plannedDate === todayStr) score += 2000;
    if (dueDate) {
      if (dueDate <= todayStr) score += 1500;
      else if (weekEnd && dueDate <= weekEnd) score += 1100;
      else score += 600;
    }
    if (task.status === 'doing') score += 500;
    else if (task.status === 'ready') score += 250;
    else if (task.status === 'blocked') score -= 200;

    if (targetDate) {
      if (targetDate <= todayStr) score += 450;
      else if (weekEnd && targetDate <= weekEnd) score += 350;
      else score += 150;
    }
    if (nearestInitEnd) {
      const initDiff = daysUntilDate(todayStr, nearestInitEnd);
      if (initDiff !== null && initDiff <= 14) score += 220;
    }
    if (task.priority === 'do') score += 180;
    else if (task.priority === 'plan') score += 80;

    return {
      id: task.id,
      title: task.title,
      status: task.status,
      priority: task.priority ?? null,
      iteration: task.iteration ?? null,
      due_date: dueDate,
      target_date: targetDate,
      planned_date: plannedDate,
      days_until_due: dueDate ? daysUntilDate(todayStr, dueDate) : null,
      days_until_target: targetDate ? daysUntilDate(todayStr, targetDate) : null,
      primary_initiative: primaryInit,
      initiatives,
      goals: [...goalMap.values()],
      anchor_score: score,
    };
  };

  const myOpenTasks = items
    .filter((item) => item.type === 'task' && item.owner === member && OPEN_TASK_STATUSES.has(item.status))
    .map(enrichTask);

  const committedWeekTasks = myOpenTasks
    .filter(
      (t) =>
        t.status === 'doing' ||
        (t.iteration === iter && COMMITTED_TASK_STATUSES.has(t.status)) ||
        (t.due_date && t.due_date <= (weekEnd ?? todayStr) && COMMITTED_TASK_STATUSES.has(t.status)) ||
        t.planned_date === todayStr
    )
    .sort((a, b) => b.anchor_score - a.anchor_score || a.id.localeCompare(b.id));

  const suggestedAnchors = committedWeekTasks
    .filter((t) => t.status !== 'blocked')
    .slice(0, Math.max(1, breadth));

  const daily = readDailyPlanAndLog(root, member, todayStr);
  const plannedTodayTasks = myOpenTasks.filter((t) => t.planned_date === todayStr);

  // Merge explicit `## Plan` items + read-only `x_planned_date === today` tasks not yet listed in `## Plan`
  const explicitTaskIds = new Set(daily.plan_items.flatMap((p) => p.task_ids));
  const effectiveOpenAnchors = [
    ...daily.open_plan_items.map((p) => {
      const linkedTask = p.task_ids.map((id) => myOpenTasks.find((t) => t.id === id) ?? enrichTask(byId.get(id) ?? { id, title: p.text })).find(Boolean) ?? null;
      return {
        source: 'daily_plan',
        done: false,
        text: p.text,
        task_id: linkedTask?.id ?? p.task_ids[0] ?? null,
        task: linkedTask,
      };
    }),
    ...plannedTodayTasks
      .filter((t) => !explicitTaskIds.has(t.id))
      .map((t) => ({
        source: 'planned_date',
        done: false,
        text: `${t.title} (\`${t.id}\`)`,
        task_id: t.id,
        task: t,
      })),
  ];

  return {
    member,
    today: todayStr,
    iteration: iter,
    week_range: weekRange,
    daily_log: daily,
    committed_week_tasks: committedWeekTasks,
    overdue_tasks: myOpenTasks.filter((t) => t.due_date && t.due_date < todayStr && COMMITTED_TASK_STATUSES.has(t.status)),
    due_today_tasks: myOpenTasks.filter((t) => t.due_date === todayStr && COMMITTED_TASK_STATUSES.has(t.status)),
    suggested_anchors: suggestedAnchors,
    effective_open_anchors: effectiveOpenAnchors,
    has_today_anchor: daily.plan_items.length > 0 || plannedTodayTasks.length > 0,
    by_id: byId,
    enrich_task: enrichTask,
    enrich_initiative: enrichInitiative,
  };
}

export function formatTaskTimelineBadge(task, todayIso, { lang = 'ko', includeInitiative = true } = {}) {
  if (!task) return '';
  const isKo = String(lang ?? 'ko').toLowerCase().startsWith('ko');
  const parts = [];

  if (task.due_date) {
    const dDay = formatDDayBadge(todayIso, task.due_date, { lang });
    const md = shortMonthDay(task.due_date, todayIso);
    parts.push(isKo ? `마감 ${md}${dDay ? ` (${dDay})` : ''}` : `due ${md}${dDay ? ` (${dDay})` : ''}`);
  } else if (task.target_date) {
    const dDay = formatDDayBadge(todayIso, task.target_date, { lang });
    const md = shortMonthDay(task.target_date, todayIso);
    parts.push(isKo ? `목표 ${md}${dDay ? ` (${dDay})` : ''}` : `target ${md}${dDay ? ` (${dDay})` : ''}`);
  }

  if (includeInitiative && task.primary_initiative) {
    const init = task.primary_initiative;
    const initTitle = truncateClean(init.title, 32);
    if (init.timeline_end) {
      const initDDay = formatDDayBadge(todayIso, init.timeline_end, { lang });
      const initMd = shortMonthDay(init.timeline_end, todayIso);
      parts.push(
        isKo
          ? `${initTitle} [타임라인 ${initMd} · ${initDDay}]`
          : `${initTitle} [timeline ${initMd} · ${initDDay}]`
      );
    } else {
      parts.push(initTitle);
    }
  } else if (includeInitiative && (task.goals ?? []).length > 0) {
    parts.push(`Goal: ${truncateClean(task.goals[0].title, 28)}`);
  }

  return parts.join(' · ');
}

function compassStatePath(repoRoot, member) {
  return resolve(repoRoot, '.hey', 'compass', `${member}.json`);
}

export function readCompassState(repoRoot, member, todayIso) {
  const path = compassStatePath(repoRoot, member);
  const blank = {
    member,
    date: todayIso,
    anchor_prompted_at: null,
    last_compass_at: null,
    snoozed_date: null,
    off_plan_streak: 0,
    first_off_plan_at: null,
    aligned_turns_today: 0,
  };
  if (!existsSync(path)) return blank;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || parsed.date !== todayIso) return blank;
    return { ...blank, ...parsed, member, date: todayIso };
  } catch {
    return blank;
  }
}

export function writeCompassState(repoRoot, member, state) {
  const path = compassStatePath(repoRoot, member);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  return path;
}

export function isTurnAlignedWithAnchors(ctx, { task = null, cause = null, result = null, summary = null, offPlan = false } = {}) {
  if (offPlan) return { aligned: false, matched_reason: 'explicit_off_plan' };

  const combinedText = [task, cause, result, summary].filter(Boolean).join(' ');
  const mentionedTasks = new Set([
    ...(task ? [String(task).trim().toLowerCase()] : []),
    ...extractTaskIds(combinedText),
  ]);
  const mentionedInits = new Set(extractInitiativeIds(combinedText));

  const anchorTaskIds = new Set([
    ...ctx.daily_log.plan_items.flatMap((p) => p.task_ids),
    ...ctx.committed_week_tasks.map((t) => t.id.toLowerCase()),
  ]);
  const anchorInitIds = new Set([
    ...ctx.daily_log.plan_items.flatMap((p) => p.initiative_ids),
    ...ctx.committed_week_tasks.flatMap((t) => (t.initiatives ?? []).map((i) => i.id.toLowerCase())),
  ]);

  for (const tid of mentionedTasks) {
    if (anchorTaskIds.has(tid)) {
      return { aligned: true, matched_reason: `task:${tid}` };
    }
    const fullTask = ctx.by_id.get(tid);
    if (fullTask) {
      const parentMatch = (fullTask.relations_out ?? []).some((r) => anchorInitIds.has(String(r.target ?? '').toLowerCase()));
      if (parentMatch) {
        return { aligned: true, matched_reason: `task_parent:${tid}` };
      }
    }
  }

  for (const iid of mentionedInits) {
    if (anchorInitIds.has(iid)) {
      return { aligned: true, matched_reason: `initiative:${iid}` };
    }
  }

  // Keyword match against free-text `## Plan` items (supports ad-hoc non-task plan items)
  const turnLower = combinedText.toLowerCase();
  for (const item of ctx.daily_log.plan_items) {
    const tokens = extractMeaningfulTokens(item.text);
    if (tokens.length === 0) continue;
    const hits = tokens.filter((tok) => turnLower.includes(tok));
    if (hits.length >= Math.min(2, tokens.length)) {
      return { aligned: true, matched_reason: `plan_text:${hits.slice(0, 2).join('+')}` };
    }
  }

  return { aligned: false, matched_reason: null };
}

/**
 * Evaluate sparse, event-driven timeline compass for `./hey where`.
 * Emits a 1-line nudge ONLY on:
 *   1. First turn of the day when `## Plan` is empty (`first_turn_anchor_gate`)
 *   2. Plan item checked off (`plan_completion_boundary`)
 *   3. Sustained off-plan drift (`>= 3` turns AND `>= 90 min` elapsed, with `120 min` cooldown)
 * Otherwise returns `compass_line: null` (90%+ of turns stay completely silent).
 */
export function evaluateTurnCompass(
  repoRoot,
  {
    member,
    today = null,
    now = null,
    lang = 'ko',
    task = null,
    cause = null,
    result = null,
    summary = null,
    offPlan = false,
    snooze = false,
    planJustCompleted = false,
    planJustUpdated = false,
    driftTurnThreshold = DEFAULT_DRIFT_TURN_THRESHOLD,
    driftWindowMinutes = DEFAULT_DRIFT_WINDOW_MINUTES,
    cooldownMinutes = DEFAULT_COMPASS_COOLDOWN_MINUTES,
  } = {}
) {
  const root = resolve(repoRoot ?? process.cwd());
  const clock = kstNowParts(now, dateOnly(today), resolveTimeZone(root));
  const isKo = String(lang ?? 'ko').toLowerCase().startsWith('ko');
  const ctx = buildMemberTimelineContext(root, { member, today: clock.date });
  const state = readCompassState(root, member, clock.date);

  if (snooze) {
    state.snoozed_date = clock.date;
    writeCompassState(root, member, state);
    return {
      triggered: false,
      reason: 'snoozed',
      compass_line: isKo
        ? '🧭 오늘 타임라인 리마인더를 일시 중지했습니다 (내일 아침 자동 복귀).'
        : '🧭 Timeline compass snoozed for today (resumes tomorrow morning).',
      state,
    };
  }

  if (planJustCompleted) {
    state.off_plan_streak = 0;
    state.first_off_plan_at = null;
    state.aligned_turns_today += 1;
    state.last_compass_at = clock.iso;
    writeCompassState(root, member, state);

    const totalPlan = ctx.daily_log.plan_items.length;
    const donePlan = ctx.daily_log.done_plan_items.length;
    const nextOpen = ctx.effective_open_anchors[0] ?? null;
    const nextRock = nextOpen
      ? truncateClean(nextOpen.text, 56)
      : (ctx.suggested_anchors[0]
          ? `${truncateClean(ctx.suggested_anchors[0].title, 48)} (\`${ctx.suggested_anchors[0].id}\`)`
          : null);
    const compassLine = isKo
      ? `🧭 오늘 앵커 진척 ${donePlan}/${totalPlan} 완료${nextRock ? ` · 다음 집중 항목: ${nextRock}` : ` · 오늘 계획한 항목을 모두 마쳤습니다 (${ctx.iteration})`}`
      : `🧭 Today's anchor progress ${donePlan}/${totalPlan} done${nextRock ? ` · Next up: ${nextRock}` : ` · All planned items for today complete (${ctx.iteration})`}`;

    return {
      triggered: true,
      reason: 'plan_completion_boundary',
      compass_line: compassLine,
      state,
    };
  }

  if (planJustUpdated) {
    state.anchor_prompted_at = state.anchor_prompted_at ?? clock.iso;
    state.off_plan_streak = 0;
    state.first_off_plan_at = null;
    writeCompassState(root, member, state);
    const openTitles = ctx.daily_log.open_plan_items.slice(0, 2).map((p) => truncateClean(p.text, 52));
    const compassLine = openTitles.length > 0
      ? (isKo
          ? `🎯 오늘의 앵커 고정됨 (${ctx.daily_log.open_plan_items.length}건): ${openTitles.join(' · ')}`
          : `🎯 Today's anchor locked (${ctx.daily_log.open_plan_items.length}): ${openTitles.join(' · ')}`)
      : null;
    return {
      triggered: Boolean(compassLine),
      reason: 'plan_updated',
      compass_line: compassLine,
      state,
    };
  }

  if (state.snoozed_date === clock.date) {
    return { triggered: false, reason: 'snoozed_today', compass_line: null, state };
  }

  const alignment = isTurnAlignedWithAnchors(ctx, { task, cause, result, summary, offPlan });
  if (alignment.aligned) {
    state.off_plan_streak = 0;
    state.first_off_plan_at = null;
    state.aligned_turns_today += 1;
  } else if (ctx.has_today_anchor || ctx.committed_week_tasks.length > 0) {
    state.off_plan_streak += 1;
    if (!state.first_off_plan_at) {
      state.first_off_plan_at = clock.iso;
    }
  }

  // Trigger 1: First-turn Today Anchor Gate (at most once per day when `## Plan` is empty)
  if (!ctx.has_today_anchor && !state.anchor_prompted_at && ctx.suggested_anchors.length > 0) {
    state.anchor_prompted_at = clock.iso;
    state.last_compass_at = clock.iso;
    writeCompassState(root, member, state);

    const picks = ctx.suggested_anchors.slice(0, 2).map((cand, idx) => {
      const badge = formatTaskTimelineBadge(cand, clock.date, { lang, includeInitiative: true });
      return `${idx + 1}) ${truncateClean(cand.title, 44)} (\`${cand.id}\`${badge ? ` · ${badge}` : ''})`;
    });
    const compassLine = isKo
      ? `🎯 오늘 앵커 미설정 (${ctx.iteration} ${ctx.committed_week_tasks.length}건): 오늘 끝낼 1~2건을 ## Plan에 고정할까요? 후보 — ${picks.join(' / ')}`
      : `🎯 Today's ## Plan is empty (${ctx.iteration}, ${ctx.committed_week_tasks.length} committed): lock 1–2 anchors for today? Top picks — ${picks.join(' / ')}`;

    return {
      triggered: true,
      reason: 'first_turn_anchor_gate',
      compass_line: compassLine,
      state,
    };
  }

  // Trigger 2: Sustained Off-Plan Drift (`>= 3` turns AND `>= 90m` elapsed, respecting cooldown)
  const firstOffMs = state.first_off_plan_at ? Date.parse(state.first_off_plan_at) : NaN;
  const elapsedOffMinutes = Number.isFinite(firstOffMs) ? (clock.ms - firstOffMs) / 60_000 : 0;
  const lastCompassMs = state.last_compass_at ? Date.parse(state.last_compass_at) : NaN;
  const cooldownSatisfied = !Number.isFinite(lastCompassMs) || (clock.ms - lastCompassMs) / 60_000 >= cooldownMinutes;

  if (
    !alignment.aligned &&
    state.off_plan_streak >= driftTurnThreshold &&
    elapsedOffMinutes >= driftWindowMinutes &&
    cooldownSatisfied
  ) {
    const primaryAnchor = ctx.effective_open_anchors[0] ?? null;
    const fallbackWeekRock = !primaryAnchor ? ctx.suggested_anchors[0] ?? null : null;

    if (primaryAnchor || fallbackWeekRock) {
      state.last_compass_at = clock.iso;
      writeCompassState(root, member, state);

      const elapsedLabel = Math.round(elapsedOffMinutes);
      let targetDesc = '';
      if (primaryAnchor) {
        const badge = primaryAnchor.task
          ? formatTaskTimelineBadge(primaryAnchor.task, clock.date, { lang, includeInitiative: true })
          : '';
        targetDesc = `${truncateClean(primaryAnchor.text, 52)}${badge ? ` [${badge}]` : ''}`;
      } else if (fallbackWeekRock) {
        const badge = formatTaskTimelineBadge(fallbackWeekRock, clock.date, { lang, includeInitiative: true });
        targetDesc = `${truncateClean(fallbackWeekRock.title, 48)} (\`${fallbackWeekRock.id}\`${badge ? ` · ${badge}` : ''})`;
      }

      const compassLine = isKo
        ? `🧭 타임라인 나침반: 최근 ${elapsedLabel}분(${state.off_plan_streak}턴) 동안 별도 작업을 처리했습니다. ${primaryAnchor ? '오늘 ## Plan' : `이번 주(${ctx.iteration}) 핵심`} 항목인 ${targetDesc}로 다음 턴에 돌아갈까요, 아니면 지금 작업을 오늘 ## Plan에 편입할까요?`
        : `🧭 Timeline compass: ${state.off_plan_streak} off-plan turns over ${elapsedLabel}m completed. Return next to ${primaryAnchor ? "today's ## Plan" : `${ctx.iteration} anchor`} ${targetDesc}, or swap current work into ## Plan?`;

      return {
        triggered: true,
        reason: 'sustained_off_plan_drift',
        compass_line: compassLine,
        state,
      };
    }
  }

  writeCompassState(root, member, state);
  return {
    triggered: false,
    reason: alignment.aligned ? 'aligned' : 'below_threshold',
    compass_line: null,
    state,
  };
}

/**
 * Build compact 1-line timeline progress summary for task closeout (`./hey task status` / `./hey work complete`).
 */
export function buildTaskCloseoutCompass(repoRoot, { member, closedTaskId = null, today = null, lang = 'ko' } = {}) {
  if (!member) return null;
  const root = resolve(repoRoot ?? process.cwd());
  const todayStr = dateOnly(today) ?? kstNowParts(null, null, resolveTimeZone(root)).date;
  const isKo = String(lang ?? 'ko').toLowerCase().startsWith('ko');

  // Auto-check off matching item in today's `## Plan` if present!
  let autoCheckedPlan = false;
  if (closedTaskId) {
    const res = mutateDailyPlan(root, { member, today: todayStr, done: [closedTaskId] });
    autoCheckedPlan = res.changed;
  }

  const ctx = buildMemberTimelineContext(root, { member, today: todayStr });
  const closedTask = closedTaskId ? ctx.by_id.get(closedTaskId) : null;
  let parentInitPart = '';
  if (closedTask) {
    const enriched = ctx.enrich_task(closedTask);
    if (enriched.primary_initiative) {
      const init = enriched.primary_initiative;
      const dDay = init.timeline_end ? formatDDayBadge(todayStr, init.timeline_end, { lang }) : null;
      const md = init.timeline_end ? shortMonthDay(init.timeline_end, todayStr) : null;
      parentInitPart = isKo
        ? `[${truncateClean(init.title, 36)} · ${init.done_count}/${init.total_count} 완료${md ? ` · 목표 ${md} (${dDay})` : ''}] `
        : `[${truncateClean(init.title, 36)} · ${init.done_count}/${init.total_count} done${md ? ` · target ${md} (${dDay})` : ''}] `;
    }
  }

  const totalPlan = ctx.daily_log.plan_items.length;
  const donePlan = ctx.daily_log.done_plan_items.length;
  const nextAnchor = ctx.effective_open_anchors[0] ?? null;
  const nextWeek = !nextAnchor ? ctx.suggested_anchors[0] ?? null : null;

  const line = isKo
    ? `🧭 ${parentInitPart}${totalPlan > 0 ? `오늘 ## Plan ${donePlan}/${totalPlan} 완료 · ` : ''}${
        nextAnchor
          ? `다음 오늘 앵커: ${truncateClean(nextAnchor.text, 56)}`
          : nextWeek
            ? `다음 ${ctx.iteration} 후보: ${truncateClean(nextWeek.title, 48)} (\`${nextWeek.id}\`)`
            : '남은 오늘 앵커 없음'
      }`
    : `🧭 ${parentInitPart}${totalPlan > 0 ? `Today ## Plan ${donePlan}/${totalPlan} done · ` : ''}${
        nextAnchor
          ? `Next today anchor: ${truncateClean(nextAnchor.text, 56)}`
          : nextWeek
            ? `Next ${ctx.iteration} pick: ${truncateClean(nextWeek.title, 48)} (\`${nextWeek.id}\`)`
            : 'No remaining today anchors'
      }`;

  return {
    auto_checked_plan: autoCheckedPlan,
    today_plan_done: donePlan,
    today_plan_total: totalPlan,
    next_anchor: nextAnchor?.text ?? nextWeek?.id ?? null,
    compass_line: line,
  };
}
