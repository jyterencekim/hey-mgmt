import { describe, expect, it } from "vitest"
import { goalDeliveryProgress, taskDeliveryProgress } from "./progress"
import type { GoalRollup } from "./manifest"
import type { Task, Initiative } from "./types"

const task = (id: string, status: string): Task => ({ id, status, type: "task" }) as Task
const initiative = (id: string, status: string): Initiative => ({ id, status, type: "initiative" }) as Initiative

describe("delivery progress", () => {
  it("counts unique tasks and does not treat blocked or archived as done", () => {
    expect(taskDeliveryProgress([task("a", "done"), task("a", "done"), task("b", "blocked"), task("c", "archived")])).toEqual({
      done: 1, total: 3, blocked: 1, archived: 1, percent: 33,
    })
  })

  it("shows no percentage when there is no linked work", () => {
    expect(taskDeliveryProgress([]).percent).toBeNull()
  })

  it("does not let archived initiatives inflate current goal delivery", () => {
    const rollup = {
      initiatives: [
        { initiative: initiative("current", "active"), tasks: [task("a", "done"), task("b", "ready")] },
        { initiative: initiative("past", "archived"), tasks: [task("c", "done")] },
      ],
    } as GoalRollup
    expect(goalDeliveryProgress(rollup)).toMatchObject({ done: 1, total: 2, percent: 50 })
  })
})
