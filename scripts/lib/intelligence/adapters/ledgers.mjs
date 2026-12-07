// workspace/<member>/{questions,tacit}/events-*.jsonl -> question:* and tacit:* nodes & edges.
// Honors workspace/<member>/profile.md #prompt-privacy opt-in rules.
import { createRequire } from 'node:module';
import { readdirSync, existsSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeNode, makeEdge } from '../lib/model.mjs';
import { isArtifactId } from '../lib/frontmatter.mjs';
import { listSystemMemberNames } from '../../members.mjs';

const require = createRequire(import.meta.url);
const questionsUrl = new URL('../../questions.mjs', import.meta.url);
const tacitUrl = new URL('../../tacit.mjs', import.meta.url);

function loadLedgerHelpers() {
  const qPath = fileURLToPath(questionsUrl);
  const tPath = fileURLToPath(tacitUrl);
  if (!existsSync(qPath) || !existsSync(tPath)) return null;
  try {
    const qMod = require(qPath);
    const tMod = require(tPath);
    return {
      listHumanMembersWithWorkspaces: qMod.listHumanMembersWithWorkspaces,
      hasPromptPrivacyOptIn: qMod.hasPromptPrivacyOptIn,
      loadMemberQuestions: qMod.loadMemberQuestions,
      toKstDate: qMod.toKstDate,
      loadMemberTacit: tMod.loadMemberTacit,
    };
  } catch {
    return null;
  }
}

const SKILL_REF_RE = /(?:skills|\.claude\/skills|\.agents\/skills)\/([a-z0-9-]+)(?:\/SKILL\.md)?/;
const ARTIFACT_ID_GLOBAL_RE = /\b(task|decision|meeting|playbook|note|initiative|goal)_[a-z0-9][a-z0-9-]{0,48}[a-z0-9]\b/g;
const ASCII_KEY_RE = /^[a-z0-9][a-z0-9_.-]*[a-z0-9]$/i;

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesTerm(haystack, lower, key) {
  if (!key || key.length < 3) return false;
  if (ASCII_KEY_RE.test(key)) {
    return new RegExp(`(^|[^a-z0-9_.-])${escapeRe(key)}([^a-z0-9_.-]|$)`, 'i').test(haystack);
  }
  return lower.includes(key.toLowerCase());
}

function extractSemanticMentions(texts, { entityLookup, repoLookup, skillSlugs }) {
  const haystack = texts.filter(Boolean).join('\n');
  if (!haystack) return [];
  const lower = haystack.toLowerCase();
  const out = new Set();

  for (const m of haystack.matchAll(ARTIFACT_ID_GLOBAL_RE)) {
    out.add(`mgmt:${m[0]}`);
  }
  for (const slug of skillSlugs) {
    if (slug.length >= 4 && textMatchesTerm(haystack, lower, slug)) {
      out.add(`skill:${slug}`);
    }
  }
  for (const [key, repoId] of repoLookup.entries()) {
    if (textMatchesTerm(haystack, lower, key)) out.add(repoId);
  }
  for (const [key, entityId] of entityLookup.entries()) {
    if (textMatchesTerm(haystack, lower, key)) out.add(entityId);
  }
  return [...out];
}

function discoverMembers(root, listHumanMembersWithWorkspaces) {
  if (listHumanMembersWithWorkspaces && existsSync(join(root, 'content/vocab/members.yml'))) {
    return listHumanMembersWithWorkspaces(root);
  }
  const ws = join(root, 'workspace');
  if (!existsSync(ws)) return [];
  const nonHuman = listSystemMemberNames(root);
  return readdirSync(ws, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !nonHuman.has(d.name))
    .map((d) => d.name);
}

function resolveMgmtRepoId(root, repoLookup) {
  return (
    repoLookup.get(basename(root).toLowerCase()) ??
    [...repoLookup.values()].find((r) => r?.role === 'management-os') ??
    repoLookup.get('hey-mgmt') ??
    repoLookup.get('mgmt') ??
    null
  );
}

