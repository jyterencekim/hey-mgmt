import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadManifest } from './indexer.mjs';
import { listInboxItems } from './inbox.mjs';
import { resolveFocusBreadth } from './members.mjs';
import { appendFocusEvent, hasFocusHistory, loadFocusEvents } from './focus-events.mjs';
import { buildPlaneCandidates, buildWorkRelationsIndex, computeBubbleUp, reduceFoldDefinitions } from './focus-fold.mjs';
import { generateUlid } from './scaffold.mjs';

const LATERAL_RELS = new Set(['blocked_by', 'bridge', 'x_task_ref']);
const STALE_THRESHOLD_HOURS = 24;

function depthKeyForSpine(spine) {
  if (!Array.isArray(spine) || spine.length === 0) return 'root';
  return spine.map((f) => f.node_id).join('>');
}

function emptyPlaneNav() {
  return {
    spine: [],
    previousSpine: null,
    returnBridge: null,
    pinsByDepth: new Map(), // depthKey -> Map<slotNumber, targetId>
    parkedByDepth: new Map(), // depthKey -> Set<targetId>
    hintsByNode: new Map(), // nodeId -> string
    lastTouchedByNode: new Map(), // nodeId -> isoTs
    recentDoingTouches: [], // most recent first
    lastEventAt: null,
  };
}

function sanitizeCandidate(c) {
  if (!c) return null;
  const { _rawTask, children, ...rest } = c;
  return {
    ...rest,
    ...(Array.isArray(children) ? { children: children.map(sanitizeCandidate) } : {}),
  };
}

/**
 * Replay navigation events (`dive`, `ascend`, `swap`, `pin`, `park`, `bridge`,
 * `plane`, `advance`, `observed_touch`, `reset`) into dual-plane Zipper state.
 */
export function reduceNavigationState(events) {
  let activePlane = 'work';
  const planes = {
    work: emptyPlaneNav(),
    inbox: emptyPlaneNav(),
  };

  for (const ev of events ?? []) {
    const plane = ev.plane === 'inbox' ? 'inbox' : 'work';
    const nav = planes[plane];
    if (ev.ts) nav.lastEventAt = ev.ts;

    if (ev.op === 'reset') {
      planes[plane] = emptyPlaneNav();
      continue;
    }

    if (ev.op === 'plane') {
      activePlane = ev.to_plane === 'inbox' || ev.target === 'inbox' ? 'inbox' : 'work';
      continue;
    }

    if (ev.op === 'bridge') {
      const toPlane = ev.to_plane === 'inbox' ? 'inbox' : 'work';
      const fromPlane = ev.from_plane ?? plane;
      activePlane = toPlane;
      if (ev.target) {
        const destNav = planes[toPlane];
        const existingIdx = destNav.spine.findIndex((f) => f.node_id === ev.target);
        if (existingIdx >= 0) {
          destNav.spine = destNav.spine.slice(0, existingIdx + 1);
        } else {
          destNav.previousSpine = destNav.spine.length > 0 ? [...destNav.spine] : null;
          destNav.returnBridge = {
            from_plane: fromPlane,
            from_node_id: planes[fromPlane]?.spine.at(-1)?.node_id ?? null,
            ts: ev.ts ?? null,
          };
          destNav.spine.push({
            node_id: ev.target,
            title: ev.title ?? null,
            entered_via: ev.via ?? { rel: 'bridge', from_plane: fromPlane },
            entered_at: ev.ts ?? null,
          });
        }
        if (ev.ts) destNav.lastTouchedByNode.set(ev.target, ev.ts);
      }
      continue;
    }

    if (ev.op === 'dive') {
      if (!ev.target) continue;
      if (ev.hint) {
        const prev = nav.spine.at(-1);
        if (prev) nav.hintsByNode.set(prev.node_id, ev.hint);
      }
      const existingIdx = nav.spine.findIndex((f) => f.node_id === ev.target);
      if (existingIdx >= 0) {
        // Cycle guard: unwind back to existing frame instead of looping A -> B -> A
        nav.spine = nav.spine.slice(0, existingIdx + 1);
      } else {
        nav.spine.push({
          node_id: ev.target,
          title: ev.title ?? null,
          entered_via: ev.via ?? { rel: 'dive', from_id: nav.spine.at(-1)?.node_id ?? 'root' },
          entered_at: ev.ts ?? null,
        });
      }
      if (ev.ts) nav.lastTouchedByNode.set(ev.target, ev.ts);
      continue;
    }

    if (ev.op === 'ascend') {
      const tip = nav.spine.at(-1);
      if (tip && ev.hint) {
        nav.hintsByNode.set(tip.node_id, ev.hint);
      }
      if (ev.to_root || ev.to_depth === 0 || ev.to === 'root' || ev.to === '0') {
        nav.spine = [];
        nav.previousSpine = null;
        nav.returnBridge = null;
      } else if (typeof ev.to_depth === 'number' && ev.to_depth >= 0) {
        nav.spine = nav.spine.slice(0, ev.to_depth);
      } else if (ev.to_node) {
        const idx = nav.spine.findIndex((f) => f.node_id === ev.to_node);
        if (idx >= 0) nav.spine = nav.spine.slice(0, idx + 1);
      } else {
        const popped = nav.spine.pop();
        if (popped?.entered_via?.rel === 'bridge' && nav.previousSpine) {
          nav.spine = [...nav.previousSpine];
          nav.previousSpine = null;
          nav.returnBridge = null;
        }
      }
      continue;
    }

    if (ev.op === 'pin' || ev.op === 'swap') {
      const dk = depthKeyForSpine(nav.spine);
      const slot = Number(ev.slot ?? 1);
      if (Number.isInteger(slot) && slot >= 1 && ev.target) {
        if (!nav.pinsByDepth.has(dk)) nav.pinsByDepth.set(dk, new Map());
        const slotMap = nav.pinsByDepth.get(dk);
        for (const [s, id] of [...slotMap.entries()]) {
          if (id === ev.target && s !== slot) slotMap.delete(s);
        }
        slotMap.set(slot, ev.target);
        if (nav.parkedByDepth.has(dk)) nav.parkedByDepth.get(dk).delete(ev.target);
        if (ev.ts) nav.lastTouchedByNode.set(ev.target, ev.ts);
      }
      continue;
    }

    if (ev.op === 'park') {
      const dk = depthKeyForSpine(nav.spine);
      if (ev.target) {
        if (!nav.parkedByDepth.has(dk)) nav.parkedByDepth.set(dk, new Set());
        nav.parkedByDepth.get(dk).add(ev.target);
        if (nav.pinsByDepth.has(dk)) {
          for (const [s, id] of [...nav.pinsByDepth.get(dk).entries()]) {
            if (id === ev.target) nav.pinsByDepth.get(dk).delete(s);
          }
        }
        if (ev.hint) nav.hintsByNode.set(ev.target, ev.hint);
      }
      continue;
    }

    if (ev.op === 'observed_touch') {
      if (ev.target) {
        if (ev.ts) nav.lastTouchedByNode.set(ev.target, ev.ts);
        if (ev.via?.status === 'doing') {
          nav.recentDoingTouches = [ev.target, ...nav.recentDoingTouches.filter((id) => id !== ev.target)];
        }
      }
      continue;
    }

    if (ev.op === 'advance') {
      const dk = depthKeyForSpine(nav.spine);
      if (ev.target && nav.pinsByDepth.has(dk)) {
        for (const [s, id] of [...nav.pinsByDepth.get(dk).entries()]) {
          if (id === ev.target) nav.pinsByDepth.get(dk).delete(s);
        }
      }
      while (nav.spine.length > 0 && nav.spine.at(-1)?.node_id === ev.target) {
        nav.spine.pop();
      }
      if (ev.ts && ev.target) nav.lastTouchedByNode.set(ev.target, ev.ts);
    }
  }

  return { activePlane, planes };
}

function collectPreemptionAlerts(items, { today, scope = 'local', seenIds = new Set() }) {
  const alerts = [];
  for (const item of items) {
    if (!item || seenIds.has(item.id)) continue;
    const b = item.bubble_up ?? {};
    if (b.overdue_count > 0) {
      seenIds.add(item.id);
      alerts.push({ id: item.id, title: item.title, reason: `overdue (${b.min_due_date})`, scope });
    } else if (today && b.min_due_date === today) {
      seenIds.add(item.id);
      alerts.push({ id: item.id, title: item.title, reason: `due today (${b.min_due_date})`, scope });
    } else if (b.teammate_waiting) {
      seenIds.add(item.id);
      alerts.push({ id: item.id, title: item.title, reason: 'teammate waiting on blocker', scope });
    }
  }
  return alerts;
}

function candidateMatchesTouch(candidate, touchedId) {
  if (candidate.id === touchedId) return true;
  if (Array.isArray(candidate.member_ids) && candidate.member_ids.includes(touchedId)) return true;
  return false;
}

