// Read-side queries over .kg/graph.jsonl (zero SQLite).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Load .kg/graph.jsonl (and optional sibling report.json) into an in-memory graph index.
 */
export function openGraph(jsonlPath, { reportPath = null } = {}) {
  const nodes = new Map();
  const out = new Map();
  const inEdges = new Map();
  const edges = [];

  if (existsSync(jsonlPath)) {
    const lines = readFileSync(jsonlPath, 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.record === 'node' && rec.id) {
        const { record: _r, ...node } = rec;
        nodes.set(node.id, {
          ...node,
          tags: Array.isArray(node.tags) ? node.tags : [],
          meta: node.meta && typeof node.meta === 'object' ? node.meta : {},
        });
      } else if (rec.record === 'edge' && rec.src && rec.dst && rec.rel) {
        const { record: _r, ...edge } = rec;
        const normalized = {
          ...edge,
          attrs: edge.attrs && typeof edge.attrs === 'object' ? edge.attrs : {},
          evidence: Array.isArray(edge.evidence) ? edge.evidence : [],
          derived: Boolean(edge.derived),
        };
        edges.push(normalized);
        if (!out.has(normalized.src)) out.set(normalized.src, []);
        out.get(normalized.src).push(normalized);
        if (!inEdges.has(normalized.dst)) inEdges.set(normalized.dst, []);
        inEdges.get(normalized.dst).push(normalized);
      }
    }
  }

  let reportData = null;
  const rPath = reportPath ?? join(dirname(jsonlPath), 'report.json');
  if (existsSync(rPath)) {
    try {
      reportData = JSON.parse(readFileSync(rPath, 'utf8'));
    } catch {
      reportData = null;
    }
  }

  return { nodes, out, in: inEdges, edges, report: reportData, jsonlPath };
}

export const loadGraph = openGraph;

/**
 * Resolve a raw or bare ID (e.g. `task_foo`, `desk-daily`, `EarnJPYC`)
 * to a canonical namespaced node ID in the graph, or null if not found.
 */
export function resolveNodeId(graph, rawId) {
  if (!rawId) return null;
  const s = String(rawId).trim();
  if (!s) return null;
  if (graph.nodes.has(s)) return s;
  if (!s.includes(':')) {
    const candidates = [
      `mgmt:${s}`,
      `skill:${s}`,
      `vocab:entity:${s}`,
      `vocab:repo:${s}`,
      `vocab:dep:${s}`,
      `vocab:situation:${s}`,
      `question:${s}`,
      `tacit:${s}`,
    ];
    for (const c of candidates) {
      if (graph.nodes.has(c)) return c;
    }
    const lower = s.toLowerCase();
    for (const node of graph.nodes.values()) {
      if ((node.ns === 'vocab' || node.ns === 'skill') && String(node.title ?? '').toLowerCase() === lower) {
        return node.id;
      }
    }
    for (const node of graph.nodes.values()) {
      if (node.ns === 'vocab' && (node.kind === 'entity' || node.kind === 'repo')) {
        const aliases = node.meta?.aliases;
        if (Array.isArray(aliases) && aliases.some((a) => String(a).toLowerCase() === lower)) {
          return node.id;
        }
      }
    }
  }
  return null;
}

export function getNode(graph, rawId) {
  const id = resolveNodeId(graph, rawId);
  if (!id) return null;
  return graph.nodes.get(id) ?? null;
}

export function report(graph) {
  return graph.report ?? null;
}

/** Edges touching `rawId` as dst, grouped by relation, with the src node's title/kind. */
export function backlinks(graph, rawId) {
  const id = resolveNodeId(graph, rawId) ?? rawId;
  const rows = (graph.in.get(id) ?? []).slice().sort((a, b) =>
    a.rel.localeCompare(b.rel) || a.src.localeCompare(b.src)
  );
  const grouped = {};
  for (const r of rows) {
    const srcNode = graph.nodes.get(r.src);
    (grouped[r.rel] ??= []).push({
      ...r,
      src_title: srcNode?.title ?? null,
      src_kind: srcNode?.kind ?? null,
    });
  }
  return grouped;
}

