import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  if (!trimmed) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function readEnvKey(envPath, key) {
  if (!existsSync(envPath)) return null;
  try {
    const raw = readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      if (trimmed.slice(0, eqIdx).trim() === key) {
        return trimmed.slice(eqIdx + 1).trim();
      }
    }
  } catch {
    return null;
  }
  return null;
}

function readYamlPath(filePath, pathSegments) {
  if (!existsSync(filePath)) return null;
  try {
    let cur = parseYaml(readFileSync(filePath, 'utf8'));
    for (const seg of pathSegments) {
      if (!cur || typeof cur !== 'object') return null;
      cur = cur[seg];
    }
    return typeof cur === 'string' ? cur.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Resolve repository timezone with precedence:
 * 1. options.tz || options.timeZone
 * 2. process.env.HEY_TZ
 * 3. TZ in <repoRoot>/.env
 * 4. digest.timezone in content/policies/external-activity.yml
 * 5. defaults.timezone in content/policies/meeting-ingestion.yml
 * 6. Intl.DateTimeFormat().resolvedOptions().timeZone
 * 7. 'UTC'
 */
export function resolveRepoTimezone(repoRoot, options = {}) {
  const root = repoRoot ? resolve(repoRoot) : process.cwd();
  const candidates = [
    options?.tz,
    options?.timeZone,
    process.env.HEY_TZ,
    readEnvKey(resolve(root, '.env'), 'TZ'),
    readYamlPath(resolve(root, 'content', 'policies', 'external-activity.yml'), ['digest', 'timezone']),
    readYamlPath(resolve(root, 'content', 'policies', 'meeting-ingestion.yml'), ['defaults', 'timezone']),
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    'UTC',
  ];

  for (const candidate of candidates) {
    if (isValidTimeZone(candidate)) {
      return candidate.trim();
    }
  }
  return 'UTC';
}

function toValidDate(value) {
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateInTz(value, tz = 'UTC') {
  const date = toValidDate(value);
  if (!date) return null;
  const timeZone = isValidTimeZone(tz) ? tz.trim() : 'UTC';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function formatTimeInTz(value, tz = 'UTC') {
  const date = toValidDate(value);
  if (!date) return null;
  const timeZone = isValidTimeZone(tz) ? tz.trim() : 'UTC';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export function todayInTz(tz = 'UTC') {
  return formatDateInTz(new Date(), tz);
}

export function nowPartsInTz(nowInput = new Date(), tz = 'UTC', overrideDate = null) {
  const dateObj = toValidDate(nowInput) ?? new Date();
  const timeZone = isValidTimeZone(tz) ? tz.trim() : 'UTC';
  const override = typeof overrideDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(overrideDate.trim())
    ? overrideDate.trim()
    : null;
  return {
    date: override ?? formatDateInTz(dateObj, timeZone),
    time: formatTimeInTz(dateObj, timeZone),
    timeZone,
    iso: dateObj.toISOString(),
  };
}

export function formatTimeZoneLabel(value, tz = 'UTC') {
  const timeZone = isValidTimeZone(tz) ? tz.trim() : 'UTC';
  if (timeZone === 'Asia/Seoul') return 'KST';
  const dateObj = toValidDate(value) ?? new Date();
  const part = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'short',
  })
    .formatToParts(dateObj)
    .find((p) => p.type === 'timeZoneName')?.value;
  return part || timeZone;
}
