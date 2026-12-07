import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertKnownMember, isSystemMember, listMemberEntries, listSystemMemberNames } from './members.mjs';
import { parseEnvFile } from './desk-setup.mjs';
import { generateUlid, scaffoldArtifact } from './scaffold.mjs';
import { parseArtifact, writeArtifact } from './content-io.mjs';
import { loadManifest } from './indexer.mjs';
import { buildWhereAmI } from './focus-locus.mjs';
import { currentIteration } from './iteration.mjs';

export const QUESTION_KINDS = [
  'why',
  'premise',
  'tradeoff',
  'counterfactual',
  'architecture',
  'risk',
  'priority',
];

export const QUESTION_STATUSES = ['open', 'answered', 'promoted', 'archived'];
export const QUESTION_SOURCES = ['agent-passive', 'cli', 'ritual', 'board'];

const EVENT_FILE_RE = /^events-(\d{4}-\d{2})\.jsonl$/;
const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

export function resolveTimeZone(repoRoot = null) {
  const envTz = process.env.HEY_TZ || process.env.TZ;
  if (envTz && String(envTz).trim()) return String(envTz).trim();
  if (repoRoot) {
    try {
      const dotEnv = parseEnvFile(resolve(repoRoot, '.env'));
      if (dotEnv?.TZ && String(dotEnv.TZ).trim()) return String(dotEnv.TZ).trim();
    } catch {
      // Ignore missing or unreadable .env
    }
  }
  return 'Asia/Seoul';
}

export function toLocalDate(tsIso, timeZone = resolveTimeZone()) {
  const raw = String(tsIso ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) {
    return fmt.format(new Date());
  }
  return fmt.format(new Date(parsed));
}

export const toKstDate = toLocalDate;

export function resolveInternalHumanMembers(repoRoot) {
  return listMemberEntries(repoRoot)
    .filter((entry) => {
      const name = String(entry?.name ?? '').trim();
      if (!name || isSystemMember(repoRoot, name)) return false;
      const role = String(entry?.role ?? '').trim().toLowerCase();
      if (role.startsWith('external')) return false;
      return true;
    })
    .map((entry) => entry.name);
}

function normalizeQuestionKey(text) {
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

export function questionsDir(repoRoot, member) {
  return resolve(repoRoot, 'workspace', member, 'questions');
}

export function questionEventFilePath(repoRoot, member, tsIso = new Date().toISOString()) {
  const localDate = toLocalDate(tsIso, resolveTimeZone(repoRoot));
  const ym = localDate.slice(0, 7);
  return resolve(questionsDir(repoRoot, member), `events-${ym}.jsonl`);
}

export function listQuestionEventFiles(repoRoot, member) {
  const dir = questionsDir(repoRoot, member);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && EVENT_FILE_RE.test(entry.name))
    .map((entry) => resolve(dir, entry.name))
    .sort();
}

/**
 * Inspect workspace/<member>/profile.md for opt-in #prompt-privacy rules
 * (e.g., "private by default; sharing is opt-in").
 */
export function hasPromptPrivacyOptIn(repoRoot, member) {
  if (!member) return false;
  const profilePath = resolve(repoRoot, 'workspace', member, 'profile.md');
  if (!existsSync(profilePath)) return false;
  try {
    const raw = readFileSync(profilePath, 'utf8');
    return /##\s*Prompt\s+Privacy\b/i.test(raw) || /private\s+by\s+default\s*;\s*sharing\s+is\s+opt-in/i.test(raw);
  } catch {
    return false;
  }
}

export function assertQuestionCaptureAllowed(repoRoot, member, { consent = false } = {}) {
  assertKnownMember(repoRoot, member);
  if (isSystemMember(repoRoot, member)) {
    throw new Error(`Cannot record human questions for non-human member '${member}'.`);
  }
  if (hasPromptPrivacyOptIn(repoRoot, member) && !consent) {
    throw new Error(
      `Member '${member}' has opt-in Prompt Privacy in workspace/${member}/profile.md. ` +
        `Do not record '${member}' questions to shared repository files unless '${member}' explicitly authorizes sharing (pass --consent).`
    );
  }
}

