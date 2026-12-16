// Sanitization and export engine for the self-contained hey-mgmt Knowledge Graph.
// Filters internal/private nodes and ensures 100% referential integrity (zero dangling edges).

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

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
]);

const INTERNAL_EXPOSURE_RE = /\b(?:Yearn|Unifi|LINE\s+NEXT)\b|breaking-changes-approved\.json/i;

function hasInternalExposure(value) {
  if (typeof value === 'string') return INTERNAL_EXPOSURE_RE.test(value);
  if (Array.isArray(value)) return value.some(hasInternalExposure);
  if (value && typeof value === 'object') return Object.values(value).some(hasInternalExposure);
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
    // I5 external-exposure sanitization for public exports
    if (hasInternalExposure(node.id) || hasInternalExposure(node.title) || hasInternalExposure(node.meta)) return false;
    return true;
  }

  return true;
}

/**
 * Sanitizes and exports graph nodes and edges.
 */
export function sanitizeGraph({ nodes, edges, options = {} }) {
  const allowedNodes = new Map();
  let excludedNodeCount = 0;

  for (const n of nodes) {
    if (isNodePermitted(n, options)) {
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
    if (options.scope === 'public' && hasInternalExposure(e.attrs)) {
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
 * Exports an in-memory graph (loaded via openGraph) to JSONL or JSON format.
 */
export function exportFromGraph(graph, options = {}) {
  const format = options.format || 'jsonl';
  const outPath = options.out;

  const rawNodes = [...graph.nodes.values()];
  const rawEdges = graph.edges.filter((e) => !e.derived);

  const { nodes, edges, stats } = sanitizeGraph({ nodes: rawNodes, edges: rawEdges, options });

  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });

    if (format === 'json') {
      writeFileSync(outPath, JSON.stringify({ stats, nodes, edges }, null, 2) + '\n');
    } else {
      const lines = [
        ...nodes.map((n) => JSON.stringify({ record: 'node', ...n })),
        ...edges.map((e) => JSON.stringify({ record: 'edge', ...e })),
      ];
      writeFileSync(outPath, `${lines.join('\n')}\n`);
    }
  }

  return { stats, nodes, edges };
}

export const exportFromJsonl = exportFromGraph;
