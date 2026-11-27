import { PRIORITY_RANK, scoreTask } from './task-ranking.mjs';

const TERMINAL_TASK_STATUSES = new Set(['done', 'archived', 'cancelled']);
const OPEN_TASK_STATUSES = new Set(['ready', 'doing', 'blocked']);
const GENERIC_TAGS = new Set([
  'Engineering',
  'Operations',
  'Product',
  'Design',
  'Documentation',
  'General',
  'Implementation',
  'Review',
  'Refactor',
  'Analysis',
]);
const ARTIFACT_REF_RE = /\b(?:task|initiative|meeting|decision|note|playbook|goal)_[a-z0-9-]+\b/gi;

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
  let plannedTodayCount = 0;
  let directMemberSendCount = 0;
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
      const planned = dateOnly(item.planned_date);
      if (today && planned === today) plannedTodayCount += 1;
      const p = item.priority ?? null;
      if (p && PRIORITY_RANK[p] !== undefined && PRIORITY_RANK[p] < maxPriorityRank) {
        maxPriorityRank = PRIORITY_RANK[p];
        maxPriority = p;
      }
      if (item.lane) lanes.add(item.lane);
      if (item.bubble_up && Array.isArray(item.children) && item.children.length > 0) {
        // Incorporate rolled-up subtask urgency when evaluating parent task envelopes
        const childBu = item.bubble_up;
        if (childBu.min_due_date) dueDates.push(childBu.min_due_date);
        overdueCount = Math.max(overdueCount, childBu.overdue_count ?? 0);
        dueSoonCount = Math.max(dueSoonCount, childBu.due_soon_count ?? 0);
        plannedTodayCount = Math.max(plannedTodayCount, childBu.planned_today_count ?? 0);
        if (childBu.teammate_waiting) teammateWaiting = true;
        if (childBu.max_priority && PRIORITY_RANK[childBu.max_priority] < maxPriorityRank) {
          maxPriorityRank = PRIORITY_RANK[childBu.max_priority];
          maxPriority = childBu.max_priority;
        }
      }
    } else {
      lanes.add('Inbox');
      if (item.direct_member_send) directMemberSendCount += 1;
      if (item.teammate_waiting) teammateWaiting = true;
      const linkedDue = dateOnly(item.linked_task_due_date);
      if (linkedDue) {
        dueDates.push(linkedDue);
        if (today && linkedDue < today) overdueCount += 1;
        else if (dueSoonCutoff && linkedDue <= dueSoonCutoff) dueSoonCount += 1;
      }
      const lp = item.linked_task_priority ?? null;
      if (lp && PRIORITY_RANK[lp] !== undefined && PRIORITY_RANK[lp] < maxPriorityRank) {
        maxPriorityRank = PRIORITY_RANK[lp];
        maxPriority = lp;
      }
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
    planned_today_count: plannedTodayCount,
    direct_member_send_count: directMemberSendCount,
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

  const aPlanned = a.bubble_up?.planned_today_count > 0 || (today && dateOnly(a.planned_date) === today) ? 0 : 1;
  const bPlanned = b.bubble_up?.planned_today_count > 0 || (today && dateOnly(b.planned_date) === today) ? 0 : 1;
  if (aPlanned !== bPlanned) return aPlanned - bPlanned;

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

function compareInboxCandidateOrder(a, b) {
  const aOverdue = a.bubble_up?.overdue_count > 0 ? 0 : 1;
  const bOverdue = b.bubble_up?.overdue_count > 0 ? 0 : 1;
  if (aOverdue !== bOverdue) return aOverdue - bOverdue;

  const aDueSoon = a.bubble_up?.due_soon_count > 0 ? 0 : 1;
  const bDueSoon = b.bubble_up?.due_soon_count > 0 ? 0 : 1;
  if (aDueSoon !== bDueSoon) return aDueSoon - bDueSoon;

  const aDirect = a.bubble_up?.direct_member_send_count > 0 ? 0 : 1;
  const bDirect = b.bubble_up?.direct_member_send_count > 0 ? 0 : 1;
  if (aDirect !== bDirect) return aDirect - bDirect;

  const aPri = PRIORITY_RANK[a.bubble_up?.max_priority] ?? 9;
  const bPri = PRIORITY_RANK[b.bubble_up?.max_priority] ?? 9;
  if (aPri !== bPri) return aPri - bPri;

  const capCmp = String(b.captured_at ?? '').localeCompare(String(a.captured_at ?? ''));
  if (capCmp !== 0) return capCmp;
  return String(a.id).localeCompare(String(b.id));
}

export function buildWorkRelationsIndex(manifest) {
  const byId = new Map(manifest.map((e) => [e.id, e]));
  const directInitOfTask = new Map(); // taskId -> initiativeEntry
  const parentOfTask = new Map(); // childTaskId -> parentTaskId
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
          directInitOfTask.set(entry.id, target);
        } else if (target.type === 'task') {
          if (!parentOfTask.has(entry.id)) parentOfTask.set(entry.id, target.id);
          if (!childrenOfTask.has(target.id)) childrenOfTask.set(target.id, new Set());
          childrenOfTask.get(target.id).add(entry.id);
        }
      } else if (entry.type === 'initiative' && rel.type === 'parent_of' && target.type === 'task') {
        if (!directInitOfTask.has(target.id)) directInitOfTask.set(target.id, entry);
      } else if (entry.type === 'task' && rel.type === 'parent_of' && target.type === 'task') {
        if (!parentOfTask.has(target.id)) parentOfTask.set(target.id, entry.id);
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

  // Transitive resolution: child task -> parent task -> ... -> initiative
  const initOfTask = new Map(directInitOfTask);
  for (const entry of manifest) {
    if (entry.type !== 'task' || initOfTask.has(entry.id)) continue;
    let curId = parentOfTask.get(entry.id);
    const seen = new Set([entry.id]);
    while (curId && !seen.has(curId)) {
      seen.add(curId);
      if (directInitOfTask.has(curId)) {
        initOfTask.set(entry.id, directInitOfTask.get(curId));
        break;
      }
      curId = parentOfTask.get(curId);
    }
  }

  return { byId, initOfTask, parentOfTask, goalOfInit, childrenOfTask, blockersOfTask, blockedByWhom };
}