/**
 * Load raw QuestionEventV1 records for a member, deduplicated by event_id
 * (union-merge safe) and ordered stably by (ts, event_id).
 */
export function loadQuestionEvents(repoRoot, member) {
  if (!member) return [];
  const files = listQuestionEventFiles(repoRoot, member);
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
        byEventId.set(parsed.event_id, parsed);
      } catch {
        // Ignore malformed lines cleanly
      }
    }
  }

  const opRank = (op) => (op === 'log' ? 0 : op === 'curate' ? 1 : 2);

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

export function reduceQuestionEvents(events, fallbackMember = null, timeZone = resolveTimeZone()) {
  const byQuestionId = new Map();

  for (const ev of events) {
    if (ev.op === 'log') {
      const askedAt = String(ev.ts ?? new Date().toISOString());
      byQuestionId.set(ev.id, {
        id: ev.id,
        member: ev.member ?? fallbackMember,
        asked_at: askedAt,
        asked_date: toLocalDate(askedAt, timeZone),
        updated_at: askedAt,
        question: String(ev.question ?? '').trim(),
        background: String(ev.background ?? '').trim(),
        kind: QUESTION_KINDS.includes(ev.kind) ? ev.kind : 'why',
        origin: ev.origin ? String(ev.origin).trim() : null,
        locus: ev.locus ? String(ev.locus).trim() : null,
        refs: uniqueStrings(ev.refs),
        led_to: uniqueStrings(ev.led_to),
        outcome: ev.outcome ? String(ev.outcome).trim() : null,
        starred: Boolean(ev.starred),
        status: QUESTION_STATUSES.includes(ev.status) ? ev.status : 'open',
        source: QUESTION_SOURCES.includes(ev.source) ? ev.source : 'cli',
        consent: Boolean(ev.consent),
      });
      continue;
    }

    const existing = byQuestionId.get(ev.id);
    if (!existing) continue;

    if (ev.op === 'curate' || ev.op === 'promote') {
      existing.updated_at = String(ev.ts ?? existing.updated_at);
      if (typeof ev.question === 'string' && ev.question.trim()) {
        existing.question = ev.question.trim();
      }
      if (typeof ev.background === 'string' && ev.background.trim()) {
        existing.background = ev.background.trim();
      }
      if (ev.kind && QUESTION_KINDS.includes(ev.kind)) {
        existing.kind = ev.kind;
      }
      if (ev.origin !== undefined) {
        existing.origin = ev.origin && String(ev.origin).trim() ? String(ev.origin).trim() : null;
      }
      if (ev.locus !== undefined) {
        const cleanLocus = ev.locus ? String(ev.locus).trim() : '';
        existing.locus = cleanLocus && cleanLocus !== 'none' ? cleanLocus : null;
      }
      if (ev.outcome !== undefined) {
        existing.outcome = ev.outcome && String(ev.outcome).trim() ? String(ev.outcome).trim() : null;
      }
      if (typeof ev.starred === 'boolean') {
        existing.starred = ev.starred;
      }
      if (ev.status && QUESTION_STATUSES.includes(ev.status)) {
        existing.status = ev.status;
      }
      if (Array.isArray(ev.refs)) {
        existing.refs = uniqueStrings([...existing.refs, ...ev.refs]);
      }
      if (Array.isArray(ev.led_to)) {
        existing.led_to = uniqueStrings([...existing.led_to, ...ev.led_to]);
      }
      if (ev.promoted_to && ev.promoted_to.id) {
        existing.promoted_to = ev.promoted_to;
        existing.led_to = uniqueStrings([...existing.led_to, ev.promoted_to.id]);
        existing.status = 'promoted';
      }
    }
  }

  return [...byQuestionId.values()].sort((a, b) => {
    const cmp = String(b.asked_at ?? '').localeCompare(String(a.asked_at ?? ''));
    if (cmp !== 0) return cmp;
    return String(b.id).localeCompare(String(a.id));
  });
}

export function loadMemberQuestions(repoRoot, member) {
  return reduceQuestionEvents(loadQuestionEvents(repoRoot, member), member, resolveTimeZone(repoRoot));
}

