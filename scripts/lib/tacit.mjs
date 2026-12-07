import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import YAML from 'yaml';
import { assertKnownMember, listMemberEntries } from './members.mjs';
import { generateUlid, scaffoldArtifact } from './scaffold.mjs';
import { parseArtifact, writeArtifact } from './content-io.mjs';
import {
  hasPromptPrivacyOptIn,
  resolveInternalHumanMembers,
  resolveTimeZone,
  toLocalDate,
} from './questions.mjs';

export const TACIT_KINDS = ['instruction', 'standard', 'taste', 'skill'];
export const TACIT_LAYERS = ['personal', 'know-how', 'team-standard'];
export const TACIT_STATUSES = [
  'captured',
  'candidate',
  'promoted',
  'adopted',
  'personal-only',
  'rejected',
  'archived',
];
export const TACIT_VERDICTS = ['adopt', 'revise', 'personal-only', 'reject'];
export const TACIT_SOURCES = ['agent-passive', 'transcript-mine', 'cli', 'ritual'];
export const TACIT_SEVERITIES = ['low', 'normal', 'high'];
export const TACIT_GRADUATIONS = ['rule', 'skill', 'adr', 'deterministic-guard'];

const EVENT_FILE_RE = /^events-(\d{4}-\d{2})\.jsonl$/;
const NON_HUMAN_MEMBERS = new Set(['fisher', 'agent', 'team']);
const ACCEPTED_SCHEMAS = new Set(['hey.tacit.event.v1', 'mgmt.tacit.event.v1']);
const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

function normalizePatternKey(text) {
  return String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function uniqueStrings(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const val of values) {
    const clean = String(val ?? '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function subtractDaysIso(dateStr, days) {
  const base = Date.parse(`${dateStr}T00:00:00Z`);
  if (!Number.isFinite(base)) return dateStr;
  return new Date(base - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function tacitDir(repoRoot, member) {
  return resolve(repoRoot, 'workspace', member, 'tacit');
}

export function tacitEventFilePath(repoRoot, member, tsIso = new Date().toISOString()) {
  const ym = toLocalDate(tsIso, resolveTimeZone(repoRoot)).slice(0, 7);
  return resolve(tacitDir(repoRoot, member), `events-${ym}.jsonl`);
}

export function listTacitEventFiles(repoRoot, member) {
  const dir = tacitDir(repoRoot, member);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && EVENT_FILE_RE.test(entry.name))
    .map((entry) => resolve(dir, entry.name))
    .sort();
}

/**
 * Enforce #prompt-privacy opt-in rules from workspace/<member>/profile.md.
 */
export function assertTacitCaptureAllowed(repoRoot, member, { consent = false } = {}) {
  assertKnownMember(repoRoot, member);
  if (NON_HUMAN_MEMBERS.has(member)) {
    throw new Error(`Cannot record human tacit patterns for non-human member '${member}'.`);
  }
  if (hasPromptPrivacyOptIn(repoRoot, member) && !consent) {
    throw new Error(
      `Member '${member}' has opt-in Prompt Privacy in workspace/${member}/profile.md. ` +
        `Do not record '${member}' tacit patterns to shared repository files unless '${member}' explicitly authorizes sharing (pass --consent).`
    );
  }
}

export function listHumanMembersWithWorkspaces(repoRoot) {
  return listMemberEntries(repoRoot)
    .map((e) => e.name ?? e.id)
    .filter((id) => id && !NON_HUMAN_MEMBERS.has(id) && existsSync(resolve(repoRoot, 'workspace', id)));
}

function opRank(op) {
  if (op === 'capture') return 0;
  if (op === 'reinforce') return 1;
  if (op === 'promote') return 2;
  if (op === 'evaluate') return 3;
  return 4;
}

/**
 * Load raw TacitEventV1 records for a member, deduplicated by event_id
 * (union-merge safe) and ordered deterministically.
 */
export function loadTacitEvents(repoRoot, member) {
  if (!member) return [];
  const files = listTacitEventFiles(repoRoot, member);
  if (files.length === 0) return [];

  const byEventId = new Map();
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
        if (!parsed || typeof parsed !== 'object' || !parsed.event_id || !parsed.id || !parsed.op) continue;
        if (parsed.schema && !ACCEPTED_SCHEMAS.has(parsed.schema)) continue;
        byEventId.set(parsed.event_id, parsed);
      } catch {
        // Ignore malformed lines cleanly
      }
    }
  }

  return [...byEventId.values()].sort((a, b) => {
    const aMs = Date.parse(String(a.ts ?? ''));
    const bMs = Date.parse(String(b.ts ?? ''));
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      if (a.id === b.id && opRank(a.op) === 0 && opRank(b.op) > 0) return -1;
      if (a.id === b.id && opRank(b.op) === 0 && opRank(a.op) > 0) return 1;
      return aMs - bMs;
    }
    if (a.id === b.id && opRank(a.op) !== opRank(b.op)) {
      return opRank(a.op) - opRank(b.op);
    }
    const tsCmp = String(a.ts ?? '').localeCompare(String(b.ts ?? ''));
    if (tsCmp !== 0) return tsCmp;
    return String(a.event_id).localeCompare(String(b.event_id));
  });
}

