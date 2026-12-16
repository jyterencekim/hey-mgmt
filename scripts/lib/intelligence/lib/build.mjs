// Build the self-contained hey-mgmt Knowledge Graph projection:
// run adapters, resolve references, derive reciprocals, write .kg/graph.jsonl
// and .kg/report.json atomically (zero SQLite).
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { deriveReciprocals, edgeKey } from './model.mjs';
import { loadVocab } from '../adapters/vocab.mjs';
import { loadSkills } from '../adapters/skills.mjs';
import { loadMgmt } from '../adapters/mgmt.mjs';
import { loadLedgers } from '../adapters/ledgers.mjs';
import { loadMemories } from '../adapters/memory.mjs';
import { loadSystemKnowledge } from '../adapters/system-knowledge.mjs';

let tmpSeq = 0;

function writeAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, path);
}

export function newReport() {
  return {
    built_at: new Date().toISOString(),
    parseErrors: [],
    unknownTypes: [],
    idPrefixMismatch: [],
    duplicateIds: [],
    unknownRelations: [],
    migratedRelations: [],
    dangling: [],
    unresolvedRefs: [],
    identityViolations: [],
    stats: null,
  };
}

export function assemble({ mgmtRoot }) {
  const report = newReport();
  const vocab = loadVocab(mgmtRoot, report);
  const skills = loadSkills(mgmtRoot, report, { repoLookup: vocab.repoLookup });
  const mgmt = loadMgmt(mgmtRoot, report, {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
  });
  const ledgers = loadLedgers(mgmtRoot, report, {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
  });
  const memories = loadMemories(mgmtRoot, report, { repoLookup: vocab.repoLookup });
  const systemKnowledge = loadSystemKnowledge(mgmtRoot, report, { repoLookup: vocab.repoLookup });

  const parts = [vocab, skills, mgmt, ledgers, memories, systemKnowledge];

  const nodes = new Map();
  for (const p of parts) {
    for (const n of p.nodes) {
      if (nodes.has(n.id)) {
        report.duplicateIds.push({ id: n.id, path: n.source, first: nodes.get(n.id).source });
      } else {
        nodes.set(n.id, n);
      }
    }
  }

  const authored = [];
  const keys = new Set();
  let skippedHeuristicRefs = 0;

  for (const p of parts) {
    for (const e of p.edges) {
      if (!nodes.has(e.src) || !nodes.has(e.dst)) {
        if (e.origin === 'frontmatter') {
          report.dangling.push({ src: e.src, rel: e.rel, dst: e.dst, origin: e.origin });
        } else if (e.origin === 'vocab_registry') {
          report.unresolvedRefs.push({ src: e.src, rel: e.rel, dst: e.dst, origin: e.origin });
        } else {
          skippedHeuristicRefs++;
        }
        continue;
      }
      // D3: an agent may assert proposed edges or heuristic_signal edges,
      // never an accepted source_asserted/verifier_confirmed edge.
      if (e.asserted_by.startsWith('agent:') && e.status === 'accepted' && e.strength !== 'heuristic_signal') {
        report.identityViolations.push({ src: e.src, rel: e.rel, dst: e.dst, asserted_by: e.asserted_by, origin: e.origin });
        continue;
      }
      const k = edgeKey(e);
      if (keys.has(k)) continue;
      keys.add(k);
      authored.push(e);
    }
  }

  const derived = deriveReciprocals(authored);
  const edges = [...authored, ...derived];

  report.stats = computeStats([...nodes.values()], authored, derived, report, skippedHeuristicRefs);
  return { nodes: [...nodes.values()], edges, report };
}

function computeStats(nodes, authored, derived, report, skippedHeuristicRefs) {
  const count = (arr, f) => arr.reduce((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const touched = new Set();
  for (const e of authored) { touched.add(e.src); touched.add(e.dst); }
  const isolated = nodes.filter((n) => !touched.has(n.id));
  const linksTo = authored.filter((e) => e.rel === 'links_to').length;
  return {
    nodes: nodes.length,
    nodes_by_ns: count(nodes, (n) => n.ns),
    nodes_by_kind: count(nodes, (n) => `${n.ns}:${n.kind}`),
    nodes_by_memory: count(nodes, (n) => n.memory),
    edges_authored: authored.length,
    edges_derived: derived.length,
    edges_by_rel: count(authored, (e) => e.rel),
    edges_by_origin: count(authored, (e) => e.origin),
    untyped_share: authored.length ? Number((linksTo / authored.length).toFixed(3)) : 0,
    isolated_nodes: isolated.length,
    isolated_share: nodes.length ? Number((isolated.length / nodes.length).toFixed(3)) : 0,
    isolated_by_ns: count(isolated, (n) => n.ns),
    dangling_edges: report.dangling.length,
    unresolved_refs: report.unresolvedRefs.length,
    skipped_heuristic_refs: skippedHeuristicRefs,
    migrated_relations: report.migratedRelations.length,
    unknown_relations: report.unknownRelations.length,
    identity_violations: report.identityViolations.length,
  };
}

export function writeJsonl(path, nodes, edges) {
  const lines = [
    ...nodes.map((n) => JSON.stringify({ record: 'node', ...n })),
    ...edges.map((e) => JSON.stringify({ record: 'edge', ...e })),
  ];
  writeAtomic(path, `${lines.join('\n')}\n`);
}

export function build({ mgmtRoot, outDir, jsonlPath }) {
  const { nodes, edges, report } = assemble({ mgmtRoot });
  const targetJsonl = jsonlPath ?? `${outDir}/graph.jsonl`;
  writeJsonl(targetJsonl, nodes, edges);
  writeAtomic(`${outDir}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  return report;
}