export function listHumanMembersWithWorkspaces(repoRoot) {
  const fromVocab = resolveInternalHumanMembers(repoRoot);
  const wsRoot = resolve(repoRoot, 'workspace');
  if (!existsSync(wsRoot)) return fromVocab;
  const systemNames = listSystemMemberNames(repoRoot);
  const wsDirs = new Set(
    readdirSync(wsRoot)
      .filter((entry) => !entry.startsWith('.') && statSync(resolve(wsRoot, entry)).isDirectory())
      .filter((name) => !systemNames.has(name))
  );
  const merged = new Set([...fromVocab.filter((n) => wsDirs.has(n)), ...wsDirs]);
  return [...merged].sort();
}

function appendQuestionEvent(repoRoot, member, payload) {
  const ts = payload.ts ?? new Date().toISOString();
  const record = {
    event_id: payload.event_id ?? `qev_${generateUlid().toLowerCase()}`,
    ts,
    member,
    ...payload,
  };
  const filePath = questionEventFilePath(repoRoot, member, ts);
  mkdirSync(questionsDir(repoRoot, member), { recursive: true });
  appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
  return { event: record, path: filePath };
}

function inferActiveLocus(repoRoot, member, { now = null, staleDays = 7 } = {}) {
  try {
    const workView = buildWhereAmI(repoRoot, {
      member,
      plane: 'work',
      includeOtherPlane: false,
      now,
    });
    if (workView.depth >= 1) {
      const tipId = workView.traversal_spine?.at(-1)?.node_id ?? null;
      if (tipId && /^(?:task|initiative|goal)_/.test(tipId)) {
        return tipId;
      }
    }
  } catch {
    // Fall back to manifest check when focus projection is unavailable
  }

  try {
    const manifest = loadManifest(repoRoot);
    const doingTasks = manifest.filter(
      (item) => item.type === 'task' && item.owner === member && item.status === 'doing'
    );
    if (doingTasks.length === 1) {
      const only = doingTasks[0];
      const nowMs = now ? Date.parse(String(now)) : Date.now();
      const updatedMs = Date.parse(String(only.updated_at ?? only.created_at ?? ''));
      if (Number.isFinite(nowMs) && Number.isFinite(updatedMs)) {
        if (Math.abs(nowMs - updatedMs) <= staleDays * 86_400_000) {
          return only.id;
        }
      }
    }
  } catch {
    // Optional enrichment only
  }
  return null;
}

export function logQuestion(
  repoRoot,
  {
    member,
    question,
    background,
    kind = 'why',
    origin = null,
    locus = null,
    refs = [],
    ledTo = [],
    outcome = null,
    starred = false,
    source = 'cli',
    consent = false,
    offSpine = false,
    ts = null,
  } = {}
) {
  if (!member) throw new Error('member is required');
  assertQuestionCaptureAllowed(repoRoot, member, { consent });

  const cleanQuestion = String(question ?? '').trim();
  const cleanBackground = String(background ?? '').trim();
  if (!cleanQuestion) {
    throw new Error('question text is required (--question)');
  }
  if (!cleanBackground) {
    throw new Error('upstream background context is required (--background)');
  }

  const normalizedKind = String(kind ?? 'why').trim().toLowerCase();
  if (!QUESTION_KINDS.includes(normalizedKind)) {
    throw new Error(`Invalid question kind '${kind}'. Valid kinds: ${QUESTION_KINDS.join(', ')}`);
  }

  const normalizedSource = String(source ?? 'cli').trim().toLowerCase();
  if (!QUESTION_SOURCES.includes(normalizedSource)) {
    throw new Error(`Invalid question source '${source}'. Valid sources: ${QUESTION_SOURCES.join(', ')}`);
  }

  const tsIso = ts ? String(ts) : new Date().toISOString();
  const nowMs = Date.parse(tsIso);
  const qKey = normalizeQuestionKey(cleanQuestion);

  const existing = loadMemberQuestions(repoRoot, member);
  for (const prev of existing) {
    if (prev.status === 'archived') continue;
    if (normalizeQuestionKey(prev.question) !== qKey) continue;
    const prevMs = Date.parse(prev.asked_at ?? '');
    if (Number.isFinite(nowMs) && Number.isFinite(prevMs) && Math.abs(nowMs - prevMs) <= DEDUP_WINDOW_MS) {
      return { question: prev, event: null, path: null, deduped: true };
    }
  }

  const resolvedLocus =
    locus === 'none' || locus === false
      ? null
      : locus && String(locus).trim()
        ? String(locus).trim()
        : offSpine
          ? null
          : inferActiveLocus(repoRoot, member, { now: tsIso });

  const id = `q_${generateUlid().toLowerCase()}`;
  const cleanRefs = uniqueStrings(refs);
  const cleanLedTo = uniqueStrings(ledTo);
  const status = cleanLedTo.length > 0 || (outcome && String(outcome).trim()) ? 'answered' : 'open';

  const { event, path } = appendQuestionEvent(repoRoot, member, {
    id,
    op: 'log',
    ts: tsIso,
    question: cleanQuestion,
    background: cleanBackground,
    kind: normalizedKind,
    ...(origin && String(origin).trim() ? { origin: String(origin).trim() } : {}),
    ...(resolvedLocus ? { locus: resolvedLocus } : {}),
    ...(cleanRefs.length > 0 ? { refs: cleanRefs } : {}),
    ...(cleanLedTo.length > 0 ? { led_to: cleanLedTo } : {}),
    ...(outcome && String(outcome).trim() ? { outcome: String(outcome).trim() } : {}),
    starred: Boolean(starred),
    status,
    source: normalizedSource,
    ...(consent ? { consent: true } : {}),
  });

  const updated = loadMemberQuestions(repoRoot, member).find((q) => q.id === id);
  return { question: updated, event, path, deduped: false };
}