function appendTacitEvent(repoRoot, member, payload) {
  const ts = payload.ts ?? new Date().toISOString();
  const filePath = tacitEventFilePath(repoRoot, member, ts);
  mkdirSync(tacitDir(repoRoot, member), { recursive: true });
  const event = {
    schema: 'hey.tacit.event.v1',
    event_id: `ev_${generateUlid().toLowerCase()}`,
    member,
    ts,
    ...payload,
  };
  appendFileSync(filePath, `${JSON.stringify(event)}\n`, 'utf8');
  return { event, path: filePath };
}

/**
 * Reduce ordered TacitEventV1 records for a member into current item snapshots.
 */
export function loadMemberTacit(repoRoot, member) {
  const events = loadTacitEvents(repoRoot, member);
  const timeZone = resolveTimeZone(repoRoot);
  const byId = new Map();

  for (const ev of events) {
    if (ev.op === 'capture') {
      const severity = TACIT_SEVERITIES.includes(ev.severity) ? ev.severity : 'normal';
      const initialStatus = ev.status ?? (severity === 'high' ? 'candidate' : 'captured');
      byId.set(ev.id, {
        id: ev.id,
        member: ev.member ?? member,
        kind: ev.kind,
        layer: ev.layer ?? 'personal',
        status: initialStatus,
        severity,
        pattern: ev.pattern,
        evidence: ev.evidence ? [ev.evidence] : [],
        sources: ev.source ? [ev.source] : ['cli'],
        refs: uniqueStrings(ev.refs),
        watch_terms: uniqueStrings(ev.watch_terms),
        graduation: ev.graduation ?? null,
        occurrences: 1,
        drift_count: 0,
        target_ref: null,
        evaluations: [],
        captured_at: ev.ts,
        captured_date: toLocalDate(ev.ts, timeZone),
        updated_at: ev.ts,
        updated_date: toLocalDate(ev.ts, timeZone),
        consent: Boolean(ev.consent),
        notes: [],
      });
      continue;
    }

    const cur = byId.get(ev.id);
    if (!cur) continue;

    if (ev.op === 'reinforce') {
      cur.occurrences += 1;
      if (ev.evidence) cur.evidence = uniqueStrings([...cur.evidence, ev.evidence]);
      if (ev.source) cur.sources = uniqueStrings([...cur.sources, ev.source]);
      if (Array.isArray(ev.refs)) cur.refs = uniqueStrings([...cur.refs, ...ev.refs]);
      if (Array.isArray(ev.watch_terms)) cur.watch_terms = uniqueStrings([...cur.watch_terms, ...ev.watch_terms]);
      if (ev.severity === 'high') cur.severity = 'high';
      const isCodified = cur.status === 'promoted' || cur.status === 'adopted';
      if (ev.drift || isCodified) {
        cur.drift_count += 1;
      }
      if (cur.status === 'captured' && (cur.occurrences >= 2 || cur.severity === 'high')) {
        cur.status = 'candidate';
      }
      if (ev.note) cur.notes.push(ev.note);
      cur.updated_at = ev.ts;
      cur.updated_date = toLocalDate(ev.ts, timeZone);
    } else if (ev.op === 'promote') {
      if (ev.layer && TACIT_LAYERS.includes(ev.layer)) cur.layer = ev.layer;
      if (ev.target_ref) cur.target_ref = ev.target_ref;
      if (ev.graduation && TACIT_GRADUATIONS.includes(ev.graduation)) cur.graduation = ev.graduation;
      if (Array.isArray(ev.watch_terms)) cur.watch_terms = uniqueStrings([...cur.watch_terms, ...ev.watch_terms]);
      if (Array.isArray(ev.refs)) cur.refs = uniqueStrings([...cur.refs, ...ev.refs]);
      cur.status = 'promoted';
      if (ev.note) cur.notes.push(ev.note);
      cur.updated_at = ev.ts;
      cur.updated_date = toLocalDate(ev.ts, timeZone);
    } else if (ev.op === 'evaluate') {
      const verdict = ev.verdict;
      cur.evaluations.push({
        evaluator: ev.evaluator,
        verdict,
        note: ev.note ?? null,
        ts: ev.ts,
      });
      if (ev.layer && TACIT_LAYERS.includes(ev.layer)) cur.layer = ev.layer;
      if (verdict === 'adopt') cur.status = 'adopted';
      else if (verdict === 'personal-only') {
        cur.layer = 'personal';
        cur.status = 'personal-only';
      } else if (verdict === 'reject') cur.status = 'rejected';
      else if (verdict === 'revise') cur.status = 'candidate';
      if (ev.note) cur.notes.push(`[${ev.evaluator}:${verdict}] ${ev.note}`);
      cur.updated_at = ev.ts;
      cur.updated_date = toLocalDate(ev.ts, timeZone);
    } else if (ev.op === 'archive') {
      cur.status = 'archived';
      if (ev.note) cur.notes.push(ev.note);
      cur.updated_at = ev.ts;
      cur.updated_date = toLocalDate(ev.ts, timeZone);
    }
  }

  return [...byId.values()];
}

