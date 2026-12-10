const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T/;

export const GOAL_DOD_KINDS = new Set(['qualitative', 'quantitative']);
export const GOAL_DOD_STATUSES = new Set(['open', 'in_progress', 'met', 'missed', 'waived']);
export const GOAL_DOD_OPERATORS = new Set(['>=', '<=', '>', '<', '==', 'between', 'trend_up', 'trend_down']);
export const GOAL_DOD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const GOAL_METER_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
export const ARTIFACT_REF_RE = /^(?:task|decision|meeting|playbook|note|initiative|goal)_[a-z0-9][a-z0-9-]{0,48}[a-z0-9]$/;
export const COMMON_DOD_FIELDS = new Set([
  'id',
  'kind',
  'criterion',
  'status',
  'verification',
  'verified_by',
  'verified_at',
  'evidence',
]);
export const QUANT_ONLY_FIELDS = new Set([
  'metric',
  'operator',
  'target',
  'unit',
  'window',
  'meter',
  'current',
]);

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((entry) => isNonEmptyString(entry));
}

function isDateOnly(value) {
  return typeof value === 'string' && DATE_ONLY_RE.test(value);
}

function isIsoDateTime(value) {
  return typeof value === 'string' && ISO_DATETIME_RE.test(value) && !Number.isNaN(Date.parse(value));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asStringOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

function normalizeDateOnly(value) {
  const raw = asStringOrNull(value);
  if (!raw) return null;
  const m = raw.match(/^(\d{4}-\d{2}-\d{2})T/);
  return m ? m[1] : raw;
}

function pushError(issues, artifact, message) {
  issues.push({ level: 'error', id: artifact.id, path: artifact.relativePath, message });
}

function pushWarning(issues, artifact, message) {
  issues.push({ level: 'warning', id: artifact.id, path: artifact.relativePath, message });
}

export function validateGoalDodSchema(artifact, issues) {
  const fm = artifact.frontmatter ?? {};

  if (
    'target_date' in fm &&
    fm.target_date !== null &&
    fm.target_date !== undefined &&
    !(isDateOnly(fm.target_date) || isIsoDateTime(fm.target_date))
  ) {
    pushError(issues, artifact, 'target_date must be YYYY-MM-DD or an ISO 8601 datetime');
  }

  if (!('definition_of_done' in fm) || fm.definition_of_done === null || fm.definition_of_done === undefined) {
    return;
  }

  if (!Array.isArray(fm.definition_of_done)) {
    pushError(issues, artifact, 'definition_of_done must be an array');
    return;
  }

  const seenIds = new Set();

  for (let i = 0; i < fm.definition_of_done.length; i++) {
    const entry = fm.definition_of_done[i];

    if (typeof entry === 'string') {
      if (entry.trim() === '') {
        pushError(issues, artifact, `definition_of_done[${i}] must be a non-empty string`);
      }
      continue;
    }

    if (!isPlainObject(entry)) {
      pushError(issues, artifact, `definition_of_done[${i}] must be a non-empty string or an object`);
      continue;
    }

    for (const key of Object.keys(entry)) {
      if (!COMMON_DOD_FIELDS.has(key) && !QUANT_ONLY_FIELDS.has(key)) {
        pushError(issues, artifact, `definition_of_done[${i}] has unknown field '${key}'`);
      }
    }

    if (typeof entry.kind !== 'string' || !GOAL_DOD_KINDS.has(entry.kind)) {
      pushError(
        issues,
        artifact,
        `definition_of_done[${i}].kind must be one of: ${[...GOAL_DOD_KINDS].join(', ')}`
      );
    }

    if (!isNonEmptyString(entry.criterion)) {
      pushError(issues, artifact, `definition_of_done[${i}].criterion must be a non-empty string`);
    }

    if ('id' in entry && entry.id !== null && entry.id !== undefined) {
      if (typeof entry.id !== 'string' || !GOAL_DOD_ID_RE.test(entry.id)) {
        pushError(issues, artifact, `definition_of_done[${i}].id must match ${GOAL_DOD_ID_RE}`);
      } else if (seenIds.has(entry.id)) {
        pushError(issues, artifact, `duplicate definition_of_done id '${entry.id}'`);
      } else {
        seenIds.add(entry.id);
      }
    }

    if ('status' in entry && entry.status !== null && entry.status !== undefined) {
      if (typeof entry.status !== 'string' || !GOAL_DOD_STATUSES.has(entry.status)) {
        pushError(
          issues,
          artifact,
          `definition_of_done[${i}].status must be one of: ${[...GOAL_DOD_STATUSES].join(', ')}`
        );
      }
    }

    if ('verification' in entry && entry.verification !== null && entry.verification !== undefined) {
      if (!isNonEmptyString(entry.verification)) {
        pushError(issues, artifact, `definition_of_done[${i}].verification must be a non-empty string`);
      }
    }

    if ('verified_by' in entry && entry.verified_by !== null && entry.verified_by !== undefined) {
      if (!isNonEmptyString(entry.verified_by)) {
        pushError(issues, artifact, `definition_of_done[${i}].verified_by must be a non-empty string`);
      }
    }

    if ('verified_at' in entry && entry.verified_at !== null && entry.verified_at !== undefined) {
      if (!(isDateOnly(entry.verified_at) || isIsoDateTime(entry.verified_at))) {
        pushError(issues, artifact, `definition_of_done[${i}].verified_at must be YYYY-MM-DD or an ISO 8601 datetime`);
      }
    }

    if ('evidence' in entry && entry.evidence !== null && entry.evidence !== undefined) {
      if (!isStringArray(entry.evidence)) {
        pushError(issues, artifact, `definition_of_done[${i}].evidence must be an array of non-empty strings`);
      }
    }

    if (entry.kind === 'qualitative') {
      for (const qKey of QUANT_ONLY_FIELDS) {
        if (qKey in entry && entry[qKey] !== null && entry[qKey] !== undefined) {
          pushError(issues, artifact, `qualitative definition_of_done[${i}] must not set '${qKey}'`);
        }
      }
    }

    if (entry.kind === 'quantitative') {
      if (!isNonEmptyString(entry.metric)) {
        pushError(issues, artifact, `quantitative definition_of_done[${i}].metric must be a non-empty string`);
      }

      if (typeof entry.operator !== 'string' || !GOAL_DOD_OPERATORS.has(entry.operator)) {
        pushError(
          issues,
          artifact,
          `quantitative definition_of_done[${i}].operator must be one of: ${[...GOAL_DOD_OPERATORS].join(', ')}`
        );
      }

      for (const optStr of ['unit', 'window']) {
        if (optStr in entry && entry[optStr] !== null && entry[optStr] !== undefined) {
          if (!isNonEmptyString(entry[optStr])) {
            pushError(issues, artifact, `quantitative definition_of_done[${i}].${optStr} must be a non-empty string`);
          }
        }
      }

      if ('meter' in entry && entry.meter !== null && entry.meter !== undefined) {
        if (typeof entry.meter !== 'string' || !GOAL_METER_KEY_RE.test(entry.meter)) {
          pushError(issues, artifact, `quantitative definition_of_done[${i}].meter must match ${GOAL_METER_KEY_RE}`);
        }
      }

      if ('target' in entry && entry.target !== null && entry.target !== undefined) {
        if (entry.operator === 'trend_up' || entry.operator === 'trend_down') {
          pushError(issues, artifact, 'trend_up/trend_down operator must not specify a numeric target');
        } else if (entry.operator === 'between') {
          if (
            !Array.isArray(entry.target) ||
            entry.target.length !== 2 ||
            typeof entry.target[0] !== 'number' ||
            typeof entry.target[1] !== 'number' ||
            !Number.isFinite(entry.target[0]) ||
            !Number.isFinite(entry.target[1]) ||
            entry.target[0] > entry.target[1]
          ) {
            pushError(
              issues,
              artifact,
              `quantitative definition_of_done[${i}].target for 'between' must be [min, max] with min <= max`
            );
          }
        } else if (GOAL_DOD_OPERATORS.has(entry.operator)) {
          if (typeof entry.target !== 'number' || !Number.isFinite(entry.target)) {
            pushError(issues, artifact, `quantitative definition_of_done[${i}].target must be a finite number`);
          }
        }
      }

      const hasCurrent = 'current' in entry && entry.current !== null && entry.current !== undefined;
      if (hasCurrent && (typeof entry.current !== 'number' || !Number.isFinite(entry.current))) {
        pushError(issues, artifact, `quantitative definition_of_done[${i}].current must be a finite number`);
      }

      const hasMeter = typeof entry.meter === 'string' && entry.meter.trim() !== '';
      if (hasMeter && hasCurrent) {
        pushError(
          issues,
          artifact,
          `quantitative definition_of_done[${i}] with live meter '${entry.meter}' must not commit 'current' in markdown`
        );
      }
    }
  }
}

export function validateGoalDodSemantics(artifact, issues, { vocabMembers = { members: [] }, idSet } = {}) {
  if (artifact.type !== 'goal') return;
  const fm = artifact.frontmatter ?? {};
  const list = Array.isArray(fm.definition_of_done) ? fm.definition_of_done : [];
  const members = new Set((vocabMembers.members ?? []).map((m) => m.name));

  let hasUnmetItem = false;

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];

    if (typeof entry === 'string') {
      hasUnmetItem = true;
      continue;
    }

    if (!isPlainObject(entry)) continue;

    const status = entry.status ?? 'open';
    if (status === 'open' || status === 'in_progress' || status === 'missed') {
      hasUnmetItem = true;
    }

    if (isNonEmptyString(entry.verified_by) && members.size > 0 && !members.has(entry.verified_by)) {
      pushWarning(
        issues,
        artifact,
        `definition_of_done[${i}].verified_by '${entry.verified_by}' not in members registry`
      );
    }

    if (Array.isArray(entry.evidence) && idSet) {
      for (const ref of entry.evidence) {
        if (typeof ref === 'string' && ARTIFACT_REF_RE.test(ref) && !idSet.has(ref)) {
          pushWarning(issues, artifact, `definition_of_done[${i}] evidence artifact not found: ${ref}`);
        }
      }
    }

    if (entry.status === 'met' || entry.status === 'waived') {
      if (!isNonEmptyString(entry.verified_by)) {
        pushWarning(
          issues,
          artifact,
          `definition_of_done[${i}] with status '${entry.status}' should specify verified_by`
        );
      }
      if (entry.verified_at === undefined || entry.verified_at === null || String(entry.verified_at).trim() === '') {
        pushWarning(
          issues,
          artifact,
          `definition_of_done[${i}] with status '${entry.status}' should specify verified_at`
        );
      }
      if (!Array.isArray(entry.evidence) || entry.evidence.length === 0) {
        pushWarning(
          issues,
          artifact,
          `definition_of_done[${i}] with status '${entry.status}' should include evidence`
        );
      }
    }
  }

  if (fm.status === 'hit' && list.length > 0 && hasUnmetItem) {
    pushWarning(issues, artifact, "goal status is 'hit' but definition_of_done still has unmet item(s)");
  }
}

