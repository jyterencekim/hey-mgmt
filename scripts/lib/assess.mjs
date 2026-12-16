import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadManifest, buildIndexes } from './indexer.mjs';
import { validateRepository } from './indexer.mjs';

const PERIOD_DAYS = { daily: 1, weekly: 7, monthly: 30, quarterly: 90 };

function fmt(date) {
  return date.toISOString().slice(0, 10);
}

function countBy(items, key) {
  const counts = {};
  for (const item of items) {
    const k = item[key] ?? '';
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

export function runAssess(repoRoot, options = {}) {
  const root = resolve(repoRoot);

  if (!existsSync(resolve(root, 'index/manifest.jsonl'))) {
    buildIndexes(root);
  }
  const manifest = loadManifest(root);

  const period = options.period ?? 'weekly';
  const iteration = options.iteration ?? null;
  if (!(period in PERIOD_DAYS)) {
    throw new Error(`Invalid period '${period}'. Use: ${Object.keys(PERIOD_DAYS).join(', ')}`);
  }
  const lookback = PERIOD_DAYS[period];

  const toDate = new Date();
  const fromDate = new Date(toDate);
  fromDate.setDate(fromDate.getDate() - lookback);

  const today = fmt(toDate);
  const from = fmt(fromDate);

  const futureDate = new Date(toDate);
  futureDate.setDate(futureDate.getDate() + lookback);
  const future = fmt(futureDate);

  const inIter = (item) => !iteration || item.iteration === iteration;
  const cmpStr = (a, b) => String(a ?? '').localeCompare(String(b ?? ''));

  const completed = manifest
    .filter((i) => i.type === 'task' && i.status === 'done' && (i.updated_at ?? '') >= from && inIter(i))
    .sort((a, b) => cmpStr(b.updated_at, a.updated_at))
    .map(({ id, title, owner, area, priority, updated_at }) => ({ id, title, owner, area, priority, updated_at }));

  const created = manifest
    .filter((i) => (i.created_at ?? '') >= from)
    .sort((a, b) => cmpStr(b.created_at, a.created_at))
    .map(({ id, type, title, owner, area, created_at }) => ({ id, type, title, owner, area, created_at }));

  const decisions = manifest
    .filter((i) => i.type === 'decision' && (i.created_at ?? '') >= from)
    .sort((a, b) => cmpStr(b.created_at, a.created_at))
    .map(({ id, title, created_at }) => ({ id, title, created_at }));

  const active = manifest
    .filter((i) => i.type === 'task' && i.status === 'ready' && inIter(i))
    .sort((a, b) => cmpStr(a.priority, b.priority) || cmpStr(a.due_date, b.due_date))
    .map(({ id, title, owner, area, priority, due_date }) => ({ id, title, owner, area, priority, due_date }));

  const blocked = manifest
    .filter((i) => i.type === 'task' && i.status === 'blocked' && inIter(i))
    .map(({ id, title, owner, area, priority }) => ({ id, title, owner, area, priority }));

  const overdue = manifest
    .filter((i) => i.type === 'task' && (i.status === 'ready' || i.status === 'doing') && i.due_date && i.due_date < today && inIter(i))
    .sort((a, b) => cmpStr(a.due_date, b.due_date))
    .map(({ id, title, owner, area, priority, due_date }) => ({ id, title, owner, area, priority, due_date }));

  const in_progress = manifest
    .filter((i) => i.type === 'task' && i.status === 'doing' && inIter(i))
    .map(({ id, title, owner, area, priority }) => ({ id, title, owner, area, priority }));

  const upcoming_due = manifest
    .filter((i) => i.type === 'task' && (i.status === 'ready' || i.status === 'doing') && i.due_date && i.due_date >= today && i.due_date <= future && inIter(i))
    .sort((a, b) => cmpStr(a.due_date, b.due_date))
    .map(({ id, title, owner, area, priority, due_date }) => ({ id, title, owner, area, priority, due_date }));

  const openTasks = manifest.filter((i) => i.type === 'task' && (i.status === 'ready' || i.status === 'doing') && inIter(i));

  const unassigned = manifest
    .filter((i) => i.type === 'task' && i.status === 'ready' && (!i.owner || i.owner === '') && inIter(i))
    .sort((a, b) => cmpStr(a.priority, b.priority))
    .map(({ id, title, area, priority }) => ({ id, title, area, priority }));

  let health;
  try {
    const { report } = validateRepository(root);
    health = {
      validation_errors: report.issues.filter((i) => i.level === 'error').length,
      validation_warnings: report.issues.filter((i) => i.level === 'warning').length,
    };
  } catch {
    health = {
      validation_errors: 0,
      validation_warnings: 0,
    };
  }

  return {
    period,
    iteration,
    window: { from, to: today },
    progress: { completed, created, decisions },
    current: { active, blocked, overdue, in_progress },
    ahead: {
      upcoming_due,
      by_area: countBy(openTasks, 'area'),
      by_owner: countBy(openTasks, 'owner'),
      unassigned,
    },
    health,
  };
}
