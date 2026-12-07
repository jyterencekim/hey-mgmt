// Build the self-contained hey-mgmt Knowledge Graph projection:
// run adapters, resolve references, derive reciprocals, write .kg/graph.jsonl,
// .kg/report.json, and .kg/graph.sqlite.
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deriveReciprocals, edgeKey } from './model.mjs';
import { loadVocab } from '../adapters/vocab.mjs';
import { loadSkills } from '../adapters/skills.mjs';
import { loadMgmt } from '../adapters/mgmt.mjs';
import { loadLedgers } from '../adapters/ledgers.mjs';
import { loadMemories } from '../adapters/memory.mjs';
import { loadSystemKnowledge } from '../adapters/system-knowledge.mjs';
import { loadEncoded } from '../adapters/encoded.mjs';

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
    encodedErrors: [],
    encodedWarnings: [],
    stats: null,
  };
}

export function assemble({ mgmtRoot, strictEncoded = false }) {
  const report = newReport();
  const vocab = loadVocab(mgmtRoot, report);
  const skills = loadSkills(mgmtRoot, report, { repoLookup: vocab.repoLookup });
  const mgmt = loadMgmt(mgmtRoot, report, {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
  });
  const mgmtIds = new Set(mgmt.nodes.map((n) => n.id));
  const depIds = new Set(vocab.nodes.filter((n) => n.kind === 'external_dep').map((n) => n.id));
  const existingNodeIds = new Set([
    ...vocab.nodes.map((n) => n.id),
    ...skills.nodes.map((n) => n.id),
    ...mgmt.nodes.map((n) => n.id),
  ]);
  const encoded = loadEncoded(mgmtRoot, report, {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
    mgmtIds,
    depIds,
    existingNodeIds,
  }, { strictEncoded });
  const ledgers = loadLedgers(mgmtRoot, report, {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
  });
  const memories = loadMemories(mgmtRoot, report, { repoLookup: vocab.repoLookup });
  const systemKnowledge = loadSystemKnowledge(mgmtRoot, report, { repoLookup: vocab.repoLookup });

  const parts = [vocab, skills, mgmt, encoded, ledgers, memories, systemKnowledge];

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

  const facetSeen = new Set();
  const facets = [];
  const facetsByNode = new Map();
  for (const p of parts) {
    for (const f of Array.isArray(p.facets) ? p.facets : []) {
      if (!f?.node_id || !f?.facet || !nodes.has(f.node_id)) continue;
      const key = `${f.node_id}|${f.facet}`;
      if (facetSeen.has(key)) continue;
      facetSeen.add(key);
      facets.push({ node_id: f.node_id, facet: f.facet, origin: f.origin ?? 'vocab' });
      const list = facetsByNode.get(f.node_id) ?? [];
      list.push(f.facet);
      facetsByNode.set(f.node_id, list);
    }
  }
  for (const [id, flist] of facetsByNode.entries()) {
    const n = nodes.get(id);
    if (n) n.meta = { ...(n.meta ?? {}), facets: [...flist].sort() };
  }

  const frames = (encoded.frames ?? []).filter((fr) => nodes.has(fr.id));
  const frameSet = new Set(frames.map((fr) => fr.id));
  const frameArgKeys = new Set();
  const frameArgs = [];
  for (const fa of encoded.frameArgs ?? []) {
    if (!frameSet.has(fa.frame_id)) continue;
    if (fa.ref_id && !nodes.has(fa.ref_id)) continue;
    const k = `${fa.frame_id}|${fa.theta}|${fa.subrole ?? ''}|${fa.ord ?? 0}`;
    if (frameArgKeys.has(k)) continue;
    frameArgKeys.add(k);
    frameArgs.push(fa);
  }

  report.stats = computeStats([...nodes.values()], authored, derived, report, skippedHeuristicRefs, encoded.stats, {
    facetsCount: facets.length,
    framesCount: frames.length,
    frameArgsCount: frameArgs.length,
  });
  return { nodes: [...nodes.values()], edges, facets, frames, frameArgs, report };
}

