import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml, parseDocument } from 'yaml';

export const DEFAULT_FOCUS_BREADTH = 2;
export const MIN_FOCUS_BREADTH = 1;
export const MAX_FOCUS_BREADTH = 8;
export const SYSTEM_ROLES = new Set(['shared', 'system-runtime', 'agent-runtime', 'automation']);
export const BUILTIN_SYSTEM_NAMES = new Set(['team', 'system', 'agent']);
const MAX_ALIAS_HOPS = 6;

function loadMembersDoc(root) {
  try {
    const raw = readFileSync(resolve(root, 'content/vocab/members.yml'), 'utf8');
    return parseYaml(raw) ?? {};
  } catch {
    return {};
  }
}

function parseBreadthInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < MIN_FOCUS_BREADTH || n > MAX_FOCUS_BREADTH) return null;
  return n;
}

/**
 * Roster access for content/vocab/members.yml. Per-member commands must
 * validate against this before touching workspace/<member>/ — an unknown
 * member would otherwise mint (and auto-commit) a junk workspace.
 */
export function listMemberEntries(root) {
  const data = loadMembersDoc(root);
  return Array.isArray(data.members) ? data.members.filter((m) => m && m.name) : [];
}

export function memberEntry(root, name) {
  return listMemberEntries(root).find((m) => m.name === name) ?? null;
}

export function isSystemMemberEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.kind === 'system') return true;
  const role = String(entry.role ?? '').trim().toLowerCase();
  return SYSTEM_ROLES.has(role) || BUILTIN_SYSTEM_NAMES.has(entry.name);
}

export function isSystemMember(root, name) {
  const clean = String(name ?? '').trim();
  if (!clean) return false;
  if (BUILTIN_SYSTEM_NAMES.has(clean)) return true;
  const entry = memberEntry(root, clean);
  return isSystemMemberEntry(entry);
}

export function listSystemMemberNames(root) {
  const names = new Set(BUILTIN_SYSTEM_NAMES);
  for (const entry of listMemberEntries(root)) {
    if (isSystemMemberEntry(entry)) {
      names.add(entry.name);
    }
  }
  return names;
}

export function loadMemberAliases(root) {
  const doc = loadMembersDoc(root);
  if (!doc || typeof doc.aliases !== 'object' || doc.aliases === null || Array.isArray(doc.aliases)) {
    return {};
  }
  const out = {};
  for (const [key, val] of Object.entries(doc.aliases)) {
    const cleanKey = String(key ?? '').trim().replace(/^@/, '');
    const cleanVal = String(val ?? '').trim().replace(/^@/, '');
    if (cleanKey && cleanVal) {
      out[cleanKey] = cleanVal;
    }
  }
  return out;
}

/**
 * Resolve conceptual member/role aliases (e.g. `system`, `@curator`, `@lead`,
 * `@operator`) from `content/vocab/members.yml`. Unknown names pass through
 * unchanged so downstream validators report clear errors.
 */
export function resolveMemberAlias(root, rawTarget) {
  if (rawTarget === null || rawTarget === undefined) return rawTarget;
  const trimmed = String(rawTarget).trim();
  if (!trimmed || trimmed === '@all') return trimmed;

  const aliases = loadMemberAliases(root);
  let cur = trimmed.replace(/^@/, '');
  const visited = new Set([cur]);

  for (let hop = 0; hop < MAX_ALIAS_HOPS; hop += 1) {
    const next = aliases[cur];
    if (!next || next === cur) return cur;
    if (visited.has(next)) {
      throw new Error(`Circular member alias detected in content/vocab/members.yml: ${[...visited, next].join(' -> ')}`);
    }
    visited.add(next);
    cur = next;
  }

  return cur;
}

/**
 * Resolve the active system runtime workspace member (`system` by default, or
 * a team-configured `aliases.system` target such as a dedicated bot member).
 */
export function resolveSystemMember(root) {
  const resolved = resolveMemberAlias(root, 'system');
  if (resolved && memberEntry(root, resolved)) {
    return resolved;
  }
  if (existsSync(resolve(root, 'workspace', 'system'))) return 'system';
  return resolved || 'system';
}

export function resolveSystemWorkspaceDir(root, ...segments) {
  return resolve(root, 'workspace', resolveSystemMember(root), ...segments);
}

