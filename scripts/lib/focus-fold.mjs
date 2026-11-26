import { PRIORITY_RANK, STATUS_RANK, scoreTask } from './task-ranking.mjs';

const TERMINAL_TASK_STATUSES = new Set(['done', 'archived', 'cancelled']);
const OPEN_TASK_STATUSES = new Set(['ready', 'doing', 'blocked']);

function dateOnly(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function addDaysIso(dateStr, days) {
  const ms = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Replay `fold` and `unfold` events into personal manual fold definitions and
 * `--into` overlay mappings.
 */
export function reduceFoldDefinitions(events) {
  const manualFolds = new Map();
  const intoOverlays = new Map(); // itemId -> { targetId, plane }

  for (const ev of events ?? []) {
    const plane = ev.plane === 'inbox' ? 'inbox' : 'work';

    if (ev.op === 'fold') {
      if (ev.into) {
        const ids = Array.isArray(ev.items) && ev.items.length > 0
          ? ev.items
          : ev.target ? [ev.target] : [];
        const existingFold = manualFolds.get(ev.into);
        if (existingFold) {
          for (const id of ids) existingFold.itemIds.add(id);
          existingFold.updatedAt = ev.ts ?? existingFold.updatedAt;
        } else {
          for (const id of ids) {
            intoOverlays.set(id, { targetId: ev.into, plane });
          }
        }
        continue;
      }

      const foldId = ev.target;
      if (!foldId) continue;
      const items = Array.isArray(ev.items) ? ev.items.filter(Boolean) : [];
      const prev = manualFolds.get(foldId);
      if (prev) {
        for (const id of items) prev.itemIds.add(id);
        if (ev.title) prev.title = ev.title;
        prev.updatedAt = ev.ts ?? prev.updatedAt;
      } else {
        manualFolds.set(foldId, {
          id: foldId,
          plane,
          title: ev.title || `Fold (${items.length})`,
          itemIds: new Set(items),
          createdAt: ev.ts ?? null,
          updatedAt: ev.ts ?? null,
        });
      }
      continue;
    }

    if (ev.op === 'unfold') {
      const foldId = ev.target;
      if (!foldId) continue;
      if (ev.item) {
        const f = manualFolds.get(foldId);
        if (f) {
          f.itemIds.delete(ev.item);
          if (f.itemIds.size === 0) manualFolds.delete(foldId);
        }
        const ov = intoOverlays.get(ev.item);
        if (ov && ov.targetId === foldId) intoOverlays.delete(ev.item);
      } else {
        manualFolds.delete(foldId);
        for (const [itemId, ov] of [...intoOverlays.entries()]) {
          if (ov.targetId === foldId) intoOverlays.delete(itemId);
        }
      }
    }
  }

  return { manualFolds, intoOverlays };
}

/**
 * Compute Bubble-Up urgency/metadata summary for a group of leaf items
 * (tasks and/or inbox items).
 */
export function computeBubbleUp(items, { member = null, today = null } = {}) {
  const dueDates = [];
  let maxPriority = null;
  let maxPriorityRank = 99;
  let doingCount = 0;
  let blockedCount = 0;
  let overdueCount = 0;
  let dueSoonCount = 0;
  let teammateWaiting = false;
  const lanes = new Set();
  const dueSoonCutoff = today ? addDaysIso(today, 2) : null;

  for (const item of items) {
    if (!item) continue;
    const isInbox = item.kind === 'inbox' || String(item.id ?? '').startsWith('inbox_');
    if (!isInbox) {
      if (item.status === 'doing') doingCount += 1;
      if (item.status === 'blocked') blockedCount += 1;
      if (member && item.owner && item.owner !== member) {
        teammateWaiting = true;
      }
      if (item.teammate_waiting) teammateWaiting = true;
      const due = dateOnly(item.due_date);
      if (due) {
        dueDates.push(due);
        if (today && due < today) overdueCount += 1;
        else if (dueSoonCutoff && due <= dueSoonCutoff) dueSoonCount += 1;
      }
      const p = item.priority ?? null;
      if (p && PRIORITY_RANK[p] !== undefined && PRIORITY_RANK[p] < maxPriorityRank) {
        maxPriorityRank = PRIORITY_RANK[p];
        maxPriority = p;
      }
      if (item.lane) lanes.add(item.lane);
    } else {
      lanes.add('Inbox');
    }
  }

  dueDates.sort();
  return {
    count: items.length,
    doing_count: doingCount,
    blocked_count: blockedCount,
    min_due_date: dueDates[0] ?? null,
    overdue_count: overdueCount,
    due_soon_count: dueSoonCount,
    max_priority: maxPriority,
    teammate_waiting: teammateWaiting,
    lanes_present: [...lanes].sort(),
  };
}

function compareCandidateOrder(a, b, { today = null } = {}) {
  const aOverdue = a.bubble_up?.overdue_count > 0 ? 0 : 1;
  const bOverdue = b.bubble_up?.overdue_count > 0 ? 0 : 1;
  if (aOverdue !== bOverdue) return aOverdue - bOverdue;

  const aDoing = a.bubble_up?.doing_count > 0 || a.status === 'doing' ? 0 : 1;
  const bDoing = b.bubble_up?.doing_count > 0 || b.status === 'doing' ? 0 : 1;
  if (aDoing !== bDoing) return aDoing - bDoing;

  const aPri = PRIORITY_RANK[a.bubble_up?.max_priority ?? a.priority] ?? 9;
  const bPri = PRIORITY_RANK[b.bubble_up?.max_priority ?? b.priority] ?? 9;
  if (aPri !== bPri) return aPri - bPri;

  const aDue = a.bubble_up?.min_due_date ?? dateOnly(a.due_date) ?? '9999-99-99';
  const bDue = b.bubble_up?.min_due_date ?? dateOnly(b.due_date) ?? '9999-99-99';
  if (aDue !== bDue) return aDue.localeCompare(bDue);

  const aScore = a._rawTask ? scoreTask(a._rawTask, { today }) : null;
  const bScore = b._rawTask ? scoreTask(b._rawTask, { today }) : null;
  if (aScore && bScore) {
    for (let i = 0; i < aScore.length; i += 1) {
      if (aScore[i] === bScore[i]) continue;
      return typeof aScore[i] === 'number' && typeof bScore[i] === 'number'
        ? aScore[i] - bScore[i]
        : String(aScore[i]).localeCompare(String(bScore[i]));
    }
  }

  return String(a.id).localeCompare(String(b.id));
}

function buildWorkRelationsIndex(manifest) {
  const byId = new Map(manifest.map((e) => [e.id, e]));
  const initOfTask = new Map(); // taskId -> initiativeEntry
  const goalOfInit = new Map(); // initId -> goalEntry
  const childrenOfTask = new Map(); // parentTaskId -> Set<childTaskId>
  const blockersOfTask = new Map(); // taskId -> Set<blockerTaskId>
  const blockedByWhom = new Map(); // taskId -> Set<dependentTaskId>

  for (const entry of manifest) {
    for (const rel of entry.relations_out ?? []) {
      const target = byId.get(rel.target);
      if (!target) continue;

      if (entry.type === 'task' && rel.type === 'child_of') {
        if (target.type === 'initiative') {
          initOfTask.set(entry.id, target);
        } else if (target.type === 'task') {
          if (!childrenOfTask.has(target.id)) childrenOfTask.set(target.id, new Set());
          childrenOfTask.get(target.id).add(entry.id);
        }
      } else if (entry.type === 'initiative' && rel.type === 'parent_of' && target.type === 'task') {
        if (!initOfTask.has(target.id)) initOfTask.set(target.id, entry);
      } else if (entry.type === 'task' && rel.type === 'parent_of' && target.type === 'task') {
        if (!childrenOfTask.has(entry.id)) childrenOfTask.set(entry.id, new Set());
        childrenOfTask.get(entry.id).add(target.id);
      } else if (entry.type === 'initiative' && rel.type === 'contributes_to' && target.type === 'goal') {
        goalOfInit.set(entry.id, target);
      } else if (entry.type === 'task' && rel.type === 'blocked_by' && target.type === 'task') {
        if (!blockersOfTask.has(entry.id)) blockersOfTask.set(entry.id, new Set());
        blockersOfTask.get(entry.id).add(target.id);
        if (!blockedByWhom.has(target.id)) blockedByWhom.set(target.id, new Set());
        blockedByWhom.get(target.id).add(entry.id);
      } else if (entry.type === 'task' && rel.type === 'blocks' && target.type === 'task') {
        if (!blockersOfTask.has(target.id)) blockersOfTask.set(target.id, new Set());
        blockersOfTask.get(target.id).add(entry.id);
        if (!blockedByWhom.has(entry.id)) blockedByWhom.set(entry.id, new Set());
        blockedByWhom.get(entry.id).add(target.id);
      }
    }
  }

  return { byId, initOfTask, goalOfInit, childrenOfTask, blockersOfTask, blockedByWhom };
}

function makeTaskCandidate(task, { member, idx, today, extra = {} } = {}) {
  const dependents = idx.blockedByWhom.get(task.id) ?? new Set();
  let teammateWaiting = false;
  for (const depId of dependents) {
    const dep = idx.byId.get(depId);
    if (dep && OPEN_TASK_STATUSES.has(dep.status) && dep.owner && dep.owner !== member) {
      teammateWaiting = true;
      break;
    }
  }
  const init = idx.initOfTask.get(task.id) ?? null;
  const goal = init ? idx.goalOfInit.get(init.id) ?? null : null;

  const leaf = {
    id: task.id,
    kind: 'task',
    title: task.title,
    status: task.status ?? null,
    priority: task.priority ?? null,
    owner: task.owner ?? null,
    area: task.area ?? null,
    iteration: task.iteration ?? null,
    due_date: dateOnly(task.due_date),
    path: task.path ?? null,
    teammate_waiting: teammateWaiting,
    external_owner: member && task.owner && task.owner !== member ? task.owner : null,
    initiative_id: init?.id ?? null,
    initiative_title: init?.title ?? null,
    goal_id: goal?.id ?? null,
    goal_title: goal?.title ?? null,
    ...extra,
  };
  leaf.bubble_up = computeBubbleUp([leaf], { member, today });
  leaf._rawTask = task;
  return leaf;
}

function makeInboxCandidate(item, { today = null, extra = {} } = {}) {
  const candidate = {
    id: item.id,
    kind: 'inbox',
    title: item.title,
    status: item.status ?? 'open',
    from: item.metadata?.x_from ?? item.source ?? null,
    inbox_kind: item.metadata?.x_kind ?? item.kind ?? 'self',
    task_ref: item.metadata?.x_task_ref ?? null,
    meeting_id: item.metadata?.x_meeting_id ?? null,
    captured_at: item.captured_at ?? null,
    path: item.path ?? null,
    ...extra,
  };
  candidate.bubble_up = computeBubbleUp([candidate], { today });
  return candidate;
}

function makeFoldEnvelope({ id, plane, kind, title, anchorId, children, member, today, extra = {} }) {
  return {
    id,
    plane,
    kind,
    title,
    is_fold: true,
    fold_source: { kind, anchor_id: anchorId ?? null },
    member_ids: children.map((c) => c.id),
    children,
    bubble_up: computeBubbleUp(children, { member, today }),
    ...extra,
  };
}

/**
 * Build ordered candidate list at either root (`parentNodeId === null`) or
 * inside a container/task (`parentNodeId !== null`) for `work` or `inbox` plane.
 */
export function buildPlaneCandidates({
  member,
  plane = 'work',
  manifest = [],
  openInbox = [],
  foldState = { manualFolds: new Map(), intoOverlays: new Map() },
  parentNodeId = null,
  today = null,
}) {
  const idx = buildWorkRelationsIndex(manifest);
  const openTasks = manifest.filter(
    (e) => e.type === 'task' && e.owner === member && OPEN_TASK_STATUSES.has(e.status)
  );
  const openTaskById = new Map(openTasks.map((t) => [t.id, t]));
  const openInboxById = new Map(openInbox.map((i) => [i.id, i]));

  if (plane === 'inbox') {
    const manualAssigned = new Set();
    const manualEnvelopes = [];

    for (const fold of foldState.manualFolds.values()) {
      if (fold.plane !== 'inbox') continue;
      const members = [];
      for (const id of fold.itemIds) {
        const item = openInboxById.get(id);
        if (item) {
          manualAssigned.add(id);
          members.push(makeInboxCandidate(item, { today }));
        }
      }
      if (members.length > 0) {
        manualEnvelopes.push(
          makeFoldEnvelope({
            id: fold.id,
            plane: 'inbox',
            kind: 'manual',
            title: fold.title,
            anchorId: fold.id,
            children: members,
            member,
            today,
          })
        );
      }
    }

    // Also include `--into` overlays targeting a thread key
    const threadGroups = new Map(); // threadKey -> { key, title, items[] }
    for (const item of openInbox) {
      if (manualAssigned.has(item.id)) continue;
      const overlay = foldState.intoOverlays.get(item.id);
      let threadKey = null;
      let threadTitle = null;
      if (overlay && overlay.plane === 'inbox' && overlay.targetId.startsWith('fold_ont_thread_')) {
        threadKey = overlay.targetId;
        threadTitle = `Thread: ${overlay.targetId.slice('fold_ont_thread_'.length)}`;
      } else if (item.metadata?.x_task_ref) {
        threadKey = `fold_ont_thread_task_${item.metadata.x_task_ref}`;
        const t = idx.byId.get(item.metadata.x_task_ref);
        threadTitle = `Task thread: ${t?.title ?? item.metadata.x_task_ref}`;
      } else if (item.metadata?.x_meeting_id) {
        threadKey = `fold_ont_thread_meeting_${item.metadata.x_meeting_id}`;
        const m = idx.byId.get(item.metadata.x_meeting_id);
        threadTitle = `Meeting thread: ${m?.title ?? item.metadata.x_meeting_id}`;
      } else if (item.metadata?.x_broadcast_id) {
        threadKey = `fold_ont_thread_broadcast_${item.metadata.x_broadcast_id}`;
        threadTitle = `Broadcast: ${item.title}`;
      }
      if (threadKey) {
        if (!threadGroups.has(threadKey)) {
          threadGroups.set(threadKey, { key: threadKey, title: threadTitle, items: [] });
        }
        threadGroups.get(threadKey).items.push(item);
      }
    }

    if (parentNodeId) {
      const manual = manualEnvelopes.find((f) => f.id === parentNodeId);
      if (manual) return manual.children;
      const thread = threadGroups.get(parentNodeId);
      if (thread) {
        return thread.items.map((item) => makeInboxCandidate(item, { today }));
      }
      return [];
    }

    const threadedIds = new Set();
    const threadEnvelopes = [];
    for (const grp of threadGroups.values()) {
      if (grp.items.length >= 2) {
        for (const item of grp.items) threadedIds.add(item.id);
        threadEnvelopes.push(
          makeFoldEnvelope({
            id: grp.key,
            plane: 'inbox',
            kind: 'inbox_thread',
            title: grp.title,
            anchorId: grp.key,
            children: grp.items.map((item) => makeInboxCandidate(item, { today })),
            member,
            today,
          })
        );
      }
    }

    const standalones = openInbox
      .filter((item) => !manualAssigned.has(item.id) && !threadedIds.has(item.id))
      .map((item) => makeInboxCandidate(item, { today }));

    return [...manualEnvelopes, ...threadEnvelopes, ...standalones].sort((a, b) =>
      String(b.captured_at ?? '').localeCompare(String(a.captured_at ?? '')) ||
      String(a.id).localeCompare(String(b.id))
    );
  }

  // ── WORK PLANE ─────────────────────────────────────────────────────────────
  const manualAssigned = new Set();
  const manualEnvelopes = [];
  for (const fold of foldState.manualFolds.values()) {
    if (fold.plane !== 'work') continue;
    const members = [];
    for (const id of fold.itemIds) {
      const task = openTaskById.get(id);
      if (task) {
        manualAssigned.add(id);
        members.push(makeTaskCandidate(task, { member, idx, today }));
      }
    }
    if (members.length > 0) {
      members.sort((a, b) => compareCandidateOrder(a, b, { today }));
      manualEnvelopes.push(
        makeFoldEnvelope({
          id: fold.id,
          plane: 'work',
          kind: 'manual',
          title: fold.title,
          anchorId: fold.id,
          children: members,
          member,
          today,
        })
      );
    }
  }

  // Helper: resolve container target for an open task (checking `--into` overlay first)
  const intoTasksByTarget = new Map();
  const overlaidTaskIds = new Set();
  for (const task of openTasks) {
    if (manualAssigned.has(task.id)) continue;
    const ov = foldState.intoOverlays.get(task.id);
    if (ov && ov.plane === 'work' && ov.targetId) {
      overlaidTaskIds.add(task.id);
      if (!intoTasksByTarget.has(ov.targetId)) intoTasksByTarget.set(ov.targetId, []);
      intoTasksByTarget.get(ov.targetId).push(task);
    }
  }

  if (parentNodeId) {
    const manual = manualEnvelopes.find((f) => f.id === parentNodeId);
    if (manual) return manual.children;

    const targetEntry = idx.byId.get(parentNodeId);

    // Diving into a Goal -> returns its active Initiative envelopes for `member`
    if (targetEntry?.type === 'goal') {
      const initMap = new Map();
      for (const task of openTasks) {
        if (manualAssigned.has(task.id) || overlaidTaskIds.has(task.id)) continue;
        const init = idx.initOfTask.get(task.id);
        const goal = init ? idx.goalOfInit.get(init.id) : null;
        if (goal?.id === parentNodeId) {
          if (!initMap.has(init.id)) initMap.set(init.id, { init, tasks: [] });
          initMap.get(init.id).tasks.push(task);
        }
      }
      const envs = [...initMap.values()].map(({ init, tasks }) => {
        const children = tasks.map((t) => makeTaskCandidate(t, { member, idx, today })).sort((a, b) => compareCandidateOrder(a, b, { today }));
        return makeFoldEnvelope({
          id: init.id,
          plane: 'work',
          kind: 'initiative',
          title: init.title,
          anchorId: init.id,
          children,
          member,
          today,
          extra: { goal_id: targetEntry.id, goal_title: targetEntry.title },
        });
      });
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        envs.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { via_overlay: true } }));
      }
      return envs.sort((a, b) => compareCandidateOrder(a, b, { today }));
    }

    // Diving into an Initiative
    if (targetEntry?.type === 'initiative') {
      const children = openTasks
        .filter((t) => !manualAssigned.has(t.id) && !overlaidTaskIds.has(t.id) && idx.initOfTask.get(t.id)?.id === parentNodeId)
        .map((t) => makeTaskCandidate(t, { member, idx, today }));
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        children.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { via_overlay: true } }));
      }
      return children.sort((a, b) => compareCandidateOrder(a, b, { today }));
    }

    // Diving into an Area fold (`fold_ont_area_<Area>`)
    if (parentNodeId.startsWith('fold_ont_area_')) {
      const areaName = parentNodeId.slice('fold_ont_area_'.length);
      const children = openTasks
        .filter(
          (t) =>
            !manualAssigned.has(t.id) &&
            !overlaidTaskIds.has(t.id) &&
            !idx.initOfTask.has(t.id) &&
            (t.area ?? 'General') === areaName
        )
        .map((t) => makeTaskCandidate(t, { member, idx, today }));
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        children.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { via_overlay: true } }));
      }
      return children.sort((a, b) => compareCandidateOrder(a, b, { today }));
    }

    // Diving into a Task -> child tasks, unresolved blockers (even cross-owner), linked open inbox items, and `--into` overlays
    if (targetEntry?.type === 'task') {
      const seen = new Set();
      const children = [];

      for (const childId of idx.childrenOfTask.get(parentNodeId) ?? []) {
        const c = idx.byId.get(childId);
        if (c && OPEN_TASK_STATUSES.has(c.status) && !seen.has(c.id)) {
          seen.add(c.id);
          children.push(makeTaskCandidate(c, { member, idx, today, extra: { edge_rel: 'child_of' } }));
        }
      }
      for (const blockerId of idx.blockersOfTask.get(parentNodeId) ?? []) {
        const b = idx.byId.get(blockerId);
        if (b && !TERMINAL_TASK_STATUSES.has(b.status) && !seen.has(b.id)) {
          seen.add(b.id);
          children.push(makeTaskCandidate(b, { member, idx, today, extra: { edge_rel: 'blocked_by' } }));
        }
      }
      for (const item of openInbox) {
        if (item.metadata?.x_task_ref === parentNodeId && !seen.has(item.id)) {
          seen.add(item.id);
          children.push(makeInboxCandidate(item, { today, extra: { edge_rel: 'x_task_ref' } }));
        }
      }
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        if (!seen.has(ovTask.id)) {
          seen.add(ovTask.id);
          children.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { edge_rel: 'manual_into' } }));
        }
      }
      return children.sort((a, b) => compareCandidateOrder(a, b, { today }));
    }

    return [];
  }

  // ── WORK ROOT (parentNodeId === null) ──────────────────────────────────────
  const tasksByInit = new Map(); // initId -> { init, goal, tasks[] }
  const areaBuckets = new Map(); // areaName -> Task[]

  for (const task of openTasks) {
    if (manualAssigned.has(task.id) || overlaidTaskIds.has(task.id)) continue;
    const init = idx.initOfTask.get(task.id) ?? null;
    if (init) {
      if (!tasksByInit.has(init.id)) {
        tasksByInit.set(init.id, {
          init,
          goal: idx.goalOfInit.get(init.id) ?? null,
          tasks: [],
        });
      }
      tasksByInit.get(init.id).tasks.push(task);
    } else {
      const areaKey = task.area || 'Unassigned';
      if (!areaBuckets.has(areaKey)) areaBuckets.set(areaKey, []);
      areaBuckets.get(areaKey).push(task);
    }
  }

  // Group initiatives by Goal ONLY if >= 2 initiatives with open tasks share that Goal (single-child Goal elision)
  const initsByGoal = new Map();
  const rootEnvelopes = [...manualEnvelopes];

  for (const group of tasksByInit.values()) {
    const ovTasks = intoTasksByTarget.get(group.init.id) ?? [];
    const allTasks = [...group.tasks, ...ovTasks];
    const children = allTasks
      .map((t) => makeTaskCandidate(t, { member, idx, today }))
      .sort((a, b) => compareCandidateOrder(a, b, { today }));
    const initEnv = makeFoldEnvelope({
      id: group.init.id,
      plane: 'work',
      kind: 'initiative',
      title: group.init.title,
      anchorId: group.init.id,
      children,
      member,
      today,
      extra: {
        goal_id: group.goal?.id ?? null,
        goal_title: group.goal?.title ?? null,
      },
    });
    if (group.goal) {
      if (!initsByGoal.has(group.goal.id)) {
        initsByGoal.set(group.goal.id, { goal: group.goal, initEnvs: [] });
      }
      initsByGoal.get(group.goal.id).initEnvs.push(initEnv);
    } else {
      rootEnvelopes.push(initEnv);
    }
  }

  for (const { goal, initEnvs } of initsByGoal.values()) {
    if (initEnvs.length >= 2) {
      const allLeaves = initEnvs.flatMap((e) => e.children);
      rootEnvelopes.push(
        makeFoldEnvelope({
          id: goal.id,
          plane: 'work',
          kind: 'goal',
          title: goal.title,
          anchorId: goal.id,
          children: initEnvs.sort((a, b) => compareCandidateOrder(a, b, { today })),
          member,
          today,
          extra: {
            bubble_up: computeBubbleUp(allLeaves, { member, today }),
          },
        })
      );
    } else {
      rootEnvelopes.push(initEnvs[0]);
    }
  }

  for (const [areaName, tasks] of areaBuckets.entries()) {
    const foldId = `fold_ont_area_${areaName}`;
    const ovTasks = intoTasksByTarget.get(foldId) ?? [];
    const combined = [...tasks, ...ovTasks];
    if (combined.length >= 2) {
      const children = combined
        .map((t) => makeTaskCandidate(t, { member, idx, today }))
        .sort((a, b) => compareCandidateOrder(a, b, { today }));
      rootEnvelopes.push(
        makeFoldEnvelope({
          id: foldId,
          plane: 'work',
          kind: 'area',
          title: `Area: ${areaName}`,
          anchorId: areaName,
          children,
          member,
          today,
        })
      );
    } else if (combined.length === 1) {
      rootEnvelopes.push(makeTaskCandidate(combined[0], { member, idx, today }));
    }
  }

  return rootEnvelopes.sort((a, b) => compareCandidateOrder(a, b, { today }));
}