function allocateSlotsAndShelf({ candidates, breadth, nav, depthKey, member, today }) {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const slotMap = nav.pinsByDepth.get(depthKey) ?? new Map();
  const parkedSet = nav.parkedByDepth.get(depthKey) ?? new Set();

  const slots = new Array(breadth).fill(null);
  const usedIds = new Set();

  // 1. Honor Pin-Until-Released for still-live candidates
  for (let s = 1; s <= breadth; s += 1) {
    const pinnedId = slotMap.get(s);
    if (pinnedId && byId.has(pinnedId) && !parkedSet.has(pinnedId)) {
      slots[s - 1] = {
        slot: s,
        pinned: true,
        resume_hint: nav.hintsByNode.get(pinnedId) ?? null,
        ...sanitizeCandidate(byId.get(pinnedId)),
      };
      usedIds.add(pinnedId);
    }
  }

  // 2. Fill empty slots: prefer recently observed_touch `doing` items (without evicting pins), then priority order
  const unparked = candidates.filter((c) => !usedIds.has(c.id) && !parkedSet.has(c.id));
  if (nav.recentDoingTouches.length > 0 && unparked.length > 1) {
    const touchedIdx = new Map();
    unparked.forEach((c) => {
      const rank = nav.recentDoingTouches.findIndex((tid) => candidateMatchesTouch(c, tid));
      touchedIdx.set(c.id, rank === -1 ? 9999 : rank);
    });
    unparked.sort((a, b) => {
      const aUrgent = (a.bubble_up?.overdue_count ?? 0) > 0 ? 0 : 1;
      const bUrgent = (b.bubble_up?.overdue_count ?? 0) > 0 ? 0 : 1;
      if (aUrgent !== bUrgent) return aUrgent - bUrgent;
      const ar = touchedIdx.get(a.id) ?? 9999;
      const br = touchedIdx.get(b.id) ?? 9999;
      if (ar !== br) return ar - br;
      return 0; // preserve canonical candidate order otherwise
    });
  }

  for (let i = 0; i < breadth; i += 1) {
    if (slots[i] !== null) continue;
    const next = unparked.shift();
    if (!next) break;
    usedIds.add(next.id);
    slots[i] = {
      slot: i + 1,
      pinned: false,
      resume_hint: nav.hintsByNode.get(next.id) ?? null,
      ...sanitizeCandidate(next),
    };
  }

  // 3. Remaining candidates (including parked) go to Folded Shelf
  const shelfRaw = candidates.filter((c) => !usedIds.has(c.id));
  const shelfItems = shelfRaw.map((c) => ({
    ...sanitizeCandidate(c),
    parked: parkedSet.has(c.id),
    resume_hint: nav.hintsByNode.get(c.id) ?? null,
  }));

  const leafItems = shelfRaw.flatMap((c) => (c.is_fold && Array.isArray(c.children) ? c.children : [c]));
  const shelfBubbleUp = computeBubbleUp(leafItems, { member, today });
  const preemptionAlerts = collectPreemptionAlerts(shelfItems, { today, scope: 'local', seenIds: new Set() });

  return {
    active_slots: slots.filter(Boolean),
    folded_shelf: {
      count: shelfItems.length,
      leaf_count: leafItems.length,
      bubble_up: shelfBubbleUp,
      items: shelfItems,
    },
    preemption_alerts: preemptionAlerts,
  };
}

function buildStructuralLineage(nodeId, manifestById, openInboxById, foldState = null) {
  if (!nodeId) return [];
  const lineage = [];
  const visited = new Set();

  if (nodeId.startsWith('fold_ont_area_')) {
    return [{ id: nodeId, kind: 'area', title: `Area: ${nodeId.slice('fold_ont_area_'.length)}` }];
  }
  if (nodeId.startsWith('fold_ont_thread_')) {
    const rest = nodeId.slice('fold_ont_thread_'.length);
    if (rest.startsWith('task_')) {
      const refId = rest.slice('task_'.length);
      const t = manifestById.get(refId);
      const base = t ? buildStructuralLineage(refId, manifestById, openInboxById, foldState) : [];
      return [...base, { id: nodeId, kind: 'inbox_thread', title: `Task thread: ${t?.title ?? refId}` }];
    }
    if (rest.startsWith('meeting_')) {
      const refId = rest.slice('meeting_'.length);
      const m = manifestById.get(refId);
      return [{ id: nodeId, kind: 'inbox_thread', title: `Meeting thread: ${m?.title ?? refId}` }];
    }
    return [{ id: nodeId, kind: 'inbox_thread', title: `Thread: ${rest}` }];
  }
  if (nodeId.startsWith('fold_')) {
    const manual = foldState?.manualFolds?.get(nodeId);
    const label = manual?.title ?? nodeId;
    const foldNode = { id: nodeId, kind: 'fold', title: label };
    if (manual && manual.itemIds.size > 0) {
      const lineages = [];
      for (const mid of manual.itemIds) {
        if (manifestById.has(mid)) {
          lineages.push(buildStructuralLineage(mid, manifestById, openInboxById, foldState));
        }
      }
      if (lineages.length > 0) {
        // Compute Least Common Ancestor prefix across member lineages
        const lca = [];
        const minLen = Math.min(...lineages.map((l) => l.length));
        for (let i = 0; i < minLen; i += 1) {
          const candidate = lineages[0][i];
          if (candidate && lineages.every((l) => l[i]?.id === candidate.id) && candidate.kind !== 'task') {
            lca.push(candidate);
          } else {
            break;
          }
        }
        return [...lca, foldNode];
      }
    }
    return [foldNode];
  }
  if (openInboxById.has(nodeId)) {
    const inbox = openInboxById.get(nodeId);
    lineage.unshift({ id: inbox.id, kind: 'inbox', title: inbox.title });
    const ref = inbox.metadata?.x_task_ref;
    if (ref && manifestById.has(ref)) nodeId = ref;
    else return lineage;
  }

  let cur = manifestById.get(nodeId);
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    lineage.unshift({ id: cur.id, kind: cur.type, title: cur.title });
    const parentRel = (cur.relations_out ?? []).find(
      (r) => r.type === 'child_of' || r.type === 'contributes_to'
    );
    if (parentRel && manifestById.has(parentRel.target)) {
      cur = manifestById.get(parentRel.target);
    } else if (cur.type === 'task' && cur.area) {
      lineage.unshift({ id: `area:${cur.area}`, kind: 'area', title: cur.area });
      break;
    } else {
      break;
    }
  }

  return lineage;
}

function rootContainerKey(lineage) {
  const init = lineage.find((n) => n.kind === 'initiative');
  if (init) return init.id;
  const area = lineage.find((n) => n.kind === 'area');
  if (area) return area.id;
  const goal = lineage.find((n) => n.kind === 'goal');
  return goal?.id ?? lineage[0]?.id ?? null;
}

function computeDriftStatus(spine, structuralLineage, manifestById, openInboxById, foldState) {
  if (!spine || spine.length === 0) return { status: 'at_root', detour_hops: 0, origin_id: null };
  const originLineage = buildStructuralLineage(spine[0].node_id, manifestById, openInboxById, foldState);
  const originKey = rootContainerKey(originLineage);
  const currentKey = rootContainerKey(structuralLineage);

  for (let i = 0; i < spine.length; i += 1) {
    const frame = spine[i];
    const rel = frame.entered_via?.rel;
    const frameLineage = buildStructuralLineage(frame.node_id, manifestById, openInboxById, foldState);
    const frameKey = rootContainerKey(frameLineage);
    if (LATERAL_RELS.has(rel)) {
      return {
        status: 'detour',
        detour_hops: spine.length - i,
        divergence_depth: i,
        detour_reason: rel,
        origin_id: originKey,
        current_id: currentKey,
      };
    }
    const frameInOriginSubtree = originKey && frameLineage.some((n) => n.id === originKey);
    if (originKey && frameKey && frameKey !== originKey && !frameInOriginSubtree) {
      return {
        status: 'detour',
        detour_hops: spine.length - i,
        divergence_depth: i,
        detour_reason: 'container_shift',
        origin_id: originKey,
        current_id: currentKey,
      };
    }
  }

  const currentInOriginSubtree = originKey && structuralLineage.some((n) => n.id === originKey);
  if (originKey && currentKey && originKey !== currentKey && !currentInOriginSubtree) {
    return {
      status: 'detour',
      detour_hops: 1,
      divergence_depth: spine.length - 1,
      detour_reason: 'container_shift',
      origin_id: originKey,
      current_id: currentKey,
    };
  }
  return { status: 'aligned', detour_hops: 0, origin_id: originKey };
}

function buildFocusedLeaf(nodeId, manifestById, openInboxById, nav) {
  const m = manifestById.get(nodeId);
  if (m) {
    const contextRefs = (m.relations_out ?? [])
      .map((r) => {
        const t = manifestById.get(r.target);
        return t ? { id: t.id, kind: t.type, rel: r.type, title: t.title, status: t.status ?? null } : null;
      })
      .filter(Boolean);
    return {
      id: m.id,
      kind: m.type,
      title: m.title,
      status: m.status ?? null,
      priority: m.priority ?? null,
      due_date: m.due_date ? String(m.due_date).slice(0, 10) : null,
      planned_date: m.planned_date ? String(m.planned_date).slice(0, 10) : null,
      owner: m.owner ?? null,
      area: m.area ?? null,
      path: m.path ?? null,
      resume_hint: nav.hintsByNode.get(m.id) ?? null,
      context_refs: contextRefs,
    };
  }
  const inbox = openInboxById.get(nodeId);
  if (inbox) {
    const contextRefs = [];
    const taskRef = inbox.metadata?.x_task_ref;
    if (taskRef && manifestById.has(taskRef)) {
      const t = manifestById.get(taskRef);
      contextRefs.push({ id: t.id, kind: t.type, rel: 'x_task_ref', title: t.title, status: t.status ?? null });
    }
    const meetingRef = inbox.metadata?.x_meeting_id;
    if (meetingRef && manifestById.has(meetingRef)) {
      const mt = manifestById.get(meetingRef);
      contextRefs.push({ id: mt.id, kind: mt.type, rel: 'x_meeting_id', title: mt.title, status: mt.status ?? null });
    }
    return {
      id: inbox.id,
      kind: 'inbox',
      title: inbox.title,
      status: inbox.status ?? 'open',
      from: inbox.metadata?.x_from ?? inbox.source ?? null,
      captured_at: inbox.captured_at ?? null,
      path: inbox.path ?? null,
      resume_hint: nav.hintsByNode.get(inbox.id) ?? null,
      context_refs: contextRefs,
    };
  }
  return null;
}