export function resolveRuntimeCodeDir(engineRoot, repoRoot = engineRoot) {
  const candidates = [
    resolveSystemWorkspaceDir(repoRoot, 'external-activity-runtime'),
    resolve(engineRoot, 'workspace', 'system', 'external-activity-runtime'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

/**
 * Determine whether `buildLoopBrief` should surface open `system` inbox items
 * to `member` so bot-less teams never miss system notifications (`flag-gap`,
 * `initiative alert`).
 */
export function shouldSurfaceSystemInbox(root, member) {
  const sys = resolveSystemMember(root);
  if (!sys || member === sys || !existsSync(resolve(root, 'workspace', sys, 'inbox'))) {
    return false;
  }
  if (!member) return true;

  const guardians = ['lead', 'curator', 'operator']
    .map((key) => resolveMemberAlias(root, key))
    .filter((name) => name && !isSystemMember(root, name) && memberEntry(root, name));

  if (guardians.length > 0) {
    return guardians.includes(member);
  }
  return !isSystemMember(root, member);
}

export function assertKnownMember(root, name) {
  const resolved = resolveMemberAlias(root, name);
  const entry = memberEntry(root, resolved);
  if (!entry) {
    const known = listMemberEntries(root).map((m) => m.name).join(', ');
    throw new Error(`unknown member '${name}' (not in content/vocab/members.yml: ${known})`);
  }
  return entry;
}

/**
 * Resolve effective bounded-breadth limit for a member and plane (`work` | `inbox`).
 * Precedence:
 *   1. cliBreadth (`--breadth`)
 *   2. env.HEY_FOCUS_BREADTH
 *   3. member plane override (`focus_breadth_<plane>` / `x_focus_breadth_<plane>`)
 *   4. member override (`focus_breadth` / `x_focus_breadth`)
 *   5. team default (`focus_breadth_default` / `x_focus_breadth_default`)
 *   6. hardcoded DEFAULT_FOCUS_BREADTH (2)
 */
export function resolveFocusBreadth(root, member, { plane = 'work', cliBreadth = null, env = process.env } = {}) {
  if (cliBreadth !== undefined && cliBreadth !== null && cliBreadth !== '') {
    const parsed = parseBreadthInt(cliBreadth);
    if (parsed === null) {
      throw new Error(`Invalid --breadth "${cliBreadth}". Must be an integer between ${MIN_FOCUS_BREADTH} and ${MAX_FOCUS_BREADTH}.`);
    }
    return parsed;
  }

  const envBreadth = parseBreadthInt(env?.HEY_FOCUS_BREADTH);
  if (envBreadth !== null) return envBreadth;

  const doc = loadMembersDoc(root);
  const members = Array.isArray(doc.members) ? doc.members : [];
  const entry = member ? members.find((m) => m && m.name === member) ?? null : null;

  const planeKey = plane === 'inbox' ? 'focus_breadth_inbox' : 'focus_breadth_work';
  const xPlaneKey = plane === 'inbox' ? 'x_focus_breadth_inbox' : 'x_focus_breadth_work';

  const candidates = [
    entry?.[planeKey],
    entry?.[xPlaneKey],
    entry?.focus_breadth,
    entry?.x_focus_breadth,
    doc.focus_breadth_default,
    doc.x_focus_breadth_default,
  ];
  for (const candidate of candidates) {
    const parsed = parseBreadthInt(candidate);
    if (parsed !== null) return parsed;
  }

  return DEFAULT_FOCUS_BREADTH;
}

/**
 * Persist per-member `focus_breadth_work` / `focus_breadth_inbox` / `focus_breadth`
 * in `content/vocab/members.yml` while preserving YAML comments and formatting.
 */
export function setMemberFocusBreadth(root, member, { work = null, inbox = null, both = null } = {}) {
  assertKnownMember(root, member);
  const path = resolve(root, 'content/vocab/members.yml');
  const raw = readFileSync(path, 'utf8');
  const doc = parseDocument(raw);
  const membersNode = doc.get('members');
  if (!membersNode || !Array.isArray(membersNode.items)) {
    throw new Error('content/vocab/members.yml is missing a members list');
  }
  const entry = membersNode.items.find((item) => item?.get?.('name') === member);
  if (!entry) {
    throw new Error(`Member '${member}' not found in content/vocab/members.yml`);
  }

  const checkVal = (v, label) => {
    const parsed = parseBreadthInt(v);
    if (parsed === null) {
      throw new Error(`Invalid ${label} "${v}". Must be an integer between ${MIN_FOCUS_BREADTH} and ${MAX_FOCUS_BREADTH}.`);
    }
    return parsed;
  };

  if (both !== undefined && both !== null && both !== '') {
    entry.set('focus_breadth', checkVal(both, 'focus_breadth'));
  }
  if (work !== undefined && work !== null && work !== '') {
    entry.set('focus_breadth_work', checkVal(work, 'focus_breadth_work'));
  }
  if (inbox !== undefined && inbox !== null && inbox !== '') {
    entry.set('focus_breadth_inbox', checkVal(inbox, 'focus_breadth_inbox'));
  }

  writeFileSync(path, doc.toString(), 'utf8');
  return {
    member,
    work: resolveFocusBreadth(root, member, { plane: 'work' }),
    inbox: resolveFocusBreadth(root, member, { plane: 'inbox' }),
  };
}

/**
 * Validate `focus_breadth*` fields in content/vocab/members.yml.
 */
export function validateMembersFocusConfig(membersDoc) {
  const issues = [];
  if (!membersDoc || typeof membersDoc !== 'object') return issues;

  const checkField = (value, label, memberName = null) => {
    if (value === undefined || value === null) return;
    if (parseBreadthInt(value) === null) {
      issues.push({
        level: 'error',
        id: memberName ? `vocab_member_${memberName}` : 'vocab_members',
        path: 'content/vocab/members.yml',
        message: `${label} must be an integer between ${MIN_FOCUS_BREADTH} and ${MAX_FOCUS_BREADTH} (got ${JSON.stringify(value)})`,
      });
    }
  };

  checkField(membersDoc.focus_breadth_default, 'focus_breadth_default');
  checkField(membersDoc.x_focus_breadth_default, 'x_focus_breadth_default');

  for (const entry of Array.isArray(membersDoc.members) ? membersDoc.members : []) {
    if (!entry || typeof entry !== 'object') continue;
    const name = entry.name ?? 'unknown';
    checkField(entry.focus_breadth, `member '${name}' focus_breadth`, name);
    checkField(entry.x_focus_breadth, `member '${name}' x_focus_breadth`, name);
    checkField(entry.focus_breadth_work, `member '${name}' focus_breadth_work`, name);
    checkField(entry.x_focus_breadth_work, `member '${name}' x_focus_breadth_work`, name);
    checkField(entry.focus_breadth_inbox, `member '${name}' focus_breadth_inbox`, name);
    checkField(entry.x_focus_breadth_inbox, `member '${name}' x_focus_breadth_inbox`, name);
  }

  return issues;
}

/**
 * Validate `aliases` map in `content/vocab/members.yml` (format, cycles, targets).
 */
export function validateMembersAliasesConfig(membersDoc) {
  const issues = [];
  if (!membersDoc || typeof membersDoc !== 'object' || membersDoc.aliases === undefined || membersDoc.aliases === null) {
    return issues;
  }
  if (typeof membersDoc.aliases !== 'object' || Array.isArray(membersDoc.aliases)) {
    issues.push({
      level: 'error',
      id: 'vocab_members_aliases',
      path: 'content/vocab/members.yml',
      message: 'aliases must be a mapping of alias_name: member_name',
    });
    return issues;
  }

  const memberNames = new Set(
    (Array.isArray(membersDoc.members) ? membersDoc.members : [])
      .map((entry) => entry?.name)
      .filter(Boolean),
  );

  for (const [rawKey, rawVal] of Object.entries(membersDoc.aliases)) {
    const key = String(rawKey ?? '').trim();
    const val = String(rawVal ?? '').trim().replace(/^@/, '');
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(key)) {
      issues.push({
        level: 'error',
        id: `vocab_alias_${key || 'empty'}`,
        path: 'content/vocab/members.yml',
        message: `alias '${key}' must match /^[a-z0-9][a-z0-9_-]*$/`,
      });
      continue;
    }

    let cur = val;
    const visited = new Set([key]);
    let cycle = false;
    if (cur && cur !== key) {
      visited.add(cur);
      for (let hop = 0; hop < MAX_ALIAS_HOPS; hop += 1) {
        const nextRaw = membersDoc.aliases[cur];
        const next = nextRaw ? String(nextRaw).trim().replace(/^@/, '') : '';
        if (!next || next === cur) break;
        if (visited.has(next)) {
          cycle = true;
          break;
        }
        visited.add(next);
        cur = next;
      }
    }

    if (cycle) {
      issues.push({
        level: 'error',
        id: `vocab_alias_${key}`,
        path: 'content/vocab/members.yml',
        message: `circular member alias detected starting at '${key}'`,
      });
      continue;
    }

    if (!cur || !memberNames.has(cur)) {
      issues.push({
        level: 'error',
        id: `vocab_alias_${key}`,
        path: 'content/vocab/members.yml',
        message: `alias '${key}' resolves to unknown member '${cur || ''}'`,
      });
    }
  }

  return issues;
}