/**
 * Capture a tacit instruction/standard/taste/skill observation, or reinforce an
 * existing matching pattern (deduped within 24h unless marked --drift).
 */
export function captureTacit(
  repoRoot,
  {
    member,
    pattern,
    evidence = '',
    kind = 'taste',
    layer = 'personal',
    severity = 'normal',
    refs = [],
    watchTerms = [],
    source = 'cli',
    consent = false,
    drift = false,
    reinforceId = null,
    note = null,
    ts = null,
  } = {}
) {
  if (!member) throw new Error('member is required');
  assertTacitCaptureAllowed(repoRoot, member, { consent });

  const cleanPattern = String(pattern ?? '').trim();
  if (!cleanPattern && !reinforceId) {
    throw new Error('pattern description is required (--pattern)');
  }
  const normalizedKind = String(kind ?? 'taste').trim().toLowerCase();
  if (!TACIT_KINDS.includes(normalizedKind)) {
    throw new Error(`Invalid tacit kind '${kind}'. Valid kinds: ${TACIT_KINDS.join(', ')}`);
  }
  const normalizedLayer = String(layer ?? 'personal').trim().toLowerCase();
  if (!TACIT_LAYERS.includes(normalizedLayer)) {
    throw new Error(`Invalid tacit layer '${layer}'. Valid layers: ${TACIT_LAYERS.join(', ')}`);
  }
  const normalizedSource = String(source ?? 'cli').trim().toLowerCase();
  if (!TACIT_SOURCES.includes(normalizedSource)) {
    throw new Error(`Invalid tacit source '${source}'. Valid sources: ${TACIT_SOURCES.join(', ')}`);
  }
  const normalizedSeverity = String(severity ?? 'normal').trim().toLowerCase();
  if (!TACIT_SEVERITIES.includes(normalizedSeverity)) {
    throw new Error(`Invalid severity '${severity}'. Valid severities: ${TACIT_SEVERITIES.join(', ')}`);
  }

  const tsIso = ts ? String(ts) : new Date().toISOString();
  const nowMs = Date.parse(tsIso);
  const cleanEvidence = String(evidence ?? '').trim();
  const cleanRefs = uniqueStrings(refs);
  const cleanWatchTerms = uniqueStrings(watchTerms);

  const existing = loadMemberTacit(repoRoot, member);
  const pKey = normalizePatternKey(cleanPattern);
  const match = reinforceId
    ? existing.find((item) => item.id === reinforceId && item.status !== 'archived')
    : existing.find((item) => item.status !== 'archived' && normalizePatternKey(item.pattern) === pKey);

  if (match) {
    const prevMs = Date.parse(match.updated_at ?? '');
    if (!drift && !reinforceId && Number.isFinite(nowMs) && Number.isFinite(prevMs) && Math.abs(nowMs - prevMs) <= DEDUP_WINDOW_MS) {
      return { item: match, event: null, path: null, deduped: true, reinforced: false };
    }
    const { event, path } = appendTacitEvent(repoRoot, member, {
      id: match.id,
      op: 'reinforce',
      ts: tsIso,
      ...(cleanEvidence ? { evidence: cleanEvidence } : {}),
      source: normalizedSource,
      severity: normalizedSeverity,
      ...(cleanRefs.length > 0 ? { refs: cleanRefs } : {}),
      ...(cleanWatchTerms.length > 0 ? { watch_terms: cleanWatchTerms } : {}),
      ...(drift ? { drift: true } : {}),
      ...(note ? { note: String(note).trim() } : {}),
    });
    const updated = loadMemberTacit(repoRoot, member).find((i) => i.id === match.id);
    return { item: updated, event, path, deduped: false, reinforced: true };
  }

  const id = `t_${generateUlid().toLowerCase()}`;
  const { event, path } = appendTacitEvent(repoRoot, member, {
    id,
    op: 'capture',
    ts: tsIso,
    kind: normalizedKind,
    layer: normalizedLayer,
    severity: normalizedSeverity,
    pattern: cleanPattern,
    ...(cleanEvidence ? { evidence: cleanEvidence } : {}),
    ...(cleanRefs.length > 0 ? { refs: cleanRefs } : {}),
    ...(cleanWatchTerms.length > 0 ? { watch_terms: cleanWatchTerms } : {}),
    source: normalizedSource,
    ...(consent ? { consent: true } : {}),
  });

  const created = loadMemberTacit(repoRoot, member).find((i) => i.id === id);
  return { item: created, event, path, deduped: false, reinforced: false };
}