function makeTaskCandidate(task, { member, idx, today, extra = {}, subtasks = null } = {}) {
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
    planned_date: dateOnly(task.planned_date),
    path: task.path ?? null,
    teammate_waiting: teammateWaiting,
    external_owner: member && task.owner && task.owner !== member ? task.owner : null,
    initiative_id: init?.id ?? null,
    initiative_title: init?.title ?? null,
    goal_id: goal?.id ?? null,
    goal_title: goal?.title ?? null,
    ...(Array.isArray(subtasks) && subtasks.length > 0
      ? { has_subtasks: true, children: subtasks, member_ids: subtasks.map((s) => s.id) }
      : {}),
    ...extra,
  };
  const itemsForBubble = Array.isArray(subtasks) && subtasks.length > 0 ? [leaf, ...subtasks] : [leaf];
  leaf.bubble_up = computeBubbleUp(itemsForBubble, { member, today });
  leaf._rawTask = task;
  return leaf;
}

/**
 * Roll up open child tasks under their open parent task inside a bucket
 * (Initiative, Area, or standalone) so subtasks don't render flat alongside parents.
 */
function rollUpSubtasksInBucket(tasks, { member, idx, today }) {
  const bucketTaskIds = new Set(tasks.map((t) => t.id));
  const consumedAsSubtask = new Set();

  for (const task of tasks) {
    const parentId = idx.parentOfTask.get(task.id);
    if (parentId && bucketTaskIds.has(parentId)) {
      consumedAsSubtask.add(task.id);
    }
  }

  const out = [];
  for (const task of tasks) {
    if (consumedAsSubtask.has(task.id)) continue;
    const childIds = idx.childrenOfTask.get(task.id);
    let subtasks = null;
    if (childIds && childIds.size > 0) {
      const childCandidates = [];
      for (const cid of childIds) {
        const c = idx.byId.get(cid);
        if (c && OPEN_TASK_STATUSES.has(c.status) && bucketTaskIds.has(c.id)) {
          childCandidates.push(makeTaskCandidate(c, { member, idx, today, extra: { edge_rel: 'child_of' } }));
        }
      }
      if (childCandidates.length > 0) {
        subtasks = childCandidates.sort((a, b) => compareCandidateOrder(a, b, { today }));
      }
    }
    out.push(makeTaskCandidate(task, { member, idx, today, subtasks }));
  }

  return out.sort((a, b) => compareCandidateOrder(a, b, { today }));
}

