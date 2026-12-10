// Initiative priority for the roadmap. Few initiatives carry their own
// `priority`, so an initiative ranks by its own value when set, else by the
// most urgent Eisenhower quadrant among its open tasks
// (decision_adr-replace-p0-p3-priority-wit). Pure: used by the roadmap page
// and the GoalTimeline island alike.

export type PriorityKey = "do" | "plan" | "routine" | "drop" | "none"

export const PRIORITY_ORDER: PriorityKey[] = ["do", "plan", "routine", "drop", "none"]

const RANK: Record<PriorityKey, number> = { do: 0, plan: 1, routine: 2, drop: 3, none: 4 }
const CLOSED_TASK = new Set(["done", "archived", "cancelled"])

interface PrioritizedTask {
  status: string | null
  priority?: string | null
}

interface PrioritizedInitiative {
  title: string
  priority?: string | null
  timeline_start?: string | null
  timeline_end?: string | null
}

function asKey(value: string | null | undefined): PriorityKey {
  return value && value in RANK ? (value as PriorityKey) : "none"
}

export function effectivePriority(
  initiative: PrioritizedInitiative,
  tasks: PrioritizedTask[]
): PriorityKey {
  const own = asKey(initiative.priority)
  if (own !== "none") return own
  let best: PriorityKey = "none"
  for (const task of tasks) {
    if (task.status && CLOSED_TASK.has(task.status)) continue
    const key = asKey(task.priority)
    if (RANK[key] < RANK[best]) best = key
  }
  return best
}

/** Priority first, then start date (unscheduled last), then title. */
export function compareByPriority<T extends PrioritizedInitiative>(
  a: T,
  aTasks: PrioritizedTask[],
  b: T,
  bTasks: PrioritizedTask[]
): number {
  const pa = RANK[effectivePriority(a, aTasks)]
  const pb = RANK[effectivePriority(b, bTasks)]
  if (pa !== pb) return pa - pb
  const as = a.timeline_start ?? a.timeline_end ?? "9999"
  const bs = b.timeline_start ?? b.timeline_end ?? "9999"
  if (as !== bs) return as < bs ? -1 : 1
  return a.title.localeCompare(b.title)
}