export function findTacitById(repoRoot, id, preferredMember = null) {
  const cleanId = String(id ?? '').trim();
  if (!cleanId) throw new Error('Tacit ID is required.');
  const all = listHumanMembersWithWorkspaces(repoRoot);
  const candidates = preferredMember
    ? [preferredMember, ...all.filter((m) => m !== preferredMember)]
    : all;

  for (const member of candidates) {
    const found = loadMemberTacit(repoRoot, member).find((t) => t.id === cleanId);
    if (found) return found;
  }
  throw new Error(`Tacit item not found: ${cleanId}`);
}

export function listTacit(
  repoRoot,
  { member = null, allMembers = false, kind = null, layer = null, status = null, since = null, limit = 50 } = {}
) {
  const members = allMembers ? listHumanMembersWithWorkspaces(repoRoot) : [member];
  let items = [];
  for (const m of members) {
    if (!m) continue;
    items.push(...loadMemberTacit(repoRoot, m));
  }
  if (!status || status === 'active') {
    items = items.filter((i) => i.status !== 'archived');
  } else if (status !== 'all') {
    items = items.filter((i) => i.status === status);
  }
  if (kind) items = items.filter((i) => i.kind === kind);
  if (layer) items = items.filter((i) => i.layer === layer);
  if (since) items = items.filter((i) => i.updated_date >= since);

  items.sort((a, b) => {
    if (a.drift_count !== b.drift_count) return b.drift_count - a.drift_count;
    if (a.occurrences !== b.occurrences) return b.occurrences - a.occurrences;
    return String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''));
  });

  return Number.isFinite(limit) && limit > 0 ? items.slice(0, limit) : items;
}

export function promoteTacit(
  repoRoot,
  {
    id,
    member = null,
    layer = 'know-how',
    targetRef,
    graduation = null,
    watchTerms = [],
    refs = [],
    note = null,
    scaffoldDecision = false,
    area = 'Team',
    ts = null,
  } = {}
) {
  const target = findTacitById(repoRoot, id, member);
  const normalizedLayer = String(layer ?? target.layer).trim().toLowerCase();
  if (!TACIT_LAYERS.includes(normalizedLayer)) {
    throw new Error(`Invalid tacit layer '${layer}'. Valid layers: ${TACIT_LAYERS.join(', ')}`);
  }
  const defaultGrad =
    normalizedLayer === 'personal' ? 'rule' : normalizedLayer === 'team-standard' ? 'adr' : 'skill';
  const normalizedGrad = String(graduation ?? target.graduation ?? defaultGrad).trim().toLowerCase();
  if (!TACIT_GRADUATIONS.includes(normalizedGrad)) {
    throw new Error(`Invalid graduation '${graduation}'. Valid graduations: ${TACIT_GRADUATIONS.join(', ')}`);
  }
  const cleanWatchTerms = uniqueStrings(watchTerms);
  let resolvedTargetRef = String(targetRef ?? '').trim();
  let decisionArtifact = null;

  if (scaffoldDecision && normalizedLayer === 'team-standard' && !resolvedTargetRef) {
    const title = `ADR: ${target.pattern.slice(0, 72)}`;
    const scaffolded = scaffoldArtifact({
      repoRoot,
      type: 'decision',
      title,
      extraFields: {
        owner: target.member,
        area: area || 'Team',
        decision_status: 'proposed',
        tags: ['Operations', 'Documentation'],
      },
    });
    const parsed = parseArtifact(scaffolded.path, resolve(repoRoot, 'content'));
    const nextBody = `${(parsed.body ?? '').trim()}\n\n## Context\n\nPromoted from tacit pattern \`${target.id}\` (${target.kind}, ${target.occurrences} occurrences).\n\n- **Pattern:** ${target.pattern}\n${target.evidence.map((e) => `- **Evidence:** ${e}`).join('\n')}\n`;
    writeArtifact(scaffolded.path, parsed.frontmatter, nextBody);
    resolvedTargetRef = scaffolded.id;
    decisionArtifact = { id: scaffolded.id, path: scaffolded.path };
  }

  if (!resolvedTargetRef) {
    throw new Error('--target <path-or-artifact-id> is required when promoting a tacit item.');
  }

  const { event, path } = appendTacitEvent(repoRoot, target.member, {
    id: target.id,
    op: 'promote',
    ts: ts ? String(ts) : new Date().toISOString(),
    layer: normalizedLayer,
    graduation: normalizedGrad,
    target_ref: resolvedTargetRef,
    ...(cleanWatchTerms.length > 0 ? { watch_terms: cleanWatchTerms } : {}),
    ...(refs.length > 0 ? { refs: uniqueStrings(refs) } : {}),
    ...(note ? { note: String(note).trim() } : {}),
  });

  const updated = findTacitById(repoRoot, target.id, target.member);
  return { item: updated, event, path, decision_artifact: decisionArtifact };
}

