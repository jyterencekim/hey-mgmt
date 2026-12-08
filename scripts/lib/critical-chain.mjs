const OPEN_TASK_STATUSES = new Set(['plan', 'ready', 'doing', 'blocked']);
const TERMINAL_STATUSES = new Set(['done', 'archived', 'cancelled']);

function dateOnly(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function kstToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
}

/**
 * Count Mon–Fri workdays from `fromIso` (exclusive) to `toIso` (inclusive).
 * Returns 0 when `fromIso === toIso`, and negative workdays (at most -1)
 * whenever `toIso < fromIso` so overdue tasks always satisfy `d < 0`.
 */
export function workdaysBetween(fromIso, toIso) {
  const from = dateOnly(fromIso);
  const to = dateOnly(toIso);
  if (!from || !to) return null;
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T00:00:00.000Z`);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return null;
  if (from === to) return 0;

  const forward = toMs > fromMs;
  const startMs = forward ? fromMs : toMs;
  const endMs = forward ? toMs : fromMs;
  let count = 0;
  for (let ms = startMs + 86_400_000; ms <= endMs; ms += 86_400_000) {
    const day = new Date(ms).getUTCDay();
    if (day >= 1 && day <= 5) count += 1;
  }
  if (!forward) {
    return count === 0 ? -1 : -count;
  }
  return count;
}

/**
 * Build a symmetric precedence DAG over open tasks (`plan|ready|doing|blocked`).
 * Normalizes all 4 relation spellings (`blocks`, `blocked_by`, `follows`, `followed_by`)
 * into directed edges `u -> v` meaning "`u` must finish before `v`".
 */
export function buildOpenTaskDag(items) {
  const byId = new Map();
  const openById = new Map();
  for (const item of items ?? []) {
    if (!item || !item.id) continue;
    byId.set(item.id, item);
    if (item.type === 'task' && OPEN_TASK_STATUSES.has(item.status)) {
      openById.set(item.id, item);
    }
  }

  const blockersById = new Map([...openById.keys()].map((id) => [id, new Set()]));
  const dependentsById = new Map([...openById.keys()].map((id) => [id, new Set()]));
  const allBlockersById = new Map([...openById.keys()].map((id) => [id, new Set()]));

  const addAllBlocker = (blockedId, blockerId) => {
    if (!blockedId || !blockerId || blockedId === blockerId) return;
    if (allBlockersById.has(blockedId)) {
      allBlockersById.get(blockedId).add(blockerId);
    }
  };

  const addOpenEdge = (predecessorId, dependentId) => {
    if (!predecessorId || !dependentId || predecessorId === dependentId) return;
    if (!openById.has(predecessorId) || !openById.has(dependentId)) return;
    blockersById.get(dependentId).add(predecessorId);
    dependentsById.get(predecessorId).add(dependentId);
  };

  for (const item of byId.values()) {
    if (item.type !== 'task') continue;
    for (const rel of item.relations_out ?? []) {
      const targetId = String(rel?.target ?? '').trim();
      const relType = String(rel?.type ?? '').trim();
      if (!targetId) continue;

      if (relType === 'blocks' || relType === 'followed_by') {
        // item precedes target
        addAllBlocker(targetId, item.id);
        addOpenEdge(item.id, targetId);
      } else if (relType === 'blocked_by' || relType === 'follows') {
        // target precedes item
        addAllBlocker(item.id, targetId);
        addOpenEdge(targetId, item.id);
      }
    }
  }

  // Deterministic 3-color DFS cycle detection (0=unvisited, 1=visiting, 2=done)
  const color = new Map();
  const stack = [];
  const cycles = [];
  const cyclicIds = new Set();

  const sortedOpenIds = [...openById.keys()].sort();
  const visit = (nodeId) => {
    color.set(nodeId, 1);
    stack.push(nodeId);
    const nexts = [...(dependentsById.get(nodeId) ?? [])].sort();
    for (const nextId of nexts) {
      const state = color.get(nextId) ?? 0;
      if (state === 1) {
        const startIdx = stack.indexOf(nextId);
        const cyclePath = [...stack.slice(startIdx), nextId];
        cycles.push(cyclePath);
        for (const cid of cyclePath) cyclicIds.add(cid);
      } else if (state === 0) {
        visit(nextId);
      }
    }
    stack.pop();
    color.set(nodeId, 2);
  };

  for (const id of sortedOpenIds) {
    if ((color.get(id) ?? 0) === 0) {
      visit(id);
    }
  }

  const toSortedArrays = (map) => new Map([...map.entries()].map(([k, set]) => [k, [...set].sort()]));

  return {
    byId,
    openById,
    blockersById: toSortedArrays(blockersById),
    dependentsById: toSortedArrays(dependentsById),
    allBlockersById: toSortedArrays(allBlockersById),
    cycles,
    cyclicIds,
    terminalStatuses: TERMINAL_STATUSES,
  };
}

function zoneRank(zone) {
  if (zone === 'red') return 0;
  if (zone === 'amber') return 1;
  return 2;
}

/**
 * Compute Goldratt 50% Critical-Chain alerts (`d <= 2k`) for all open tasks
 * reaching an open task with a hard `due_date`.
 */
export function computeCriticalChains(items, { today = null } = {}) {
  const todayIso = dateOnly(today) ?? kstToday();
  const dag = buildOpenTaskDag(items);
  const { openById, blockersById, cyclicIds } = dag;

  const anchors = [...openById.values()]
    .filter((item) => !cyclicIds.has(item.id) && dateOnly(item.due_date))
    .sort((a, b) => dateOnly(a.due_date).localeCompare(dateOnly(b.due_date)) || a.id.localeCompare(b.id));

  const chains = [];
  const candidateAlerts = new Map(); // taskId -> Alert[]
  const crossOwnerRisks = [];

  for (const anchor of anchors) {
    const dueDate = dateOnly(anchor.due_date);
    const workdaysLeft = workdaysBetween(todayIso, dueDate);

    // Reverse BFS/DFS from anchor to discover all open predecessors and longest path k(u, anchor)
    const depthToAnchor = new Map([[anchor.id, 1]]);
    const queue = [anchor.id];
    while (queue.length > 0) {
      const curId = queue.shift();
      const curDepth = depthToAnchor.get(curId);
      for (const predId of blockersById.get(curId) ?? []) {
        if (cyclicIds.has(predId)) continue;
        const nextDepth = curDepth + 1;
        if (nextDepth > (depthToAnchor.get(predId) ?? 0)) {
          depthToAnchor.set(predId, nextDepth);
          queue.push(predId);
        }
      }
    }

    const actionableHeads = [];
    for (const [nodeId, k] of depthToAnchor.entries()) {
      const node = openById.get(nodeId);
      if (!node) continue;
      const openBlockers = blockersById.get(nodeId) ?? [];
      const isHead = openBlockers.length === 0;
      const zone = workdaysLeft < k ? 'red' : workdaysLeft <= 2 * k ? 'amber' : 'green';

      const alert = {
        task_id: nodeId,
        task_title: node.title ?? nodeId,
        task_owner: node.owner ?? null,
        task_status: node.status,
        task_priority: node.priority ?? null,
        zone,
        is_actionable_head: isHead,
        anchor_id: anchor.id,
        anchor_title: anchor.title ?? anchor.id,
        anchor_owner: anchor.owner ?? null,
        anchor_priority: anchor.priority ?? null,
        routine_anchor: anchor.priority === 'routine',
        due_date: dueDate,
        workdays_left: workdaysLeft,
        chain_depth: k,
        slack_margin: workdaysLeft - 2 * k,
        open_blockers: openBlockers,
      };

      if (!candidateAlerts.has(nodeId)) candidateAlerts.set(nodeId, []);
      candidateAlerts.get(nodeId).push(alert);

      if (isHead) {
        actionableHeads.push({
          id: nodeId,
          title: node.title ?? nodeId,
          owner: node.owner ?? null,
          status: node.status,
          priority: node.priority ?? null,
          chain_depth: k,
          zone,
        });
      }

      if (zone !== 'green' && node.owner && anchor.owner && node.owner !== anchor.owner) {
        crossOwnerRisks.push({
          head_id: nodeId,
          head_title: node.title ?? nodeId,
          head_owner: node.owner,
          head_status: node.status,
          is_actionable_head: isHead,
          anchor_id: anchor.id,
          anchor_title: anchor.title ?? anchor.id,
          anchor_owner: anchor.owner,
          due_date: dueDate,
          workdays_left: workdaysLeft,
          chain_depth: k,
          zone,
        });
      }
    }

    const maxDepth = Math.max(...depthToAnchor.values());
    const anchorZone = workdaysLeft < maxDepth ? 'red' : workdaysLeft <= 2 * maxDepth ? 'amber' : 'green';
    chains.push({
      anchor_id: anchor.id,
      anchor_title: anchor.title ?? anchor.id,
      anchor_owner: anchor.owner ?? null,
      anchor_status: anchor.status,
      anchor_priority: anchor.priority ?? null,
      routine_anchor: anchor.priority === 'routine',
      due_date: dueDate,
      workdays_left: workdaysLeft,
      max_chain_depth: maxDepth,
      zone: anchorZone,
      actionable_heads: actionableHeads.sort((a, b) => a.id.localeCompare(b.id)),
      open_node_count: depthToAnchor.size,
    });
  }

  // Pick tightest downstream anchor per task
  const alertByTaskId = new Map();
  for (const [taskId, list] of candidateAlerts.entries()) {
    list.sort((a, b) =>
      zoneRank(a.zone) - zoneRank(b.zone)
      || Number(a.routine_anchor) - Number(b.routine_anchor)
      || a.slack_margin - b.slack_margin
      || a.due_date.localeCompare(b.due_date)
      || a.anchor_id.localeCompare(b.anchor_id)
    );
    alertByTaskId.set(taskId, list[0]);
  }

  crossOwnerRisks.sort((a, b) =>
    zoneRank(a.zone) - zoneRank(b.zone)
    || a.workdays_left - b.workdays_left
    || a.anchor_id.localeCompare(b.anchor_id)
    || a.head_id.localeCompare(b.head_id)
  );

  return {
    today: todayIso,
    dag,
    chains,
    alertByTaskId,
    crossOwnerRisks,
    cycles: dag.cycles,
  };
}
