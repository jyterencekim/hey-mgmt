import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadManifest, loadIndexJson } from './indexer.mjs';

const KG_HIGH_SIGNAL_RELS = new Set([
  'implements', 'implemented_by', 'supports', 'supported_by',
  'blocks', 'blocked_by', 'parent_of', 'child_of',
  'contributes_to', 'advanced_by', 'supersedes', 'superseded_by',
  'governs', 'governed_by', 'evidenced_by', 'evidence_for',
  'spawns', 'spawned_from', 'depends_on_ext', 'used_by',
]);

function tryOpenKgDb(repoRoot) {
  const dbPath = resolve(repoRoot, '.kg', 'graph.sqlite');
  if (!existsSync(dbPath)) return null;
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

function normalizeQueryText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function metadataQueryBonus(item, query) {
  const normalizedQuery = normalizeQueryText(query);
  if (!normalizedQuery) return 0;

  const idText = normalizeQueryText(item.id);
  const titleText = normalizeQueryText(item.title);
  if (idText.includes(normalizedQuery)) return 1;
  if (titleText.includes(normalizedQuery)) return 0.95;

  const haystack = normalizeQueryText([
    item.id,
    item.title,
    item.area ?? '',
    ...(item.tags ?? []),
    ...(item.entities ?? []).map((e) => e.canonical),
  ].join(' '));
  if (!haystack) return 0;
  if (haystack.includes(normalizedQuery)) return 0.85;

  const queryTokens = normalizedQuery.split(' ').filter((t) => t.length >= 2);
  if (queryTokens.length === 0) return 0;

  const hayTokens = new Set(haystack.split(' ').filter(Boolean));
  let matched = 0;
  for (const token of queryTokens) {
    if (hayTokens.has(token) || [...hayTokens].some((h) => h.startsWith(token) || token.startsWith(h))) {
      matched += 1;
    }
  }
  return matched > 0 ? Math.min(0.84, (matched / queryTokens.length) * 0.7) : 0;
}

function buildSupersededMap(manifest) {
  const superseded = new Map();
  const addTarget = (oldId, newId) => {
    if (!oldId || !newId) return;
    const list = superseded.get(oldId) ?? [];
    if (!list.includes(newId)) list.push(newId);
    superseded.set(oldId, list);
  };

  for (const item of manifest) {
    const relations = Array.isArray(item.relations_out) ? item.relations_out : [];
    const itemInactive =
      item.status === 'archived' ||
      item.status === 'cancelled' ||
      item.decision_status === 'superseded' ||
      item.decision_status === 'deprecated';

    for (const rel of relations) {
      if (rel?.type === 'superseded_by' && rel.target) {
        addTarget(item.id, rel.target);
      } else if (rel?.type === 'supersedes' && rel.target && !itemInactive) {
        addTarget(rel.target, item.id);
      }
    }
  }
  return superseded;
}

function lifecycleMultiplier(item, supersededMap) {
  if (
    item.decision_status === 'superseded' ||
    item.decision_status === 'deprecated' ||
    supersededMap?.has(item.id)
  ) {
    return 0.35;
  }
  if (item.status === 'archived' || item.status === 'cancelled') {
    return 0.5;
  }
  return 1;
}

function recencyScore(updatedAt) {
  const updatedMs = Date.parse(updatedAt);
  if (Number.isNaN(updatedMs)) return 0;

  const ageDays = (Date.now() - updatedMs) / (1000 * 60 * 60 * 24);
  if (ageDays <= 1) return 1;
  if (ageDays <= 7) return 0.9;
  if (ageDays <= 30) return 0.7;
  if (ageDays <= 90) return 0.5;
  if (ageDays <= 180) return 0.3;
  return 0.1;
}

function modeMultiplier(item, mode) {
  if (mode === 'explore') {
    if (['note', 'meeting'].includes(item.type)) return 1.2;
    return 1;
  }

  if ((item.sources ?? []).length === 0) return 0.6;
  if (['decision', 'task'].includes(item.type)) return 1.2;
  return 1;
}

function randomContextId() {
  const stamp = Date.now().toString(36).toUpperCase().padStart(10, '0').slice(-10);
  const tail = Math.random().toString(36).slice(2, 10).toUpperCase();
  return `cp_${stamp}${tail}`;
}

export function compileContextPack(input) {
  const repoRoot = resolve(input.repoRoot ?? process.cwd());
  const manifest = loadManifest(repoRoot);
  const supersededMap = buildSupersededMap(manifest);
  const backlinks = loadIndexJson(repoRoot, 'backlinks.json', {});

  const timeWindowDays = input.time_window_days ?? 90;
  const oldest = Date.now() - timeWindowDays * 24 * 60 * 60 * 1000;
  const typesAllowed = input.types_allowed ?? ['task', 'decision', 'meeting', 'note', 'playbook'];

  const candidatesBase = manifest.filter((item) => {
    if (input.area && item.area !== input.area) return false;
    if (!typesAllowed.includes(item.type)) return false;

    const updatedMs = Date.parse(item.updated_at);
    if (!Number.isNaN(updatedMs) && updatedMs < oldest) return false;

    if (input.entities?.length) {
      const entitySet = new Set(item.entities.map((entity) => entity.canonical));
      const hasMatch = input.entities.some((entity) => entitySet.has(entity));
      if (!hasMatch) return false;
    }

    return true;
  });

  const ranked = candidatesBase
    .map((item) => {
      const queryBonus = input.query ? metadataQueryBonus(item, input.query) : 0;
      const score =
        (item.feedback?.score ?? 0.5) * 0.4 +
        recencyScore(item.updated_at) * 0.4 +
        queryBonus * 0.2;

      return { item, score: score * modeMultiplier(item, input.mode) * lifecycleMultiplier(item, supersededMap) };
    })
    .sort((a, b) => b.score - a.score);

  const seedLimit = input.limit ?? 12;
  const seeds = ranked.slice(0, seedLimit);
  const expanded = new Map();
  const openQuestions = [];
  const manifestById = new Map(manifest.map((entry) => [entry.id, entry]));
  const kgDb = tryOpenKgDb(repoRoot);

  try {
    const qEdges = kgDb ? kgDb.prepare('SELECT src, rel, dst FROM edges WHERE derived = 0 AND (src = ? OR dst = ?)') : null;
    const qNode = kgDb ? kgDb.prepare('SELECT id, ns, kind, title, status, source FROM nodes WHERE id = ?') : null;

    for (const seed of seeds) {
      expanded.set(seed.item.id, {
        item: seed.item,
        score: seed.score,
        why: 'direct rank match'
      });

      if (qEdges && qNode) {
        const seedKgId = `mgmt:${seed.item.id}`;
        for (const e of qEdges.all(seedKgId, seedKgId)) {
          const otherId = e.src === seedKgId ? e.dst : e.src;
          const otherNode = qNode.get(otherId);
          if (!otherNode) continue;

          if (otherNode.ns === 'question' && otherNode.status === 'open') {
            openQuestions.push(`${otherNode.id}: ${otherNode.title}`);
            continue;
          }

          if (otherNode.ns === 'mgmt') {
            const bareId = otherId.slice('mgmt:'.length);
            const linkedItem = manifestById.get(bareId);
            if (!linkedItem) continue;
            const decay = KG_HIGH_SIGNAL_RELS.has(e.rel) ? 0.85 : 0.65;
            const score = seed.score * decay * lifecycleMultiplier(linkedItem, supersededMap);
            const existing = expanded.get(bareId);
            if (!existing || existing.score < score) {
              expanded.set(bareId, {
                item: linkedItem,
                score,
                why: `${e.rel} ${seed.item.id}`,
              });
            }
            continue;
          }

          if (
            otherNode.ns === 'skill' ||
            (otherNode.ns === 'rule' && otherNode.status === 'active') ||
            otherNode.ns === 'proc' ||
            (otherNode.ns === 'tacit' && ['promoted', 'adopted', 'candidate'].includes(otherNode.status))
          ) {
            const score = seed.score * 0.8;
            const existing = expanded.get(otherId);
            if (!existing || existing.score < score) {
              expanded.set(otherId, {
                item: {
                  id: otherId,
                  title: otherNode.title,
                  type: `${otherNode.ns}:${otherNode.kind}`,
                  sources: otherNode.source ? [{ ref: otherNode.source }] : [],
                  unresolved_entities: [],
                },
                score,
                why: `${e.rel} ${seed.item.id}`,
              });
            }
          }
        }
        continue;
      }

      const linked = new Set([
        ...seed.item.links_out,
        ...seed.item.relations_out.map((relation) => relation.target),
        ...(backlinks[seed.item.id] ?? [])
      ]);

      for (const linkedId of linked) {
        const linkedItem = manifestById.get(linkedId);
        if (!linkedItem) continue;
        const score = seed.score * 0.75 * lifecycleMultiplier(linkedItem, supersededMap);
        const existing = expanded.get(linkedId);
        if (!existing || existing.score < score) {
          expanded.set(linkedId, {
            item: linkedItem,
            score,
            why: `graph neighbor of ${seed.item.id}`
          });
        }
      }
    }
  } finally {
    if (kgDb) kgDb.close();
  }

  const ordered = [...expanded.values()].sort((a, b) => b.score - a.score).slice(0, seedLimit);
  const requiredActions = [];
  const sourcesBundle = new Set();

  for (const entry of ordered) {
    if ((entry.item.unresolved_entities ?? []).length > 0) {
      openQuestions.push(`${entry.item.id}: unresolved entities -> ${entry.item.unresolved_entities.join(', ')}`);
    }

    if (input.mode === 'decide' && (entry.item.sources ?? []).length === 0) {
      requiredActions.push(`${entry.item.id}: add sources before decision-grade use`);
    }

    for (const prov of entry.item.sources ?? []) {
      sourcesBundle.add(prov.ref);
    }
  }

  return {
    id: randomContextId(),
    mode: input.mode,
    intent: input.intent,
    scope: {
      area: input.area,
      time_window_days: timeWindowDays,
      types_allowed: typesAllowed,
    },
    candidates: ordered.map(({ item, score, why }) => ({
      id: item.id,
      why,
      snippet: `${item.title} (${item.type})`,
      score: Number(score.toFixed(4))
    })),
    open_questions: [...new Set(openQuestions)],
    required_actions: [...new Set(requiredActions)],
    sources_bundle: [...sourcesBundle]
  };
}