export function evaluateTacit(
  repoRoot,
  { id, member = null, evaluator, verdict, layer = undefined, note = null, ts = null } = {}
) {
  if (!evaluator) throw new Error('--evaluator <member> is required');
  assertKnownMember(repoRoot, evaluator);

  const normalizedVerdict = String(verdict ?? '').trim().toLowerCase();
  if (!TACIT_VERDICTS.includes(normalizedVerdict)) {
    throw new Error(`Invalid verdict '${verdict}'. Valid verdicts: ${TACIT_VERDICTS.join(', ')}`);
  }
  if (layer !== undefined && layer !== null && !TACIT_LAYERS.includes(String(layer).trim().toLowerCase())) {
    throw new Error(`Invalid tacit layer '${layer}'. Valid layers: ${TACIT_LAYERS.join(', ')}`);
  }

  const target = findTacitById(repoRoot, id, member);
  const { event, path } = appendTacitEvent(repoRoot, target.member, {
    id: target.id,
    op: 'evaluate',
    ts: ts ? String(ts) : new Date().toISOString(),
    evaluator,
    verdict: normalizedVerdict,
    ...(layer ? { layer: String(layer).trim().toLowerCase() } : {}),
    ...(note ? { note: String(note).trim() } : {}),
  });

  const updated = findTacitById(repoRoot, target.id, target.member);
  return { item: updated, event, path };
}

export function archiveTacit(repoRoot, { id, member = null, note = null, ts = null } = {}) {
  const target = findTacitById(repoRoot, id, member);
  const { event, path } = appendTacitEvent(repoRoot, target.member, {
    id: target.id,
    op: 'archive',
    ts: ts ? String(ts) : new Date().toISOString(),
    ...(note ? { note: String(note).trim() } : {}),
  });
  const updated = findTacitById(repoRoot, target.id, target.member);
  return { item: updated, event, path };
}

export function buildWeeklyTacitSummary(repoRoot, { today = null, since = null, until = null, member = null } = {}) {
  const timeZone = resolveTimeZone(repoRoot);
  const resolvedToday = today ? String(today).slice(0, 10) : toLocalDate(new Date().toISOString(), timeZone);
  const resolvedUntil = until ? String(until).slice(0, 10) : resolvedToday;
  const resolvedSince = since ? String(since).slice(0, 10) : subtractDaysIso(resolvedUntil, 7);

  const internalRoster = resolveInternalHumanMembers(repoRoot);
  const allHumanMembers = listHumanMembersWithWorkspaces(repoRoot);
  const targetMembers = member
    ? [member]
    : [...new Set([...internalRoster.filter((m) => allHumanMembers.includes(m)), ...allHumanMembers])];

  const allActive = [];
  const byMember = {};

  for (const m of targetMembers) {
    const items = loadMemberTacit(repoRoot, m).filter((i) => i.status !== 'archived');
    if (items.length === 0 && !internalRoster.includes(m) && m !== member) continue;
    allActive.push(...items);
    byMember[m] = {
      total: items.length,
      captured_or_candidate: items.filter((i) => i.status === 'captured' || i.status === 'candidate').length,
      promoted: items.filter((i) => i.status === 'promoted').length,
      adopted: items.filter((i) => i.status === 'adopted').length,
      drift_alerts: items.filter((i) => i.drift_count > 0).length,
      updated_in_window: items.filter((i) => i.updated_date >= resolvedSince && i.updated_date <= resolvedUntil).length,
    };
  }

  return {
    window: [resolvedSince, resolvedUntil],
    today: resolvedToday,
    by_member: byMember,
    ready_candidates: allActive.filter((i) => i.status === 'candidate'),
    awaiting_evaluation: allActive.filter((i) => i.status === 'promoted' && i.layer !== 'personal'),
    drift_alerts: allActive.filter((i) => i.drift_count > 0),
    counts: {
      total_active: allActive.length,
      candidates: allActive.filter((i) => i.status === 'candidate').length,
      awaiting_evaluation: allActive.filter((i) => i.status === 'promoted' && i.layer !== 'personal').length,
      adopted: allActive.filter((i) => i.status === 'adopted').length,
      drift_alerts: allActive.filter((i) => i.drift_count > 0).length,
    },
  };
}

