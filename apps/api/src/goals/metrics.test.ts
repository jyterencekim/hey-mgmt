import assert from "node:assert/strict"
import { test } from "node:test"
import { goalMetricRoutes } from "./metrics.js"

test("unregistered meter returns unmeasured", async () => {
  const app = goalMetricRoutes()
  const res = await app.request("http://localhost/meter/custom.unknown")
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { status: "unmeasured", meter: "custom.unknown" })
})

test("registered meter resolves via /meter/:meterKey and legacy /:goalId fallback", async () => {
  const app = goalMetricRoutes({
    meters: {
      "team.velocity": (c) =>
        c.json({ status: "fresh", value: 42, unit: "tasks", meter: "team.velocity" }, 200, {
          "Cache-Control": "no-store",
        }),
    },
    legacyGoalToMeter: {
      "goal_team-velocity": "team.velocity",
    },
  })

  const byMeter = await app.request("http://localhost/meter/team.velocity")
  assert.equal(byMeter.status, 200)
  assert.deepEqual(await byMeter.json(), {
    status: "fresh",
    value: 42,
    unit: "tasks",
    meter: "team.velocity",
  })

  const byLegacyGoal = await app.request("http://localhost/goal_team-velocity")
  assert.equal(byLegacyGoal.status, 200)
  assert.equal((await byLegacyGoal.json()).value, 42)

  const unmappedGoal = await app.request("http://localhost/goal_other")
  assert.equal(unmappedGoal.status, 200)
  assert.deepEqual(await unmappedGoal.json(), { status: "unmeasured" })
})
