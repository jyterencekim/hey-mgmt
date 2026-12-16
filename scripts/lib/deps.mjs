import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadIndexJson, loadManifest } from './indexer.mjs';
import { normalizeText } from './text-utils.mjs';

function tryOpenKgDb(repoRoot) {
  const dbPath = resolve(repoRoot, '.kg', 'graph.sqlite');
  if (!existsSync(dbPath)) return null;
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

function isValidDependencyRecord(record) {
  return record && typeof record === 'object' && typeof record.id === 'string' && typeof record.title === 'string';
}

function loadDependencyPayload(repoRoot) {
  const payload = loadIndexJson(repoRoot, 'dependencies.json', { generated_at: null, dependencies: [] });
  if (!Array.isArray(payload?.dependencies)) return { generated_at: null, dependencies: [] };
  return {
    generated_at: payload.generated_at ?? null,
    dependencies: payload.dependencies.filter(isValidDependencyRecord),
  };
}

function buildRelatedArtifacts(record, manifestById, backlinks, kgDb = null) {
  if (kgDb) {
    const kgId = `mgmt:${record.id}`;
    const edgeRows = kgDb.prepare('SELECT src, rel, dst FROM edges WHERE derived = 0 AND (src = ? OR dst = ?)').all(kgId, kgId);
    const nodeStmt = kgDb.prepare('SELECT id, ns, kind, title, source FROM nodes WHERE id = ?');
    const byId = new Map();

    for (const edge of edgeRows) {
      const otherId = edge.src === kgId ? edge.dst : edge.src;
      const otherNode = nodeStmt.get(otherId);
      if (!otherNode) continue;
      if (otherNode.ns === 'mgmt') {
        const bareId = otherId.slice('mgmt:'.length);
        const item = manifestById.get(bareId);
        if (!item) continue;
        if (!byId.has(bareId)) {
          byId.set(bareId, {
            id: item.id,
            title: item.title,
            type: item.type,
            path: item.path,
            context: edge.rel,
          });
        }
      } else if (otherNode.ns === 'skill' || (otherNode.ns === 'vocab' && otherNode.kind === 'external_dep')) {
        if (!byId.has(otherId)) {
          byId.set(otherId, {
            id: otherId,
            title: otherNode.title,
            type: otherNode.ns === 'skill' ? 'skill' : 'external_dep',
            path: otherNode.source ?? '',
            context: edge.rel,
          });
        }
      }
    }

    const related = [...byId.values()];
    related.sort((a, b) => a.id.localeCompare(b.id));
    return related;
  }

  const linkedIds = new Set([
    ...(record.relations_out ?? []).map((relation) => relation.target),
    ...(record.links_out ?? []),
    ...(backlinks[record.id] ?? []),
  ]);

  const related = [];
  for (const id of linkedIds) {
    const item = manifestById.get(id);
    if (!item) continue;
    related.push({
      id: item.id,
      title: item.title,
      type: item.type,
      path: item.path,
      context: 'graph neighbor',
    });
  }

  related.sort((a, b) => a.id.localeCompare(b.id));
  return related;
}

function filterDependencyRecord(record, filters) {
  const repo = filters.repo ? normalizeText(filters.repo) : null;
  const area = filters.area ? String(filters.area).trim() : null;
  const entity = filters.entity ? normalizeText(filters.entity) : null;

  if (repo) {
    const repoTerms = new Set(
      [...(record.contract?.triggers?.repos ?? []), ...(record.trigger_repo_terms ?? []), ...(record.obligation_repo_terms ?? [])]
        .map((value) => normalizeText(value))
    );
    if (!repoTerms.has(repo)) return false;
  }

  if (area) {
    const areaTerms = new Set([record.area, ...(record.contract?.triggers?.areas ?? [])].filter(Boolean));
    if (!areaTerms.has(area)) return false;
  }

  if (entity) {
    const entityTerms = new Set(
      [...(record.contract?.triggers?.entities ?? []), ...(record.trigger_entity_terms ?? []), ...(record.obligation_entity_terms ?? [])]
        .map((value) => normalizeText(value))
    );
    if (!entityTerms.has(entity)) return false;
  }

  return true;
}

export function listDependencies(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const payload = loadDependencyPayload(repoRoot);

  return payload.dependencies
    .filter((record) => filterDependencyRecord(record, options))
    .sort((a, b) => (a.updated_at === b.updated_at ? a.id.localeCompare(b.id) : b.updated_at.localeCompare(a.updated_at)))
    .map((record) => ({
      id: record.id,
      title: record.title,
      path: record.path,
      area: record.area || null,
      owner: record.owner || null,
      updated_at: record.updated_at,
      triggers: record.contract?.triggers ?? {},
    }));
}

export function showDependency(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const payload = loadDependencyPayload(repoRoot);
  const record = payload.dependencies.find((entry) => entry.id === options.id);
  if (!record) return null;

  const manifest = loadManifest(repoRoot);
  const manifestById = new Map(manifest.map((item) => [item.id, item]));
  const backlinks = loadIndexJson(repoRoot, 'backlinks.json', {});
  const kgDb = tryOpenKgDb(repoRoot);
  try {
    return {
      ...record,
      related_artifacts: buildRelatedArtifacts(record, manifestById, backlinks, kgDb),
    };
  } finally {
    if (kgDb) kgDb.close();
  }
}