export function findQuestionById(repoRoot, id, preferredMember = null) {
  const cleanId = String(id ?? '').trim();
  if (!cleanId) throw new Error('Question id is required.');

  const candidates = preferredMember
    ? [preferredMember, ...listHumanMembersWithWorkspaces(repoRoot).filter((m) => m !== preferredMember)]
    : listHumanMembersWithWorkspaces(repoRoot);

  for (const member of candidates) {
    const found = loadMemberQuestions(repoRoot, member).find((q) => q.id === cleanId);
    if (found) return found;
  }
  throw new Error(`Question not found: ${cleanId}`);
}

export function curateQuestion(
  repoRoot,
  {
    id,
    member = null,
    starred = undefined,
    origin = undefined,
    locus = undefined,
    kind = undefined,
    question = undefined,
    background = undefined,
    outcome = undefined,
    refs = undefined,
    ledTo = undefined,
    status = undefined,
    ts = null,
  } = {}
) {
  const target = findQuestionById(repoRoot, id, member);
  const owner = target.member;

  const patch = {
    id: target.id,
    op: 'curate',
    ts: ts ? String(ts) : new Date().toISOString(),
  };

  if (kind !== undefined && kind !== null && kind !== '') {
    const cleanKind = String(kind).trim().toLowerCase();
    if (!QUESTION_KINDS.includes(cleanKind)) {
      throw new Error(`Invalid question kind '${kind}'. Valid kinds: ${QUESTION_KINDS.join(', ')}`);
    }
    patch.kind = cleanKind;
  }
  if (status !== undefined && status !== null && status !== '') {
    const cleanStatus = String(status).trim().toLowerCase();
    if (!QUESTION_STATUSES.includes(cleanStatus)) {
      throw new Error(`Invalid question status '${status}'. Valid statuses: ${QUESTION_STATUSES.join(', ')}`);
    }
    patch.status = cleanStatus;
  }
  if (typeof starred === 'boolean') {
    patch.starred = starred;
  }
  if (origin !== undefined) {
    patch.origin = origin === null ? null : String(origin).trim();
  }
  if (locus !== undefined) {
    const clean = locus === null ? '' : String(locus).trim();
    patch.locus = !clean || clean === 'none' ? null : clean;
  }
  if (question !== undefined && String(question).trim()) {
    patch.question = String(question).trim();
  }
  if (background !== undefined && String(background).trim()) {
    patch.background = String(background).trim();
  }
  if (outcome !== undefined) {
    patch.outcome = outcome === null ? null : String(outcome).trim();
    if (patch.outcome && !patch.status && target.status === 'open') {
      patch.status = 'answered';
    }
  }
  if (Array.isArray(refs) && refs.length > 0) {
    patch.refs = uniqueStrings(refs);
  }
  if (Array.isArray(ledTo) && ledTo.length > 0) {
    patch.led_to = uniqueStrings(ledTo);
    if (!patch.status && target.status === 'open') {
      patch.status = 'answered';
    }
  }

  const { event, path } = appendQuestionEvent(repoRoot, owner, patch);
  const updated = loadMemberQuestions(repoRoot, owner).find((q) => q.id === target.id);
  return { question: updated, event, path };
}