export function formatTacitList(items) {
  if (!items || items.length === 0) return 'No tacit patterns recorded matching the filter.';
  const lines = [];
  for (const item of items) {
    const driftTag = item.drift_count > 0 ? ` · ⚠ drift:${item.drift_count}` : '';
    const targetTag = item.target_ref ? ` → ${item.target_ref}` : '';
    lines.push(
      `[${item.updated_date}] (${item.member} · ${item.kind} · ${item.layer} · ${item.status} · x${item.occurrences}${driftTag}) ${item.pattern}  [${item.id}]${targetTag}`
    );
    if (item.evidence.length > 0) {
      lines.push(`  ↳ Evidence: ${item.evidence[item.evidence.length - 1]}`);
    }
    if (item.evaluations.length > 0) {
      const evStr = item.evaluations.map((e) => `${e.evaluator}:${e.verdict}`).join(', ');
      lines.push(`  ↳ Evaluations: ${evStr}`);
    }
  }
  return lines.join('\n');
}

export function formatWeeklyTacitText(summary) {
  const [since, until] = summary.window;
  const c = summary.counts;
  const lines = [
    `🧭 Tacit Knowledge & Taste Loop (${since} → ${until})`,
    `   Active: ${c.total_active} · Candidates: ${c.candidates} · Awaiting team eval: ${c.awaiting_evaluation} · Adopted: ${c.adopted} · Drift alerts: ${c.drift_alerts}`,
  ];
  const memberStr = Object.entries(summary.by_member)
    .map(([m, s]) => `${m}: ${s.total} (cand ${s.captured_or_candidate}, eval ${s.promoted}, adopt ${s.adopted}${s.drift_alerts ? `, drift ${s.drift_alerts}` : ''})`)
    .join(' · ');
  if (memberStr) lines.push(`   By member: ${memberStr}`);

  if (summary.drift_alerts.length > 0) {
    lines.push('', '⚠ Drift alerts (codified rule re-violated):', formatTacitList(summary.drift_alerts));
  }
  if (summary.ready_candidates.length > 0) {
    lines.push('', '📌 Ready candidates (distill & propagate):', formatTacitList(summary.ready_candidates));
  }
  if (summary.awaiting_evaluation.length > 0) {
    lines.push('', '🗳 Awaiting team evaluation:', formatTacitList(summary.awaiting_evaluation));
  }
  return lines.join('\n');
}