/**
 * Non-binding clue-assisted fold suggestions (`./hey focus suggest`).
 * Never mutates state or auto-merges; presents factual clues + ready-to-run commands.
 */
export function suggestFolds({ member, plane = 'inbox', manifest = [], openInbox = [], foldState = { manualFolds: new Map(), intoOverlays: new Map() } }) {
  const suggestions = [];
  const candidates = buildPlaneCandidates({ member, plane, manifest, openInbox, foldState });
  const standalones = candidates.filter((c) => !c.is_fold);

  if (plane === 'inbox') {
    const bySenderKind = new Map();
    for (const item of standalones) {
      const key = `${item.from ?? 'unknown'}|${item.inbox_kind ?? 'self'}`;
      if (!bySenderKind.has(key)) bySenderKind.set(key, []);
      bySenderKind.get(key).push(item);
    }
    for (const [key, group] of bySenderKind.entries()) {
      if (group.length < 2) continue;
      const [from, kind] = key.split('|');
      const ids = group.map((g) => g.id);
      const label = `${from} (${kind}, ${group.length}건)`;
      suggestions.push({
        plane: 'inbox',
        suggested_title: label,
        item_ids: ids,
        clues: [`shared x_from=${from}`, `shared x_kind=${kind}`],
        command: `./hey focus fold ${ids.join(' ')} --plane inbox --title ${JSON.stringify(label)}`,
      });
    }
    return suggestions;
  }

  // On `work`, suggest grouping standalone tasks that share rare tags or entities
  const byTag = new Map();
  for (const item of standalones) {
    const raw = item._rawTask;
    for (const tag of raw?.tags ?? []) {
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(item);
    }
  }
  for (const [tag, group] of byTag.entries()) {
    if (group.length < 2) continue;
    const ids = group.map((g) => g.id);
    const label = `${tag} (${group.length} tasks)`;
    suggestions.push({
      plane: 'work',
      suggested_title: label,
      item_ids: ids,
      clues: [`shared tag=${tag}`],
      command: `./hey focus fold ${ids.join(' ')} --plane work --title ${JSON.stringify(label)}`,
    });
  }
  return suggestions;
}
