import { describe, expect, it } from "vitest"
import {
  evaluateLiveReading,
  formatQuantTarget,
  isArtifactId,
  summarizeGoalOutcome,
} from "./goal-outcome"
import type { GoalDetail, GoalQuantitativeDod } from "./types"

const baseQuant: GoalQuantitativeDod = {
  id: "q1",
  kind: "quantitative",
  criterion: "Net APY >= 3%",
  metric: "Net APY",
  operator: ">=",
  target: 3,
  unit: "%",
  window: null,
  meter: "monitoring.net_apy",
  current: null,
  status: null,
  verification: null,
  verified_by: null,
  verified_at: null,
  evidence: [],
}

describe("formatQuantTarget", () => {
  it("formats numeric, band, TBD, and trend targets", () => {
    expect(formatQuantTarget(baseQuant)).toBe(">= 3%")
    expect(formatQuantTarget({ ...baseQuant, operator: "==", target: 0, unit: "USD" })).toBe("== 0 USD")
    expect(formatQuantTarget({ ...baseQuant, operator: "<=", target: null, unit: "minutes" })).toBe("<= TBD minutes")
    expect(formatQuantTarget({ ...baseQuant, operator: "between", target: [3, 5], unit: "%" })).toBe("3–5%")
    expect(formatQuantTarget({ ...baseQuant, operator: "trend_up", target: null, unit: "USD" })).toBe("Trend ↑")
    expect(formatQuantTarget({ ...baseQuant, operator: "trend_down", target: null, unit: "ms" })).toBe("Trend ↓")
  })
})

describe("summarizeGoalOutcome", () => {
  it("counts qualitative/quantitative items and signals readyForOwnerReview when all met/waived", () => {
    const detail: GoalDetail = {
      target: null,
      metric: null,
      current: null,
      target_date: "2026-12-31",
      definition_of_done: [
        {
          id: "qual-1",
          kind: "qualitative",
          criterion: "Limits configured",
          status: "met",
          verification: null,
          verified_by: "lead",
          verified_at: "2026-12-01",
          evidence: ["note_audit"],
        },
        { ...baseQuant, status: "waived" },
      ],
    }
    expect(summarizeGoalOutcome(detail)).toEqual({
      total: 2,
      quantitative: 1,
      qualitative: 1,
      met: 2,
      open: 0,
      readyForOwnerReview: true,
    })
  })
})

describe("evaluateLiveReading", () => {
  it("evaluates fresh matching readings and blocks auto-met for estimates, proxies, stale, or unit mismatches", () => {
    expect(evaluateLiveReading(baseQuant, { status: "fresh", value: 3.5, unit: "%" })).toBe("on_target")
    expect(evaluateLiveReading(baseQuant, { status: "fresh", value: 2.1, unit: "%" })).toBe("off_target")
    expect(evaluateLiveReading(baseQuant, { status: "estimate", value: 4.0, unit: "%", basis: "estimate" })).toBe("estimate")
    expect(evaluateLiveReading(baseQuant, { status: "fresh", value: 4.0, unit: "%", basis: "proxy" })).toBe("proxy")
    expect(evaluateLiveReading(baseQuant, { status: "stale", value: 4.0, unit: "%" })).toBe("unmeasured")
    expect(evaluateLiveReading(baseQuant, { status: "fresh", value: 4.0, unit: "USD" })).toBe("unmeasured")
    expect(evaluateLiveReading({ ...baseQuant, target: null }, { status: "fresh", value: 4.0, unit: "%" })).toBe("tbd")
  })
})

describe("isArtifactId", () => {
  it("distinguishes internal artifact IDs from URLs or prose", () => {
    expect(isArtifactId("note_risk-audit")).toBe(true)
    expect(isArtifactId("https://example.com/report")).toBe(false)
  })
})