function computeStaleness(spine, nav, nowMs) {
  const tipTs = spine.at(-1)?.entered_at ?? nav.lastEventAt ?? null;
  if (!tipTs) return { last_active_at: null, stale_hours: 0, is_stale: false };
  const tipMs = Date.parse(tipTs);
  if (!Number.isFinite(tipMs) || !Number.isFinite(nowMs)) {
    return { last_active_at: tipTs, stale_hours: 0, is_stale: false };
  }
  const hours = Math.max(0, Math.round((nowMs - tipMs) / 3_600_000));
  return {
    last_active_at: tipTs,
    stale_hours: hours,
    is_stale: spine.length > 0 && hours >= STALE_THRESHOLD_HOURS,
  };
}

function buildPlaneProjection({ member, plane, breadth, manifest, openInbox, foldState, nav, today, nowMs }) {
  const manifestById = new Map(manifest.map((e) => [e.id, e]));
  const openInboxById = new Map(openInbox.map((i) => [i.id, i]));

  // Self-healing spine: pop frames whose node no longer exists, is terminal, or is an empty container (0 open children)
  // Note: open leaf tasks (`entry.type === 'task'`) and open inbox items (`inboxEntry`) are NOT popped so G1 focused_leaf remains intact.
  const spine = [...nav.spine];
  const autoAscendedFrom = [];
  while (spine.length > 0) {
    const top = spine.at(-1);
    const entry = manifestById.get(top.node_id);
    const inboxEntry = openInboxById.get(top.node_id);
    const isTerminal = entry && ['done', 'archived', 'cancelled'].includes(entry.status);
    const isContainer =
      (entry && ['initiative', 'goal'].includes(entry.type)) ||
      foldState.manualFolds.has(top.node_id) ||
      top.node_id.startsWith('fold_ont_');
    const candidatesAtTop = buildPlaneCandidates({
      member,
      plane,
      manifest,
      openInbox,
      foldState,
      parentNodeId: top.node_id,
      today,
    });
    if (
      candidatesAtTop.length === 0 &&
      (isTerminal || isContainer || (!entry && !inboxEntry))
    ) {
      spine.pop();
      autoAscendedFrom.push({
        node_id: top.node_id,
        title: top.title ?? entry?.title ?? foldState.manualFolds.get(top.node_id)?.title ?? top.node_id,
        reason: isTerminal ? 'terminal' : isContainer ? 'empty_container' : 'missing',
      });
    } else {
      break;
    }
  }

  let currentParentId = spine.at(-1)?.node_id ?? null;
  let depthKey = depthKeyForSpine(spine);
  let candidates = buildPlaneCandidates({
    member,
    plane,
    manifest,
    openInbox,
    foldState,
    parentNodeId: currentParentId,
    today,
  });

  let allocated = allocateSlotsAndShelf({
    candidates,
    breadth,
    nav,
    depthKey,
    member,
    today,
  });

  // Auto-advance directly into the next top open candidate when dead/empty containers were reclaimed
  let autoSwitchedTo = null;
  if (autoAscendedFrom.length > 0 && allocated.active_slots.length > 0) {
    const nextCandidate = allocated.active_slots[0];
    if (nextCandidate && !spine.some((f) => f.node_id === nextCandidate.id)) {
      spine.push({
        node_id: nextCandidate.id,
        title: nextCandidate.title,
        entered_via: {
          rel: 'auto_advance',
          from_id: autoAscendedFrom[0].node_id,
          reason: autoAscendedFrom[0].reason,
        },
        entered_at: null,
      });
      autoSwitchedTo = {
        node_id: nextCandidate.id,
        title: nextCandidate.title,
        kind: nextCandidate.kind ?? null,
        from_id: autoAscendedFrom[0].node_id,
        from_title: autoAscendedFrom[0].title,
        reason: autoAscendedFrom[0].reason,
      };
      currentParentId = spine.at(-1)?.node_id ?? null;
      depthKey = depthKeyForSpine(spine);
      candidates = buildPlaneCandidates({
        member,
        plane,
        manifest,
        openInbox,
        foldState,
        parentNodeId: currentParentId,
        today,
      });
      allocated = allocateSlotsAndShelf({
        candidates,
        breadth,
        nav,
        depthKey,
        member,
        today,
      });
    }
  }

  // Outer-frame fisheye residue (G2): keep root peer slots + outer urgent alerts visible when depth >= 1
  const seenAlertIds = new Set(allocated.preemption_alerts.map((a) => a.id));
  const outerAlerts = [];
  let parallelSlots = [];
  const siblingsByDepth = new Map();

  if (spine.length >= 1) {
    for (let d = 0; d < spine.length; d += 1) {
      const parentAtD = d === 0 ? null : spine[d - 1].node_id;
      const dkAtD = depthKeyForSpine(spine.slice(0, d));
      const candsAtD = buildPlaneCandidates({
        member,
        plane,
        manifest,
        openInbox,
        foldState,
        parentNodeId: parentAtD,
        today,
      });
      const allocAtD = allocateSlotsAndShelf({
        candidates: candsAtD,
        breadth,
        nav,
        depthKey: dkAtD,
        member,
        today,
      });
      if (d === 0) {
        parallelSlots = allocAtD.active_slots.filter((s) => s.id !== spine[0].node_id);
      }
      const sibAlerts = collectPreemptionAlerts(allocAtD.folded_shelf.items, {
        today,
        scope: 'outer_frame',
        seenIds: seenAlertIds,
      });
      outerAlerts.push(...sibAlerts);
      siblingsByDepth.set(d, {
        count: allocAtD.folded_shelf.count,
        min_due_date: allocAtD.folded_shelf.bubble_up.min_due_date,
        overdue_count: allocAtD.folded_shelf.bubble_up.overdue_count,
      });
    }
  }

  const hydratedSpine = spine.map((f, idx) => {
    const m = manifestById.get(f.node_id);
    const fold = foldState.manualFolds.get(f.node_id);
    const ib = openInboxById.get(f.node_id);
    return {
      depth: idx,
      node_id: f.node_id,
      title: f.title ?? m?.title ?? fold?.title ?? ib?.title ?? f.node_id,
      kind: m?.type ?? (fold ? 'fold' : ib ? 'inbox' : 'container'),
      entered_via: f.entered_via,
      entered_at: f.entered_at,
      resume_hint: nav.hintsByNode.get(f.node_id) ?? null,
      folded_siblings: siblingsByDepth.get(idx) ?? null,
    };
  });

  const focusedLeaf = currentParentId && allocated.active_slots.length === 0
    ? buildFocusedLeaf(currentParentId, manifestById, openInboxById, nav)
    : null;

  const focusNodeId = currentParentId ?? allocated.active_slots[0]?.id ?? null;
  const structuralLineage = buildStructuralLineage(focusNodeId, manifestById, openInboxById, foldState);
  const drift = computeDriftStatus(hydratedSpine, structuralLineage, manifestById, openInboxById, foldState);
  const staleness = computeStaleness(hydratedSpine, nav, nowMs);
  if (autoSwitchedTo) {
    staleness.is_stale = false;
  }

  return {
    plane,
    breadth_limit: breadth,
    depth: hydratedSpine.length,
    focus_node_id: focusNodeId,
    focused_leaf: focusedLeaf,
    parallel_slots: parallelSlots,
    structural_lineage: structuralLineage,
    traversal_spine: hydratedSpine,
    drift,
    staleness,
    auto_ascended_from: autoAscendedFrom,
    auto_switched_to: autoSwitchedTo,
    return_bridge: nav.returnBridge,
    ...allocated,
    preemption_alerts: [...allocated.preemption_alerts, ...outerAlerts],
  };
}

/**
 * Compute full Where-Am-I projection for one plane (plus optional opposite-plane summary).
 * Completely read-only — never creates files or mutates state.
 */
export function buildWhereAmI(
  repoRoot,
  { member, plane = null, breadth = null, today = null, now = null, includeOtherPlane = true } = {}
) {
  const nowDate = now ? new Date(now) : (today ? new Date(`${today}T12:00:00+09:00`) : new Date());
  const nowMs = nowDate.getTime();
  const todayStr = today ?? new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(nowDate);

  const events = loadFocusEvents(repoRoot, member);
  const foldState = reduceFoldDefinitions(events);
  const navState = reduceNavigationState(events);
  const activePlane = plane ?? navState.activePlane;
  const otherPlane = activePlane === 'work' ? 'inbox' : 'work';

  const manifest = loadManifest(repoRoot);
  const openInbox = member
    ? listInboxItems({ repoRoot, workspace: member, status: 'open', includeAll: false, includeTaskStatus: false })
    : [];

  const resolvedBreadth = resolveFocusBreadth(repoRoot, member, { plane: activePlane, cliBreadth: breadth });
  const currentView = buildPlaneProjection({
    member,
    plane: activePlane,
    breadth: resolvedBreadth,
    manifest,
    openInbox,
    foldState,
    nav: navState.planes[activePlane],
    today: todayStr,
    nowMs,
  });

  let oppositeSummary = null;
  if (includeOtherPlane) {
    const otherBreadth = resolveFocusBreadth(repoRoot, member, { plane: otherPlane, cliBreadth: breadth });
    const otherView = buildPlaneProjection({
      member,
      plane: otherPlane,
      breadth: otherBreadth,
      manifest,
      openInbox,
      foldState,
      nav: navState.planes[otherPlane],
      today: todayStr,
      nowMs,
    });
    oppositeSummary = {
      plane: otherPlane,
      breadth_limit: otherBreadth,
      slot_count: otherView.active_slots.length,
      folded_count: otherView.folded_shelf.count,
      urgent_count: otherView.preemption_alerts.length,
    };
  }

  return {
    member,
    today: todayStr,
    active_plane: activePlane,
    ...currentView,
    opposite_plane: oppositeSummary,
  };
}