function computeStats(nodes, authored, derived, report, skippedHeuristicRefs, encodedStats = {}, extra = {}) {
  const count = (arr, f) => arr.reduce((m, x) => { const k = f(x); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const touched = new Set();
  for (const e of authored) { touched.add(e.src); touched.add(e.dst); }
  const isolated = nodes.filter((n) => !touched.has(n.id));
  const linksTo = authored.filter((e) => e.rel === 'links_to').length;
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const governedRepos = new Set(
    authored
      .filter((e) => e.rel === 'governs' && e.dst.startsWith('vocab:repo:') && nodeById.get(e.src)?.ns === 'rule')
      .map((e) => e.dst)
  );
  const activeWorkRepos = new Set();
  for (const e of authored) {
    for (const [repoSide, otherSide] of [[e.dst, e.src], [e.src, e.dst]]) {
      if (!repoSide.startsWith('vocab:repo:')) continue;
      const other = nodeById.get(otherSide);
      if (!other) continue;
      if (other.ns === 'ext' || (other.ns === 'mgmt' && other.kind === 'task' && ['ready', 'doing', 'blocked'].includes(other.status))) {
        activeWorkRepos.add(repoSide);
      }
    }
  }
  const ungovernedActiveRepos = nodes
    .filter((n) => n.ns === 'vocab' && n.kind === 'repo' && n.status === 'active' && activeWorkRepos.has(n.id) && !governedRepos.has(n.id))
    .map((n) => n.id)
    .sort();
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
    ungoverned_active_repos: ungovernedActiveRepos,
    dangling_edges: report.dangling.length,
    unresolved_refs: report.unresolvedRefs.length,
    skipped_heuristic_refs: skippedHeuristicRefs,
    migrated_relations: report.migratedRelations.length,
    unknown_relations: report.unknownRelations.length,
    identity_violations: report.identityViolations.length,
    encoded_files: encodedStats.fresh ?? 0,
    encoded_missing: encodedStats.missing ?? 0,
    encoded_errors: report.encodedErrors?.length ?? 0,
    concepts_total: nodes.filter((n) => n.ns === 'concept').length,
    facets_total: extra.facetsCount ?? 0,
    frames_total: extra.framesCount ?? 0,
    frame_args_total: extra.frameArgsCount ?? 0,
  };
}

export function writeJsonl(path, nodes, edges, frames = [], frameArgs = []) {
  mkdirSync(dirname(path), { recursive: true });
  const argsByFrame = new Map();
  for (const fa of frameArgs) {
    const list = argsByFrame.get(fa.frame_id) ?? [];
    list.push(fa);
    argsByFrame.set(fa.frame_id, list);
  }
  const lines = [
    ...nodes.map((n) => JSON.stringify({ record: 'node', ...n })),
    ...edges.map((e) => JSON.stringify({ record: 'edge', ...e })),
    ...frames.map((fr) => JSON.stringify({ record: 'frame', ...fr, args: argsByFrame.get(fr.id) ?? [] })),
  ];
  writeFileSync(path, `${lines.join('\n')}\n`);
}

export function writeSqlite(path, nodes, edges, report, { facets = [], frames = [], frameArgs = [] } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) rmSync(path);
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE nodes(
      id TEXT PRIMARY KEY, ns TEXT NOT NULL, kind TEXT NOT NULL, memory TEXT NOT NULL,
      title TEXT, status TEXT, owner TEXT, tags_json TEXT, created_at TEXT, updated_at TEXT,
      valid_from TEXT, valid_to TEXT, as_of TEXT, source TEXT, meta_json TEXT
    );
    CREATE TABLE edges(
      src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, attrs_json TEXT,
      asserted_by TEXT NOT NULL, asserted_at TEXT, evidence_json TEXT, strength TEXT NOT NULL,
      status TEXT NOT NULL, supersedes TEXT, derived INTEGER NOT NULL DEFAULT 0, origin TEXT,
      PRIMARY KEY(src, rel, dst),
      FOREIGN KEY(src) REFERENCES nodes(id), FOREIGN KEY(dst) REFERENCES nodes(id)
    );
    CREATE TABLE node_facets(
      node_id TEXT NOT NULL REFERENCES nodes(id),
      facet TEXT NOT NULL,
      origin TEXT NOT NULL DEFAULT 'vocab',
      PRIMARY KEY(node_id, facet)
    );
    CREATE TABLE frames(
      id TEXT PRIMARY KEY REFERENCES nodes(id),
      predicate TEXT NOT NULL,
      stance TEXT NOT NULL,
      statement TEXT NOT NULL,
      source_id TEXT NOT NULL,
      encoded_path TEXT NOT NULL
    );
    CREATE TABLE frame_args(
      frame_id TEXT NOT NULL REFERENCES frames(id),
      theta TEXT NOT NULL,
      subrole TEXT NOT NULL DEFAULT '',
      ord INTEGER NOT NULL DEFAULT 0,
      ref_id TEXT REFERENCES nodes(id),
      lit_val TEXT,
      PRIMARY KEY(frame_id, theta, subrole, ord)
    );
    CREATE INDEX edges_dst ON edges(dst);
    CREATE INDEX edges_rel ON edges(rel);
    CREATE INDEX nodes_ns_kind ON nodes(ns, kind);
    CREATE INDEX nodes_owner ON nodes(owner);
    CREATE INDEX nodes_status ON nodes(status);
    CREATE INDEX idx_node_facets_facet ON node_facets(facet, node_id);
    CREATE INDEX idx_frames_pred_stance ON frames(predicate, stance);
    CREATE INDEX idx_frame_args_theta_ref ON frame_args(theta, ref_id);
    CREATE INDEX idx_frame_args_ref ON frame_args(ref_id);
    CREATE TABLE build_meta(key TEXT PRIMARY KEY, value TEXT);
  `);
  const insN = db.prepare(`INSERT INTO nodes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insE = db.prepare(`INSERT INTO edges VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insF = db.prepare(`INSERT OR IGNORE INTO node_facets VALUES (?,?,?)`);
  const insFr = db.prepare(`INSERT INTO frames VALUES (?,?,?,?,?,?)`);
  const insFa = db.prepare(`INSERT INTO frame_args VALUES (?,?,?,?,?,?)`);
  db.exec('BEGIN');
  for (const n of nodes) {
    insN.run(n.id, n.ns, n.kind, n.memory, n.title, n.status, n.owner, JSON.stringify(n.tags ?? []),
      n.created_at, n.updated_at, n.valid_from, n.valid_to, n.as_of, n.source, JSON.stringify(n.meta ?? {}));
  }
  for (const e of edges) {
    insE.run(e.src, e.rel, e.dst, JSON.stringify(e.attrs ?? {}), e.asserted_by, e.asserted_at,
      JSON.stringify(e.evidence ?? []), e.strength, e.status, e.supersedes, e.derived ? 1 : 0, e.origin);
  }
  for (const f of facets) {
    insF.run(f.node_id, f.facet, f.origin ?? 'vocab');
  }
  for (const fr of frames) {
    insFr.run(fr.id, fr.predicate, fr.stance, fr.statement, fr.source_id, fr.encoded_path);
  }
  for (const fa of frameArgs) {
    insFa.run(fa.frame_id, fa.theta, fa.subrole ?? '', fa.ord ?? 0, fa.ref_id ?? null, fa.lit_val ?? null);
  }
  db.prepare('INSERT INTO build_meta VALUES (?,?)').run('report', JSON.stringify(report));
  db.prepare('INSERT INTO build_meta VALUES (?,?)').run('built_at', report.built_at);
  db.exec('COMMIT');
  db.close();
}

export function build({ mgmtRoot, outDir, dbPath }) {
  const { nodes, edges, facets, frames, frameArgs, report } = assemble({ mgmtRoot });
  writeJsonl(`${outDir}/graph.jsonl`, nodes, edges, frames, frameArgs);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeSqlite(dbPath, nodes, edges, report, { facets, frames, frameArgs });
  return report;
}
