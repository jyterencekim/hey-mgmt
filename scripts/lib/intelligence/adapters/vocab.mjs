// content/vocab/{entities,repos,external-dependencies}.yml -> vocab: nodes & edges.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { makeNode, makeEdge } from '../lib/model.mjs';
import { repoSlugFromRemote } from '../../repos.mjs';

function readYamlSafe(path, report, relPath) {
  if (!existsSync(path)) return null;
  try {
    return YAML.parse(readFileSync(path, 'utf8')) ?? null;
  } catch (err) {
    report?.parseErrors?.push({ path: relPath, error: String(err.message) });
    return null;
  }
}

function normalizeFacetList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const f = String(item ?? '').trim().toLowerCase();
    if (!f || seen.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
}

export function loadVocab(root, report) {
  const nodes = [];
  const edges = [];
  const facets = [];
  const entityLookup = new Map();
  const repoLookup = new Map();

  // 1. Entities
  const entitiesPath = join(root, 'content/vocab/entities.yml');
  const entitiesDoc = readYamlSafe(entitiesPath, report, 'content/vocab/entities.yml');
  if (entitiesDoc?.entities && Array.isArray(entitiesDoc.entities)) {
    const asOf = statSync(entitiesPath).mtime.toISOString();
    for (const entry of entitiesDoc.entities) {
      const canonical = String(entry?.canonical ?? '').trim();
      if (!canonical) continue;
      const id = `vocab:entity:${canonical}`;
      const aliases = Array.isArray(entry.aliases) ? entry.aliases.map((a) => String(a ?? '').trim()).filter(Boolean) : [];
      const entryFacets = normalizeFacetList(entry.facets);
      nodes.push(makeNode({
        id,
        kind: 'entity',
        memory: 'semantic',
        title: canonical,
        status: 'active',
        as_of: asOf,
        source: 'content/vocab/entities.yml',
        meta: {
          entity_type: entry.type ?? 'unknown',
          aliases,
          facets: entryFacets,
        },
      }));
      for (const f of entryFacets) {
        facets.push({ node_id: id, facet: f, origin: 'vocab' });
      }
      entityLookup.set(canonical.toLowerCase(), id);
      for (const alias of aliases) {
        entityLookup.set(alias.toLowerCase(), id);
      }
    }
  }

  // 2. Repos & Situations
  const reposPath = join(root, 'content/vocab/repos.yml');
  const reposDoc = readYamlSafe(reposPath, report, 'content/vocab/repos.yml');
  if (reposDoc) {
    const asOf = statSync(reposPath).mtime.toISOString();
    for (const entry of Array.isArray(reposDoc.repos) ? reposDoc.repos : []) {
      const name = String(entry?.name ?? '').trim();
      if (!name) continue;
      const id = `vocab:repo:${name}`;
      const remote = typeof entry.remote === 'string' && entry.remote.trim() ? entry.remote.trim() : null;
      const slug = repoSlugFromRemote(remote);
      const localDir = typeof entry.local_dir === 'string' && entry.local_dir.trim() ? entry.local_dir.trim() : null;
      const aliases = Array.isArray(entry.aliases) ? entry.aliases.map((a) => String(a ?? '').trim()).filter(Boolean) : [];
      const role = typeof entry.role === 'string' && entry.role.trim() ? entry.role.trim() : null;
      const entryFacets = normalizeFacetList([
        ...(role ? [role] : []),
        ...(Array.isArray(entry.facets) ? entry.facets : []),
      ]);
      nodes.push(makeNode({
        id,
        kind: 'repo',
        memory: 'semantic',
        title: name,
        status: entry.status ?? 'active',
        owner: entry.owner ?? null,
        as_of: asOf,
        source: 'content/vocab/repos.yml',
        meta: {
          org: entry.org ?? null,
          remote,
          slug,
          role,
          aliases,
          facets: entryFacets,
          access: entry.access ?? null,
          description: entry.description ?? null,
        },
      }));
      for (const f of entryFacets) {
        facets.push({ node_id: id, facet: f, origin: 'vocab' });
      }
      repoLookup.set(name.toLowerCase(), id);
      if (localDir) repoLookup.set(localDir.toLowerCase(), id);
      if (slug) repoLookup.set(slug.toLowerCase(), id);
      for (const a of aliases) repoLookup.set(a.toLowerCase(), id);
    }

    for (const sit of Array.isArray(reposDoc.situations) ? reposDoc.situations : []) {
      const sid = String(sit?.id ?? '').trim();
      if (!sid) continue;
      const id = `vocab:situation:${sid}`;
      nodes.push(makeNode({
        id,
        kind: 'situation',
        memory: 'procedural',
        title: sit.title ?? sid,
        status: 'active',
        as_of: asOf,
        source: 'content/vocab/repos.yml',
        meta: {
          when: sit.when ?? null,
          keywords: Array.isArray(sit.keywords) ? sit.keywords : [],
        },
      }));

      for (const target of Array.isArray(sit.targets) ? sit.targets : []) {
        const repoName = String(target?.repo ?? '').trim();
        if (repoName) {
          const dst = repoLookup.get(repoName.toLowerCase()) ?? `vocab:repo:${repoName}`;
          edges.push(makeEdge({
            src: id, rel: 'routes_to', dst,
            asserted_by: 'member:team', asserted_at: asOf.slice(0, 10), origin: 'vocab_registry',
          }));
        }
        for (const pb of Array.isArray(target?.playbooks) ? target.playbooks : []) {
          const pbId = String(pb ?? '').trim().replace(/^mgmt:/, '');
          if (pbId) {
            edges.push(makeEdge({
              src: id, rel: 'routes_to', dst: `mgmt:${pbId}`,
              asserted_by: 'member:team', asserted_at: asOf.slice(0, 10), origin: 'vocab_registry',
            }));
          }
        }
      }
      for (const pb of Array.isArray(sit.playbooks) ? sit.playbooks : []) {
        const pbId = String(pb ?? '').trim().replace(/^mgmt:/, '');
        if (pbId) {
          edges.push(makeEdge({
            src: id, rel: 'routes_to', dst: `mgmt:${pbId}`,
            asserted_by: 'member:team', asserted_at: asOf.slice(0, 10), origin: 'vocab_registry',
          }));
        }
      }
    }
  }

  // 3. External Dependencies
  const depsPath = join(root, 'content/vocab/external-dependencies.yml');
  const depsDoc = readYamlSafe(depsPath, report, 'content/vocab/external-dependencies.yml');
  if (depsDoc?.dependencies && Array.isArray(depsDoc.dependencies)) {
    const asOf = statSync(depsPath).mtime.toISOString();
    const updatedAt = depsDoc.updated ? String(depsDoc.updated).slice(0, 10) : asOf.slice(0, 10);
    for (const dep of depsDoc.dependencies) {
      const did = String(dep?.id ?? '').trim();
      if (!did) continue;
      const id = `vocab:dep:${did}`;
      const provider = String(dep.provider ?? '').trim();
      const what = String(dep.what ?? '').trim();
      const depKind = typeof dep.kind === 'string' && dep.kind.trim() ? dep.kind.trim().toLowerCase() : null;
      const entryFacets = normalizeFacetList([
        ...(depKind ? [depKind] : []),
        ...(Array.isArray(dep.facets) ? dep.facets : []),
      ]);
      nodes.push(makeNode({
        id,
        kind: 'external_dep',
        memory: 'semantic',
        title: provider && what ? `${provider}: ${what}` : (what || did),
        status: dep.criticality ?? 'active',
        updated_at: updatedAt,
        as_of: asOf,
        source: 'content/vocab/external-dependencies.yml',
        meta: { provider: provider || null, dep_kind: dep.kind ?? null, facets: entryFacets },
      }));
      for (const f of entryFacets) {
        facets.push({ node_id: id, facet: f, origin: 'vocab' });
      }

      const usedBy = dep.used_by ?? {};
      for (const taskId of Array.isArray(usedBy.tasks) ? usedBy.tasks : []) {
        const clean = String(taskId ?? '').trim().replace(/^mgmt:/, '');
        if (clean) {
          edges.push(makeEdge({
            src: `mgmt:${clean}`, rel: 'depends_on_ext', dst: id,
            asserted_by: 'member:team', asserted_at: updatedAt, origin: 'vocab_registry',
          }));
        }
      }
      for (const pbId of Array.isArray(usedBy.playbooks) ? usedBy.playbooks : []) {
        const clean = String(pbId ?? '').trim().replace(/^mgmt:/, '');
        if (clean) {
          edges.push(makeEdge({
            src: `mgmt:${clean}`, rel: 'depends_on_ext', dst: id,
            asserted_by: 'member:team', asserted_at: updatedAt, origin: 'vocab_registry',
          }));
        }
      }
      for (const repoName of Array.isArray(usedBy.repos) ? usedBy.repos : []) {
        const clean = String(repoName ?? '').trim();
        if (clean) {
          const src = repoLookup.get(clean.toLowerCase()) ?? `vocab:repo:${clean}`;
          edges.push(makeEdge({
            src, rel: 'depends_on_ext', dst: id,
            asserted_by: 'member:team', asserted_at: updatedAt, origin: 'vocab_registry',
          }));
        }
      }
    }
  }

  return { nodes, edges, facets, entityLookup, repoLookup };
}
