import { resolve } from 'node:path';
import { loadManifest } from './indexer.mjs';
import { loadMergedKnowledgeEntries } from './activity-state.mjs';

function todayKst() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function toSet(val) {
  if (!val) return null;
  const arr = Array.isArray(val) ? val : [val];
  const cleaned = arr.map((v) => String(v).trim()).filter(Boolean);
  return cleaned.length > 0 ? new Set(cleaned) : null;
}

function datePart(val) {
  return val ? String(val).slice(0, 10) : '';
}

const PRIORITY_RANK = { do: 0, plan: 1, routine: 2, drop: 3 };

function summarizeItem(item) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    path: item.path,
    status: item.status ?? null,
    decision_status: item.decision_status ?? null,
    priority: item.priority ?? null,
    phase: item.phase ?? null,
    owner: item.owner ?? null,
    area: item.area ?? null,
    iteration: item.iteration ?? null,
    due_date: item.due_date ?? null,
    created_at: item.created_at ?? null,
    updated_at: item.updated_at ?? null,
    tags: item.tags ?? [],
    relations_out: item.relations_out ?? [],
  };
}

/**
 * Filter and sort items from index/manifest.jsonl without SQLite.
 */
export function queryItems(repoRoot, opts = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const manifest = loadManifest(root);

  const types = toSet(opts.types);
  const statuses = toSet(opts.statuses);
  const owners = toSet(opts.owners);
  const areas = toSet(opts.areas);
  const priorities = toSet(opts.priorities);
  const tags = toSet(opts.tags);
  const entities = toSet(opts.entities);
  const ids = toSet(opts.ids);
  const contains = opts.contains ? String(opts.contains).trim().toLowerCase() : null;
  const idPrefix = opts.idPrefix ? String(opts.idPrefix).trim() : null;
  const iteration = opts.iteration ? String(opts.iteration).trim() : null;
  const updatedSince = opts.updatedSince ? String(opts.updatedSince).trim() : null;
  const createdSince = opts.createdSince ? String(opts.createdSince).trim() : null;
  const dueBefore = opts.dueBefore ? String(opts.dueBefore).trim() : null;
  const dueAfter = opts.dueAfter ? String(opts.dueAfter).trim() : null;
  const today = opts.today ?? todayKst();

  const filtered = manifest.filter((item) => {
    if (types && !types.has(item.type)) return false;
    if (statuses && !statuses.has(item.status)) return false;
    if (opts.unowned && item.owner) return false;
    if (owners && !owners.has(item.owner)) return false;
    if (areas && !areas.has(item.area)) return false;
    if (priorities && !priorities.has(item.priority)) return false;
    if (iteration && item.iteration !== iteration) return false;
    if (ids && !ids.has(item.id)) return false;
    if (idPrefix && !String(item.id ?? '').startsWith(idPrefix)) return false;

    if (tags) {
      const itemTags = new Set(item.tags ?? []);
      if (![...tags].some((t) => itemTags.has(t))) return false;
    }

    if (entities) {
      const itemEntities = new Set((item.entities ?? []).map((e) => e.canonical));
      if (![...entities].some((e) => itemEntities.has(e))) return false;
    }

    if (contains) {
      const hay = `${item.id ?? ''} ${item.title ?? ''}`.toLowerCase();
      if (!hay.includes(contains)) return false;
    }

    if (updatedSince && datePart(item.updated_at) < updatedSince) return false;
    if (createdSince && datePart(item.created_at) < createdSince) return false;

    if (dueBefore) {
      const due = datePart(item.due_date);
      if (!due || due >= dueBefore) return false;
    }
    if (dueAfter) {
      const due = datePart(item.due_date);
      if (!due || due < dueAfter) return false;
    }

    if (opts.overdue) {
      if (item.type !== 'task') return false;
      if (!['ready', 'doing', 'blocked'].includes(item.status)) return false;
      const due = datePart(item.due_date);
      if (!due || due >= today) return false;
    }

    if (opts.missingBlocker) {
      if (item.type !== 'task' || item.status !== 'blocked') return false;
      const hasBlocker = (item.relations_out ?? []).some((r) => r.type === 'blocked_by');
      if (hasBlocker) return false;
    }

    return true;
  });

  const sortField = opts.sort ?? 'updated_at';
  const defaultAsc = ['priority', 'owner', 'id'].includes(sortField);
  const asc = typeof opts.asc === 'boolean' ? opts.asc : defaultAsc;
  const dir = asc ? 1 : -1;

  filtered.sort((a, b) => {
    if (sortField === 'priority') {
      const pa = PRIORITY_RANK[a.priority] ?? 99;
      const pb = PRIORITY_RANK[b.priority] ?? 99;
      if (pa !== pb) return (pa - pb) * dir;
      return String(a.id).localeCompare(String(b.id));
    }
    const va = String(a[sortField] ?? '');
    const vb = String(b[sortField] ?? '');
    if (va !== vb) return va.localeCompare(vb) * dir;
    return String(a.id).localeCompare(String(b.id));
  });

  const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : filtered.length;
  return filtered.slice(0, limit).map(summarizeItem);
}

