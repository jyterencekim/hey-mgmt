#!/usr/bin/env node
// scripts/kg.mjs — build, query, validate, and export the self-contained
// hey-mgmt Knowledge Graph projection (.kg/graph.jsonl, zero SQLite).
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { assemble, build } from './lib/intelligence/lib/build.mjs';
import {
  openGraph, getNode, backlinks, children, neighborhood, path as findPath,
  isolated, report as graphReport,
} from './lib/intelligence/lib/query.mjs';
import { freshnessOf } from './lib/intelligence/lib/freshness.mjs';
import { exportFromGraph } from './lib/intelligence/lib/sanitize.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

export function loadConfig() {
  const configFile = resolve(SCRIPT_DIR, 'lib/intelligence/config/sources.yml');
  const c = existsSync(configFile) ? YAML.parse(readFileSync(configFile, 'utf8')) : {};
  const abs = (p) => resolve(REPO_ROOT, p);
  const outDir = process.env.KG_OUT ? resolve(process.env.KG_OUT) : abs(c.out ?? './.kg');
  return {
    mgmtRoot: process.env.KG_MGMT_ROOT ? resolve(process.env.KG_MGMT_ROOT) : abs(c.mgmt ?? '.'),
    outDir,
    jsonlPath: process.env.KG_JSONL ? resolve(process.env.KG_JSONL) : (c.jsonl ? abs(c.jsonl) : join(outDir, 'graph.jsonl')),
  };
}

export function parseArgs(argv) {
  const pos = [];
  const opts = {};
  const setOpt = (k, val) => {
    if (opts[k] === undefined) opts[k] = val;
    else if (Array.isArray(opts[k])) opts[k].push(val);
    else opts[k] = [opts[k], val];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        setOpt(a.slice(2, eq), a.slice(eq + 1));
      } else {
        const k = a.slice(2);
        if (argv[i + 1] && !argv[i + 1].startsWith('--')) setOpt(k, argv[++i]);
        else setOpt(k, true);
      }
    } else pos.push(a);
  }
  return { pos, opts };
}

const out = (obj, opts = {}) => console.log(
  opts.json ? JSON.stringify(obj, null, 2) : typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)
);
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };

const SOURCE_EXTS = new Set(['.md', '.yml', '.yaml', '.json', '.jsonl']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hey', '.kg', 'index', 'dist', '.cache', '.DS_Store',
  'inbox', 'logs', 'raw', 'attachments', 'tmp', 'assets', 'exports', 'debug',
  '.omc', 'focus', 'observations', 'digests',
]);

export function anyFileNewerThan(dir, threshold) {
  if (!existsSync(dir)) return false;
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (anyFileNewerThan(full, threshold)) return true;
    } else if (entry.isFile()) {
      const dot = entry.name.lastIndexOf('.');
      if (dot < 0) continue;
      if (!SOURCE_EXTS.has(entry.name.slice(dot))) continue;
      if (statSync(full).mtimeMs > threshold) return true;
    }
  }
  return false;
}

export function graphNeedsBuild(cfg) {
  if (!existsSync(cfg.jsonlPath)) return true;
  const jsonlMtime = statSync(cfg.jsonlPath).mtimeMs;
  const checkDirs = [
    join(cfg.mgmtRoot, 'content'),
    join(cfg.mgmtRoot, 'workspace'),
    join(cfg.mgmtRoot, 'skills'),
  ];
  for (const dir of checkDirs) {
    if (anyFileNewerThan(dir, jsonlMtime)) return true;
  }
  return false;
}

export function getGraph(cfg, opts = {}) {
  const skipRebuild = Boolean(opts['no-rebuild'] || opts.noRebuild);
  const exists = existsSync(cfg.jsonlPath);
  if (!exists && skipRebuild) {
    fail(`no projection at ${cfg.jsonlPath}; run: ./hey graph build`, 2);
  }
  if (!exists || (!skipRebuild && graphNeedsBuild(cfg))) {
    const label = !exists ? 'initializing' : 'auto-rebuilding';
    console.error(`[graph] ${label} projection from updated source artifacts...`);
    try {
      build(cfg);
    } catch (err) {
      if (!existsSync(cfg.jsonlPath)) throw err;
    }
  }
  return openGraph(cfg.jsonlPath, { reportPath: join(cfg.outDir, 'report.json') });
}