export function promoteQuestion(
  repoRoot,
  {
    id,
    member = null,
    type = 'note',
    title = null,
    extraFields = {},
    targetWorkspace = null,
    ts = null,
  } = {}
) {
  const cleanType = String(type ?? 'note').trim().toLowerCase();
  if (cleanType === 'goal') {
    throw new Error('Cannot promote a question to goal (goals are human-set only).');
  }
  const allowedTypes = new Set(['note', 'task', 'decision', 'playbook', 'initiative']);
  if (!allowedTypes.has(cleanType)) {
    throw new Error(`Invalid promotion type '${type}'. Allowed: ${[...allowedTypes].join(', ')}`);
  }

  const target = findQuestionById(repoRoot, id, member);
  const resolvedTitle =
    title && String(title).trim()
      ? String(title).trim()
      : target.question.replace(/\?+$/, '').slice(0, 90);

  const rawFields = {
    owner: extraFields.owner ?? target.member,
    ...extraFields,
  };
  if ('project' in rawFields && !('area' in rawFields)) {
    rawFields.area = rawFields.project;
  }
  delete rawFields.project;
  const fields = rawFields;

  if (cleanType === 'task') {
    if (!Array.isArray(fields.definition_of_done) || fields.definition_of_done.length === 0) {
      fields.definition_of_done = [
        `Investigate and answer originating question (${target.id}) with cited evidence`,
        'Record the verdict or resulting implementation changes and pass ./hey validate',
      ];
    }
    if (!fields.iteration) {
      fields.iteration = currentIteration();
    }
  }

  const manifestIds = new Set(loadManifest(repoRoot).map((m) => m.id));
  const candidateTargets = uniqueStrings([target.locus, ...target.refs]).filter((refId) =>
    manifestIds.has(refId)
  );

  const scaffolded = scaffoldArtifact({
    repoRoot,
    type: cleanType,
    title: resolvedTitle,
    extraFields: fields,
    workspace: targetWorkspace ?? undefined,
  });

  const artifactRoot = targetWorkspace
    ? resolve(repoRoot, 'workspace', targetWorkspace)
    : resolve(repoRoot, 'content');
  const parsed = parseArtifact(scaffolded.path, artifactRoot);

  const existingRelations = Array.isArray(parsed.frontmatter.relations)
    ? parsed.frontmatter.relations
    : [];
  const addedRelations = candidateTargets.map((refId) => ({
    type: 'follows',
    target: refId,
  }));

  const frontmatter = {
    ...parsed.frontmatter,
    ...fields,
    ...(existingRelations.length + addedRelations.length > 0
      ? { relations: [...existingRelations, ...addedRelations] }
      : {}),
    x_question_id: target.id,
    x_question_member: target.member,
    x_question_kind: target.kind,
  };

  const bodyLines = [
    '## Originating Question',
    '',
    `> ${target.question}`,
    '',
    `- **Asked by:** \`${target.member}\` (${target.asked_date})`,
    `- **Kind:** \`${target.kind}\``,
    ...(target.origin ? [`- **Upstream origin:** ${target.origin}`] : []),
    ...(target.locus ? [`- **Active locus:** \`${target.locus}\``] : []),
    '',
    '## Upstream Background',
    '',
    target.background,
  ];
  if (target.outcome) {
    bodyLines.push('', '## Findings / Outcome', '', target.outcome);
  }
  bodyLines.push('');

  writeArtifact(parsed.filePath, frontmatter, `${bodyLines.join('\n')}\n`);

  const promotedTo = {
    id: parsed.id,
    path: scaffolded.relativePath,
    type: cleanType,
    ...(targetWorkspace ? { workspace: targetWorkspace } : {}),
  };

  appendQuestionEvent(repoRoot, target.member, {
    id: target.id,
    op: 'promote',
    ts: ts ? String(ts) : new Date().toISOString(),
    promoted_to: promotedTo,
  });

  const updated = loadMemberQuestions(repoRoot, target.member).find((q) => q.id === target.id);
  return {
    question: updated,
    artifact: promotedTo,
  };
}

