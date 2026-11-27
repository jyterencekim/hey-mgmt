import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadManifest } from './indexer.mjs';
import { listInboxItems } from './inbox.mjs';
import { resolveFocusBreadth } from './members.mjs';
import { appendFocusEvent, loadFocusEvents } from './focus-events.mjs';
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

  // Self-healing spine: pop frames whose node no longer exists or has 0 open children when terminal
  const spine = [...nav.spine];
  while (spine.length > 0) {
    const top = spine.at(-1);
    const entry = manifestById.get(top.node_id);
    const inboxEntry = openInboxById.get(top.node_id);
    const isTerminal = entry && ['done', 'archived', 'cancelled'].includes(entry.status);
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
      (isTerminal || (!entry && !inboxEntry && !foldState.manualFolds.has(top.node_id) && !top.node_id.startsWith('fold_ont_')))
    ) {
      spine.pop();
    } else {
      break;
    }
  }

  const currentParentId = spine.at(-1)?.node_id ?? null;
  const depthKey = depthKeyForSpine(spine);
  const candidates = buildPlaneCandidates({
    member,
    plane,
    manifest,
    openInbox,
    foldState,
    parentNodeId: currentParentId,
    today,
  });

  const allocated = allocateSlotsAndShelf({
    candidates,
    breadth,
    nav,
    depthKey,
    member,
    today,
  });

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

export function runFocusDive(repoRoot, { member, target, plane = null, hint = null, breadth = null } = {}) {
  const before = buildWhereAmI(repoRoot, { member, plane, breadth, includeOtherPlane: false });
  const resolved = resolveSlotOrTarget(before, target);
  const fromId = before.traversal_spine.at(-1)?.node_id ?? `slot_${resolved.slot ?? 1}`;
  const rel = resolved.edgeRel
    ?? (before.traversal_spine.length === 0 ? 'slot_dive' : inferEdgeRelFromManifest(repoRoot, fromId, resolved.targetId));
  const res = appendFocusEvent(repoRoot, member, {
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
  if (before.traversal_spine.length === 0) {
    return { event: null, unchanged: true, view: buildWhereAmI(repoRoot, { member, plane: before.plane, breadth }) };
  }
  const top = before.traversal_spine.at(-1);
  const toStr = to !== undefined && to !== null ? String(to).trim() : null;
  const toRoot = Boolean(root) || toStr === 'root' || toStr === '0';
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

export function formatWhereAmI(view) {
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

  lines.push('');
  lines.push('NEXT: ./hey focus dive 1 | ./hey focus ascend [--to root] | ./hey focus swap 2 <id> | ./hey focus fold <ids...> --title "..."');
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