const withFresh = (n) => (n ? { ...n, freshness: freshnessOf(n) } : n);
const fmtEdge = (e) => `${e.src} -${e.rel}${e.derived ? '*' : ''}-> ${e.dst}`;

export const HELP = `hey graph <command> [args]  (or: node scripts/kg.mjs <command>)

Projection
  build                              rebuild .kg/graph.jsonl and .kg/report.json
  stats [--no-rebuild]               headline numbers and metrics
  validate [--json]                  adapter-level problems in the sources (exit 1 on hard errors)
  export [--scope public|all] [--format jsonl|json] [--ns a,b] [--out path]
                                     export sanitized or complete graph

Query (add --json for machine output; nodes carry a freshness verdict)
  node <id>                          one node (accepts bare IDs like task_x)
  neighborhood <id> [--hops 2] [--rel a,b] [--ns a,b] [--dir out|in|both] [--derived]
  backlinks <id>                     incoming edges grouped by relation (* = derived reciprocal)
  children <id>                      parent_of / advanced_by targets
  path <from> <to> [--via-vocab]     shortest undirected path over authored edges
  isolated [--ns mgmt]               nodes with no authored edge

Ids are namespaced: mgmt:task_x, skill:<slug>, vocab:entity:<name>, vocab:repo:<name>, vocab:situation:<id>, vocab:dep:<id>, question:<id>, tacit:<id>, mem:<member>/<stem>, ext:<id>, src:arxiv:<id>.`;

export function validateGraphReport(cfg) {
  const { report } = assemble(cfg);
  const hard =
    report.parseErrors.length +
    report.unknownTypes.length +
    report.idPrefixMismatch.length +
    report.duplicateIds.length +
    report.dangling.length +
    report.identityViolations.length;
  const warn =
    report.unknownRelations.length +
    report.migratedRelations.length +
    (report.unresolvedRefs?.length ?? 0);
  return { hard_errors: hard, warnings: warn, ...report };
}

