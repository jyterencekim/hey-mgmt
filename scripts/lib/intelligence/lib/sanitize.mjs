// Sanitization and export engine for the self-contained hey-mgmt Knowledge Graph.
// Filters internal/private nodes and ensures 100% referential integrity (zero dangling edges).

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import YAML from 'yaml';

export const DEFAULT_EXCLUDED_TAGS = [
  'confidential',
  'internalonly',
  'internal-only',
  'private',
  'secret',
  'salary',
  'compensation',
];

export const PUBLIC_ALLOWED_NAMESPACES = new Set([
  'mgmt',
  'skill',
  'vocab',
  'src',
  'rule',
  'proc',
  'concept',
  'frame',
]);

/**
 * Loads optional `sanitization.forbidden_patterns` from `content/policies/governance.yml`.
 * @param {string | undefined} mgmtRoot
 * @returns {RegExp[]}
 */
export function loadForbiddenPatterns(mgmtRoot) {
  if (!mgmtRoot) return [];
  const govPath = join(mgmtRoot, 'content/policies/governance.yml');
  if (!existsSync(govPath)) return [];
  try {
    const doc = YAML.parse(readFileSync(govPath, 'utf8'));
    const raw = doc?.sanitization?.forbidden_patterns;
    if (!Array.isArray(raw)) return [];
    const compiled = [];
    for (const pat of raw) {
      if (pat instanceof RegExp) {
        compiled.push(pat);
      } else if (typeof pat === 'string' && pat.trim()) {
        try {
          compiled.push(new RegExp(pat, 'i'));
        } catch {
          // Ignore malformed regex pattern in governance.yml
        }
      }
    }
    return compiled;
  } catch {
    return [];
  }
}

function resolveForbiddenPatterns(options = {}) {
  if (Array.isArray(options.forbiddenPatterns)) {
    return options.forbiddenPatterns
      .map((p) => (p instanceof RegExp ? p : typeof p === 'string' && p.trim() ? new RegExp(p, 'i') : null))
      .filter(Boolean);
  }
  return loadForbiddenPatterns(options.mgmtRoot);
}

function hasForbiddenPattern(value, patterns) {
  if (!patterns || patterns.length === 0) return false;
  if (typeof value === 'string') return patterns.some((re) => re.test(value));
  if (Array.isArray(value)) return value.some((v) => hasForbiddenPattern(v, patterns));
  if (value && typeof value === 'object') return Object.values(value).some((v) => hasForbiddenPattern(v, patterns));
  return false;
}

/**
 * Evaluates whether a node should be included under the given scope policy.
 * @param {object} node
 * @param {object} options
 * @returns {boolean}
 */
export function isNodePermitted(node, options = {}) {
  const scope = options.scope || 'public';
  if (scope === 'all') return true;

  const ns = node.ns;
  const kind = node.kind;

  if (options.includeNamespaces?.length && !options.includeNamespaces.includes(ns)) {
    return false;
  }
  if (options.excludeNamespaces?.length && options.excludeNamespaces.includes(ns)) {
    return false;
  }
  if (options.excludeKinds?.length && options.excludeKinds.includes(kind)) {
    return false;
  }

  const tags = (node.tags || []).map((t) => String(t).toLowerCase());
  const excludedTags = (options.excludeTags || DEFAULT_EXCLUDED_TAGS).map((t) => t.toLowerCase());
  for (const tag of tags) {
    if (excludedTags.includes(tag)) return false;
  }

  if (scope === 'public') {
    if (!PUBLIC_ALLOWED_NAMESPACES.has(ns)) return false;
    // Exclude personal/internal namespaces
    if (ns === 'mem' || ns === 'ext' || ns === 'question' || ns === 'tacit') return false;
    // Exclude internal meetings and workspace artifacts
    if (ns === 'mgmt' && kind === 'meeting') return false;
    if (ns === 'mgmt' && node.source && node.source.startsWith('workspace/')) return false;
    // Exclude operational external dependency routes (CEX/margin route details)
    if (ns === 'vocab' && kind === 'external_dep') return false;
    // Public-scope sanitization for rule:*, proc:*, frame:*, concept:*, and vocab:entity:*
    if (ns === 'rule' || ns === 'proc' || ns === 'frame' || ns === 'concept' || (ns === 'vocab' && kind === 'entity')) {
      if (node.source && node.source.startsWith('workspace/')) return false;
      const patterns = resolveForbiddenPatterns(options);
      if (hasForbiddenPattern(node.id, patterns) || hasForbiddenPattern(node.title, patterns) || hasForbiddenPattern(node.meta, patterns)) return false;
    }
    return true;
  }

  return true;
}

