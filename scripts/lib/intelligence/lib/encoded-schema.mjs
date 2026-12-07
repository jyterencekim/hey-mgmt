// Deterministic schema, SHA-256 freshness, DAG reachability, and secret validation
// for AI-encoded YAML IR files under index/kg-encoded/*.yml (kg-encoded/v1).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import matter from 'gray-matter';
import YAML from 'yaml';
import { IDENTITY_RE } from './model.mjs';
import { isArtifactId } from './frontmatter.mjs';

export const ENCODED_SCHEMA = 'kg-encoded/v1';
export const PROP_KINDS = ['invariant', 'rule', 'claim'];
export const PROP_SEVERITIES = ['required', 'recommended', 'info'];
export const PROC_CYCLE_POLICIES = ['acyclic', 'bounded_retry'];
export const PROC_NODE_KINDS = ['start', 'action', 'check', 'branch', 'end'];
export const PROC_RELATIONS = ['leads_to', 'triggers', 'provides_input_for', 'converges_to'];
export const LOCAL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const CASE_ROOTS = [
  'subject', 'object', 'source', 'target', 'instrument',
  'locus', 'reference', 'criterion', 'condition', 'result',
];
export const CASE_ROOT_SET = new Set(CASE_ROOTS);
export const FRAME_STANCES = ['active', 'pilot', 'candidate', 'superseded', 'rejected', 'observed'];
export const FRAME_STANCE_SET = new Set(FRAME_STANCES);
export const SUBROLE_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const CONCEPT_SLUG_RE = /^[a-z][a-z0-9_]{1,47}$/;
export const FACET_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

export const PARTICLES = new Set([
  'on', 'to', 'from', 'in', 'into', 'with', 'by', 'for', 'over', 'under',
  'against', 'as', 'via', 'out', 'up', 'off', 'back', 'down', 'through', 'across', 'between',
]);

export const LIGHT_VERBS = new Set([
  'do', 'make', 'run', 'perform', 'conduct', 'execute', 'have', 'take', 'get', 'give', 'put', 'set', 'use',
]);

const CARRIER_HEADS = new Set([
  'sheet', 'table', 'modal', 'dialog', 'page', 'screen', 'card', 'button',
  'vault', 'pool', 'market', 'campaign', 'route', 'feed', 'oracle',
]);

const EVALUATIVE_TAILS = new Set([
  'ergonomics', 'alignment', 'hierarchy', 'transparency', 'clarity',
  'latency', 'freshness', 'retention', 'compliance', 'perimeter', 'licensing',
]);

const PURE_NOMINALS = new Set([
  'ergonomics', 'hierarchy', 'clarity', 'transparency', 'solvency',
  'retention', 'perimeter', 'licensing', 'vasp', 'apy', 'apr', 'tvl', 'nav',
]);

const DUAL_VERB_WORDS = new Set([
  'base', 'lock', 'check', 'order', 'route', 'bridge', 'swap', 'hedge', 'price', 'trade', 'claim', 'supply', 'borrow',
]);

export function validatePredicateAtomicity(predicate, nominalTokens = new Set()) {
  const raw = String(predicate ?? '').trim();
  if (!/^[a-z][a-z0-9_]*$/.test(raw)) {
    return { ok: false, reason: 'predicate must be lowercase snake_case' };
  }
  const parts = raw.split('_');
  if (parts.length === 1 && LIGHT_VERBS.has(parts[0])) {
    return {
      ok: false,
      reason: `predicate "${raw}" is a semantically empty light verb; use a concrete atomic verb (e.g. benchmark, promote, hedge, regulate)`,
    };
  }
  if (parts.length > 2) {
    return {
      ok: false,
      reason: `predicate "${raw}" has ${parts.length} tokens (crystallized object/modifier detected); keep only atomic verb lemma (e.g. "${parts[0]}") and move "${parts.slice(1).join('_')}" into args`,
    };
  }
  if (parts.length === 2 && !PARTICLES.has(parts[1])) {
    return {
      ok: false,
      reason: `predicate "${raw}" incorporates non-particle token "${parts[1]}"; use atomic verb "${parts[0]}" and move "${parts[1]}" to an argument slot (object/instrument/criterion)`,
    };
  }
  if (nominalTokens.has(parts[0]) || PURE_NOMINALS.has(parts[0])) {
    return {
      ok: false,
      reason: `predicate "${raw}" collides with known entity/concept noun "${parts[0]}"`,
    };
  }
  return { ok: true };
}

export function validateConceptSlug(slug) {
  const raw = String(slug ?? '').trim();
  if (!CONCEPT_SLUG_RE.test(raw)) {
    return { ok: false, reason: `concept slug "${raw}" must match ${CONCEPT_SLUG_RE}` };
  }
  const parts = raw.split('_');
  if (parts.length > 2) {
    return {
      ok: false,
      reason: `concept slug "${raw}" has ${parts.length} tokens (> 2); split into separate object/criterion/locus concepts instead of compound blobs`,
    };
  }
  if (parts.length === 2 && CARRIER_HEADS.has(parts[0]) && EVALUATIVE_TAILS.has(parts[1])) {
    return {
      ok: false,
      reason: `concept slug "${raw}" fuses carrier "${parts[0]}" with evaluative dimension "${parts[1]}"; split into object: @concept:${parts[0]} and criterion: @concept:${parts[1]}`,
    };
  }
  return { ok: true };
}