function makeInboxCandidate(item, { member = null, idx = null, today = null, extra = {} } = {}) {
  const from = item.metadata?.x_from ?? item.source ?? null;
  const inboxKind = item.metadata?.x_kind ?? item.kind ?? 'self';
  const taskRef = item.metadata?.x_task_ref ?? null;
  const refTask = taskRef && idx ? idx.byId.get(taskRef) : null;
  const activeRefTask = refTask && !TERMINAL_TASK_STATUSES.has(refTask.status) ? refTask : null;
  const directMemberSend = inboxKind === 'member-send' && Boolean(from) && from !== 'fisher' && from !== 'system';

  let teammateWaiting = false;
  if (directMemberSend && (item.metadata?.x_blocker || item.metadata?.x_action_required)) {
    teammateWaiting = true;
  } else if (activeRefTask && idx) {
    const deps = idx.blockedByWhom.get(activeRefTask.id) ?? new Set();
    for (const depId of deps) {
      const dep = idx.byId.get(depId);
      if (dep && OPEN_TASK_STATUSES.has(dep.status) && dep.owner && dep.owner !== member) {
        teammateWaiting = true;
        break;
      }
    }
  }

  const candidate = {
    id: item.id,
    kind: 'inbox',
    title: item.title,
    status: item.status ?? 'open',
    from,
    inbox_kind: inboxKind,
    direct_member_send: directMemberSend,
    task_ref: taskRef,
    meeting_id: item.metadata?.x_meeting_id ?? null,
    linked_task_due_date: activeRefTask ? dateOnly(activeRefTask.due_date) : null,
    linked_task_priority: activeRefTask?.priority ?? null,
    teammate_waiting: teammateWaiting,
    captured_at: item.captured_at ?? null,
    path: item.path ?? null,
    ...extra,
  };
  candidate.bubble_up = computeBubbleUp([candidate], { member, today });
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
          members.push(makeInboxCandidate(item, { member, idx, today, extra: { edge_rel: 'fold_member' } }));
        }
      }
      if (members.length > 0) {
        members.sort(compareInboxCandidateOrder);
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
        return thread.items
          .map((item) => makeInboxCandidate(item, { member, idx, today, extra: { edge_rel: 'fold_member' } }))
          .sort(compareInboxCandidateOrder);
      }
      return [];
    }

    const threadedIds = new Set();
    const threadEnvelopes = [];
    for (const grp of threadGroups.values()) {
      if (grp.items.length >= 2) {
        for (const item of grp.items) threadedIds.add(item.id);
        const children = grp.items
          .map((item) => makeInboxCandidate(item, { member, idx, today, extra: { edge_rel: 'fold_member' } }))
          .sort(compareInboxCandidateOrder);
        threadEnvelopes.push(
          makeFoldEnvelope({
            id: grp.key,
            plane: 'inbox',
            kind: 'inbox_thread',
            title: grp.title,
            anchorId: grp.key,
            children,
            member,
            today,
          })
        );
      }
    }

    const standalones = openInbox
      .filter((item) => !manualAssigned.has(item.id) && !threadedIds.has(item.id))
      .map((item) => makeInboxCandidate(item, { member, idx, today }));

    return [...manualEnvelopes, ...threadEnvelopes, ...standalones].sort(compareInboxCandidateOrder);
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
        members.push(makeTaskCandidate(task, { member, idx, today, extra: { edge_rel: 'fold_member' } }));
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
        const children = rollUpSubtasksInBucket(tasks, { member, idx, today }).map((c) => ({
          ...c,
          edge_rel: 'child_of',
        }));
        return makeFoldEnvelope({
          id: init.id,
          plane: 'work',
          kind: 'initiative',
          title: init.title,
          anchorId: init.id,
          children,
          member,
          today,
          extra: { goal_id: targetEntry.id, goal_title: targetEntry.title, edge_rel: 'contributes_to' },
        });
      });
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        envs.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { via_overlay: true, edge_rel: 'manual_into' } }));
      }
      return envs.sort((a, b) => compareCandidateOrder(a, b, { today }));
    }

    // Diving into an Initiative -> roll up nested subtasks cleanly under their parent tasks
    if (targetEntry?.type === 'initiative') {
      const bucketTasks = openTasks.filter(
        (t) => !manualAssigned.has(t.id) && !overlaidTaskIds.has(t.id) && idx.initOfTask.get(t.id)?.id === parentNodeId
      );
      const children = rollUpSubtasksInBucket(bucketTasks, { member, idx, today }).map((c) => ({
        ...c,
        edge_rel: 'child_of',
      }));
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        children.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { via_overlay: true, edge_rel: 'manual_into' } }));
      }
      return children.sort((a, b) => compareCandidateOrder(a, b, { today }));
    }

    // Diving into an Area fold (`fold_ont_area_<Area>`)
    if (parentNodeId.startsWith('fold_ont_area_')) {
      const areaName = parentNodeId.slice('fold_ont_area_'.length);
      const bucketTasks = openTasks.filter(
        (t) =>
          !manualAssigned.has(t.id) &&
          !overlaidTaskIds.has(t.id) &&
          !idx.initOfTask.has(t.id) &&
          (t.area || 'Unassigned') === areaName
      );
      const children = rollUpSubtasksInBucket(bucketTasks, { member, idx, today }).map((c) => ({
        ...c,
        edge_rel: 'fold_member',
      }));
      for (const ovTask of intoTasksByTarget.get(parentNodeId) ?? []) {
        children.push(makeTaskCandidate(ovTask, { member, idx, today, extra: { via_overlay: true, edge_rel: 'manual_into' } }));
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
          children.push(makeInboxCandidate(item, { member, idx, today, extra: { edge_rel: 'x_task_ref' } }));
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

  const initsByGoal = new Map();
  const rootEnvelopes = [...manualEnvelopes];

  for (const group of tasksByInit.values()) {
    const ovTasks = intoTasksByTarget.get(group.init.id) ?? [];
    const allTasks = [...group.tasks, ...ovTasks];
    const children = rollUpSubtasksInBucket(allTasks, { member, idx, today }).map((c) => ({
      ...c,
      edge_rel: 'child_of',
    }));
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
    const rolled = rollUpSubtasksInBucket(combined, { member, idx, today });
    if (rolled.length >= 2) {
      const children = rolled.map((c) => ({ ...c, edge_rel: 'fold_member' }));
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
    } else if (rolled.length === 1) {
      rootEnvelopes.push(rolled[0]);
    }
  }

  return rootEnvelopes.sort((a, b) => compareCandidateOrder(a, b, { today }));
}

function addClueGroup(bucketMap, itemList, clueLabel, titleHint) {
  if (itemList.length < 2) return;
  const ids = [...new Set(itemList.map((g) => g.id))].sort();
  if (ids.length < 2) return;
  const key = ids.join(',');
  const existing = bucketMap.get(key);
  if (existing) {
    if (!existing.clues.includes(clueLabel)) existing.clues.push(clueLabel);
  } else {
    bucketMap.set(key, { item_ids: ids, clues: [clueLabel], titleHint });
  }
}

/**
 * Non-binding clue-assisted fold suggestions (`./hey focus suggest`).
 * Never mutates state or auto-merges; presents factual clues + ready-to-run commands.
 */
export function suggestFolds({ member, plane = 'inbox', manifest = [], openInbox = [], foldState = { manualFolds: new Map(), intoOverlays: new Map() } }) {
  const suggestions = [];
  const candidates = buildPlaneCandidates({ member, plane, manifest, openInbox, foldState });
  const standalones = candidates.filter((c) => !c.is_fold);
  const grouped = new Map(); // sorted ids CSV -> { item_ids, clues, titleHint }

  if (plane === 'inbox') {
    const openById = new Map(openInbox.map((i) => [i.id, i]));
    const byMention = new Map();
    const bySenderKind = new Map();

    for (const item of standalones) {
      const raw = openById.get(item.id);
      const text = `${item.title ?? ''} ${raw?.body ?? ''}`;
      const refs = text.match(ARTIFACT_REF_RE) ?? [];
      for (const ref of new Set(refs.map((r) => r.toLowerCase()))) {
        if (!byMention.has(ref)) byMention.set(ref, []);
        byMention.get(ref).push(item);
      }

      const skKey = `${item.from ?? 'unknown'}|${item.inbox_kind ?? 'self'}`;
      if (!bySenderKind.has(skKey)) bySenderKind.set(skKey, []);
      bySenderKind.get(skKey).push(item);
    }

    for (const [ref, group] of byMention.entries()) {
      addClueGroup(grouped, group, `shared artifact mention=${ref}`, `${ref} (${group.length}건)`);
    }
    for (const [key, group] of bySenderKind.entries()) {
      const [from, kind] = key.split('|');
      addClueGroup(grouped, group, `shared x_from=${from}, x_kind=${kind}`, `${from} (${kind}, ${group.length}건)`);
    }
  } else {
    const byEntity = new Map();
    const byRelTarget = new Map();
    const byTag = new Map();

    for (const item of standalones) {
      const raw = item._rawTask;
      if (!raw) continue;
      for (const ent of raw.entities ?? []) {
        const entName = typeof ent === 'string' ? ent : (ent?.canonical ?? ent?.name ?? null);
        if (!entName) continue;
        if (!byEntity.has(entName)) byEntity.set(entName, []);
        byEntity.get(entName).push(item);
      }
      for (const rel of raw.relations_out ?? []) {
        if (!rel.target) continue;
        if (!byRelTarget.has(rel.target)) byRelTarget.set(rel.target, []);
        byRelTarget.get(rel.target).push(item);
      }
      for (const tag of raw.tags ?? []) {
        if (GENERIC_TAGS.has(tag)) continue;
        if (!byTag.has(tag)) byTag.set(tag, []);
        byTag.get(tag).push(item);
      }
    }

    for (const [ent, group] of byEntity.entries()) {
      addClueGroup(grouped, group, `shared entity=${ent}`, `${ent} (${group.length} tasks)`);
    }
    for (const [target, group] of byRelTarget.entries()) {
      addClueGroup(grouped, group, `shared relation=${target}`, `Linked to ${target} (${group.length} tasks)`);
    }
    for (const [tag, group] of byTag.entries()) {
      addClueGroup(grouped, group, `shared tag=${tag}`, `${tag} (${group.length} tasks)`);
    }
  }

  for (const g of grouped.values()) {
    suggestions.push({
      plane,
      suggested_title: g.titleHint,
      item_ids: g.item_ids,
      clues: g.clues,
      command: `./hey focus fold ${g.item_ids.join(' ')} --plane ${plane} --title ${JSON.stringify(g.titleHint)}`,
    });
  }
  return suggestions;
}
