// hey-mgmt artifacts (content/** and workspace/*/**) -> mgmt: nodes,
// typed edges from `relations:`, `x_prd_doc`, `entities:`, `x_change_contract`,
// `mentions` edges from wikilinks/markdown links/skill refs, and `evidenced_by`
// edges from `sources:`.
import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, basename } from 'node:path';
import { ARTIFACT_TYPES, MEMORY_OF_ARTIFACT, makeNode, makeEdge, normalizeRel } from '../lib/model.mjs';
import { readMarkdown, extractWikiLinks, extractMarkdownLinkStems, isArtifactId } from '../lib/frontmatter.mjs';

const SKIP_DIRS = new Set([
  'memory', 'inbox', 'logs', 'raw', 'attachments', 'tmp', 'node_modules', 'assets',
  'exports', 'debug', 'knowledge', 'observations', '.omc', '.hey', '.kg', '.git',
  'digests', 'questions', 'tacit', 'focus', 'proposals',
]);

const SKILL_PATH_GLOBAL_RE = /(?:skills|\.claude\/skills|\.agents\/skills)\/([a-z0-9-]+)\/SKILL\.md/g;
const GITHUB_SLUG_RE = /github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)/i;

export function* walkMarkdown(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.') continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      yield* walkMarkdown(p);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      yield p;
    }
  }
}