export function buildNominalTokenSet(lookups = {}) {
  const tokens = new Set(PURE_NOMINALS);
  const addKey = (k) => {
    const clean = String(k ?? '').trim().toLowerCase();
    if (!clean || clean.includes(' ') || clean.includes('_') || clean.includes('-')) return;
    if (DUAL_VERB_WORDS.has(clean)) return;
    tokens.add(clean);
  };
  if (lookups.entityLookup) {
    for (const k of lookups.entityLookup.keys()) addKey(k);
  }
  if (lookups.openEntityLookup) {
    for (const k of lookups.openEntityLookup.keys()) addKey(k);
  }
  return tokens;
}

/**
 * Scan index/kg-encoded/*.yml once to gather open_entities, concepts, and frame IDs
 * so cross-file @ent:*, @concept:*, and @frame:* references resolve deterministically.
 */
export function collectEncodedVocabulary(mgmtRoot, baseLookups = {}) {
  const openEntities = new Map();
  const openEntityLookup = new Map();
  const concepts = new Map();
  const frameIds = new Set();
  const ruleIds = new Set();

  const encodedDir = join(mgmtRoot, 'index/kg-encoded');
  if (existsSync(encodedDir)) {
    const targets = discoverEncodingTargets(mgmtRoot);
    const keyByPath = new Map(targets.map((t) => [t.encoded_path, t.local_key]));
    for (const entry of readdirSync(encodedDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.yml')) continue;
      const rel = `index/kg-encoded/${entry.name}`;
      let doc;
      try {
        doc = YAML.parse(readFileSync(join(encodedDir, entry.name), 'utf8'));
      } catch {
        continue;
      }
      if (!doc || typeof doc !== 'object') continue;
      const localKey = keyByPath.get(rel) ?? (doc.source_id ? localKeyFor(doc.source_id) : entry.name.replace(/\.yml$/, ''));

      for (const oe of Array.isArray(doc.open_entities) ? doc.open_entities : []) {
        const canonical = String(oe?.canonical ?? '').trim();
        if (!canonical) continue;
        const id = `vocab:entity:${canonical}`;
        const existing = openEntities.get(id) ?? {
          id,
          canonical,
          entity_type: oe.type ?? 'unknown',
          aliases: new Set(),
          facets: new Set(),
          source: doc.source_path ?? rel,
        };
        for (const a of Array.isArray(oe.aliases) ? oe.aliases : []) {
          const clean = String(a ?? '').trim();
          if (clean) existing.aliases.add(clean);
        }
        for (const f of Array.isArray(oe.facets) ? oe.facets : []) {
          const clean = String(f ?? '').trim().toLowerCase();
          if (clean) existing.facets.add(clean);
        }
        openEntities.set(id, existing);
        openEntityLookup.set(canonical.toLowerCase(), id);
        for (const a of existing.aliases) openEntityLookup.set(a.toLowerCase(), id);
      }

      for (const c of Array.isArray(doc.concepts) ? doc.concepts : []) {
        const slug = String(c?.slug ?? '').trim();
        if (!slug) continue;
        const id = `concept:${slug}`;
        const existing = concepts.get(id) ?? {
          id,
          slug,
          title: String(c?.title ?? slug).trim() || slug,
          facets: new Set(),
          source: doc.source_path ?? rel,
        };
        if (c?.title && !concepts.has(id)) existing.title = String(c.title).trim();
        for (const f of Array.isArray(c.facets) ? c.facets : []) {
          const clean = String(f ?? '').trim().toLowerCase();
          if (clean) existing.facets.add(clean);
        }
        concepts.set(id, existing);
      }

      for (const p of Array.isArray(doc.propositions) ? doc.propositions : []) {
        if (p?.id) ruleIds.add(`rule:${localKey}/${p.id}`);
      }
      for (const f of Array.isArray(doc.frames) ? doc.frames : []) {
        if (f?.id) frameIds.add(`frame:${localKey}/${f.id}`);
      }
    }
  }

  return {
    ...baseLookups,
    openEntities,
    openEntityLookup,
    concepts,
    frameIds,
    ruleIds,
  };
}

export function resolveFrameRef(rawRef, lookups = {}) {
  const s = String(rawRef ?? '').trim();
  if (!s.startsWith('@')) return null;
  const body = s.slice(1).trim();
  if (!body) return null;

  if (body.startsWith('concept:')) {
    const slug = body.slice('concept:'.length).trim();
    const check = validateConceptSlug(slug);
    return check.ok ? { id: `concept:${slug}`, conceptSlug: slug } : { error: check.reason };
  }
  if (body.startsWith('frame:')) {
    if (body.includes('/')) {
      return !lookups.frameIds || lookups.frameIds.has(body) ? { id: body } : null;
    }
    const localId = body.slice('frame:'.length).trim();
    if (lookups.localKey) {
      const candidate = `frame:${lookups.localKey}/${localId}`;
      if (!lookups.frameIds || lookups.frameIds.has(candidate)) return { id: candidate };
    }
    return null;
  }
  if (body.startsWith('rule:')) {
    if (body.includes('/')) {
      return !lookups.ruleIds || lookups.ruleIds.has(body) ? { id: body } : null;
    }
    const localId = body.slice('rule:'.length).trim();
    if (lookups.localKey) {
      const candidate = `rule:${lookups.localKey}/${localId}`;
      if (!lookups.ruleIds || lookups.ruleIds.has(candidate)) return { id: candidate };
    }
    return null;
  }
  if (body.startsWith('ent:')) {
    const key = body.slice('ent:'.length).trim().toLowerCase();
    const hit = lookups.entityLookup?.get(key) ?? lookups.openEntityLookup?.get(key);
    return hit ? { id: hit } : null;
  }
  if (body.startsWith('repo:')) {
    const key = body.slice('repo:'.length).trim().toLowerCase();
    const hit = lookups.repoLookup?.get(key);
    return hit ? { id: hit } : null;
  }
  if (body.startsWith('dep:')) {
    const id = `vocab:dep:${body.slice('dep:'.length).trim()}`;
    return !lookups.depIds || lookups.depIds.has(id) ? { id } : null;
  }

  // Fallback to standard governance ref (vocab:entity:*, vocab:repo:*, vocab:dep:*, skill:*, mgmt:*, bare names)
  const gov = resolveGovernanceRef(body, lookups);
  if (gov) return { id: gov };
  const lower = body.toLowerCase();
  if (lookups.openEntityLookup?.has(lower)) {
    return { id: lookups.openEntityLookup.get(lower) };
  }
  return null;
}

const SECRET_PATTERNS = [
  { name: 'openai/api key', re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'github token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'aws access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'jwt token', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/**
 * Compute metadata-resilient SHA-256 over normalized Markdown body + x_change_contract.
 * Frontmatter metadata bumps (updated_at, relations, tags) do not invalidate encoding.
 */
export function computeSourceSha256(rawMarkdown) {
  let body = String(rawMarkdown ?? '');
  let contract = null;
  try {
    const parsed = matter(body);
    body = parsed.content ?? '';
    if (parsed.data?.x_change_contract && typeof parsed.data.x_change_contract === 'object') {
      contract = parsed.data.x_change_contract;
    }
  } catch {
    // Fallback to raw text if frontmatter fails to parse
  }
  const normalizedBody = body.replace(/\r\n/g, '\n').trim();
  const payload = contract
    ? `${normalizedBody}\n---x_change_contract---\n${stableJson(contract)}`
    : normalizedBody;
  return `sha256:${createHash('sha256').update(payload, 'utf8').digest('hex')}`;
}

function* walkDir(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkDir(p);
    else if (entry.isFile() && entry.name.endsWith('.md')) yield p;
  }
}

export function encodedFilenameFor(sourceId) {
  if (sourceId.startsWith('skill:')) {
    return `skill__${sourceId.slice('skill:'.length)}.yml`;
  }
  const bare = sourceId.replace(/^mgmt:/, '');
  return `${bare}.yml`;
}

export function localKeyFor(sourceId) {
  if (sourceId.startsWith('skill:')) {
    return `skill__${sourceId.slice('skill:'.length)}`;
  }
  return sourceId.replace(/^mgmt:/, '');
}

/**
 * Discover all canonical targets eligible for AI YAML IR encoding.
 * - Active playbooks -> procedure (+ propositions if x_change_contract present)
 * - Owned skills -> procedure
 * - Accepted active ADRs -> propositions
 * - Active dependency / x_change_contract notes -> propositions
 */
export function discoverEncodingTargets(mgmtRoot) {
  const targets = [];

  // 1. Active playbooks
  for (const path of walkDir(join(mgmtRoot, 'content/playbooks'))) {
    const raw = readFileSync(path, 'utf8');
    let data = {};
    try { data = matter(raw).data ?? {}; } catch { continue; }
    if (data.type !== 'playbook' || !data.id || data.status !== 'active') continue;
    const sourceId = `mgmt:${data.id}`;
    targets.push({
      source_id: sourceId,
      local_key: localKeyFor(sourceId),
      source_path: relative(mgmtRoot, path),
      encoded_path: `index/kg-encoded/${encodedFilenameFor(sourceId)}`,
      kind: 'playbook',
      owner: data.owner ?? null,
      expected_sha256: computeSourceSha256(raw),
      expects_procedure: true,
      expects_propositions: Boolean(data.x_change_contract),
    });
  }

  // 2. Owned skills
  const publicSkills = join(mgmtRoot, 'skills');
  const agentsSkills = join(mgmtRoot, '.agents/skills');
  const claudeSkills = join(mgmtRoot, '.claude/skills');
  const usePublicSkills = existsSync(publicSkills);
  const skillsDir = usePublicSkills ? publicSkills : existsSync(agentsSkills) ? agentsSkills : claudeSkills;
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (usePublicSkills && entry.isSymbolicLink()) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const skillPath = join(skillsDir, entry.name, 'SKILL.md');
      if (!existsSync(skillPath)) continue;
      const raw = readFileSync(skillPath, 'utf8');
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fmMatch) continue;
      const rawOwner = (fmMatch[1].match(/^owner:\s*(.+)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, '');
      if (!rawOwner) continue;
      let data = {};
      try { data = matter(raw).data ?? {}; } catch { continue; }
      const owner = data.owner ? String(data.owner).trim() : rawOwner;
      if (!owner) continue;
      const sourceId = `skill:${entry.name}`;
      targets.push({
        source_id: sourceId,
        local_key: localKeyFor(sourceId),
        source_path: relative(mgmtRoot, skillPath),
        encoded_path: `index/kg-encoded/${encodedFilenameFor(sourceId)}`,
        kind: 'skill',
        owner,
        expected_sha256: computeSourceSha256(raw),
        expects_procedure: true,
        expects_propositions: false,
      });
    }
  }

  // 3. Accepted active ADRs (required) + superseded/deprecated historical ADRs (optional)
  for (const path of walkDir(join(mgmtRoot, 'content/decisions'))) {
    const raw = readFileSync(path, 'utf8');
    let data = {};
    try { data = matter(raw).data ?? {}; } catch { continue; }
    if (data.type !== 'decision' || !data.id) continue;
    if (data.status === 'archived') continue;
    const decisionStatus = String(data.decision_status ?? '').trim();
    const isAccepted = decisionStatus === 'accepted';
    const isHistorical = decisionStatus === 'superseded' || decisionStatus === 'deprecated';
    if (!isAccepted && !isHistorical) continue;
    const sourceId = `mgmt:${data.id}`;
    targets.push({
      source_id: sourceId,
      local_key: localKeyFor(sourceId),
      source_path: relative(mgmtRoot, path),
      encoded_path: `index/kg-encoded/${encodedFilenameFor(sourceId)}`,
      kind: 'decision',
      decision_status: decisionStatus,
      optional: isHistorical,
      owner: data.owner ?? (Array.isArray(data.owners) ? data.owners[0] : null) ?? null,
      expected_sha256: computeSourceSha256(raw),
      expects_procedure: false,
      expects_propositions: isAccepted,
    });
  }

  // 4. Active dependency / x_change_contract notes
  for (const path of walkDir(join(mgmtRoot, 'content/notes'))) {
    const raw = readFileSync(path, 'utf8');
    let data = {};
    try { data = matter(raw).data ?? {}; } catch { continue; }
    if (data.type !== 'note' || !data.id || data.status === 'archived') continue;
    const rel = relative(mgmtRoot, path);
    const isDep = rel.startsWith('content/notes/dependencies/');
    const hasContract = Boolean(data.x_change_contract);
    if (!isDep && !hasContract) continue;
    const sourceId = `mgmt:${data.id}`;
    targets.push({
      source_id: sourceId,
      local_key: localKeyFor(sourceId),
      source_path: rel,
      encoded_path: `index/kg-encoded/${encodedFilenameFor(sourceId)}`,
      kind: 'note',
      owner: data.owner ?? null,
      expected_sha256: computeSourceSha256(raw),
      expects_procedure: false,
      expects_propositions: true,
    });
  }

  return targets;
}