export function listQuestions(
  repoRoot,
  {
    member = null,
    allMembers = false,
    since = null,
    until = null,
    starredOnly = false,
    status = null,
    kind = null,
    limit = 50,
  } = {}
) {
  const members = allMembers
    ? listHumanMembersWithWorkspaces(repoRoot)
    : member
      ? [member]
      : [];

  let items = [];
  for (const m of members) {
    items.push(...loadMemberQuestions(repoRoot, m));
  }

  items = items.filter((item) => {
    if (status === 'all') return true;
    if (status) return item.status === status;
    return item.status !== 'archived';
  });

  if (since) {
    const cleanSince = String(since).slice(0, 10);
    items = items.filter((item) => item.asked_date >= cleanSince);
  }
  if (until) {
    const cleanUntil = String(until).slice(0, 10);
    items = items.filter((item) => item.asked_date <= cleanUntil);
  }
  if (starredOnly) {
    items = items.filter((item) => item.starred);
  }
  if (kind) {
    items = items.filter((item) => item.kind === kind);
  }

  items.sort((a, b) => {
    const cmp = String(b.asked_at ?? '').localeCompare(String(a.asked_at ?? ''));
    if (cmp !== 0) return cmp;
    return String(b.id).localeCompare(String(a.id));
  });

  const max = Number(limit);
  if (Number.isFinite(max) && max > 0) {
    items = items.slice(0, max);
  }
  return items;
}

function buildArtifactLineageMap(manifest) {
  const byId = new Map(manifest.map((item) => [item.id, item]));
  const parentIniOfTask = new Map();
  const goalOfIni = new Map();

  for (const item of manifest) {
    for (const rel of item.relations_out ?? []) {
      if (item.type === 'initiative' && rel.type === 'parent_of') {
        parentIniOfTask.set(rel.target, item.id);
      }
      if (item.type === 'task' && rel.type === 'child_of') {
        const dst = byId.get(rel.target);
        if (dst?.type === 'initiative') parentIniOfTask.set(item.id, dst.id);
      }
      if (item.type === 'initiative' && rel.type === 'contributes_to' && String(rel.target).startsWith('goal_')) {
        goalOfIni.set(item.id, rel.target);
      }
    }
  }

  const describeRef = (id) => {
    if (!id) return null;
    const item = byId.get(id);
    if (!item) return { id, title: null, type: null, initiative_id: null, goal_id: null };
    let iniId = item.type === 'initiative' ? item.id : parentIniOfTask.get(item.id) ?? null;
    const goalId = item.type === 'goal' ? item.id : iniId ? goalOfIni.get(iniId) ?? null : null;
    return {
      id: item.id,
      title: item.title,
      type: item.type,
      initiative_id: iniId,
      initiative_title: iniId ? byId.get(iniId)?.title ?? null : null,
      goal_id: goalId,
      goal_title: goalId ? byId.get(goalId)?.title ?? null : null,
    };
  };

  return { byId, describeRef };
}