/**
 * Build both `work` and `inbox` plane views in one pass (used by Board SSR & `/api/focus/:member`).
 */
export function buildBothPlanesFocusView(repoRoot, { member, breadth = null, today = null, now = null } = {}) {
  const work = buildWhereAmI(repoRoot, { member, plane: 'work', breadth, today, now, includeOtherPlane: false });
  const inbox = buildWhereAmI(repoRoot, { member, plane: 'inbox', breadth, today, now, includeOtherPlane: false });
  const events = loadFocusEvents(repoRoot, member);
  const navState = reduceNavigationState(events);
  const maxB = Math.max(work.breadth_limit, inbox.breadth_limit);
  const combined = work.active_slots.length + inbox.active_slots.length;
  return {
    member,
    today: work.today,
    active_plane: navState.activePlane,
    cognitive_load: {
      work_slots: work.active_slots.length,
      inbox_slots: inbox.active_slots.length,
      combined_active: combined,
      dual_plane_overload: work.active_slots.length > 0 && inbox.active_slots.length > 0 && combined > maxB,
    },
    planes: { work, inbox },
  };
}

export function writeFocusStateCache(repoRoot, member) {
  const view = buildBothPlanesFocusView(repoRoot, { member });
  const cacheDir = resolve(repoRoot, '.hey', 'focus', member);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(resolve(cacheDir, 'state.json'), `${JSON.stringify(view, null, 2)}\n`, 'utf8');
  return view;
}

function resolveSlotOrTarget(view, targetArg) {
  const raw = String(targetArg ?? '').trim();
  if (/^\d+$/.test(raw)) {
    const idx = Number(raw) - 1;
    const slot = view.active_slots[idx];
    if (!slot) throw new Error(`Slot ${raw} is empty on plane '${view.plane}'.`);
    return {
      targetId: slot.id,
      title: slot.title,
      slot: idx + 1,
      edgeRel: slot.edge_rel ?? null,
    };
  }
  const matchSlot = view.active_slots.find((s) => s.id === raw);
  if (matchSlot) {
    return { targetId: matchSlot.id, title: matchSlot.title, slot: matchSlot.slot, edgeRel: matchSlot.edge_rel ?? null };
  }
  const matchShelf = view.folded_shelf.items.find((s) => s.id === raw);
  if (matchShelf) {
    return { targetId: matchShelf.id, title: matchShelf.title, slot: null, edgeRel: matchShelf.edge_rel ?? null };
  }
  return { targetId: raw, title: null, slot: null, edgeRel: null };
}

function inferEdgeRelFromManifest(repoRoot, fromId, targetId) {
  if (!fromId || fromId === 'root' || fromId.startsWith('slot_')) return 'slot_dive';
  const manifest = loadManifest(repoRoot);
  const idx = buildWorkRelationsIndex(manifest);
  if (idx.blockersOfTask.get(fromId)?.has(targetId)) return 'blocked_by';
  if (idx.childrenOfTask.get(fromId)?.has(targetId)) return 'child_of';
  const target = idx.byId.get(targetId);
  if (target?.type === 'initiative' && idx.goalOfInit.get(targetId)?.id === fromId) return 'contributes_to';
  if (idx.initOfTask.get(targetId)?.id === fromId) return 'child_of';
  return 'dive';
}

export function persistAutoAscendIfEmpty(
  repoRoot,
  { member, plane = 'work', breadth = null, actor = null, now = null } = {}
) {
  if (!member || !hasFocusHistory(repoRoot, member)) {
    return { persisted: false };
  }
  const view = buildWhereAmI(repoRoot, { member, plane, breadth, now, includeOtherPlane: false });
  if ((view.auto_ascended_from?.length ?? 0) === 0) {
    return { persisted: false, view };
  }
  const clearedFirst = view.auto_ascended_from[0];
  const baseMs = now ? Date.parse(now instanceof Date ? now.toISOString() : String(now)) : Date.now();
  const safeBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const ascendTs = new Date(safeBaseMs).toISOString();
  const diveTs = new Date(safeBaseMs + 1).toISOString();
  const preSwitchDepth = view.auto_switched_to ? Math.max(0, view.depth - 1) : view.depth;
  const res = appendFocusEvent(repoRoot, member, {
    ts: ascendTs,
    actor: actor ?? member,
    plane: view.plane,
    op: 'ascend',
    target: clearedFirst.node_id,
    ...(preSwitchDepth === 0 ? { to_root: true } : { to_depth: preSwitchDepth }),
    via: { rel: 'auto_ascend', reason: clearedFirst.reason },
  });
  let switchEvent = null;
  if (view.auto_switched_to) {
    const sw = appendFocusEvent(repoRoot, member, {
      ts: diveTs,
      actor: actor ?? member,
      plane: view.plane,
      op: 'dive',
      target: view.auto_switched_to.node_id,
      title: view.auto_switched_to.title,
      slot: 1,
      via: {
        rel: 'auto_advance',
        from_id: clearedFirst.node_id,
        reason: clearedFirst.reason,
      },
    });
    switchEvent = sw.event;
  }
  writeFocusStateCache(repoRoot, member);
  return {
    persisted: true,
    event: res.event,
    switch_event: switchEvent,
    cleared: view.auto_ascended_from,
    switched_to: view.auto_switched_to ?? null,
    view: buildWhereAmI(repoRoot, { member, plane: view.plane, breadth, now }),
  };
}