/**
 * Sanitizes and exports graph nodes and edges.
 */
export function sanitizeGraph({ nodes, edges, options = {} }) {
  const patterns = resolveForbiddenPatterns(options);
  const effectiveOptions = { ...options, forbiddenPatterns: patterns };
  const allowedNodes = new Map();
  let excludedNodeCount = 0;

  for (const n of nodes) {
    if (isNodePermitted(n, effectiveOptions)) {
      const cleanNode = { ...n };
      if (options.scope === 'public' && cleanNode.meta) {
        const meta = { ...cleanNode.meta };
        delete meta.internal_id;
        delete meta.author_email;
        delete meta.slack_url;
        cleanNode.meta = meta;
      }
      allowedNodes.set(cleanNode.id, cleanNode);
    } else {
      excludedNodeCount++;
    }
  }

  const allowedEdges = [];
  let excludedEdgeCount = 0;

  for (const e of edges) {
    if (!allowedNodes.has(e.src) || !allowedNodes.has(e.dst)) {
      excludedEdgeCount++;
      continue;
    }
    if (options.scope === 'public' && hasForbiddenPattern(e.attrs, patterns)) {
      excludedEdgeCount++;
      continue;
    }
    allowedEdges.push(e);
  }

  const stats = {
    total_nodes: nodes.length,
    exported_nodes: allowedNodes.size,
    excluded_nodes: excludedNodeCount,
    total_edges: edges.length,
    exported_edges: allowedEdges.length,
    excluded_edges: excludedEdgeCount,
    scope: options.scope || 'public',
    format: options.format || 'jsonl',
  };

  return {
    nodes: [...allowedNodes.values()],
    edges: allowedEdges,
    stats,
  };
}

/**
 * Exports the graph to a target file in JSONL, JSON, or SQLite format.
 */