/**
 * Query normalized relation edges from index/manifest.jsonl.
 */
export function queryRelations(repoRoot, opts = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const manifest = loadManifest(root);
  const byId = new Map(manifest.map((item) => [item.id, item]));

  const srcFilter = opts.src ? String(opts.src).trim() : null;
  const dstFilter = opts.dst ? String(opts.dst).trim() : null;
  const nodeFilter = opts.node ? String(opts.node).trim() : null;
  const types = toSet(opts.types);

  const edges = [];
  for (const item of manifest) {
    for (const rel of item.relations_out ?? []) {
      if (!rel?.type || !rel?.target) continue;
      if (srcFilter && item.id !== srcFilter) continue;
      if (dstFilter && rel.target !== dstFilter) continue;
      if (nodeFilter && item.id !== nodeFilter && rel.target !== nodeFilter) continue;
      if (types && !types.has(rel.type)) continue;

      const dstItem = byId.get(rel.target);
      edges.push({
        src_id: item.id,
        rel_type: rel.type,
        dst_id: rel.target,
        src_title: item.title ?? null,
        src_type: item.type ?? null,
        src_status: item.status ?? null,
        dst_title: dstItem?.title ?? null,
        dst_type: dstItem?.type ?? null,
        dst_status: dstItem?.status ?? null,
      });
    }
  }

  edges.sort((a, b) =>
    a.src_id.localeCompare(b.src_id) ||
    a.rel_type.localeCompare(b.rel_type) ||
    a.dst_id.localeCompare(b.dst_id)
  );
  return edges;
}

/**
 * Query merged Fisher/system external knowledge JSONL entries directly.
 */
export function queryKnowledge(repoRoot, opts = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const entries = loadMergedKnowledgeEntries(root);

  const sources = toSet(opts.sources);
  const statuses = toSet(opts.statuses);
  const classifications = toSet(opts.classifications);
  const owners = toSet(opts.owners);
  const since = opts.since ? String(opts.since).trim() : null;
  const until = opts.until ? String(opts.until).trim() : null;
  const contains = opts.contains ? String(opts.contains).trim().toLowerCase() : null;

  const filtered = entries.filter((e) => {
    if (sources && !sources.has(e.source)) return false;
    if (statuses && !statuses.has(e.status)) return false;
    if (classifications && !classifications.has(e.classification)) return false;
    if (owners && !owners.has(e.workspace_owner)) return false;
    if (since && String(e.date ?? '') < since) return false;
    if (until && String(e.date ?? '') > until) return false;

    if (contains) {
      const hay = [
        e.id,
        e.title,
        e.summary,
        e.object_id,
        ...(Array.isArray(e.topics) ? e.topics : []),
        e.linked_artifact,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(contains)) return false;
    }

    return true;
  });

  if (opts.stats) {
    const by_source = {};
    const by_classification = {};
    const by_status = {};
    for (const e of filtered) {
      const s = e.source || 'unknown';
      const c = e.classification || 'unclassified';
      const st = e.status || 'unknown';
      by_source[s] = (by_source[s] ?? 0) + 1;
      by_classification[c] = (by_classification[c] ?? 0) + 1;
      by_status[st] = (by_status[st] ?? 0) + 1;
    }
    return {
      total: filtered.length,
      by_source,
      by_classification,
      by_status,
    };
  }

  filtered.sort((a, b) =>
    String(b.date ?? '').localeCompare(String(a.date ?? '')) ||
    String(b.changed_at ?? '').localeCompare(String(a.changed_at ?? '')) ||
    String(a.id ?? '').localeCompare(String(b.id ?? ''))
  );

  const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? opts.limit : 50;
  return filtered.slice(0, limit);
}

/**
 * Deterministic JSON replacement for weekly-report CTE queries (Q-R, Q-F, Q-O, Q-P).
 */