export function loadLedgers(root, report, { entityLookup = new Map(), repoLookup = new Map(), skillSlugs = new Set() } = {}) {
  const helpers = loadLedgerHelpers();
  if (!helpers) return { nodes: [], edges: [] };
  const { hasPromptPrivacyOptIn, loadMemberQuestions, toKstDate, loadMemberTacit, listHumanMembersWithWorkspaces } = helpers;
  const nodes = [];
  const edges = [];
  const members = discoverMembers(root, listHumanMembersWithWorkspaces);
  const mgmtRepo = resolveMgmtRepoId(root, repoLookup);

  for (const member of members) {
    const privacyOptIn = hasPromptPrivacyOptIn(root, member);
    const by = `member:${member}`;

    // 1. Questions ledger
    const questions = loadMemberQuestions(root, member);
    for (const q of questions) {
      if (privacyOptIn && !q.consent) continue;
      const id = `question:${q.id}`;
      const updatedDate = toKstDate(q.updated_at);
      nodes.push(makeNode({
        id,
        kind: q.kind ?? 'why',
        memory: 'episodic',
        title: q.question,
        status: q.status ?? 'open',
        owner: q.member ?? member,
        created_at: q.asked_date,
        updated_at: updatedDate,
        as_of: q.updated_at ?? q.asked_at ?? null,
        source: `workspace/${member}/questions`,
        meta: {
          origin: q.origin ?? null,
          locus: q.locus ?? null,
          outcome: q.outcome ?? null,
          starred: Boolean(q.starred),
        },
      }));

      const seen = new Set();
      if (q.locus) {
        const clean = String(q.locus).trim().replace(/^mgmt:/, '');
        let locusDst = null;
        if (isArtifactId(clean)) locusDst = `mgmt:${clean}`;
        else if (repoLookup.has(clean.toLowerCase())) locusDst = repoLookup.get(clean.toLowerCase());
        else if (skillSlugs.has(clean)) locusDst = `skill:${clean}`;
        if (locusDst) {
          seen.add(`mentions|${locusDst}`);
          edges.push(makeEdge({
            src: id, rel: 'mentions', dst: locusDst,
            asserted_by: by, asserted_at: updatedDate, origin: 'question_ledger',
          }));
        }
      }
      for (const r of Array.isArray(q.refs) ? q.refs : []) {
        const clean = String(r).trim().replace(/^mgmt:/, '');
        if (!isArtifactId(clean)) continue;
        const dst = `mgmt:${clean}`;
        if (seen.has(`mentions|${dst}`)) continue;
        seen.add(`mentions|${dst}`);
        edges.push(makeEdge({
          src: id, rel: 'mentions', dst,
          asserted_by: by, asserted_at: updatedDate, origin: 'question_ledger',
        }));
      }
      for (const target of Array.isArray(q.led_to) ? q.led_to : []) {
        const clean = String(target).trim().replace(/^mgmt:/, '');
        if (!isArtifactId(clean)) continue;
        const dst = `mgmt:${clean}`;
        if (seen.has(`spawns|${dst}`)) continue;
        seen.add(`spawns|${dst}`);
        edges.push(makeEdge({
          src: id, rel: 'spawns', dst,
          asserted_by: by, asserted_at: updatedDate, origin: 'question_ledger',
        }));
      }
      for (const dst of extractSemanticMentions([q.question, q.background, q.origin], { entityLookup, repoLookup, skillSlugs })) {
        if (seen.has(`mentions|${dst}`)) continue;
        seen.add(`mentions|${dst}`);
        edges.push(makeEdge({
          src: id, rel: 'mentions', dst,
          asserted_by: by, asserted_at: updatedDate, strength: 'heuristic_signal', origin: 'question_ledger',
        }));
      }
    }

    // 2. Tacit knowledge & taste ledger
    const tacits = loadMemberTacit(root, member);
    for (const t of tacits) {
      if (privacyOptIn && !t.consent) continue;
      const id = `tacit:${t.id}`;
      const isProcedural = t.kind === 'skill' || t.kind === 'instruction';
      nodes.push(makeNode({
        id,
        kind: t.kind ?? 'standard',
        memory: isProcedural ? 'procedural' : 'semantic',
        title: t.pattern,
        status: t.status ?? 'captured',
        owner: t.member ?? member,
        created_at: t.captured_date,
        updated_at: t.updated_date,
        as_of: t.updated_at ?? t.captured_at ?? null,
        source: `workspace/${member}/tacit`,
        meta: {
          layer: t.layer ?? 'personal',
          severity: t.severity ?? 'normal',
          occurrences: t.occurrences ?? 1,
          drift_count: t.drift_count ?? 0,
          graduation: t.graduation ?? null,
          target_ref: t.target_ref ?? null,
        },
      }));

      const seen = new Set();
      if (t.target_ref) {
        const ref = String(t.target_ref).trim();
        const sm = SKILL_REF_RE.exec(ref);
        if (sm && skillSlugs.has(sm[1])) {
          const dst = `skill:${sm[1]}`;
          seen.add(`governs|${dst}`);
          edges.push(makeEdge({
            src: id, rel: 'governs', dst,
            asserted_by: by, asserted_at: t.updated_date, origin: 'tacit_ledger',
          }));
        } else {
          const stem = ref.split('/').pop().replace(/\.md$/, '').replace(/^mgmt:/, '');
          if (isArtifactId(stem)) {
            const dst = `mgmt:${stem}`;
            seen.add(`governs|${dst}`);
            edges.push(makeEdge({
              src: id, rel: 'governs', dst,
              asserted_by: by, asserted_at: t.updated_date, origin: 'tacit_ledger',
            }));
          } else {
            if (mgmtRepo) {
              seen.add(`governs|${mgmtRepo}`);
              edges.push(makeEdge({
                src: id, rel: 'governs', dst: mgmtRepo,
                asserted_by: by, asserted_at: t.updated_date, strength: 'heuristic_signal', origin: 'tacit_ledger',
              }));
            }
          }
        }
      }
      for (const r of Array.isArray(t.refs) ? t.refs : []) {
        const clean = String(r).trim().replace(/^mgmt:/, '');
        if (!isArtifactId(clean)) continue;
        const dst = `mgmt:${clean}`;
        if (seen.has(`mentions|${dst}`)) continue;
        seen.add(`mentions|${dst}`);
        edges.push(makeEdge({
          src: id, rel: 'mentions', dst,
          asserted_by: by, asserted_at: t.updated_date, origin: 'tacit_ledger',
        }));
      }
      for (const dst of extractSemanticMentions([t.pattern, t.context, t.rationale], { entityLookup, repoLookup, skillSlugs })) {
        if (seen.has(`mentions|${dst}`)) continue;
        seen.add(`mentions|${dst}`);
        edges.push(makeEdge({
          src: id, rel: 'mentions', dst,
          asserted_by: by, asserted_at: t.updated_date, strength: 'heuristic_signal', origin: 'tacit_ledger',
        }));
      }
      if (seen.size === 0 && mgmtRepo) {
        edges.push(makeEdge({
          src: id, rel: 'mentions', dst: mgmtRepo,
          asserted_by: by, asserted_at: t.updated_date, strength: 'heuristic_signal', origin: 'tacit_ledger',
        }));
      }
    }
  }

  return { nodes, edges };
}