export function loadMgmt(root, report, { entityLookup = new Map(), repoLookup = new Map(), skillSlugs = new Set() } = {}) {
  const nodes = [];
  const edges = [];
  const seen = new Map();
  const files = [...walkMarkdown(join(root, 'content')), ...walkMarkdown(join(root, 'workspace'))];

  for (const path of files) {
    const rel = relative(root, path);
    const { data, body, error } = readMarkdown(path);
    if (error) { report.parseErrors.push({ path: rel, error }); continue; }
    const type = data.type;
    const id = data.id;
    if (!type || !id) continue;
    if (!ARTIFACT_TYPES.includes(type)) { report.unknownTypes.push({ path: rel, type }); continue; }
    if (!String(id).startsWith(`${type}_`)) { report.idPrefixMismatch.push({ path: rel, id, type }); continue; }
    const nid = `mgmt:${id}`;
    if (seen.has(nid)) { report.duplicateIds.push({ id: nid, path: rel, first: seen.get(nid) }); continue; }
    seen.set(nid, rel);

    const owner = data.owner ?? null;
    const assertedAt = data.updated_at ?? data.created_at ?? null;
    const by = `member:${owner ?? 'team'}`;
    nodes.push(makeNode({
      id: nid, kind: type, memory: MEMORY_OF_ARTIFACT[type], title: data.title ?? id,
      status: data.status ?? null, owner, tags: Array.isArray(data.tags) ? data.tags : [],
      created_at: data.created_at, updated_at: data.updated_at,
      as_of: statSync(path).mtime.toISOString(), source: rel,
      meta: {
        area: data.area ?? null,
        project: data.project ?? null,
        priority: data.priority ?? null,
        iteration: data.iteration ?? null,
        due_date: data.due_date ?? null,
        x_kind: data.x_kind ?? null,
        x_initiative_kind: data.x_initiative_kind ?? null,
        x_component: data.x_component ?? null,
        has_change_contract: Boolean(data.x_change_contract),
      },
    }));

    // 1. Frontmatter relations
    const relationTargets = new Set();
    for (const r of Array.isArray(data.relations) ? data.relations : []) {
      const raw = typeof r === 'string' ? { type: 'links_to', target: r } : r;
      if (!raw?.target) continue;
      const target = String(raw.target).replace(/^mgmt:/, '');
      const norm = normalizeRel(raw.type ?? 'links_to');
      if (norm.unknown) report.unknownRelations.push({ id: nid, rel: norm.rel, target });
      if (norm.migratedFrom) report.migratedRelations.push({ id: nid, from: norm.migratedFrom, to: norm.rel, target });
      const dst = `mgmt:${target}`;
      relationTargets.add(dst);
      const [s, d] = norm.invert ? [dst, nid] : [nid, dst];
      edges.push(makeEdge({ src: s, rel: norm.rel, dst: d, asserted_by: by, asserted_at: assertedAt, origin: 'frontmatter' }));
    }

    // 2. Initiative x_prd_doc link
    if (typeof data.x_prd_doc === 'string' && data.x_prd_doc.trim()) {
      const stem = basename(data.x_prd_doc.trim()).replace(/\.md$/, '').replace(/^mgmt:/, '');
      if (isArtifactId(stem)) {
        const dst = `mgmt:${stem}`;
        if (dst !== nid && !relationTargets.has(dst)) {
          edges.push(makeEdge({ src: nid, rel: 'implements', dst, asserted_by: by, asserted_at: assertedAt, origin: 'frontmatter_prd' }));
        }
      }
    }

    // 3. Frontmatter entities (supports string or { name, type } objects)
    if (Array.isArray(data.entities) && entityLookup.size > 0) {
      const entityTargets = new Set();
      for (const entry of data.entities) {
        const name = typeof entry === 'string' ? entry.trim() : String(entry?.name ?? '').trim();
        if (!name) continue;
        const entityId = entityLookup.get(name.toLowerCase());
        if (!entityId || entityTargets.has(entityId)) continue;
        entityTargets.add(entityId);
        edges.push(makeEdge({
          src: nid, rel: 'mentions', dst: entityId,
          asserted_by: by, asserted_at: assertedAt, origin: 'frontmatter_entity',
        }));
      }
    }

    // 4. x_change_contract governance edges (content/ artifacts)
    if (data.x_change_contract && typeof data.x_change_contract === 'object' && !rel.startsWith('workspace/')) {
      const cc = data.x_change_contract;
      const governed = new Set();
      const repoNames = [
        ...(Array.isArray(cc.triggers?.repos) ? cc.triggers.repos : []),
        ...(Array.isArray(cc.obligations) ? cc.obligations.flatMap((o) => (Array.isArray(o?.repos) ? o.repos : [])) : []),
      ];
      for (const rName of repoNames) {
        const repoId = repoLookup.get(String(rName ?? '').trim().toLowerCase());
        if (repoId && !governed.has(repoId)) {
          governed.add(repoId);
          edges.push(makeEdge({ src: nid, rel: 'governs', dst: repoId, asserted_by: by, asserted_at: assertedAt, origin: 'change_contract' }));
        }
      }
      const entityNames = [
        ...(Array.isArray(cc.triggers?.entities) ? cc.triggers.entities : []),
        ...(Array.isArray(cc.obligations) ? cc.obligations.flatMap((o) => (Array.isArray(o?.entities) ? o.entities : [])) : []),
      ];
      for (const eName of entityNames) {
        const entityId = entityLookup.get(String(eName ?? '').trim().toLowerCase());
        if (entityId && !governed.has(entityId)) {
          governed.add(entityId);
          edges.push(makeEdge({ src: nid, rel: 'governs', dst: entityId, asserted_by: by, asserted_at: assertedAt, origin: 'change_contract' }));
        }
      }
    }

    // 5. Body wikilinks, markdown links, and skill references
    const mentioned = new Set();
    for (const t of [...extractWikiLinks(body), ...extractMarkdownLinkStems(body)]) {
      const target = t.replace(/^mgmt:/, '');
      if (!isArtifactId(target)) continue;
      const dst = `mgmt:${target}`;
      if (dst === nid || relationTargets.has(dst) || mentioned.has(dst)) continue;
      mentioned.add(dst);
      edges.push(makeEdge({ src: nid, rel: 'mentions', dst, asserted_by: by, asserted_at: assertedAt, strength: 'heuristic_signal', origin: 'wikilink' }));
    }
    if (skillSlugs.size > 0) {
      for (const m of body.matchAll(SKILL_PATH_GLOBAL_RE)) {
        const slug = m[1];
        if (!slug || !skillSlugs.has(slug)) continue;
        const dst = `skill:${slug}`;
        if (mentioned.has(dst)) continue;
        mentioned.add(dst);
        edges.push(makeEdge({ src: nid, rel: 'mentions', dst, asserted_by: by, asserted_at: assertedAt, strength: 'heuristic_signal', origin: 'wikilink' }));
      }
    }

    // 6. Frontmatter sources
    for (const s of Array.isArray(data.sources) ? data.sources : []) {
      const ref = String(s?.ref ?? s?.url ?? '');
      if (!ref) continue;
      const mem = /workspace\/([a-z0-9-]+)\/memory\/([^/\s#]+)\.md/.exec(ref);
      if (mem) {
        edges.push(makeEdge({ src: nid, rel: 'evidenced_by', dst: `mem:${mem[1]}/${mem[2]}`, asserted_by: by, asserted_at: assertedAt, origin: 'sources' }));
        continue;
      }
      if (s?.kind === 'paper') {
        const m = /arxiv:\s*(\d{4}\.\d{4,5})(v\d+)?/i.exec(ref);
        if (m) {
          const sid = `src:arxiv:${m[1]}`;
          if (!seen.has(sid)) {
            seen.set(sid, rel);
            nodes.push(makeNode({ id: sid, kind: 'paper', memory: 'semantic', title: s.title ?? ref, source: rel, meta: { ref } }));
          }
          edges.push(makeEdge({ src: nid, rel: 'evidenced_by', dst: sid, asserted_by: by, asserted_at: assertedAt, origin: 'sources' }));
          continue;
        }
      }
      const localStem = basename(ref).replace(/\.md$/, '').replace(/^mgmt:/, '');
      if (isArtifactId(localStem) && localStem !== id) {
        edges.push(makeEdge({ src: nid, rel: 'evidenced_by', dst: `mgmt:${localStem}`, asserted_by: by, asserted_at: assertedAt, origin: 'sources' }));
        continue;
      }
      const gh = GITHUB_SLUG_RE.exec(ref);
      if (gh) {
        const slug = gh[1].replace(/\.git$/i, '').toLowerCase();
        const repoId = repoLookup.get(slug);
        if (repoId) {
          edges.push(makeEdge({ src: nid, rel: 'mentions', dst: repoId, asserted_by: by, asserted_at: assertedAt, strength: 'heuristic_signal', origin: 'sources' }));
        }
      }
    }
  }

  return { nodes, edges };
}
