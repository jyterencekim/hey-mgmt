// Freshness verdicts: every node has an `as_of`; each namespace has a refresh
// budget; older than budget = stale. Terminal nodes are exempt from staleness.
const DAY = 86400;

// Budget per namespace (seconds). null = not on a cadence (verdict n/a).
export const BUDGETS = {
  ext: 7 * DAY,        // Fisher external activity is re-ingested continuously
  question: 30 * DAY,  // open human questions older than 30 days need triage
  mgmt: 60 * DAY,      // an active artifact untouched for two months is suspect
  tacit: 60 * DAY,     // captured tacit items should be reviewed/promoted
  mem: 120 * DAY,      // memories older than four months deserve a re-check
  skill: 120 * DAY,    // owned skills should be reviewed periodically
  vocab: null,
  src: null,
  concept: null,
  rule: null,
  proc: null,
  frame: null,
};

const TERMINAL = new Set([
  'done', 'archived', 'cancelled', 'superseded', 'rejected', 'retired',
  'missed', 'hit', 'adopted', 'promoted', 'answered', 'personal-only', 'archive',
]);

/** @returns {{as_of, age_seconds, budget_seconds, verdict}} verdict: fresh | stale | unknown | n/a */
export function freshnessOf(node, now = Date.now()) {
  const budget = node.meta?.cadence_seconds ?? BUDGETS[node.ns] ?? null;
  const asOf = node.as_of ?? node.updated_at ?? null;
  if (budget == null) return { as_of: asOf, age_seconds: null, budget_seconds: null, verdict: 'n/a' };
  if (!asOf) return { as_of: null, age_seconds: null, budget_seconds: budget, verdict: 'unknown' };
  const t = Date.parse(asOf);
  if (Number.isNaN(t)) return { as_of: asOf, age_seconds: null, budget_seconds: budget, verdict: 'unknown' };
  const age = Math.max(0, Math.floor((now - t) / 1000));
  if (TERMINAL.has(node.status)) {
    return { as_of: asOf, age_seconds: age, budget_seconds: budget, verdict: 'n/a' };
  }
  return { as_of: asOf, age_seconds: age, budget_seconds: budget, verdict: age > budget ? 'stale' : 'fresh' };
}

export function formatFreshness(f) {
  if (f.verdict === 'n/a') return '';
  const d = f.age_seconds == null ? '?' : `${Math.floor(f.age_seconds / DAY)}d`;
  return f.verdict === 'stale' ? ` ⚠ stale (${d} > ${Math.floor(f.budget_seconds / DAY)}d budget, as of ${f.as_of})` : ` (${f.verdict}, ${d})`;
}