export function children(graph, rawId) {
  const id = resolveNodeId(graph, rawId) ?? rawId;
  const rows = [];
  for (const e of graph.out.get(id) ?? []) {
    if (e.rel !== 'parent_of' && e.rel !== 'advanced_by') continue;
    const n = graph.nodes.get(e.dst);
    if (!n) continue;
    rows.push({
      id: n.id,
      ns: n.ns,
      kind: n.kind,
      title: n.title,
      status: n.status,
      owner: n.owner,
      rel: e.rel,
    });
  }
  return rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
}

/**
 * Bounded typed walk. direction: out | in | both.
 * rels: optional relation allowlist. namespaces: optional namespace allowlist for neighbor nodes.
 * Returns { nodes: {id: node}, edges: [edge with hop] }.
 */
export function neighborhood(graph, rawId, { hops = 2, rels = null, namespaces = null, direction = 'out', includeDerived = false } = {}) {
  const id = resolveNodeId(graph, rawId);
  const nodes = {};
  const edges = [];
  if (!id) return { nodes, edges, missing: rawId };
  const start = graph.nodes.get(id);
  if (!start) return { nodes, edges, missing: rawId };
  nodes[id] = start;
  let frontier = [id];
  const seenEdges = new Set();
  const relAllow = rels?.length ? new Set(rels) : null;
  const nsAllow = namespaces?.length ? new Set(namespaces) : null;

  for (let h = 1; h <= hops && frontier.length; h++) {
    const next = new Set();
    for (const cur of frontier) {
      const candidateEdges = [];
      if (direction !== 'in') candidateEdges.push(...(graph.out.get(cur) ?? []));
      if (direction !== 'out') candidateEdges.push(...(graph.in.get(cur) ?? []));
      for (const r of candidateEdges) {
        if (!includeDerived && r.derived) continue;
        if (relAllow && !relAllow.has(r.rel)) continue;
        const otherId = r.src === cur ? r.dst : r.src;
        const otherNode = nodes[otherId] ?? graph.nodes.get(otherId);
        if (!otherNode) continue;
        if (nsAllow && !nsAllow.has(otherNode.ns)) continue;
        const k = `${r.src}|${r.rel}|${r.dst}`;
        if (seenEdges.has(k)) continue;
        seenEdges.add(k);
        edges.push({ ...r, hop: h });
        if (!nodes[otherId]) {
          nodes[otherId] = otherNode;
          next.add(otherId);
        }
      }
    }
    frontier = [...next];
  }
  return { nodes, edges };
}

/**
 * Shortest undirected path (authored edges only).
 * By default (`viaVocab = false`), skips expanding through intermediate `vocab:` hubs.
 */
export function path(graph, rawFrom, rawTo, { maxDepth = 6, viaVocab = false } = {}) {
  const from = resolveNodeId(graph, rawFrom) ?? rawFrom;
  const to = resolveNodeId(graph, rawTo) ?? rawTo;
  if (from === to) return [];
  if (!graph.nodes.has(from) || !graph.nodes.has(to)) return null;

  const prev = new Map([[from, null]]);
  let frontier = [from];
  for (let d = 0; d < maxDepth && frontier.length; d++) {
    const next = [];
    for (const cur of frontier) {
      const touching = [...(graph.out.get(cur) ?? []), ...(graph.in.get(cur) ?? [])];
      for (const r of touching) {
        if (r.derived) continue;
        const other = r.src === cur ? r.dst : r.src;
        const otherNode = graph.nodes.get(other);
        if (!otherNode || prev.has(other)) continue;
        prev.set(other, { via: cur, edge: { src: r.src, rel: r.rel, dst: r.dst } });
        if (other === to) {
          const out = [];
          for (let x = to; prev.get(x); x = prev.get(x).via) out.unshift(prev.get(x).edge);
          return out;
        }
        if (!viaVocab && otherNode.ns === 'vocab') continue;
        next.push(other);
      }
    }
    frontier = next;
  }
  return null;
}

export function isolated(graph, ns = null) {
  const out = [];
  for (const n of graph.nodes.values()) {
    if (ns && n.ns !== ns) continue;
    const hasAuthored =
      (graph.out.get(n.id) ?? []).some((e) => !e.derived) ||
      (graph.in.get(n.id) ?? []).some((e) => !e.derived);
    if (!hasAuthored) {
      out.push({ id: n.id, ns: n.ns, kind: n.kind, title: n.title });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