export async function runKg(argv) {
  const { pos, opts } = parseArgs(argv);
  const [cmd, ...args] = pos;
  const cfg = loadConfig();

  switch (cmd) {
    case 'build': {
      const r = build(cfg);
      const s = r.stats;
      console.log(`built ${s.nodes} nodes, ${s.edges_authored} authored + ${s.edges_derived} derived edges -> ${cfg.jsonlPath}`);
      console.log(`isolated ${s.isolated_nodes} (${(s.isolated_share * 100).toFixed(1)}%), untyped links_to share ${(s.untyped_share * 100).toFixed(1)}%, dangling ${s.dangling_edges}, unresolved ${s.unresolved_refs}, migrated ${s.migrated_relations}, unknown rel ${s.unknown_relations}, identity violations ${s.identity_violations}`);
      break;
    }
    case 'stats': {
      const g = getGraph(cfg, opts);
      const rep = graphReport(g);
      out(rep?.stats ?? { error: 'no report.json found' }, { json: true });
      break;
    }
    case 'export': {
      const g = getGraph(cfg, opts);
      const scope = opts.scope || 'public';
      const format = opts.format || 'jsonl';
      const outPath = opts.out ? resolve(opts.out) : resolve(REPO_ROOT, `dist/export-graph-${scope}.${format}`);
      const includeNamespaces = opts.ns ? opts.ns.split(',').map((s) => s.trim()) : null;
      const { stats } = exportFromGraph(g, {
        scope,
        format,
        out: outPath,
        includeNamespaces,
      });
      console.log(`Exported knowledge graph to ${outPath}`);
      console.log(`Scope: ${stats.scope}, Format: ${stats.format}`);
      console.log(`Nodes: ${stats.exported_nodes} / ${stats.total_nodes} (filtered ${stats.excluded_nodes})`);
      console.log(`Edges: ${stats.exported_edges} / ${stats.total_edges} (filtered ${stats.excluded_edges})`);
      break;
    }
    case 'validate': {
      const res = validateGraphReport(cfg);
      out(res, { json: true });
      if (res.hard_errors > 0) process.exit(1);
      break;
    }
    case 'node': {
      const id = args[0];
      if (!id) fail('usage: hey graph node <id>');
      const g = getGraph(cfg, opts);
      const n = getNode(g, id);
      if (!n) fail(`node not found: ${id}`);
      out(withFresh(n), opts);
      break;
    }
    case 'neighborhood': {
      const id = args[0];
      if (!id) fail('usage: hey graph neighborhood <id>');
      const g = getGraph(cfg, opts);
      const hops = Number(opts.hops ?? 2);
      const rels = opts.rel ? opts.rel.split(',').map((s) => s.trim()) : null;
      const namespaces = opts.ns ? opts.ns.split(',').map((s) => s.trim()) : null;
      const direction = opts.dir ?? 'out';
      const includeDerived = Boolean(opts.derived);
      const r = neighborhood(g, id, { hops, rels, namespaces, direction, includeDerived });
      if (opts.json) { out(r, { json: true }); break; }
      if (r.missing) { console.log(`node not found: ${id}`); break; }
      for (const e of r.edges) console.log(`[hop ${e.hop}] ${fmtEdge(e)}`);
      const nodes = Object.values(r.nodes).map(withFresh);
      const stale = nodes.filter((n) => n?.freshness?.verdict === 'stale');
      console.log(`\n${nodes.length} nodes, ${r.edges.length} edges; ${stale.length ? `⚠ ${stale.length} stale: ${stale.map((n) => n.id).join(', ')}` : 'all fresh'}`);
      break;
    }
    case 'backlinks': {
      const id = args[0];
      if (!id) fail('usage: hey graph backlinks <id>');
      const g = getGraph(cfg, opts);
      const grouped = backlinks(g, id);
      if (opts.json) { out(grouped, { json: true }); break; }
      const rels = Object.keys(grouped).sort();
      if (!rels.length) { console.log(`no backlinks to ${id}`); break; }
      for (const rel of rels) {
        console.log(`${rel} (${grouped[rel].length})`);
        for (const e of grouped[rel]) console.log(`  ${e.src}  — ${e.src_title}`);
      }
      break;
    }
    case 'children': {
      const id = args[0];
      if (!id) fail('usage: hey graph children <id>');
      const g = getGraph(cfg, opts);
      const ch = children(g, id);
      if (opts.json) { out(ch, { json: true }); break; }
      if (!ch.length) { console.log(`no children for ${id}`); break; }
      for (const c of ch) console.log(`- [${c.ns}:${c.kind}] ${c.id}: ${c.title}${c.status ? ` (${c.status})` : ''}`);
      break;
    }
    case 'path': {
      const [from, to] = args;
      if (!from || !to) fail('usage: hey graph path <from> <to>');
      const g = getGraph(cfg, opts);
      const viaVocab = Boolean(opts['via-vocab'] || opts.viaVocab);
      const p = findPath(g, from, to, { viaVocab });
      if (opts.json) { out(p, { json: true }); break; }
      if (p === null) { console.log('no path'); break; }
      if (!p.length) { console.log('same node'); break; }
      for (const e of p) console.log(`${e.src} -${e.rel}-> ${e.dst}`);
      break;
    }
    case 'isolated': {
      const g = getGraph(cfg, opts);
      const ns = opts.ns && opts.ns !== true ? opts.ns : null;
      const list = isolated(g, ns);
      if (opts.json) { out(list, { json: true }); break; }
      console.log(`isolated nodes (${list.length}${ns ? ` in ${ns}` : ''}):`);
      for (const n of list) console.log(`  ${n.id}  [${n.ns}:${n.kind}]  ${n.title}`);
      break;
    }
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      console.log(HELP);
      break;
    default:
      console.error(`unknown graph command: ${cmd}\n\n${HELP}`);
      process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runKg(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
