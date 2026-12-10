import type { GoalRollup, InitiativeRollup } from "./manifest.js"
import type { Task } from "./types.js"

export type DeliveryProgress = {
  done: number
  total: number
  blocked: number
  archived: number
  percent: number | null
}

/** Delivery only. It never represents the goal's measured outcome. */
export function taskDeliveryProgress(tasks: Task[]): DeliveryProgress {
  const unique = [...new Map(tasks.map((task) => [task.id, task])).values()]
  const done = unique.filter((task) => task.status === "done").length
  const total = unique.length
  return {
    done,
    total,
    blocked: unique.filter((task) => task.status === "blocked").length,
    archived: unique.filter((task) => task.status === "archived").length,
    percent: total === 0 ? null : Math.round((done / total) * 100),
  }
}

export function initiativeDeliveryProgress(rollup: InitiativeRollup): DeliveryProgress {
  return taskDeliveryProgress(rollup.tasks)
}

export function goalDeliveryProgress(rollup: GoalRollup): DeliveryProgress {
  // A task may belong to two contributing initiatives. Count it once.
  // Archived initiatives are still visible in the goal, but their historical
  // tasks do not inflate the current delivery denominator.
  return taskDeliveryProgress(
    rollup.initiatives
      .filter(({ initiative }) => initiative.status !== "archived")
      .flatMap(({ tasks }) => tasks)
  )
}
