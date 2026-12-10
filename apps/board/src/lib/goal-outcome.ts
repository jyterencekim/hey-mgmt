import type { GoalDetail, GoalDodItem, GoalQuantitativeDod } from "./types.js"

const ARTIFACT_ID_RE =
  /^(?:task|decision|meeting|playbook|note|initiative|goal)_[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/

export function isArtifactId(ref: string): boolean {
  return ARTIFACT_ID_RE.test(ref.trim())
}

function formatUnitSuffix(unit: string | null): string {
  if (!unit) return ""
  return unit === "%" ? "%" : ` ${unit}`
}

export function formatQuantTarget(item: GoalQuantitativeDod): string {
  const suffix = formatUnitSuffix(item.unit)
  if (item.operator === "trend_up") return "Trend ↑"
  if (item.operator === "trend_down") return "Trend ↓"
  if (item.target === null || item.target === undefined) {
    return `${item.operator} TBD${suffix}`
  }
  if (item.operator === "between" && Array.isArray(item.target)) {
    return `${item.target[0]}–${item.target[1]}${suffix}`
  }
  return `${item.operator} ${item.target}${suffix}`
}

export type GoalOutcomeSummary = {
  total: number
  quantitative: number
  qualitative: number
  met: number
  open: number
  readyForOwnerReview: boolean
}

export function summarizeGoalOutcome(detail: GoalDetail): GoalOutcomeSummary {
  const items: GoalDodItem[] = detail.definition_of_done ?? []
  let quantitative = 0
  let qualitative = 0
  let met = 0
  let open = 0
  let hasMissed = false

  for (const item of items) {
    if (item.kind === "quantitative") quantitative += 1
    else qualitative += 1

    const st = item.status ?? "open"
    if (st === "met" || st === "waived") {
      met += 1
    } else if (st === "missed") {
      hasMissed = true
      open += 1
    } else {
      open += 1
    }
  }

  return {
    total: items.length,
    quantitative,
    qualitative,
    met,
    open,
    readyForOwnerReview: items.length > 0 && open === 0 && !hasMissed,
  }
}

export type LiveReadingInput = {
  status?: string
  value?: number | null
  unit?: string | null
  basis?: string | null
}

export type LiveReadingVerdict =
  | "on_target"
  | "off_target"
  | "estimate"
  | "proxy"
  | "tbd"
  | "unmeasured"

export function evaluateLiveReading(
  item: GoalQuantitativeDod,
  reading: LiveReadingInput | null | undefined
): LiveReadingVerdict {
  if (!reading || typeof reading.value !== "number" || !Number.isFinite(reading.value)) {
    return "unmeasured"
  }
  if (reading.basis === "estimate" || reading.status === "estimate") {
    return "estimate"
  }
  if (reading.basis === "proxy") {
    return "proxy"
  }
  if (reading.status !== "fresh") {
    return "unmeasured"
  }
  if (
    item.operator === "trend_up" ||
    item.operator === "trend_down" ||
    item.target === null ||
    item.target === undefined
  ) {
    return "tbd"
  }
  if (
    item.unit &&
    reading.unit &&
    item.unit.trim().toLowerCase() !== reading.unit.trim().toLowerCase()
  ) {
    return "unmeasured"
  }

  const v = reading.value
  let satisfied = false
  if (item.operator === ">=") satisfied = v >= (item.target as number)
  else if (item.operator === "<=") satisfied = v <= (item.target as number)
  else if (item.operator === ">") satisfied = v > (item.target as number)
  else if (item.operator === "<") satisfied = v < (item.target as number)
  else if (item.operator === "==") satisfied = v === (item.target as number)
  else if (item.operator === "between" && Array.isArray(item.target)) {
    satisfied = v >= item.target[0] && v <= item.target[1]
  }

  return satisfied ? "on_target" : "off_target"
}