export function exportFromDb(db, options = {}) {
  const format = options.format || 'jsonl';
  const outPath = options.out;

  const rawNodes = db.prepare('SELECT * FROM nodes').all().map((r) => ({
    ...r,
    tags: JSON.parse(r.tags_json ?? '[]'),
    meta: JSON.parse(r.meta_json ?? '{}'),
    tags_json: undefined,
    meta_json: undefined,
  }));

  const rawEdges = db.prepare('SELECT * FROM edges WHERE derived = 0').all().map((r) => ({
    ...r,
    attrs: JSON.parse(r.attrs_json ?? '{}'),
    evidence: JSON.parse(r.evidence_json ?? '[]'),
    derived: Boolean(r.derived),
    attrs_json: undefined,
    evidence_json: undefined,
  }));

  const patterns = resolveForbiddenPatterns(options);
  const { nodes, edges, stats } = sanitizeGraph({ nodes: rawNodes, edges: rawEdges, options: { ...options, forbiddenPatterns: patterns } });
  const allowedNodeIds = new Set(nodes.map((n) => n.id));
  const hasTable = (name) => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`).get(name));

  const facets = hasTable('node_facets')
    ? db.prepare('SELECT node_id, facet, origin FROM node_facets').all().filter((f) => allowedNodeIds.has(f.node_id))
    : [];
  const frames = hasTable('frames')
    ? db.prepare('SELECT id, predicate, stance, statement, source_id, encoded_path FROM frames').all().filter((fr) => allowedNodeIds.has(fr.id))
    : [];
  const allowedFrameIds = new Set(frames.map((fr) => fr.id));
  const frameArgs = hasTable('frame_args')
    ? db.prepare('SELECT frame_id, theta, subrole, ord, ref_id, lit_val FROM frame_args').all().filter((fa) => {
        if (!allowedFrameIds.has(fa.frame_id)) return false;
        if (fa.ref_id && !allowedNodeIds.has(fa.ref_id)) return false;
        if ((options.scope || 'public') === 'public' && fa.lit_val && hasForbiddenPattern(fa.lit_val, patterns)) return false;
        return true;
      })
    : [];

  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });

    if (format === 'jsonl') {
      const lines = [
        ...nodes.map((n) => JSON.stringify({ record: 'node', ...n })),
        ...edges.map((e) => JSON.stringify({ record: 'edge', ...e })),
      ];
      writeFileSync(outPath, `${lines.join('\n')}\n`);
    } else if (format === 'json') {
      writeFileSync(outPath, JSON.stringify({ stats, nodes, edges }, null, 2) + '\n');
    } else if (format === 'sqlite') {
      if (existsSync(outPath)) rmSync(outPath);
      const exportDb = new DatabaseSync(outPath);
      exportDb.exec(`
        CREATE TABLE nodes(
          id TEXT PRIMARY KEY, ns TEXT NOT NULL, kind TEXT NOT NULL, memory TEXT NOT NULL,
          title TEXT, status TEXT, owner TEXT, tags_json TEXT, created_at TEXT, updated_at TEXT,
          valid_from TEXT, valid_to TEXT, as_of TEXT, source TEXT, meta_json TEXT
        );
        CREATE TABLE edges(
          src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, attrs_json TEXT,
          asserted_by TEXT NOT NULL, asserted_at TEXT, evidence_json TEXT, strength TEXT NOT NULL,
          status TEXT NOT NULL, supersedes TEXT, derived INTEGER NOT NULL DEFAULT 0, origin TEXT,
          PRIMARY KEY(src, rel, dst)
        );
        CREATE TABLE node_facets(
          node_id TEXT NOT NULL, facet TEXT NOT NULL, origin TEXT NOT NULL DEFAULT 'vocab',
          PRIMARY KEY(node_id, facet)
        );
        CREATE TABLE frames(
          id TEXT PRIMARY KEY, predicate TEXT NOT NULL, stance TEXT NOT NULL,
          statement TEXT NOT NULL, source_id TEXT NOT NULL, encoded_path TEXT NOT NULL
        );
        CREATE TABLE frame_args(
          frame_id TEXT NOT NULL, theta TEXT NOT NULL, subrole TEXT NOT NULL DEFAULT '',
          ord INTEGER NOT NULL DEFAULT 0, ref_id TEXT, lit_val TEXT,
          PRIMARY KEY(frame_id, theta, subrole, ord)
        );
        CREATE INDEX edges_dst ON edges(dst);
        CREATE INDEX edges_rel ON edges(rel);
        CREATE INDEX nodes_ns_kind ON nodes(ns, kind);
        CREATE INDEX idx_node_facets_facet ON node_facets(facet, node_id);
        CREATE INDEX idx_frames_pred_stance ON frames(predicate, stance);
        CREATE INDEX idx_frame_args_theta_ref ON frame_args(theta, ref_id);
        CREATE TABLE export_meta(key TEXT PRIMARY KEY, value TEXT);
      `);
      const insN = exportDb.prepare('INSERT INTO nodes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
      const insE = exportDb.prepare('INSERT INTO edges VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
      const insF = exportDb.prepare('INSERT OR IGNORE INTO node_facets VALUES (?,?,?)');
      const insFr = exportDb.prepare('INSERT INTO frames VALUES (?,?,?,?,?,?)');
      const insFa = exportDb.prepare('INSERT INTO frame_args VALUES (?,?,?,?,?,?)');
      exportDb.exec('BEGIN');
      for (const n of nodes) {
        insN.run(n.id, n.ns, n.kind, n.memory, n.title, n.status, n.owner, JSON.stringify(n.tags ?? []),
          n.created_at, n.updated_at, n.valid_from, n.valid_to, n.as_of, n.source, JSON.stringify(n.meta ?? {}));
      }
      for (const e of edges) {
        insE.run(e.src, e.rel, e.dst, JSON.stringify(e.attrs ?? {}), e.asserted_by, e.asserted_at,
          JSON.stringify(e.evidence ?? []), e.strength, e.status, e.supersedes, e.derived ? 1 : 0, e.origin);
      }
      for (const f of facets) insF.run(f.node_id, f.facet, f.origin ?? 'vocab');
      for (const fr of frames) insFr.run(fr.id, fr.predicate, fr.stance, fr.statement, fr.source_id, fr.encoded_path);
      for (const fa of frameArgs) insFa.run(fa.frame_id, fa.theta, fa.subrole ?? '', fa.ord ?? 0, fa.ref_id ?? null, fa.lit_val ?? null);
      exportDb.prepare('INSERT INTO export_meta VALUES (?,?)').run('stats', JSON.stringify(stats));
      exportDb.prepare('INSERT INTO export_meta VALUES (?,?)').run('exported_at', new Date().toISOString());
      exportDb.exec('COMMIT');
      exportDb.close();
    }
  }

  return { stats, nodes, edges };
}
