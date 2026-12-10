import { Hono, type Context } from "hono"

export type MeterReading = {
  status: string
  value?: number | null
  unit?: string | null
  asOf?: string | null
  basis?: string | null
  measure?: string | null
  source?: string | null
  artifactId?: string | null
  metric?: string | null
  excludedCosts?: string[]
  reasonCodes?: string[]
  meter?: string
}

export type MeterHandler = (c: Context) => Promise<Response> | Response

export type GoalMetricOptions = {
  meters?: Record<string, MeterHandler>
  legacyGoalToMeter?: Record<string, string>
  extraRoutes?: (app: Hono) => void
}

export function goalMetricRoutes(options: GoalMetricOptions = {}): Hono {
  const app = new Hono()
  const meters = options.meters ?? {}
  const legacyGoalToMeter = options.legacyGoalToMeter ?? {}

  if (options.extraRoutes) {
    options.extraRoutes(app)
  }

  app.get("/meter/:meterKey", async (c) => {
    const meterKey = c.req.param("meterKey")
    const handler = meters[meterKey]
    if (!handler) {
      return c.json({ status: "unmeasured", meter: meterKey } satisfies MeterReading, 200, {
        "Cache-Control": "no-store",
      })
    }
    return handler(c)
  })

  app.get("/:goalId", async (c) => {
    const goalId = c.req.param("goalId")
    const mappedMeter = legacyGoalToMeter[goalId]
    const handler = mappedMeter ? meters[mappedMeter] : undefined
    if (!handler) {
      return c.json({ status: "unmeasured" } satisfies MeterReading, 200, {
        "Cache-Control": "no-store",
      })
    }
    return handler(c)
  })

  return app
}
