import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml, parseDocument } from 'yaml';

export const DEFAULT_FOCUS_BREADTH = 2;
export const MIN_FOCUS_BREADTH = 1;
export const MAX_FOCUS_BREADTH = 8;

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

export function assertKnownMember(root, name) {
  const entry = memberEntry(root, name);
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