export function normalizeGoalOutcome(frontmatter = {}) {
  const fm = frontmatter ?? {};
  const rawList = Array.isArray(fm.definition_of_done) ? fm.definition_of_done : [];
  const items = [];

  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      items.push({
        id: null,
        kind: 'qualitative',
        criterion: trimmed,
        status: 'open',
        verification: null,
        verified_by: null,
        verified_at: null,
        evidence: [],
      });
      continue;
    }

    if (!isPlainObject(entry)) continue;

    if (entry.kind === 'quantitative') {
      const target =
        entry.target === undefined || entry.target === null
          ? null
          : Array.isArray(entry.target)
            ? [Number(entry.target[0]), Number(entry.target[1])]
            : typeof entry.target === 'number'
              ? entry.target
              : null;
      const current =
        typeof entry.current === 'number' && Number.isFinite(entry.current) ? entry.current : null;

      items.push({
        id: asStringOrNull(entry.id),
        kind: 'quantitative',
        criterion: String(entry.criterion ?? '').trim(),
        metric: String(entry.metric ?? '').trim(),
        operator: String(entry.operator ?? '>='),
        target,
        unit: asStringOrNull(entry.unit),
        window: asStringOrNull(entry.window),
        meter: asStringOrNull(entry.meter),
        current,
        status: asStringOrNull(entry.status),
        verification: asStringOrNull(entry.verification),
        verified_by: asStringOrNull(entry.verified_by),
        verified_at: normalizeDateOnly(entry.verified_at),
        evidence: Array.isArray(entry.evidence) ? entry.evidence.map(String) : [],
      });
    } else {
      items.push({
        id: asStringOrNull(entry.id),
        kind: 'qualitative',
        criterion: String(entry.criterion ?? '').trim(),
        status: asStringOrNull(entry.status) ?? 'open',
        verification: asStringOrNull(entry.verification),
        verified_by: asStringOrNull(entry.verified_by),
        verified_at: normalizeDateOnly(entry.verified_at),
        evidence: Array.isArray(entry.evidence) ? entry.evidence.map(String) : [],
      });
    }
  }

  return {
    target: asStringOrNull(fm.target),
    metric: asStringOrNull(fm.metric),
    current: fm.current === null || fm.current === undefined || fm.current === '' ? null : String(fm.current),
    target_date: normalizeDateOnly(fm.target_date),
    definition_of_done: items,
  };
}

export function flattenGoalOutcomeText(goalOutcome) {
  if (!goalOutcome) return '';
  const parts = [goalOutcome.target ?? '', goalOutcome.metric ?? ''];
  for (const item of goalOutcome.definition_of_done ?? []) {
    parts.push(item.criterion ?? '');
    if (item.kind === 'quantitative') parts.push(item.metric ?? '');
    if (item.verification) parts.push(item.verification);
  }
  return parts.filter(Boolean).join(' ');
}