const DIRECTIVE_CUE_RE =
  /(하지\s*마|하지마|말고|앞으로|항상|절대|규칙|원칙|스킬|지침|문서화|비판적|지양|빼고|지워|없애|간결|담담|always\b|never\b|don'?t\b|do not\b|instead\b|prefer\b|remember\b|skill\b|standard\b|rule\b|guideline\b)/i;
const USER_REQ_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/;

function extractClaudeText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((blk) => (blk && typeof blk.text === 'string' ? blk.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  return '';
}

/**
 * Deterministically mine recent Antigravity and Claude Code transcripts for
 * candidate correction/taste turns, paired with existing tacit catalog &
 * watch_term drift pre-screening (read-only; never mutates the ledger).
 */
export function mineLocalTranscripts(
  repoRoot,
  {
    member,
    days = 7,
    since = null,
    antigravityRoot = resolve(homedir(), '.gemini', 'antigravity'),
    claudeRoot = resolve(homedir(), '.claude', 'projects'),
    limit = 60,
    excludeConversationId = process.env.ANTIGRAVITY_CONVERSATION_ID || null,
    consent = false,
  } = {}
) {
  if (!member) throw new Error('member is required');
  assertTacitCaptureAllowed(repoRoot, member, { consent });

  const timeZone = resolveTimeZone(repoRoot);
  const now = new Date();
  const todayDate = toLocalDate(now.toISOString(), timeZone);
  const sinceIso = since
    ? `${String(since).slice(0, 10)}T00:00:00.000Z`
    : new Date(now.getTime() - Number(days) * 24 * 60 * 60 * 1000).toISOString();
  const sinceMs = Date.parse(sinceIso);
  const sinceDate = toLocalDate(sinceIso, timeZone);

  const candidateTurns = [];
  let scannedFiles = 0;

  // 1. Antigravity transcripts: <antigravityRoot>/brain/<cid>/.system_generated/logs/transcript.jsonl
  const brainDir = resolve(antigravityRoot, 'brain');
  if (existsSync(brainDir)) {
    for (const entry of readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const cid = entry.name;
      if (excludeConversationId && cid === excludeConversationId) continue;
      const logPath = resolve(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(logPath)) continue;
      try {
        if (statSync(logPath).mtimeMs < sinceMs - 24 * 60 * 60 * 1000) continue;
      } catch {
        continue;
      }
      scannedFiles += 1;
      let turn = 0;
      let raw = '';
      try {
        raw = readFileSync(logPath, 'utf8');
      } catch {
        continue;
      }
      for (const line of raw.split('\n')) {
        if (!line.includes('USER_EXPLICIT')) continue;
        let obj;
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj?.type !== 'USER_INPUT' || obj?.source !== 'USER_EXPLICIT') continue;
        const rawText = String(obj.content ?? '');
        const match = USER_REQ_RE.exec(rawText);
        const text = (match ? match[1] : rawText).trim();
        if (!text || text.startsWith('[plan review]')) continue;
        const curTurn = turn;
        turn += 1;
        if (text.length > 1400) continue;
        const ts = String(obj.created_at ?? '');
        const tsMs = Date.parse(ts);
        if (Number.isFinite(sinceMs) && Number.isFinite(tsMs) && tsMs < sinceMs) continue;
        if (curTurn > 0 || DIRECTIVE_CUE_RE.test(text)) {
          candidateTurns.push({
            source: 'antigravity',
            session_id: cid,
            turn: curTurn,
            ts,
            text,
          });
        }
      }
    }
  }

  // 2. Claude Code transcripts: <claudeRoot>/*/*.jsonl
  if (existsSync(claudeRoot)) {
    for (const projEntry of readdirSync(claudeRoot, { withFileTypes: true })) {
      if (!projEntry.isDirectory()) continue;
      const projDir = resolve(claudeRoot, projEntry.name);
      for (const fileEntry of readdirSync(projDir, { withFileTypes: true })) {
        if (!fileEntry.isFile() || !fileEntry.name.endsWith('.jsonl')) continue;
        const filePath = resolve(projDir, fileEntry.name);
        try {
          if (statSync(filePath).mtimeMs < sinceMs - 24 * 60 * 60 * 1000) continue;
        } catch {
          continue;
        }
        scannedFiles += 1;
        let turn = 0;
        let raw = '';
        try {
          raw = readFileSync(filePath, 'utf8');
        } catch {
          continue;
        }
        const sessionId = fileEntry.name.replace(/\.jsonl$/, '');
        for (const line of raw.split('\n')) {
          if (!line.includes('"user"')) continue;
          let obj;
          try {
            obj = JSON.parse(line);
          } catch {
            continue;
          }
          if (obj?.type !== 'user') continue;
          const text = extractClaudeText(obj?.message?.content);
          if (!text) continue;
          const curTurn = turn;
          turn += 1;
          if (text.length > 1400) continue;
          const ts = String(obj.timestamp ?? '');
          const tsMs = Date.parse(ts);
          if (Number.isFinite(sinceMs) && Number.isFinite(tsMs) && tsMs < sinceMs) continue;
          if (curTurn > 0 || DIRECTIVE_CUE_RE.test(text)) {
            candidateTurns.push({
              source: 'claude',
              session_id: sessionId,
              turn: curTurn,
              ts,
              text,
            });
          }
        }
      }
    }
  }

  candidateTurns.sort((a, b) => String(b.ts ?? '').localeCompare(String(a.ts ?? '')));

  const existingCatalog = listTacit(repoRoot, { member, status: 'active', limit: 200 });
  const suspectedDrifts = [];
  for (const item of existingCatalog) {
    if (item.status !== 'promoted' && item.status !== 'adopted') continue;
    if (!Array.isArray(item.watch_terms) || item.watch_terms.length === 0) continue;
    const itemMs = Date.parse(item.updated_at ?? '');
    const lowerTerms = item.watch_terms.map((t) => String(t).toLowerCase()).filter(Boolean);
    const matches = [];
    const matchedTerms = new Set();
    for (const ct of candidateTurns) {
      const ctMs = Date.parse(ct.ts ?? '');
      if (Number.isFinite(itemMs) && Number.isFinite(ctMs) && ctMs <= itemMs) continue;
      const lowerText = ct.text.toLowerCase();
      let hit = false;
      for (const term of lowerTerms) {
        if (lowerText.includes(term)) {
          matchedTerms.add(term);
          hit = true;
        }
      }
      if (hit) matches.push(ct);
    }
    if (matches.length > 0) {
      suspectedDrifts.push({
        tacit_id: item.id,
        pattern: item.pattern,
        target_ref: item.target_ref,
        matched_terms: [...matchedTerms],
        matches: matches.slice(0, 10),
      });
    }
  }

  const cappedTurns = Number.isFinite(limit) && limit > 0 ? candidateTurns.slice(0, limit) : candidateTurns;

  return {
    member,
    window: [sinceDate, todayDate],
    scanned_files: scannedFiles,
    total_candidate_turns: candidateTurns.length,
    candidate_turns: cappedTurns,
    existing_catalog: existingCatalog,
    suspected_drifts: suspectedDrifts,
  };
}

export function formatTacitMineReport(report) {
  const [since, until] = report.window;
  const lines = [
    `⛏ Tacit Transcript Mine (${report.member} · ${since} → ${until})`,
    `   Scanned files: ${report.scanned_files} · Candidate turns: ${report.total_candidate_turns} (showing ${report.candidate_turns.length}) · Existing active items: ${report.existing_catalog.length} · Suspected drifts: ${report.suspected_drifts.length}`,
  ];
  if (report.suspected_drifts.length > 0) {
    lines.push('', '⚠ Suspected post-promotion drifts (verify before recording --drift):');
    for (const d of report.suspected_drifts) {
      lines.push(`  - [${d.tacit_id}] ${d.pattern} (terms: ${d.matched_terms.join(', ')})`);
    }
  }
  if (report.candidate_turns.length > 0) {
    lines.push('', '📝 Top recent candidate turns:');
    for (const ct of report.candidate_turns.slice(0, 15)) {
      const snippet = ct.text.replace(/\s+/g, ' ').slice(0, 140);
      lines.push(`  - [${ct.ts.slice(0, 10)}|${ct.source}:${ct.session_id.slice(0, 8)}|t${ct.turn}] ${snippet}`);
    }
  }
  return lines.join('\n');
}

/**
 * Validate owned skills in canonical skills/ (falling back to .claude/skills/ if absent)
 * against /weekly-report frontmatter caps (description <= 25 words, applies_to <= 12 words joined)
 * and dual symlink mirrors in .agents/skills/ and .claude/skills/.
 */
export function validateSkillsRegistry(repoRoot) {
  const publicSkillsDir = resolve(repoRoot, 'skills');
  const claudeSkillsDir = resolve(repoRoot, '.claude', 'skills');
  const agentsSkillsDir = resolve(repoRoot, '.agents', 'skills');
  const usePublic = existsSync(publicSkillsDir);
  const skillsDir = usePublic
    ? publicSkillsDir
    : existsSync(agentsSkillsDir)
      ? agentsSkillsDir
      : claudeSkillsDir;
  const relDir = usePublic
    ? 'skills'
    : existsSync(agentsSkillsDir)
      ? '.agents/skills'
      : '.claude/skills';
  const warnings = [];
  let checked = 0;

  if (!existsSync(skillsDir)) {
    return { ok: true, checked: 0, warnings: [] };
  }

  for (const entry of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (usePublic && entry.isSymbolicLink()) continue; // skip external symlinks in canonical skills/
    const slug = entry.name;
    const skillPath = resolve(skillsDir, slug, 'SKILL.md');
    if (!existsSync(skillPath)) continue;

    const raw = readFileSync(skillPath, 'utf8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) {
      if (usePublic) {
        warnings.push(`WARN [skill:${slug}] ${relDir}/${slug}/SKILL.md - missing YAML frontmatter`);
      }
      continue;
    }

    let parsed;
    try {
      parsed = YAML.parse(fmMatch[1]) ?? {};
    } catch (err) {
      warnings.push(`WARN [skill:${slug}] ${relDir}/${slug}/SKILL.md - invalid YAML frontmatter: ${err.message}`);
      continue;
    }

    const owner = String(parsed?.owner ?? '').trim();
    if (!owner) {
      if (usePublic && !parsed?.vendored && !parsed?.x_vendored) {
        warnings.push(`WARN [skill:${slug}] ${relDir}/${slug}/SKILL.md - missing owner frontmatter (excluded from skills registry and Knowledge Graph)`);
      }
      continue;
    }

    checked += 1;
    const name = parsed?.name ? String(parsed.name).trim() : '';
    const desc = parsed?.description ? String(parsed.description).trim() : '';
    const appliesList = Array.isArray(parsed?.applies_to)
      ? parsed.applies_to.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const descWords = desc ? desc.split(/\s+/).length : 0;
    const appliesWords = appliesList.length > 0 ? appliesList.join(' ').split(/\s+/).length : 0;

    if (name && name !== slug) {
      warnings.push(`WARN [skill:${slug}] ${relDir}/${slug}/SKILL.md - frontmatter name '${name}' does not match directory '${slug}'`);
    }
    if (descWords > 25) {
      warnings.push(`WARN [skill:${slug}] ${relDir}/${slug}/SKILL.md - description is ${descWords} words (weekly-report cap: <=25)`);
    }
    if (appliesWords > 12) {
      warnings.push(`WARN [skill:${slug}] ${relDir}/${slug}/SKILL.md - applies_to is ${appliesWords} words joined (weekly-report cap: <=12)`);
    }
    if (!existsSync(resolve(agentsSkillsDir, slug, 'SKILL.md'))) {
      warnings.push(`WARN [skill:${slug}] missing .agents/skills/${slug} symlink mirror`);
    }
    if (usePublic && !existsSync(resolve(claudeSkillsDir, slug, 'SKILL.md'))) {
      warnings.push(`WARN [skill:${slug}] missing .claude/skills/${slug} symlink mirror`);
    }
  }

  if (usePublic && existsSync(agentsSkillsDir)) {
    for (const entry of readdirSync(agentsSkillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink() && !existsSync(resolve(agentsSkillsDir, entry.name))) {
        warnings.push(`WARN [skill:${entry.name}] broken .agents/skills/${entry.name} symlink`);
      }
    }
  }

  return { ok: true, checked, warnings };
}