export function queryWeeklyRollup(repoRoot, { weeks = [], since = null } = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const manifest = loadManifest(root);
  const byId = new Map(manifest.map((item) => [item.id, item]));
  const weekSet = new Set((weeks ?? []).map((w) => String(w).trim()).filter(Boolean));

  const isMovedTask = (item) => {
    if (item.type !== 'task') return false;
    if (item.status === 'done' && weekSet.size > 0 && weekSet.has(item.iteration)) return true;
    if (['ready', 'doing', 'blocked'].includes(item.status) && since && datePart(item.updated_at) >= since) {
      return true;
    }
    return false;
  };

  // task_ini: union of (ini --parent_of--> task) and (task --child_of--> ini)
  const initiativesByTask = new Map();
  const tasksByInitiative = new Map();
  const linkTaskIni = (taskId, iniId) => {
    const ini = byId.get(iniId);
    const task = byId.get(taskId);
    if (!ini || ini.type !== 'initiative' || !task || task.type !== 'task') return;
    if (!initiativesByTask.has(taskId)) initiativesByTask.set(taskId, new Set());
    initiativesByTask.get(taskId).add(iniId);
    if (!tasksByInitiative.has(iniId)) tasksByInitiative.set(iniId, new Set());
    tasksByInitiative.get(iniId).add(taskId);
  };

  const goalsByInitiative = new Map();
  const activeInitiativesByGoal = new Map();

  for (const item of manifest) {
    for (const rel of item.relations_out ?? []) {
      if (rel.type === 'parent_of') linkTaskIni(rel.target, item.id);
      if (rel.type === 'child_of') linkTaskIni(item.id, rel.target);
      if (
        item.type === 'initiative' &&
        rel.type === 'contributes_to' &&
        String(rel.target).startsWith('goal_')
      ) {
        if (!goalsByInitiative.has(item.id)) goalsByInitiative.set(item.id, new Set());
        goalsByInitiative.get(item.id).add(rel.target);
        if (item.status === 'active') {
          if (!activeInitiativesByGoal.has(rel.target)) activeInitiativesByGoal.set(rel.target, new Set());
          activeInitiativesByGoal.get(rel.target).add(item.id);
        }
      }
    }
  }

  const movedTasks = manifest.filter(isMovedTask);
  const movedIds = new Set(movedTasks.map((t) => t.id));

  // Q-R: goal -> active initiative -> moved tasks
  const goal_rollup = [];
  const goalAnchoredTaskIds = new Set();

  for (const item of manifest) {
    if (item.type !== 'initiative' || item.status !== 'active') continue;
    const goalIds = goalsByInitiative.get(item.id);
    if (!goalIds || goalIds.size === 0) continue;

    const iniTaskIds = [...(tasksByInitiative.get(item.id) ?? [])].filter((tid) => movedIds.has(tid));
    for (const goalId of goalIds) {
      for (const tid of iniTaskIds) {
        const t = byId.get(tid);
        goalAnchoredTaskIds.add(tid);
        goal_rollup.push({
          goal: goalId,
          initiative_id: item.id,
          initiative: item.title,
          id: t.id,
          title: t.title,
          owner: t.owner ?? null,
          status: t.status,
          iteration: t.iteration ?? null,
          due_date: t.due_date ?? null,
          updated_at: t.updated_at ?? null,
        });
      }
    }
  }
  goal_rollup.sort((a, b) =>
    a.goal.localeCompare(b.goal) ||
    a.initiative.localeCompare(b.initiative) ||
    String(a.owner ?? '').localeCompare(String(b.owner ?? '')) ||
    a.id.localeCompare(b.id)
  );

  // Q-F: unanchored initiatives with movement
  const unanchored_initiatives = [];
  const unanchoredTaskIds = new Set();
  for (const item of manifest) {
    if (item.type !== 'initiative') continue;
    const goalIds = goalsByInitiative.get(item.id);
    if (goalIds && goalIds.size > 0) continue;

    const iniTaskIds = [...(tasksByInitiative.get(item.id) ?? [])].filter((tid) => movedIds.has(tid));
    if (iniTaskIds.length > 0) {
      for (const tid of iniTaskIds) unanchoredTaskIds.add(tid);
      unanchored_initiatives.push({
        id: item.id,
        title: item.title,
        owner: item.owner ?? null,
        moved_count: iniTaskIds.length,
      });
    }
  }
  unanchored_initiatives.sort((a, b) => a.id.localeCompare(b.id));

  // Q-O: moved tasks under no initiative at all
  const no_initiative_tasks = movedTasks
    .filter((t) => !initiativesByTask.has(t.id))
    .map((t) => ({
      id: t.id,
      title: t.title,
      owner: t.owner ?? null,
      status: t.status,
      iteration: t.iteration ?? null,
      due_date: t.due_date ?? null,
    }))
    .sort((a, b) => String(a.owner ?? '').localeCompare(String(b.owner ?? '')) || a.id.localeCompare(b.id));

  // Q-P: placeholder goals (active goals with zero active contributing initiatives)
  const placeholder_goals = manifest
    .filter((g) => g.type === 'goal' && g.status === 'active' && !(activeInitiativesByGoal.get(g.id)?.size > 0))
    .map((g) => ({ id: g.id, title: g.title }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    weeks: [...weekSet],
    since: since ?? null,
    summary: {
      moved: movedTasks.length,
      goal_anchored: goalAnchoredTaskIds.size,
      unanchored_initiative: unanchoredTaskIds.size,
      no_initiative: no_initiative_tasks.length,
    },
    goal_rollup,
    unanchored_initiatives,
    no_initiative_tasks,
    placeholder_goals,
  };
}
