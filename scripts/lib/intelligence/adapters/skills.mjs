// skills/<slug>/SKILL.md (repo-owned skills with `owner:` in frontmatter) -> skill:<slug> nodes & edges.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { makeNode, makeEdge } from '../lib/model.mjs';
import { readMarkdown } from '../lib/frontmatter.mjs';

const ARTIFACT_ID_GLOBAL_RE = /\b(task|decision|meeting|playbook|note|initiative|goal)_[a-z0-9][a-z0-9-]{0,48}[a-z0-9]\b/g;
const SKILL_PATH_GLOBAL_RE = /(?:skills|\.claude\/skills|\.agents\/skills)\/([a-z0-9-]+)\/SKILL\.md/g;

export function loadSkills(root, report, { repoLookup = new Map() } = {}) {
  const nodes = [];
  const edges = [];
  const skillSlugs = new Set();

  const publicDir = join(root, 'skills');
  const agentsDir = join(root, '.agents', 'skills');
  const claudeDir = join(root, '.claude', 'skills');
  const usePublic = existsSync(publicDir);
  const skillsDir = usePublic ? publicDir : existsSync(agentsDir) ? agentsDir : claudeDir;
  if (!existsSync(skillsDir)) return { nodes, edges, skillSlugs };

  const parsedSkills = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (usePublic && entry.isSymbolicLink()) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const slug = entry.name;
    const skillPath = join(skillsDir, slug, 'SKILL.md');
    if (!existsSync(skillPath)) continue;

    const rel = relative(root, skillPath);
    const raw = readFileSync(skillPath, 'utf8');
    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) continue;
    const rawOwner = (fmMatch[1].match(/^owner:\s*(.+)$/m) || [])[1]?.trim().replace(/^["']|["']$/g, '');
    if (!rawOwner) continue; // Vendored/unowned skills are ignored (matches validateSkillsRegistry)

    const { data, body, error } = readMarkdown(skillPath);
    if (error) {
      report?.parseErrors?.push({ path: rel, error });
      continue;
    }
    const owner = data.owner ? String(data.owner).trim() : rawOwner;
    if (!owner) continue;

    const id = `skill:${slug}`;
    skillSlugs.add(slug);
    const asOf = statSync(skillPath).mtime.toISOString();
    const assertedAt = asOf.slice(0, 10);
    const appliesTo = Array.isArray(data.applies_to) ? data.applies_to.map(String) : [];
    nodes.push(makeNode({
      id,
      kind: 'skill',
      memory: 'procedural',
      title: data.name ? String(data.name).trim() : slug,
      status: 'active',
      owner,
      as_of: asOf,
      source: rel,
      meta: {
        description: data.description ? String(data.description).trim() : null,
        applies_to: appliesTo,
      },
    }));
    parsedSkills.push({ id, slug, owner, assertedAt, body, appliesTo });
  }

  for (const s of parsedSkills) {
    const by = `member:${s.owner}`;
    const seen = new Set();

    // Artifact references in SKILL.md body
    for (const m of s.body.matchAll(ARTIFACT_ID_GLOBAL_RE)) {
      const targetId = m[0];
      const dst = `mgmt:${targetId}`;
      const rel = (targetId.startsWith('playbook_') || targetId.startsWith('decision_')) ? 'implements' : 'mentions';
      const k = `${rel}|${dst}`;
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push(makeEdge({
        src: s.id,
        rel,
        dst,
        asserted_by: by,
        asserted_at: s.assertedAt,
        strength: rel === 'implements' ? 'source_asserted' : 'heuristic_signal',
        origin: 'skill',
      }));
    }

    // Cross-skill references
    for (const m of s.body.matchAll(SKILL_PATH_GLOBAL_RE)) {
      const other = m[1];
      if (!other || other === s.slug || !skillSlugs.has(other)) continue;
      const dst = `skill:${other}`;
      const k = `mentions|${dst}`;
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push(makeEdge({
        src: s.id,
        rel: 'mentions',
        dst,
        asserted_by: by,
        asserted_at: s.assertedAt,
        strength: 'heuristic_signal',
        origin: 'skill',
      }));
    }

    // Repo governance from applies_to
    for (const term of s.appliesTo) {
      const repoId = repoLookup.get(term.toLowerCase());
      if (!repoId) continue;
      const k = `governs|${repoId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push(makeEdge({
        src: s.id,
        rel: 'governs',
        dst: repoId,
        asserted_by: by,
        asserted_at: s.assertedAt,
        strength: 'source_asserted',
        origin: 'skill',
      }));
    }
  }

  return { nodes, edges, skillSlugs };
}