function subtractDaysIso(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

/**
 * Build deterministic Weekly Question Ritual payload.
 */
export function buildWeeklyQuestionsReport(
  repoRoot,
  { today = null, since = null, until = null, member = null } = {}
) {
  const timeZone = resolveTimeZone(repoRoot);
  const resolvedToday = today ? String(today).slice(0, 10) : toLocalDate(new Date().toISOString(), timeZone);
  const resolvedUntil = until ? String(until).slice(0, 10) : resolvedToday;
  const resolvedSince = since ? String(since).slice(0, 10) : subtractDaysIso(resolvedUntil, 7);

  const manifest = loadManifest(repoRoot);
  const { describeRef } = buildArtifactLineageMap(manifest);

  const internalRoster = resolveInternalHumanMembers(repoRoot);
  const allHumanMembers = listHumanMembersWithWorkspaces(repoRoot);
  const privacyOptInMembers = allHumanMembers.filter((m) => hasPromptPrivacyOptIn(repoRoot, m));

  const targetMembers = member
    ? [member]
    : [...new Set([...internalRoster.filter((m) => allHumanMembers.includes(m)), ...allHumanMembers])];

  const rows = [];
  const byMember = {};
  const byKind = {};

  for (const m of targetMembers) {
    const qs = loadMemberQuestions(repoRoot, m).filter(
      (q) => q.status !== 'archived' && q.asked_date >= resolvedSince && q.asked_date <= resolvedUntil
    );
    if (qs.length === 0 && !internalRoster.includes(m) && m !== member) continue;

    byMember[m] = {
      count: qs.length,
      starred: qs.filter((q) => q.starred).length,
      answered_or_promoted: qs.filter((q) => q.status === 'answered' || q.status === 'promoted').length,
      privacy_opt_in: privacyOptInMembers.includes(m),
    };

    for (const q of qs) {
      byKind[q.kind] = (byKind[q.kind] ?? 0) + 1;
      const locusInfo = describeRef(q.locus);
      const refInfos = q.refs.map(describeRef).filter(Boolean);
      const ledToInfos = q.led_to.map(describeRef).filter(Boolean);

      rows.push({
        ...q,
        locus_detail: locusInfo,
        refs_detail: refInfos,
        led_to_detail: ledToInfos,
      });
    }
  }

  const rosterOrder = new Map(internalRoster.map((m, idx) => [m, idx]));
  rows.sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    const dateCmp = String(b.asked_at ?? '').localeCompare(String(a.asked_at ?? ''));
    if (dateCmp !== 0) return dateCmp;
    return (rosterOrder.get(a.member) ?? 99) - (rosterOrder.get(b.member) ?? 99);
  });

  return {
    window: [resolvedSince, resolvedUntil],
    today: resolvedToday,
    counts: {
      total: rows.length,
      starred: rows.filter((r) => r.starred).length,
      with_downstream: rows.filter((r) => r.led_to.length > 0 || r.status === 'promoted').length,
      open: rows.filter((r) => r.status === 'open').length,
    },
    privacy_opt_in_members: privacyOptInMembers,
    by_member: byMember,
    by_kind: byKind,
    rows,
  };
}

export function formatQuestionsList(items) {
  if (!items || items.length === 0) {
    return 'No questions recorded matching the filter.';
  }
  const lines = [];
  for (const item of items) {
    const star = item.starred ? '⭐ ' : '';
    const refs = [...(item.locus ? [item.locus] : []), ...item.refs];
    const refTag = refs.length > 0 ? ` · refs: ${[...new Set(refs)].join(', ')}` : '';
    const ledTag = item.led_to.length > 0 ? ` → led_to: ${item.led_to.join(', ')}` : '';
    lines.push(
      `${star}[${item.asked_date}] (${item.member} · ${item.kind} · ${item.status}) ${item.question}  [${item.id}]`
    );
    lines.push(`  ↳ Background: ${item.background}`);
    if (item.origin) lines.push(`  ↳ Origin: ${item.origin}`);
    if (item.outcome) lines.push(`  ↳ Outcome: ${item.outcome}`);
    if (refTag || ledTag) lines.push(`  ↳ Lineage:${refTag}${ledTag}`);
  }
  return lines.join('\n');
}

export function formatWeeklyQuestionsReport(report) {
  const [since, until] = report.window;
  const c = report.counts;
  const header = [
    `❓ Upstream Questions (${since} → ${until})`,
    `   Total: ${c.total} · Starred: ${c.starred} · Spawned artifacts: ${c.with_downstream} · Open: ${c.open}`,
  ];

  const memberSummary = Object.entries(report.by_member)
    .map(([m, s]) => `${m}: ${s.count}${s.starred ? ` (${s.starred}⭐)` : ''}${s.privacy_opt_in ? ' [opt-in privacy]' : ''}`)
    .join(' · ');
  if (memberSummary) {
    header.push(`   By member: ${memberSummary}`);
  }

  if (report.rows.length === 0) {
    header.push('', '   No questions logged in this window.');
    return header.join('\n');
  }

  header.push('', formatQuestionsList(report.rows));
  return header.join('\n');
}