/**
 * Resolve a bare or namespaced governance target into a canonical KG node ID.
 */
export function resolveGovernanceRef(rawRef, lookups = {}) {
  const s = String(rawRef ?? '').trim();
  if (!s) return null;
  const { entityLookup, repoLookup, skillSlugs, mgmtIds, depIds } = lookups;

  if (s.startsWith('vocab:repo:')) {
    const key = s.slice('vocab:repo:'.length).toLowerCase();
    return repoLookup?.get(key) ?? (repoLookup?.size ? null : s);
  }
  if (s.startsWith('vocab:entity:')) {
    const key = s.slice('vocab:entity:'.length).toLowerCase();
    return entityLookup?.get(key) ?? (entityLookup?.size ? null : s);
  }
  if (s.startsWith('vocab:dep:')) {
    if (!depIds || depIds.has(s)) return s;
    return null;
  }
  if (s.startsWith('skill:')) {
    const slug = s.slice('skill:'.length);
    return !skillSlugs || skillSlugs.has(slug) ? s : null;
  }
  if (s.startsWith('mgmt:')) {
    return !mgmtIds || mgmtIds.has(s) ? s : null;
  }

  const lower = s.toLowerCase();
  if (repoLookup?.has(lower)) return repoLookup.get(lower);
  if (entityLookup?.has(lower)) return entityLookup.get(lower);
  if (skillSlugs?.has(s)) return `skill:${s}`;
  if (isArtifactId(s)) {
    const id = `mgmt:${s}`;
    return !mgmtIds || mgmtIds.has(id) ? id : null;
  }
  if (depIds?.has(`vocab:dep:${s}`)) return `vocab:dep:${s}`;
  return null;
}

