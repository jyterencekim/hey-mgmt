import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertKnownMember } from './members.mjs';
import { generateUlid } from './scaffold.mjs';

const EVENT_FILE_RE = /^events-(\d{4}-\d{2})\.jsonl$/;
const NON_HUMAN_MEMBERS = new Set(['fisher', 'agent', 'team']);
const DEBOUNCE_WINDOW_MS = 15 * 60 * 1000;

export function focusDir(repoRoot, member) {
  return resolve(repoRoot, 'workspace', member, 'focus');
}

export function focusEventFilePath(repoRoot, member, tsIso = new Date().toISOString()) {
  const ym = String(tsIso).slice(0, 7);
  const safeYm = /^\d{4}-\d{2}$/.test(ym) ? ym : new Date().toISOString().slice(0, 7);
  return resolve(focusDir(repoRoot, member), `events-${safeYm}.jsonl`);
}

export function listFocusEventFiles(repoRoot, member) {
  const dir = focusDir(repoRoot, member);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && EVENT_FILE_RE.test(entry.name))
    .map((entry) => resolve(dir, entry.name))
    .sort();
}

export function hasFocusHistory(repoRoot, member) {
  return listFocusEventFiles(repoRoot, member).length > 0;
}

/**
 * Load all focus events for `member`, deduplicated by `id` (for union merges)
 * and sorted stably by `(ts, id)`. Read-only: never creates files or dirs.
 */
export function loadFocusEvents(repoRoot, member) {
  if (!member) return [];
  const files = listFocusEventFiles(repoRoot, member);
  if (files.length === 0) return [];

  const byId = new Map();
  for (const filePath of files) {
    let raw = '';
    try {
      raw = readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (!parsed || typeof parsed !== 'object' || !parsed.id || !parsed.op) continue;
        byId.set(parsed.id, parsed);
      } catch {
        // Ignore malformed lines cleanly
      }
    }
  }

  return [...byId.values()].sort((a, b) => {
    const tsCmp = String(a.ts ?? '').localeCompare(String(b.ts ?? ''));
    if (tsCmp !== 0) return tsCmp;
    return String(a.id).localeCompare(String(b.id));
  });
}

/**
 * Append a FocusEventV1 record to `workspace/<member>/focus/events-YYYY-MM.jsonl`.
 */
export function appendFocusEvent(repoRoot, member, event) {
  assertKnownMember(repoRoot, member);
  const ts = event.ts ?? new Date().toISOString();
  const record = {
    id: event.id ?? `fev_${generateUlid().toLowerCase()}`,
    ts,
    actor: event.actor ?? member,
    plane: event.plane ?? 'work',
    op: event.op,
    target: event.target ?? null,
    ...(event.slot !== undefined && event.slot !== null ? { slot: event.slot } : {}),
    ...(event.via ? { via: event.via } : {}),
    ...(event.hint !== undefined && event.hint !== null ? { hint: event.hint } : {}),
    ...(event.title ? { title: event.title } : {}),
    ...(Array.isArray(event.items) ? { items: event.items } : {}),
    ...(event.into ? { into: event.into } : {}),
    ...(event.item ? { item: event.item } : {}),
    ...(event.from_plane ? { from_plane: event.from_plane } : {}),
    ...(event.to_plane ? { to_plane: event.to_plane } : {}),
    ...(event.to_root ? { to_root: true } : {}),
    ...(event.to_depth !== undefined && event.to_depth !== null ? { to_depth: event.to_depth } : {}),
    ...(event.to_node ? { to_node: event.to_node } : {}),
  };

  const filePath = focusEventFilePath(repoRoot, member, ts);
  mkdirSync(focusDir(repoRoot, member), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
  return { event: record, path: filePath };
}

/**
 * Passive lifecycle reconciliation for task/inbox mutations.
 * Guards against creating focus/ directories for bots, test fixtures, or
 * members who have not opted into focus tracking yet.
 */
export function reconcileLifecycleEvent(
  repoRoot,
  { member, plane = 'work', itemId, newStatus, promotedArtifactId = null, actor = null, now = new Date() } = {}
) {
  if (!member || NON_HUMAN_MEMBERS.has(member) || !itemId) {
    return { recorded: false, reason: 'skipped-non-human-or-missing' };
  }
  if (!hasFocusHistory(repoRoot, member)) {
    return { recorded: false, reason: 'no-focus-history' };
  }

  const tsIso = now instanceof Date ? now.toISOString() : String(now);
  const nowMs = Date.parse(tsIso);
  const terminal = new Set(['done', 'archived', 'cancelled', 'read', 'promoted']);

  if (terminal.has(String(newStatus ?? '').toLowerCase())) {
    const res = appendFocusEvent(repoRoot, member, {
      ts: tsIso,
      actor: actor ?? member,
      plane,
      op: 'advance',
      target: itemId,
      via: {
        rel: promotedArtifactId ? 'promoted_to' : 'lifecycle_terminal',
        status: newStatus,
        ...(promotedArtifactId ? { to_id: promotedArtifactId } : {}),
      },
    });
    return { recorded: true, op: 'advance', ...res };
  }

  const existing = loadFocusEvents(repoRoot, member);
  for (let i = existing.length - 1; i >= 0; i -= 1) {
    const prev = existing[i];
    if (prev.plane === plane && prev.target === itemId) {
      const prevMs = Date.parse(prev.ts ?? '');
      if (Number.isFinite(nowMs) && Number.isFinite(prevMs) && nowMs - prevMs < DEBOUNCE_WINDOW_MS) {
        return { recorded: false, reason: 'debounced' };
      }
      break;
    }
  }

  const res = appendFocusEvent(repoRoot, member, {
    ts: tsIso,
    actor: actor ?? member,
    plane,
    op: 'observed_touch',
    target: itemId,
    via: { rel: 'lifecycle_update', status: newStatus },
  });
  return { recorded: true, op: 'observed_touch', ...res };
}