export function runFocusDive(repoRoot, { member, target, plane = null, hint = null, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const resolved = resolveSlotOrTarget(before, target);
  let stepOffsetMs = 0;
  const baseDiveMs = Date.now();
  if ((before.auto_ascended_from?.length ?? 0) > 0) {
    const preSwitchDepth = before.auto_switched_to ? Math.max(0, before.depth - 1) : before.depth;
    appendFocusEvent(repoRoot, member, {
      ts: new Date(baseDiveMs + stepOffsetMs).toISOString(),
      plane: before.plane,
      op: 'ascend',
      target: before.auto_ascended_from[0].node_id,
      ...(preSwitchDepth === 0 ? { to_root: true } : { to_depth: preSwitchDepth }),
      via: { rel: 'auto_ascend', reason: before.auto_ascended_from[0].reason },
    });
    stepOffsetMs += 1;
    if (
      before.auto_switched_to &&
      resolved.targetId !== before.auto_switched_to.node_id &&
      (before.active_slots.some((s) => s.id === resolved.targetId) ||
        before.folded_shelf.items.some((s) => s.id === resolved.targetId))
    ) {
      appendFocusEvent(repoRoot, member, {
        ts: new Date(baseDiveMs + stepOffsetMs).toISOString(),
        plane: before.plane,
        op: 'dive',
        target: before.auto_switched_to.node_id,
        title: before.auto_switched_to.title,
        slot: 1,
        via: {
          rel: 'auto_advance',
          from_id: before.auto_ascended_from[0].node_id,
          reason: before.auto_ascended_from[0].reason,
        },
      });
      stepOffsetMs += 1;
    }
  }
  const fromId = before.traversal_spine.at(-1)?.node_id ?? `slot_${resolved.slot ?? 1}`;
  const rel = resolved.edgeRel
    ?? (before.traversal_spine.length === 0 ? 'slot_dive' : inferEdgeRelFromManifest(repoRoot, fromId, resolved.targetId));
  const res = appendFocusEvent(repoRoot, member, {
    ts: new Date(baseDiveMs + stepOffsetMs).toISOString(),
    plane: before.plane,
    op: 'dive',
    target: resolved.targetId,
    title: resolved.title,
    slot: resolved.slot,
    hint,
    via: { rel, from_id: fromId },
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
}

export function runFocusAscend(repoRoot, { member, plane = null, hint = null, to = null, root = false, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const toStr = to !== undefined && to !== null ? String(to).trim() : null;
  const toRoot = Boolean(root) || toStr === 'root' || toStr === '0';
  if ((before.auto_ascended_from?.length ?? 0) > 0 && (before.traversal_spine.length === 0 || (before.auto_switched_to && !toStr && !toRoot))) {
    const preSwitchDepth = before.auto_switched_to ? Math.max(0, before.depth - 1) : before.depth;
    const res = appendFocusEvent(repoRoot, member, {
      plane: before.plane,
      op: 'ascend',
      target: before.auto_ascended_from[0].node_id,
      hint,
      ...(preSwitchDepth === 0 ? { to_root: true } : { to_depth: preSwitchDepth }),
      via: { rel: 'auto_ascend', reason: before.auto_ascended_from[0].reason },
    });
    writeFocusStateCache(repoRoot, member);
    return { event: res.event, unchanged: false, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
  }
  if (before.traversal_spine.length === 0) {
    return { event: null, unchanged: true, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
  }
  const top = before.traversal_spine.at(-1);
  const toDepth = !toRoot && toStr && /^\d+$/.test(toStr) ? Number(toStr) : null;
  const toNode = !toRoot && toStr && !/^\d+$/.test(toStr) ? toStr : null;

  const res = appendFocusEvent(repoRoot, member, {
    plane: before.plane,
    op: 'ascend',
    target: top.node_id,
    hint,
    ...(toRoot ? { to_root: true } : {}),
    ...(toDepth !== null ? { to_depth: toDepth } : {}),
    ...(toNode ? { to_node: toNode } : {}),
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, unchanged: false, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
}

export function runFocusSwap(repoRoot, { member, slot = 1, target, plane = null, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const slotNum = Number(slot);
  if (!Number.isInteger(slotNum) || slotNum < 1 || slotNum > before.breadth_limit) {
    throw new Error(`--slot must be between 1 and ${before.breadth_limit} (got ${slot}).`);
  }
  const resolved = resolveSlotOrTarget(before, target);
  const res = appendFocusEvent(repoRoot, member, {
    plane: before.plane,
    op: 'swap',
    slot: slotNum,
    target: resolved.targetId,
    title: resolved.title,
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
}

export function runFocusPin(repoRoot, { member, slot = 1, target, plane = null, breadth = null } = {}) {
  return runFocusSwap(repoRoot, { member, slot, target, plane, breadth });
}

export function runFocusPark(repoRoot, { member, target, plane = null, hint = null, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const resolved = resolveSlotOrTarget(before, target);
  const res = appendFocusEvent(repoRoot, member, {
    plane: before.plane,
    op: 'park',
    target: resolved.targetId,
    title: resolved.title,
    hint,
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
}

export function runFocusFold(repoRoot, { member, items = [], title = null, into = null, plane = null, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const itemIds = (Array.isArray(items) ? items : String(items).split(','))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((id) => resolveSlotOrTarget(before, id).targetId);

  if (itemIds.length === 0) {
    throw new Error('Provide at least one item ID or slot number to fold.');
  }

  const targetId = into ? resolveSlotOrTarget(before, into).targetId : `fold_${generateUlid().toLowerCase()}`;
  const res = appendFocusEvent(repoRoot, member, {
    plane: before.plane,
    op: 'fold',
    target: targetId,
    items: itemIds,
    ...(into ? { into: targetId } : { title: title || `Fold (${itemIds.length})` }),
  });
  writeFocusStateCache(repoRoot, member);
  return { fold_id: targetId, event: res.event, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
}

export function runFocusUnfold(repoRoot, { member, foldId, item = null, plane = null, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const resolvedFold = resolveSlotOrTarget(before, foldId).targetId;
  const resolvedItem = item ? resolveSlotOrTarget(before, item).targetId : null;
  const res = appendFocusEvent(repoRoot, member, {
    plane: before.plane,
    op: 'unfold',
    target: resolvedFold,
    ...(resolvedItem ? { item: resolvedItem } : {}),
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
}

export function runFocusPlane(repoRoot, { member, plane, breadth = null } = {}) {
  if (plane !== 'work' && plane !== 'inbox') {
    throw new Error(`Invalid plane '${plane}'. Use 'work' or 'inbox'.`);
  }
  const res = appendFocusEvent(repoRoot, member, {
    plane,
    op: 'plane',
    target: plane,
    to_plane: plane,
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane, breadth }) };
}

export function runFocusBridge(repoRoot, { member, toPlane, target, fromPlane = null, breadth = null } = {}) {
  if (toPlane !== 'work' && toPlane !== 'inbox') {
    throw new Error(`Invalid --to plane '${toPlane}'. Use 'work' or 'inbox'.`);
  }
  const sourcePlane = fromPlane ?? (toPlane === 'work' ? 'inbox' : 'work');
  const res = appendFocusEvent(repoRoot, member, {
    plane: sourcePlane,
    op: 'bridge',
    target,
    from_plane: sourcePlane,
    to_plane: toPlane,
    via: { rel: 'bridge', from_plane: sourcePlane, to_plane: toPlane },
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane: toPlane, breadth }) };
}

export function runFocusReset(repoRoot, { member, plane = 'work', breadth = null } = {}) {
  const res = appendFocusEvent(repoRoot, member, {
    plane,
    op: 'reset',
    target: plane,
  });
  writeFocusStateCache(repoRoot, member);
  return { event: res.event, view: buildWhereAmI(repoRoot, { member, plane, breadth }) };
}

export function countRecentOffSpineSnaps(
  repoRoot,
  member,
  { today = null, now = null, windowMinutes = 180, includeCurrentOffSpine = false } = {}
) {
  if (!member) return { streak: includeCurrentOffSpine ? 1 : 0, window_minutes: windowMinutes };
  const nowDate = now ? new Date(now) : new Date();
  const { date, minutes } = kstDateAndTime(nowDate, today);
  const logPath = resolve(repoRoot, 'workspace', member, 'logs', `${date}.md`);

  let streak = 0;
  if (existsSync(logPath)) {
    const raw = readFileSync(logPath, 'utf8');
    const lines = raw.split('\n');
    const logHeadingIdx = lines.findIndex((l) => /^## Log\s*$/.test(l));
    if (logHeadingIdx !== -1) {
      let sectionEndIdx = lines.length;
      for (let i = logHeadingIdx + 1; i < lines.length; i += 1) {
        if (/^## /.test(lines[i]) || /^<!--\s*(?:fisher:|external-activity:)/.test(lines[i])) {
          sectionEndIdx = i;
          break;
        }
      }
      for (let i = sectionEndIdx - 1; i > logHeadingIdx; i -= 1) {
        const m = lines[i].match(/^- (\d{2}):(\d{2})\s+—\s+(?:Snap:\s+)?(.+)$/);
        if (!m) continue;
        const prevMinutes = Number(m[1]) * 60 + Number(m[2]);
        if (prevMinutes > minutes + 5) continue;
        if (minutes - prevMinutes > windowMinutes) break;
        const body = m[3].trim();
        const isOff = /(?:^|[\s(|])(?:현재 초점 밖|outside focus|별도 작업|side thread)(?=\s*\||\s*\)|$)/.test(body);
        if (isOff) {
          streak += 1;
        } else {
          break;
        }
      }
    }
  }

  if (includeCurrentOffSpine) {
    streak += 1;
  }
  return { streak, window_minutes: windowMinutes };
}

export function buildFocusSwitchPrompt(
  view,
  { offSpine = false, offSpineStreak = 0, lang = 'en', threshold = 2 } = {}
) {
  const l = normalizeTreeLang(lang);
  const isKo = l === 'ko';

  if ((view?.auto_ascended_from?.length ?? 0) > 0) {
    const clearedTitle = truncateTreeTitle(view.auto_ascended_from[0].title, 44);
    if (view.auto_switched_to) {
      const nextTitle = truncateTreeTitle(view.auto_switched_to.title, 44);
      return isKo
        ? `↳ 완료된 초점(${clearedTitle}) 회수 → '${nextTitle}'로 자동 이동됨`
        : `↳ Cleared completed focus (${clearedTitle}) → auto-switched to '${nextTitle}'`;
    }
    return isKo
      ? `↳ 완료된 초점(${clearedTitle}) 회수됨 (열린 다음 후보 없음)`
      : `↳ Cleared completed focus (${clearedTitle}) (no open candidates left)`;
  }

  if (offSpine && offSpineStreak >= threshold) {
    if ((view?.depth ?? 0) >= 1) {
      const focusTitle = truncateTreeTitle(view.traversal_spine?.at(-1)?.title ?? view.focus_node_id ?? '', 40);
      return isKo
        ? `↳ 연속 ${offSpineStreak}회 초점 밖 작업 중 — '${focusTitle}'로 돌아갈까요, 지금 작업으로 초점을 옮길까요?`
        : `↳ ${offSpineStreak} consecutive off-spine turns — return to '${focusTitle}', or switch focus here?`;
    }
    return isKo
      ? `↳ 연속 ${offSpineStreak}회 별도 작업 중 — 붙잡는 일로 돌아갈까요, 이 작업을 초점으로 올릴까요?`
      : `↳ ${offSpineStreak} consecutive side-thread turns — return to held work, or make this your focus?`;
  }

  return null;
}

export function formatWhereAmI(view, { offSpine = false, offSpineStreak = 0 } = {}) {
  const lines = [];
  const planeLabel = view.plane.toUpperCase();
  const opp = view.opposite_plane;
  const oppText = opp
    ? `  |  [${opp.plane.toUpperCase()}: ${opp.slot_count}/${opp.breadth_limit} slots, ${opp.folded_count} folded${opp.urgent_count > 0 ? `, ${opp.urgent_count} urgent` : ''}]`
    : '';
  const driftLabel = view.drift.status === 'detour'
    ? `detour (depth ${view.depth}, +${view.drift.detour_hops} hop via ${view.drift.detour_reason ?? 'shift'} from ${view.drift.origin_id})`
    : `${view.drift.status} (depth ${view.depth})`;
  const staleText = view.staleness?.is_stale ? `  [STALE ${view.staleness.stale_hours}h]` : '';

  lines.push(`[PLANE: ${planeLabel} ${view.active_slots.length}/${view.breadth_limit}]  Status: ${driftLabel}${staleText}${oppText}`);

  const mapText = view.structural_lineage.length > 0
    ? view.structural_lineage.map((n, i) => (i === view.structural_lineage.length - 1 ? `* ${n.title}` : n.title)).join(' -> ')
    : '(root)';
  lines.push(`MAP (Structural):  ${mapText}`);

  if (view.traversal_spine.length === 0) {
    lines.push(`PATH (Traversal):  [root] (depth 0)`);
  } else {
    view.traversal_spine.forEach((f, idx) => {
      const prefix = idx === 0 ? 'PATH (Traversal):  ' : '                     '.padEnd(19 + idx * 2);
      const marker = idx === view.traversal_spine.length - 1 ? '* ' : '';
      lines.push(`${prefix}+--(${f.entered_via?.rel ?? 'dive'})--> ${marker}${f.title} (${f.node_id})`);
    });
    for (const p of view.parallel_slots ?? []) {
      lines.push(`                     +--(parallel Slot ${p.slot})--> ${p.title} (${p.id})`);
    }
  }

  if (view.preemption_alerts.length > 0) {
    lines.push('');
    lines.push(`PREEMPTION ALERTS (in Folded Shelf):`);
    for (const alert of view.preemption_alerts.slice(0, 4)) {
      const scopeTag = alert.scope === 'outer_frame' ? '[outer frame] ' : '';
      lines.push(`  ! ${scopeTag}${alert.title} (${alert.id}) — ${alert.reason}`);
    }
  }

  lines.push('');
  if (view.focused_leaf && view.active_slots.length === 0) {
    const leaf = view.focused_leaf;
    lines.push(`FOCUSED LEAF @d${view.depth}: [${leaf.kind}] ${leaf.title} (${leaf.status ?? 'open'}) [${leaf.id}]`);
    if (leaf.resume_hint) lines.push(`  hint: ${leaf.resume_hint}`);
    if (Array.isArray(leaf.context_refs) && leaf.context_refs.length > 0) {
      lines.push(`  Context landmarks:`);
      for (const ref of leaf.context_refs) {
        lines.push(`    - (${ref.rel}) [${ref.kind}] ${ref.title} (${ref.status ?? '-'}) [${ref.id}]`);
      }
    }
  } else {
    lines.push(`ACTIVE SLOTS @d${view.depth} (<= ${view.breadth_limit}):`);
    if (view.active_slots.length === 0) {
      lines.push('  (empty)');
    } else {
      for (const s of view.active_slots) {
        const b = s.bubble_up ?? {};
        const badges = [];
        if (s.is_fold || s.has_subtasks) badges.push(`${b.count ?? 0} items`);
        if (s.status) badges.push(s.status);
        if (b.max_priority) badges.push(b.max_priority);
        if (b.min_due_date) badges.push(`due ${b.min_due_date}`);
        if (s.pinned) badges.push('pinned');
        if (s.external_owner) badges.push(`@${s.external_owner}`);
        const badgeStr = badges.length > 0 ? ` (${badges.join(', ')})` : '';
        lines.push(`  ${s.slot}. [${s.kind}] ${s.title}${badgeStr} [${s.id}]`);
        if (s.resume_hint) lines.push(`     hint: ${s.resume_hint}`);
      }
    }
  }

  const shelf = view.folded_shelf;
  const sb = shelf.bubble_up ?? {};
  const shelfDue = sb.min_due_date ? `, min_due: ${sb.min_due_date}` : '';
  lines.push(`  > Folded Shelf (${view.plane}): ${shelf.count} slot-candidate(s) / ${shelf.leaf_count} leaf item(s)${shelfDue}`);
  for (const item of shelf.items.slice(0, 5)) {
    const b = item.bubble_up ?? {};
    const countPart = item.is_fold ? ` (${b.count ?? 0})` : '';
    const duePart = b.min_due_date ? ` [due ${b.min_due_date}]` : '';
    lines.push(`      - [${item.kind}] ${item.title}${countPart}${duePart} (${item.id})`);
  }
  if (shelf.items.length > 5) {
    lines.push(`      ... +${shelf.items.length - 5} more`);
  }

  if ((view.auto_ascended_from?.length ?? 0) > 0) {
    const cleared = view.auto_ascended_from.map((c) => `${c.title} (${c.node_id})`).join(', ');
    lines.push(`AUTO-ASCENDED:     ${cleared}`);
  }
  if (view.auto_switched_to) {
    lines.push(`AUTO-SWITCHED:     ${view.auto_switched_to.title} (${view.auto_switched_to.node_id})`);
  }

  const switchPrompt = buildFocusSwitchPrompt(view, { offSpine, offSpineStreak, lang: 'en' });
  lines.push('');
  if (switchPrompt) {
    lines.push(switchPrompt);
  }
  lines.push('NEXT: ./hey focus dive 1 | ./hey focus ascend [--to root] | ./hey focus swap 2 <id> | ./hey focus fold <ids...> --title "..."');
  return lines.join('\n');
}

function truncateTreeTitle(str, max = 64) {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function normalizeTreeLang(lang) {
  return String(lang ?? '').toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

function shortTreeDate(dateStr, todayStr) {
  const s = String(dateStr ?? '').trim();
  if (!s) return s;
  const year = String(todayStr ?? '').slice(0, 4);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}$/.test(year) && s.startsWith(`${year}-`)) {
    return s.slice(5);
  }
  return s;
}

function localizeStatus(status, lang) {
  const s = String(status ?? '').trim();
  if (!s) return s;
  if (lang === 'ko') {
    const map = {
      doing: '진행 중',
      ready: '대기',
      blocked: '막힘',
      plan: '계획',
      open: '열림',
      active: '진행 중',
    };
    return map[s] ?? s;
  }
  return s === 'plan' ? 'planned' : s;
}

function localizeAlertReason(reason, lang, todayStr) {
  const r = String(reason ?? '').trim();
  const overdueMatch = r.match(/^overdue \(([^)]+)\)$/);
  if (overdueMatch) {
    const d = shortTreeDate(overdueMatch[1], todayStr);
    return lang === 'ko' ? `마감 초과 (${d})` : `overdue (${d})`;
  }
  const dueTodayMatch = r.match(/^due today \(([^)]+)\)$/);
  if (dueTodayMatch) {
    const d = shortTreeDate(dueTodayMatch[1], todayStr);
    return lang === 'ko' ? `오늘 마감 (${d})` : `due today (${d})`;
  }
  if (r.includes('teammate waiting')) {
    return lang === 'ko' ? '팀원 대기 중' : 'teammate waiting';
  }
  return r;
}

function compactTreeStats(node, { lang = 'en', today = null } = {}) {
  const parts = [];
  const b = node?.bubble_up ?? {};
  const isKo = lang === 'ko';
  if (node?.is_fold || node?.has_subtasks) {
    const count = typeof b.count === 'number' ? b.count : 0;
    const doing = b.doing_count ?? 0;
    const blocked = b.blocked_count ?? 0;
    if (doing > 0) parts.push(isKo ? `진행 ${doing}` : `${doing} doing`);
    if (blocked > 0) parts.push(isKo ? `막힘 ${blocked}` : `${blocked} blocked`);
    if (doing === 0 && blocked === 0 && count > 0) {
      parts.push(isKo ? `${count}건` : `${count} ${count === 1 ? 'item' : 'items'}`);
    }
  } else if (node?.status) {
    parts.push(localizeStatus(node.status, lang));
  }
  if (b.overdue_count > 0) {
    parts.push(
      node?.is_fold || node?.has_subtasks
        ? (isKo ? `지연 ${b.overdue_count}` : `${b.overdue_count} overdue`)
        : (isKo ? '마감 초과' : 'overdue')
    );
  }
  if (b.min_due_date) {
    const d = shortTreeDate(b.min_due_date, today);
    parts.push(isKo ? `마감 ${d}` : `due ${d}`);
  }
  if (b.teammate_waiting) {
    parts.push(isKo ? '팀원 대기' : 'teammate waiting');
  }
  return parts.join(' · ');
}

function formatSlotBulletLines(slot, { lang = 'en', today = null, maxChildren = 1 } = {}) {
  const isKo = lang === 'ko';
  const stats = compactTreeStats(slot, { lang, today });
  const mainText = `${truncateTreeTitle(slot.title, 64)}${stats ? ` (${stats})` : ''}`;
  const children = slot?.children;

  if (!Array.isArray(children) || children.length === 0 || maxChildren <= 0) {
    return [`  - ${mainText}`];
  }

  if (maxChildren === 1) {
    const topTitle = truncateTreeTitle(children[0].title, 56);
    const inlineChild = children.length > 1
      ? (isKo ? ` — ${topTitle} 외 ${children.length - 1}건` : ` — ${topTitle} +${children.length - 1} more`)
      : ` — ${topTitle}`;
    return [`  - ${mainText}${inlineChild}`];
  }

  const lines = [`  - ${mainText}`];
  const visible = children.slice(0, maxChildren);
  const remaining = children.length - visible.length;
  for (const child of visible) {
    lines.push(`    - ${truncateTreeTitle(child.title, 56)}`);
  }
  if (remaining > 0) {
    lines.push(isKo ? `    - 외 ${remaining}건` : `    - +${remaining} more`);
  }
  return lines;
}

function formatShelvedLine(shelf, { lang, today, atRoot = false } = {}) {
  const count = atRoot ? shelf?.count : shelf?.count;
  if (!count || count <= 0) return null;
  const isKo = lang === 'ko';
  const sb = atRoot ? shelf : (shelf.bubble_up ?? {});
  const details = [];
  if (sb.overdue_count > 0) {
    details.push(isKo ? `지연 ${sb.overdue_count}` : `${sb.overdue_count} overdue`);
  }
  if (sb.min_due_date) {
    const d = shortTreeDate(sb.min_due_date, today);
    details.push(isKo ? `가장 빠른 마감 ${d}` : `earliest due ${d}`);
  }
  const detailPart = details.length > 0 ? ` (${details.join(' · ')})` : '';
  return isKo
    ? `- **접어둔 일:** ${count}개 묶음${detailPart}`
    : `- **Shelved:** ${count} ${count === 1 ? 'group' : 'groups'}${detailPart}`;
}

/**
 * Render a compact, human-readable Markdown bullet-point summary for Where-Am-I orientation.
 */
export function formatWhereAmITree(
  view,
  { current = null, offSpine = false, lang = 'en', maxChildren = 1, offSpineStreak = 0, switchPrompt = undefined } = {}
) {
  const l = normalizeTreeLang(lang);
  const isKo = l === 'ko';
  const today = view.today ?? null;
  const lines = [];

  // 1. Optional Plane / Bridge Header
  if (view.return_bridge) {
    const planeName = isKo
      ? (view.plane === 'inbox' ? '받은함' : '작업')
      : (view.plane === 'inbox' ? 'Inbox' : 'Work');
    const fromName = isKo
      ? (view.return_bridge.from_plane === 'inbox' ? '받은함' : '작업')
      : (view.return_bridge.from_plane === 'inbox' ? 'Inbox' : 'Work');
    lines.push(isKo
      ? `- **영역:** ${planeName} (${fromName}에서 임시 이동)`
      : `- **Plane:** ${planeName} (stepped over from ${fromName})`);
  } else if (view.plane === 'inbox') {
    lines.push(isKo ? '- **영역:** 받은함' : '- **Plane:** Inbox');
  }

  // 2. Top Current Turn Line (when off-spine or at depth 0)
  if (current && (offSpine || view.depth === 0)) {
    const cur = truncateTreeTitle(current, 68);
    if (offSpine) {
      if (view.depth >= 1) {
        lines.push(isKo ? `- **지금:** ${cur} (현재 초점 밖)` : `- **Now:** ${cur} (outside current focus)`);
      } else {
        lines.push(isKo ? `- **지금:** ${cur} (별도 작업)` : `- **Now:** ${cur} (side thread)`);
      }
    } else {
      lines.push(isKo ? `- **지금:** ${cur}` : `- **Now:** ${cur}`);
    }
  }

  // 3. Main Focus & Holding Sections
  if (view.depth === 0) {
    const slots = view.active_slots ?? [];
    if (slots.length > 0) {
      lines.push(isKo ? '- **붙잡고 있는 일:**' : '- **Holding:**');
      for (const s of slots) {
        lines.push(...formatSlotBulletLines(s, { lang: l, today, maxChildren }));
      }
    } else if ((view.folded_shelf?.count ?? 0) === 0) {
      lines.push(isKo ? '- **붙잡고 있는 일:** 없음' : '- **Holding:** none');
    }

    const shelvedLine = formatShelvedLine(view.folded_shelf, { lang: l, today, atRoot: false });
    if (shelvedLine) lines.push(shelvedLine);
  } else {
    const spine = view.traversal_spine ?? [];
    const lineage = view.structural_lineage ?? [];
    const firstSpineIdx = spine.length > 0 ? lineage.findIndex((n) => n.id === spine[0].node_id) : -1;
    const ancestors = firstSpineIdx > 0 ? lineage.slice(0, firstSpineIdx) : [];

    const allSegments = [
      ...ancestors.map((a) => a.title),
      ...spine.map((f) => f.title),
    ];
    const breadcrumb = allSegments
      .map((t, idx) => truncateTreeTitle(t, idx === allSegments.length - 1 ? 56 : 40))
      .join(' › ');

    const detourSuffix = view.drift?.status === 'detour'
      ? (isKo ? ' (우회 중)' : ' (detour)')
      : '';

    let leafStatPart = '';
    if (view.focused_leaf?.kind === 'task' && (view.active_slots?.length ?? 0) === 0) {
      const leafParts = [];
      if (view.focused_leaf.status) leafParts.push(localizeStatus(view.focused_leaf.status, l));
      if (view.focused_leaf.due_date) {
        const d = shortTreeDate(view.focused_leaf.due_date, today);
        leafParts.push(isKo ? `마감 ${d}` : `due ${d}`);
      }
      if (leafParts.length > 0) leafStatPart = ` (${leafParts.join(' · ')})`;
    }

    lines.push(isKo
      ? `- **초점:** ${breadcrumb}${leafStatPart}${detourSuffix}`
      : `- **Focus:** ${breadcrumb}${leafStatPart}${detourSuffix}`);

    const focusChildren = [];
    if (view.focused_leaf && (view.active_slots?.length ?? 0) === 0) {
      if (view.focused_leaf.kind !== 'task' && (!current || offSpine)) {
        const staleNote = view.staleness?.is_stale
          ? (isKo ? ` · ${view.staleness.stale_hours}시간 전 마지막 이동` : ` · idle ${view.staleness.stale_hours}h`)
          : '';
        focusChildren.push(isKo ? `열린 하위 태스크 없음${staleNote}` : `no open subtasks${staleNote}`);
      }
      if (view.focused_leaf.resume_hint) {
        focusChildren.push(isKo
          ? `메모: ${truncateTreeTitle(view.focused_leaf.resume_hint, 60)}`
          : `note: ${truncateTreeTitle(view.focused_leaf.resume_hint, 60)}`);
      }
      if (current && !offSpine) {
        focusChildren.push(isKo
          ? `**지금:** ${truncateTreeTitle(current, 64)}`
          : `**Now:** ${truncateTreeTitle(current, 64)}`);
      }
    } else if ((view.active_slots?.length ?? 0) > 0) {
      for (const s of view.active_slots ?? []) {
        const st = compactTreeStats(s, { lang: l, today });
        focusChildren.push(`${truncateTreeTitle(s.title, 60)}${st ? ` (${st})` : ''}`);
      }
      if ((view.folded_shelf?.count ?? 0) > 0) {
        const n = view.folded_shelf.leaf_count || view.folded_shelf.count;
        focusChildren.push(isKo
          ? `접어둔 하위 작업 ${n}건`
          : `${n} shelved ${n === 1 ? 'subtask' : 'subtasks'}`);
      }
      if (current && !offSpine) {
        focusChildren.push(isKo
          ? `**지금:** ${truncateTreeTitle(current, 64)}`
          : `**Now:** ${truncateTreeTitle(current, 64)}`);
      }
    } else if (current && !offSpine) {
      focusChildren.push(isKo
        ? `**지금:** ${truncateTreeTitle(current, 64)}`
        : `**Now:** ${truncateTreeTitle(current, 64)}`);
    }

    for (const item of focusChildren) {
      lines.push(`  - ${item}`);
    }

    const parallel = view.parallel_slots ?? [];
    if (parallel.length > 0) {
      lines.push(isKo ? '- **함께 붙잡는 일:**' : '- **Also holding:**');
      for (const p of parallel) {
        lines.push(...formatSlotBulletLines(p, { lang: l, today, maxChildren }));
      }
    }

    const rootSibs = spine[0]?.folded_siblings;
    const shelvedLine = formatShelvedLine(rootSibs, { lang: l, today, atRoot: true });
    if (shelvedLine) lines.push(shelvedLine);
  }

  // 4. Urgent Alerts (up to 3, only when non-empty)
  if (Array.isArray(view.preemption_alerts) && view.preemption_alerts.length > 0) {
    for (const alert of view.preemption_alerts.slice(0, 3)) {
      const reason = localizeAlertReason(alert.reason, l, today);
      lines.push(isKo
        ? `- **긴급:** ${truncateTreeTitle(alert.title, 48)} — ${reason}`
        : `- **Urgent:** ${truncateTreeTitle(alert.title, 48)} — ${reason}`);
    }
  }

  // 5. Opposite Plane Summary (only when non-empty)
  const opp = view.opposite_plane;
  if (opp && (opp.slot_count > 0 || opp.folded_count > 0 || opp.urgent_count > 0)) {
    const urgentPart = opp.urgent_count > 0
      ? (isKo ? ` · 긴급 ${opp.urgent_count}건` : ` · ${opp.urgent_count} urgent`)
      : '';
    if (opp.plane === 'inbox') {
      const total = opp.slot_count + opp.folded_count;
      lines.push(isKo ? `- **받은함:** 열림 ${total}건${urgentPart}` : `- **Inbox:** ${total} open${urgentPart}`);
    } else {
      lines.push(isKo ? `- **작업:** 진행 슬롯 ${opp.slot_count}개${urgentPart}` : `- **Work:** ${opp.slot_count} active${urgentPart}`);
    }
  }

  // 6. Focus Switch / Auto-Advance Notice
  const prompt = switchPrompt !== undefined
    ? switchPrompt
    : buildFocusSwitchPrompt(view, { offSpine, offSpineStreak, lang: l });
  if (prompt) {
    const cleanPrompt = String(prompt).replace(/^↳\s*/, '');
    lines.push(isKo ? `- **안내:** ${cleanPrompt}` : `- **Note:** ${cleanPrompt}`);
  }

  return lines.join('\n');
}

export function formatFocusSuggest(suggestions, plane) {
  if (!suggestions || suggestions.length === 0) {
    return `No fold suggestions on '${plane}' plane.`;
  }
  const lines = [`Fold suggestions on '${plane}' plane (non-binding):`, ''];
  suggestions.forEach((s, idx) => {
    lines.push(`${idx + 1}. ${s.suggested_title} (${s.item_ids.length} items)`);
    lines.push(`   Clues: ${s.clues.join(', ')}`);
    lines.push(`   Run:   ${s.command}`);
  });
  return lines.join('\n');
}

export function formatFocusLog(events) {
  if (!events || events.length === 0) return 'No focus events recorded.';
  return events
    .map((e) => `${e.ts}  [${e.plane}]  ${e.op.padEnd(10)}  ${e.target ?? '-'}${e.hint ? `  hint="${e.hint}"` : ''}`)
    .join('\n');
}

function kstDateAndTime(nowDate = new Date(), overrideDate = null) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(nowDate);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hh = map.hour === '24' ? '00' : map.hour;
  const mm = map.minute;
  return {
    date: overrideDate ?? `${map.year}-${map.month}-${map.day}`,
    time: `${hh}:${mm}`,
    minutes: Number(hh) * 60 + Number(mm),
  };
}

function normalizeOneLineText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

export function formatTurnSummaryLine({
  summary = null,
  cause = null,
  result = null,
  lang = 'en',
  maxLen = 320,
} = {}) {
  normalizeTreeLang(lang);
  const cleanCause = normalizeOneLineText(cause);
  const cleanResult = normalizeOneLineText(result);
  const cleanSummary = normalizeOneLineText(summary);

  let line = '';
  if (cleanCause && cleanResult) {
    line = `${cleanCause} → ${cleanResult}`;
  } else if (cleanCause) {
    line = cleanCause;
  } else if (cleanResult) {
    line = cleanResult;
  } else if (cleanSummary) {
    line = cleanSummary;
  } else {
    return null;
  }

  return truncateTreeTitle(line, maxLen);
}

export function formatTurnSummaryBlock({
  summary = null,
  cause = null,
  result = null,
  lang = 'en',
  maxLen = 320,
} = {}) {
  const line = formatTurnSummaryLine({ summary, cause, result, lang, maxLen });
  if (!line) return '';
  const isKo = normalizeTreeLang(lang) === 'ko';
  return isKo ? `**📝 한 줄 요약:** ${line}` : `**📝 One-Line Summary:** ${line}`;
}

export function formatWhereAmISnapEntry(
  view,
  { current = null, summary = null, cause = null, result = null, offSpine = false, lang = 'en', repo = null, session = null } = {}
) {
  const summaryLine = formatTurnSummaryLine({ summary, cause, result, lang });
  if (summaryLine) {
    const loc = [
      repo ? truncateTreeTitle(repo, 40) : null,
      session ? truncateTreeTitle(session, 40) : null,
    ].filter(Boolean);
    return `${summaryLine}${loc.length > 0 ? ` (${loc.join(' · ')})` : ''}`;
  }

  const l = normalizeTreeLang(lang);
  const isKo = l === 'ko';
  const label = current
    ? truncateTreeTitle(current, 96)
    : (isKo ? '위치 확인' : 'Position check');

  const contextParts = [];
  if ((view?.depth ?? 0) >= 1) {
    const spine = view.traversal_spine ?? [];
    const lineage = view.structural_lineage ?? [];
    const firstSpineIdx = spine.length > 0 ? lineage.findIndex((n) => n.id === spine[0].node_id) : -1;
    const ancestors = firstSpineIdx > 0 ? lineage.slice(0, firstSpineIdx) : [];
    const allSegments = [...ancestors.map((a) => a.title), ...spine.map((f) => f.title)];
    const breadcrumb = allSegments
      .map((t, idx) => truncateTreeTitle(t, idx === allSegments.length - 1 ? 52 : 36))
      .join(' › ');
    const focusId = view.focus_node_id && /^(?:task|initiative|goal)_/.test(view.focus_node_id)
      ? ` (\`${view.focus_node_id}\`)`
      : '';
    if (breadcrumb) {
      contextParts.push(isKo ? `초점: ${breadcrumb}${focusId}` : `Focus: ${breadcrumb}${focusId}`);
    }
    if (offSpine) {
      contextParts.push(isKo ? '현재 초점 밖' : 'outside focus');
    }
  } else {
    if (offSpine) {
      contextParts.push(isKo ? '별도 작업' : 'side thread');
    }
    const slots = (view?.active_slots ?? []).slice(0, 2);
    if (slots.length > 0) {
      const slotStr = slots
        .map((s) => `${truncateTreeTitle(s.title, 42)}${s.kind === 'task' && s.id ? ` (\`${s.id}\`)` : ''}`)
        .join(', ');
      contextParts.push(isKo ? `붙잡는 일: ${slotStr}` : `Holding: ${slotStr}`);
    }
  }

  const loc = [
    repo ? truncateTreeTitle(repo, 40) : null,
    session ? truncateTreeTitle(session, 40) : null,
  ].filter(Boolean);
  if (loc.length > 0) {
    contextParts.push(isKo ? `위치: ${loc.join(' · ')}` : `at: ${loc.join(' · ')}`);
  }

  return `${label}${contextParts.length > 0 ? ` (${contextParts.join(' | ')})` : ''}`;
}

/**
 * Append a timestamped entry under `## Log` in
 * `workspace/<member>/logs/YYYY-MM-DD.md` without touching `focus/` state.
 */
export function appendWhereAmISnapLog(
  repoRoot,
  view,
  {
    member = null,
    current = null,
    summary = null,
    cause = null,
    result = null,
    offSpine = false,
    lang = 'en',
    repo = null,
    session = null,
    today = null,
    now = null,
    dedupeMinutes = 5,
  } = {}
) {
  const targetMember = member ?? view?.member;
  if (!targetMember) {
    throw new Error('appendWhereAmISnapLog requires member or view.member');
  }
  const nowDate = now ? new Date(now) : new Date();
  const { date, time, minutes } = kstDateAndTime(nowDate, today ?? (now ? null : view?.today) ?? null);
  const body = formatWhereAmISnapEntry(view, { current, summary, cause, result, offSpine, lang, repo, session });
  const bullet = `- ${time} — ${body}`;

  const relPath = `workspace/${targetMember}/logs/${date}.md`;
  const absPath = resolve(repoRoot, relPath);
  mkdirSync(resolve(repoRoot, 'workspace', targetMember, 'logs'), { recursive: true });

  if (!existsSync(absPath)) {
    const content = [
      `# ${date}`,
      '',
      '## Plan',
      '',
      '## Log',
      '<!-- Time-stamped entries in KST. Format: "- HH:MM — description" -->',
      bullet,
      '',
    ].join('\n');
    writeFileSync(absPath, content, 'utf8');
    return { path: relPath, bullet, created: true, skippedDuplicate: false };
  }

  const raw = readFileSync(absPath, 'utf8');
  const lines = raw.split('\n');
  const logHeadingIdx = lines.findIndex((l) => /^## Log\s*$/.test(l));

  if (logHeadingIdx !== -1) {
    let sectionEndIdx = lines.length;
    for (let i = logHeadingIdx + 1; i < lines.length; i += 1) {
      if (/^## /.test(lines[i]) || /^<!--\s*(?:fisher:|external-activity:)/.test(lines[i])) {
        sectionEndIdx = i;
        break;
      }
    }

    let lastContentIdx = logHeadingIdx;
    for (let i = sectionEndIdx - 1; i > logHeadingIdx; i -= 1) {
      if (lines[i].trim().length > 0) {
        lastContentIdx = i;
        break;
      }
    }

    for (let i = lastContentIdx; i > logHeadingIdx; i -= 1) {
      const m = lines[i].match(/^- (\d{2}):(\d{2})\s+—\s+(.+)$/);
      if (m) {
        const prevMinutes = Number(m[1]) * 60 + Number(m[2]);
        const prevBody = m[3].trim();
        if (prevBody === body && minutes >= prevMinutes && minutes - prevMinutes <= dedupeMinutes) {
          return { path: relPath, bullet, created: false, skippedDuplicate: true };
        }
        break;
      }
    }

    const before = lines.slice(0, lastContentIdx + 1);
    const after = lines.slice(sectionEndIdx);
    const updatedLines = [...before, bullet, ...(after.length > 0 ? ['', ...after] : [])];
    const updated = `${updatedLines.join('\n').replace(/\n+$/, '')}\n`;
    writeFileSync(absPath, updated, 'utf8');
    return { path: relPath, bullet, created: false, skippedDuplicate: false };
  }

  const insertBeforeIdx = lines.findIndex((l) =>
    /^## External Signals\b|^<!--\s*(?:fisher:|external-activity:)|^## Reflection\b/.test(l)
  );
  const logBlock = [
    '## Log',
    '<!-- Time-stamped entries in KST. Format: "- HH:MM — description" -->',
    bullet,
  ];

  let updatedLines;
  if (insertBeforeIdx !== -1) {
    const before = lines.slice(0, insertBeforeIdx);
    while (before.length > 0 && before.at(-1).trim() === '') before.pop();
    const after = lines.slice(insertBeforeIdx);
    updatedLines = [...before, '', ...logBlock, '', ...after];
  } else {
    const trimmed = [...lines];
    while (trimmed.length > 0 && trimmed.at(-1).trim() === '') trimmed.pop();
    updatedLines = [...trimmed, '', ...logBlock];
  }

  const updated = `${updatedLines.join('\n').replace(/\n+$/, '')}\n`;
  writeFileSync(absPath, updated, 'utf8');
  return { path: relPath, bullet, created: false, skippedDuplicate: false };
}