function checkSecrets(value, pathLabel, errors) {
  if (typeof value === 'string') {
    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(value)) {
        errors.push(`${pathLabel}: potential secret (${pat.name}) detected`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => checkSecrets(v, `${pathLabel}[${i}]`, errors));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      checkSecrets(v, `${pathLabel}.${k}`, errors);
    }
  }
}

/**
 * Validate a parsed kg-encoded/v1 document against its target descriptor and KG lookups.
 * Returns { errors: string[], structuralErrors: string[], warnings: string[], stale: boolean }.
 */
export function validateEncodedDoc(doc, target, lookups = {}) {
  const errors = [];
  const structuralErrors = [];
  const warnings = [];
  let stale = false;
  const label = target?.encoded_path ?? doc?.source_id ?? 'encoded';

  const pushStructural = (msg) => {
    errors.push(msg);
    structuralErrors.push(msg);
  };

  if (!doc || typeof doc !== 'object') {
    const msg = `${label}: document is not a YAML object`;
    return { errors: [msg], structuralErrors: [msg], warnings, stale: false };
  }

  checkSecrets(doc, label, structuralErrors);
  errors.push(...structuralErrors);

  if (doc.schema !== ENCODED_SCHEMA) {
    pushStructural(`${label}: schema must be ${ENCODED_SCHEMA}`);
  }
  if (!doc.source_id || (target && doc.source_id !== target.source_id)) {
    pushStructural(`${label}: source_id mismatch (expected ${target?.source_id}, got ${doc.source_id})`);
  }
  if (!doc.source_path || (target && doc.source_path !== target.source_path)) {
    pushStructural(`${label}: source_path mismatch (expected ${target?.source_path}, got ${doc.source_path})`);
  }
  if (!doc.source_sha256) {
    pushStructural(`${label}: source_sha256 missing`);
  } else if (target && doc.source_sha256 !== target.expected_sha256) {
    stale = true;
    errors.push(`${label}: stale source_sha256 (expected ${target.expected_sha256}, got ${doc.source_sha256})`);
  }
  if (!IDENTITY_RE.test(String(doc.encoded_by ?? ''))) {
    pushStructural(`${label}: encoded_by must match member:|agent:|system:<name>`);
  }
  if (!doc.encoded_at) {
    pushStructural(`${label}: encoded_at is required`);
  }
  if (!doc.summary || !String(doc.summary).trim()) {
    pushStructural(`${label}: summary is required`);
  }

  // Propositions validation
  const props = doc.propositions;
  if (target?.expects_propositions && (!Array.isArray(props) || props.length === 0)) {
    pushStructural(`${label}: propositions[] required for ${target.kind}`);
  }
  if (props !== undefined) {
    if (!Array.isArray(props)) {
      pushStructural(`${label}: propositions must be an array`);
    } else {
      const seenPropIds = new Set();
      for (const p of props) {
        if (!p || typeof p !== 'object') {
          pushStructural(`${label}: proposition entry must be an object`);
          continue;
        }
        if (!LOCAL_ID_RE.test(String(p.id ?? ''))) {
          pushStructural(`${label}: proposition id "${p.id}" must match ${LOCAL_ID_RE}`);
        } else if (seenPropIds.has(p.id)) {
          pushStructural(`${label}: duplicate proposition id ${p.id}`);
        } else {
          seenPropIds.add(p.id);
        }
        if (!PROP_KINDS.includes(p.kind)) {
          pushStructural(`${label}: proposition ${p.id} has invalid kind ${p.kind}`);
        }
        const stmt = String(p.statement ?? '').trim();
        if (stmt.length < 10 || stmt.length > 600) {
          pushStructural(`${label}: proposition ${p.id} statement must be 10..600 chars`);
        }
        if (!PROP_SEVERITIES.includes(p.severity)) {
          pushStructural(`${label}: proposition ${p.id} has invalid severity ${p.severity}`);
        }
        for (const g of Array.isArray(p.governs) ? p.governs : []) {
          const resolved = resolveGovernanceRef(g, lookups);
          if (!resolved) {
            warnings.push(`${label}: proposition ${p.id} governs unresolved target "${g}"`);
          }
        }
        if (p.triggers && typeof p.triggers === 'object') {
          for (const r of Array.isArray(p.triggers.repos) ? p.triggers.repos : []) {
            if (!resolveGovernanceRef(`vocab:repo:${r}`, lookups)) {
              warnings.push(`${label}: proposition ${p.id} triggers unknown repo "${r}"`);
            }
          }
          for (const e of Array.isArray(p.triggers.entities) ? p.triggers.entities : []) {
            if (!resolveGovernanceRef(`vocab:entity:${e}`, lookups)) {
              warnings.push(`${label}: proposition ${p.id} triggers unknown entity "${e}"`);
            }
          }
        }
      }
    }
  }

  // Procedure validation
  const proc = doc.procedure;
  if (target?.expects_procedure && (!proc || typeof proc !== 'object')) {
    pushStructural(`${label}: procedure block required for ${target.kind}`);
  }
  if (proc !== undefined && proc !== null) {
    if (typeof proc !== 'object') {
      pushStructural(`${label}: procedure must be an object`);
    } else {
      const cyclePolicy = proc.cycle_policy ?? 'acyclic';
      if (!PROC_CYCLE_POLICIES.includes(cyclePolicy)) {
        pushStructural(`${label}: invalid cycle_policy ${cyclePolicy}`);
      }
      const nodes = Array.isArray(proc.nodes) ? proc.nodes : [];
      const edges = Array.isArray(proc.edges) ? proc.edges : [];
      if (nodes.length < 3) {
        pushStructural(`${label}: procedure must have at least 3 nodes (start, step, end)`);
      }

      const nodeIds = new Set();
      const startIds = [];
      const endIds = [];
      for (const n of nodes) {
        if (!n || typeof n !== 'object') {
          pushStructural(`${label}: procedure node must be an object`);
          continue;
        }
        if (!LOCAL_ID_RE.test(String(n.id ?? ''))) {
          pushStructural(`${label}: procedure node id "${n.id}" must match ${LOCAL_ID_RE}`);
          continue;
        }
        if (nodeIds.has(n.id)) {
          pushStructural(`${label}: duplicate procedure node id ${n.id}`);
          continue;
        }
        nodeIds.add(n.id);
        if (!PROC_NODE_KINDS.includes(n.kind)) {
          pushStructural(`${label}: procedure node ${n.id} has invalid kind ${n.kind}`);
        }
        if (!String(n.title ?? '').trim()) {
          pushStructural(`${label}: procedure node ${n.id} must have a non-empty title`);
        }
        if (n.kind === 'start') startIds.push(n.id);
        if (n.kind === 'end') endIds.push(n.id);
      }

      if (startIds.length === 0) pushStructural(`${label}: procedure must have at least one start node`);
      if (endIds.length === 0) pushStructural(`${label}: procedure must have at least one end node`);

      const out = new Map([...nodeIds].map((id) => [id, []]));
      const preds = new Map([...nodeIds].map((id) => [id, []]));
      for (const e of edges) {
        if (!e || typeof e !== 'object') {
          pushStructural(`${label}: procedure edge must be an object`);
          continue;
        }
        if (!e.src || !e.dst) {
          pushStructural(`${label}: procedure edge missing src or dst`);
          continue;
        }
        if (e.src === e.dst) {
          pushStructural(`${label}: self-loop on ${e.src} is not allowed`);
          continue;
        }
        if (!nodeIds.has(e.src)) pushStructural(`${label}: edge src ${e.src} does not exist`);
        if (!nodeIds.has(e.dst)) pushStructural(`${label}: edge dst ${e.dst} does not exist`);
        if (!PROC_RELATIONS.includes(e.rel)) {
          pushStructural(`${label}: edge ${e.src}->${e.dst} has invalid rel ${e.rel}`);
        }
        if (!String(e.guidance ?? '').trim()) {
          pushStructural(`${label}: edge ${e.src}->${e.dst} must carry non-empty guidance`);
        }
        if (nodeIds.has(e.src) && nodeIds.has(e.dst)) {
          out.get(e.src).push(e.dst);
          preds.get(e.dst).push(e.src);
        }
      }

      // Forward reachability from start nodes
      if (startIds.length > 0 && nodeIds.size > 0) {
        const fwd = new Set(startIds);
        const q = [...startIds];
        while (q.length) {
          const cur = q.pop();
          for (const nxt of out.get(cur) ?? []) {
            if (!fwd.has(nxt)) { fwd.add(nxt); q.push(nxt); }
          }
        }
        for (const id of nodeIds) {
          if (!fwd.has(id)) pushStructural(`${label}: node ${id} is unreachable from start`);
        }
      }

      // Reverse reachability from end nodes
      if (endIds.length > 0 && nodeIds.size > 0) {
        const rev = new Set(endIds);
        const q = [...endIds];
        while (q.length) {
          const cur = q.pop();
          for (const prev of preds.get(cur) ?? []) {
            if (!rev.has(prev)) { rev.add(prev); q.push(prev); }
          }
        }
        for (const id of nodeIds) {
          if (!rev.has(id)) pushStructural(`${label}: node ${id} cannot reach an end node`);
        }
      }

      // Acyclic check
      if (cyclePolicy === 'acyclic') {
        const color = new Map();
        const dfs = (id) => {
          color.set(id, 1);
          for (const nxt of out.get(id) ?? []) {
            if (color.get(nxt) === 1) return `${id}->${nxt}`;
            if (!color.has(nxt)) {
              const hit = dfs(nxt);
              if (hit) return hit;
            }
          }
          color.set(id, 2);
          return null;
        };
        for (const id of nodeIds) {
          if (!color.has(id)) {
            const cyc = dfs(id);
            if (cyc) {
              pushStructural(`${label}: cycle detected at ${cyc} (cycle_policy: acyclic)`);
              break;
            }
          }
        }
      }
    }
  }

  // Merge doc-local open_entities, concepts, and frames into resolution context
  const localKey = target?.local_key ?? (doc.source_id ? localKeyFor(doc.source_id) : null);
  const localOpenLookup = new Map(lookups.openEntityLookup ?? []);
  const localFrameIds = lookups.frameIds ? new Set(lookups.frameIds) : null;
  const localRuleIds = lookups.ruleIds ? new Set(lookups.ruleIds) : null;
  if (localKey && localRuleIds && Array.isArray(props)) {
    for (const p of props) {
      if (p?.id) localRuleIds.add(`rule:${localKey}/${p.id}`);
    }
  }

  // open_entities[] validation
  if (doc.open_entities !== undefined) {
    if (!Array.isArray(doc.open_entities)) {
      pushStructural(`${label}: open_entities must be an array`);
    } else {
      for (const oe of doc.open_entities) {
        if (!oe || typeof oe !== 'object' || !String(oe.canonical ?? '').trim()) {
          pushStructural(`${label}: open_entities entry must have non-empty canonical`);
          continue;
        }
        const canonical = String(oe.canonical).trim();
        const id = `vocab:entity:${canonical}`;
        localOpenLookup.set(canonical.toLowerCase(), id);
        for (const a of Array.isArray(oe.aliases) ? oe.aliases : []) {
          const clean = String(a ?? '').trim();
          if (clean) localOpenLookup.set(clean.toLowerCase(), id);
        }
        for (const f of Array.isArray(oe.facets) ? oe.facets : []) {
          if (!FACET_RE.test(String(f ?? '').trim().toLowerCase())) {
            pushStructural(`${label}: open_entity ${canonical} has invalid facet "${f}"`);
          }
        }
      }
    }
  }

  // entity_facets validation
  if (doc.entity_facets !== undefined) {
    if (!doc.entity_facets || typeof doc.entity_facets !== 'object' || Array.isArray(doc.entity_facets)) {
      pushStructural(`${label}: entity_facets must be an object mapping entity -> facets[]`);
    } else {
      for (const [rawEnt, rawFacets] of Object.entries(doc.entity_facets)) {
        const res = resolveGovernanceRef(rawEnt, { ...lookups, entityLookup: lookups.entityLookup }) ??
          (localOpenLookup.get(rawEnt.toLowerCase()) ?? null);
        if (!res) {
          warnings.push(`${label}: entity_facets unresolved target "${rawEnt}"`);
        }
        if (!Array.isArray(rawFacets)) {
          pushStructural(`${label}: entity_facets["${rawEnt}"] must be an array`);
        } else {
          for (const f of rawFacets) {
            if (!FACET_RE.test(String(f ?? '').trim().toLowerCase())) {
              pushStructural(`${label}: entity_facets["${rawEnt}"] has invalid facet "${f}"`);
            }
          }
        }
      }
    }
  }

  // concepts[] validation
  if (doc.concepts !== undefined) {
    if (!Array.isArray(doc.concepts)) {
      pushStructural(`${label}: concepts must be an array`);
    } else {
      const seenConcepts = new Set();
      for (const c of doc.concepts) {
        if (!c || typeof c !== 'object') {
          pushStructural(`${label}: concept entry must be an object`);
          continue;
        }
        const slug = String(c.slug ?? '').trim();
        const check = validateConceptSlug(slug);
        if (!check.ok) {
          pushStructural(`${label}: ${check.reason}`);
        } else if (seenConcepts.has(slug)) {
          pushStructural(`${label}: duplicate concept slug "${slug}"`);
        } else {
          seenConcepts.add(slug);
        }
        for (const f of Array.isArray(c.facets) ? c.facets : []) {
          if (!FACET_RE.test(String(f ?? '').trim().toLowerCase())) {
            pushStructural(`${label}: concept ${slug} has invalid facet "${f}"`);
          }
        }
      }
    }
  }

  // frames[] validation (Domain-Agnostic N-ary Grammatical Frames + Anti-Crystallization)
  if (doc.frames !== undefined) {
    if (!Array.isArray(doc.frames)) {
      pushStructural(`${label}: frames must be an array`);
    } else {
      const seenFrameIds = new Set();
      if (localKey && localFrameIds) {
        for (const f of doc.frames) {
          if (f?.id) localFrameIds.add(`frame:${localKey}/${f.id}`);
        }
      }
      const frameContext = {
        ...lookups,
        openEntityLookup: localOpenLookup,
        frameIds: localFrameIds,
        ruleIds: localRuleIds,
        localKey,
      };
      const nominalTokens = buildNominalTokenSet(frameContext);

      for (const f of doc.frames) {
        if (!f || typeof f !== 'object') {
          pushStructural(`${label}: frame entry must be an object`);
          continue;
        }
        if (!LOCAL_ID_RE.test(String(f.id ?? ''))) {
          pushStructural(`${label}: frame id "${f.id}" must match ${LOCAL_ID_RE}`);
        } else if (seenFrameIds.has(f.id)) {
          pushStructural(`${label}: duplicate frame id ${f.id}`);
        } else {
          seenFrameIds.add(f.id);
        }

        const predCheck = validatePredicateAtomicity(f.predicate, nominalTokens);
        if (!predCheck.ok) {
          pushStructural(`${label}: frame ${f.id} ${predCheck.reason}`);
        }
        if (!FRAME_STANCE_SET.has(f.stance)) {
          pushStructural(`${label}: frame ${f.id} has invalid stance "${f.stance}" (expected ${FRAME_STANCES.join('|')})`);
        }
        const stmt = String(f.statement ?? '').trim();
        if (stmt.length < 10 || stmt.length > 600) {
          pushStructural(`${label}: frame ${f.id} statement must be 10..600 chars`);
        }
        if (!f.args || typeof f.args !== 'object' || Array.isArray(f.args)) {
          pushStructural(`${label}: frame ${f.id} args must be a non-empty object`);
          continue;
        }

        const argEntries = Object.entries(f.args);
        let arityCount = 0;
        const presentThetas = new Set();
        for (const [rawKey, rawVal] of argEntries) {
          const colonIdx = rawKey.indexOf(':');
          const theta = colonIdx === -1 ? rawKey : rawKey.slice(0, colonIdx);
          const subrole = colonIdx === -1 ? '' : rawKey.slice(colonIdx + 1);
          if (!CASE_ROOT_SET.has(theta)) {
            pushStructural(`${label}: frame ${f.id} arg "${rawKey}" has invalid theta root "${theta}" (expected ${CASE_ROOTS.join('|')})`);
            continue;
          }
          if (subrole && !SUBROLE_RE.test(subrole)) {
            pushStructural(`${label}: frame ${f.id} arg "${rawKey}" subrole "${subrole}" must match ${SUBROLE_RE}`);
          }
          presentThetas.add(theta);

          const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
          if (vals.length === 0) {
            pushStructural(`${label}: frame ${f.id} arg "${rawKey}" must not be empty`);
          }
          for (const item of vals) {
            arityCount++;
            if (item === null || item === undefined || item === '') {
              pushStructural(`${label}: frame ${f.id} arg "${rawKey}" contains empty value`);
              continue;
            }
            const s = String(item).trim();
            if (s.startsWith('@')) {
              const resolved = resolveFrameRef(s, frameContext);
              if (!resolved) {
                pushStructural(`${label}: frame ${f.id} arg "${rawKey}" unresolved ref "${s}"`);
              } else if (resolved.error) {
                pushStructural(`${label}: frame ${f.id} arg "${rawKey}" invalid concept ref "${s}": ${resolved.error}`);
              }
            } else if (/^[a-z][a-z0-9_-]{2,}$/.test(s)) {
              warnings.push(`${label}: frame ${f.id} arg "${rawKey}" bare literal "${s}" looks like an identifier; prefix with @concept: or @ent: if it is a node`);
            }
          }
        }
        if (arityCount < 2) {
          pushStructural(`${label}: frame ${f.id} must have arity >= 2 (got ${arityCount})`);
        }
        if (presentThetas.has('target') && !presentThetas.has('source') && !presentThetas.has('object')) {
          pushStructural(`${label}: frame ${f.id} uses "target" without "source" or "object"; use "object" for non-directional patients`);
        }
      }
    }
  }

  return { errors, structuralErrors, warnings, stale };
}

