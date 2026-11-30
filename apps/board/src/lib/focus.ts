import { buildBothPlanesFocusView as buildBothPlanesFocusViewRaw } from "../../../../scripts/lib/focus-locus.mjs"
import { resolveFocusBreadth as resolveFocusBreadthRaw } from "../../../../scripts/lib/members.mjs"
import { repoRoot } from "./repo.js"

export interface BubbleUpSummary {
  count: number
  doing_count: number
  blocked_count: number
  min_due_date: string | null
  overdue_count: number
  due_soon_count: number
  planned_today_count?: number
  direct_member_send_count?: number
  max_priority: "do" | "plan" | "routine" | "drop" | null
  teammate_waiting: boolean
  lanes_present: string[]
}

export interface FocusCandidate {
  id: string
  kind: string
  title: string
  status?: string | null
  priority?: "do" | "plan" | "routine" | "drop" | null
  owner?: string | null
  area?: string | null
  due_date?: string | null
  planned_date?: string | null
  path?: string | null
  is_fold?: boolean
  has_subtasks?: boolean
  slot?: number
  pinned?: boolean
  parked?: boolean
  resume_hint?: string | null
  external_owner?: string | null
  from?: string | null
  inbox_kind?: string | null
  direct_member_send?: boolean
  task_ref?: string | null
  captured_at?: string | null
  member_ids?: string[]
  children?: FocusCandidate[]
  bubble_up: BubbleUpSummary
}

export interface FocusSuggestion {
  plane: "work" | "inbox"
  suggested_title: string
  item_ids: string[]
  clues: string[]
  command: string
}

export interface FocusSpineFrame {
  depth: number
  node_id: string
  title: string
  kind: string
  entered_via?: { rel: string; from_id?: string; from_plane?: string; to_plane?: string }
  entered_at?: string | null
  resume_hint?: string | null
}

export interface FocusContextRef {
  id: string
  kind: string
  rel: string
  title: string
  status?: string | null
}

export interface FocusedLeaf {
  id: string
  kind: string
  title: string
  status?: string | null
  priority?: "do" | "plan" | "routine" | "drop" | null
  due_date?: string | null
  planned_date?: string | null
  owner?: string | null
  area?: string | null
  from?: string | null
  captured_at?: string | null
  path?: string | null
  resume_hint?: string | null
  context_refs?: FocusContextRef[]
}

export interface FocusPlaneView {
  member: string
  today: string
  active_plane: "work" | "inbox"
  plane: "work" | "inbox"
  breadth_limit: number
  depth: number
  focus_node_id: string | null
  focused_leaf?: FocusedLeaf | null
  parallel_slots?: FocusCandidate[]
  structural_lineage: Array<{ id: string; kind: string; title: string }>
  traversal_spine: FocusSpineFrame[]
  drift: {
    status: "at_root" | "aligned" | "detour"
    detour_hops: number
    divergence_depth?: number
    detour_reason?: string
    origin_id: string | null
    current_id?: string | null
  }
  staleness?: {
    last_active_at: string | null
    stale_hours: number
    is_stale: boolean
  }
  return_bridge?: {
    from_plane: string
    from_node_id: string | null
    ts: string | null
  } | null
  active_slots: FocusCandidate[]
  folded_shelf: {
    count: number
    leaf_count: number
    bubble_up: BubbleUpSummary
    items: FocusCandidate[]
  }
  preemption_alerts: Array<{
    id: string
    title: string
    reason: string
    scope?: "local" | "outer_frame"
  }>
  opposite_plane?: {
    plane: "work" | "inbox"
    breadth_limit: number
    slot_count: number
    folded_count: number
    urgent_count: number
  } | null
}

export interface BothPlanesFocusView {
  member: string
  today: string
  active_plane: "work" | "inbox"
  cognitive_load?: {
    work_slots: number
    inbox_slots: number
    combined_active: number
    dual_plane_overload: boolean
  }
  planes: {
    work: FocusPlaneView
    inbox: FocusPlaneView
  }
}

const buildBothPlanesFocusView = buildBothPlanesFocusViewRaw as unknown as (
  root: string,
  opts: { member: string; breadth?: number | null; today?: string | null }
) => BothPlanesFocusView

const resolveFocusBreadth = resolveFocusBreadthRaw as unknown as (
  root: string,
  member: string,
  opts?: { plane?: "work" | "inbox" }
) => number

export function loadFocusForMember(member: string): BothPlanesFocusView {
  return buildBothPlanesFocusView(repoRoot, { member })
}

export function getMemberFocusBreadth(member: string): {
  work: number
  inbox: number
} {
  return {
    work: resolveFocusBreadth(repoRoot, member, { plane: "work" }),
    inbox: resolveFocusBreadth(repoRoot, member, { plane: "inbox" }),
  }
}