/**
 * Scan index/kg-encoded/*.yml against discovered targets.
 */
export function scanEncodedStatus(mgmtRoot, lookups = {}) {
  const allTargets = discoverEncodingTargets(mgmtRoot);
  const byEncodedPath = new Map(allTargets.map((t) => [t.encoded_path, t]));
  const targets = [];
  const fresh = [];
  const missing = [];
  const stale = [];
  const invalid = [];
  const orphans = [];

  for (const target of allTargets) {
    const absPath = join(mgmtRoot, target.encoded_path);
    if (!existsSync(absPath)) {
      if (target.optional) continue;
      targets.push(target);
      missing.push(target);
      continue;
    }
    targets.push(target);
    let doc = null;
    try {
      doc = YAML.parse(readFileSync(absPath, 'utf8'));
    } catch (err) {
      invalid.push({ ...target, errors: [`YAML parse error: ${err.message}`], warnings: [] });
      continue;
    }
    const res = validateEncodedDoc(doc, target, lookups);
    if (res.structuralErrors.length > 0) {
      invalid.push({ ...target, errors: res.structuralErrors, warnings: res.warnings });
    } else if (res.stale) {
      stale.push({ ...target, errors: res.errors, warnings: res.warnings });
    } else {
      fresh.push({ ...target, doc, warnings: res.warnings });
    }
  }

  const encodedDir = join(mgmtRoot, 'index/kg-encoded');
  if (existsSync(encodedDir)) {
    for (const entry of readdirSync(encodedDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.yml')) continue;
      const rel = `index/kg-encoded/${entry.name}`;
      if (!byEncodedPath.has(rel)) orphans.push(rel);
    }
  }

  return { targets, fresh, missing, stale, invalid, orphans };
}
