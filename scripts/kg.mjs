#!/usr/bin/env node
// scripts/kg.mjs — build, query, validate, and export the self-contained
// hey-mgmt Knowledge Graph projection (.kg/graph.sqlite & .kg/graph.jsonl).
import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { assemble, build } from './lib/intelligence/lib/build.mjs';
import {
  openDb, getNode, backlinks, children, neighborhood, path as findPath,
  isolated, report as dbReport, search, guidance, rulesFor,
  queryFrames, findAnalogues, solveAnalogy,
} from './lib/intelligence/lib/query.mjs';
import { freshnessOf } from './lib/intelligence/lib/freshness.mjs';
import { exportFromDb } from './lib/intelligence/lib/sanitize.mjs';
import { startKgWebServer } from './lib/intelligence/lib/serve.mjs';
import {
  collectEncodedVocabulary,
  discoverEncodingTargets,
  scanEncodedStatus,
  validateEncodedDoc,
} from './lib/intelligence/lib/encoded-schema.mjs';
import { loadVocab } from './lib/intelligence/adapters/vocab.mjs';
import { loadSkills } from './lib/intelligence/adapters/skills.mjs';
import { loadMgmt } from './lib/intelligence/adapters/mgmt.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

export function loadConfig() {
  const configFile = resolve(SCRIPT_DIR, 'lib/intelligence/config/sources.yml');
  const c = existsSync(configFile) ? YAML.parse(readFileSync(configFile, 'utf8')) : {};
  const abs = (p) => resolve(REPO_ROOT, p);
  return {
    mgmtRoot: process.env.KG_MGMT_ROOT ? resolve(process.env.KG_MGMT_ROOT) : abs(c.mgmt ?? '.'),
    outDir: process.env.KG_OUT ? resolve(process.env.KG_OUT) : abs(c.out ?? './.kg'),
    dbPath: process.env.KG_DB ? resolve(process.env.KG_DB) : abs(c.db ?? './.kg/graph.sqlite'),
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
  if (!existsSync(cfg.dbPath)) return true;
  const dbMtime = statSync(cfg.dbPath).mtimeMs;
  const checkDirs = [
    join(cfg.mgmtRoot, 'content'),
    join(cfg.mgmtRoot, 'workspace'),
    join(cfg.mgmtRoot, 'skills'),
    join(cfg.mgmtRoot, 'index', 'kg-encoded'),
  ];
  for (const dir of checkDirs) {
    if (anyFileNewerThan(dir, dbMtime)) return true;
  }
  return false;
}

export function getDb(cfg, opts = {}) {
  const skipRebuild = Boolean(opts['no-rebuild'] || opts.noRebuild);
  const exists = existsSync(cfg.dbPath);
  if (!exists && skipRebuild) {
    fail(`no projection at ${cfg.dbPath}; run: ./hey graph build`, 2);
  }
  if (!exists || (!skipRebuild && graphNeedsBuild(cfg))) {
    const label = !exists ? 'initializing' : 'auto-rebuilding';
    console.error(`[graph] ${label} projection from updated source artifacts...`);
    build(cfg);
  }
  return openDb(cfg.dbPath);
}

const withFresh = (n) => (n ? { ...n, freshness: freshnessOf(n) } : n);
const fmtEdge = (e) => `${e.src} -${e.rel}${e.derived ? '*' : ''}-> ${e.dst}`;

export const HELP = `hey graph <command> [args]  (or: node scripts/kg.mjs <command>)

Projection
  build                              rebuild .kg/graph.sqlite and .kg/graph.jsonl
  stats [--no-rebuild]               headline numbers and metrics
  validate [--strict] [--json]        adapter-level problems in the sources (exit 1 on hard errors)
  pending [--json]                   list missing, stale, invalid, or orphan index/kg-encoded/*.yml targets
  scaffold <target> [--force]        create a skeleton kg-encoded/v1 YAML file for AI agent completion
  stamp <paths...>                   compute/verify source_sha256 and validate kg-encoded/v1 YAML file(s)
  prune-orphans [--dry-run] [--json] remove orphan index/kg-encoded/*.yml files whose source is archived/gone
  export [--scope public|all] [--format jsonl|json|sqlite] [--ns a,b] [--out path]
                                     export sanitized or complete graph
  serve [--port 4390] [--open]       start standalone KG web server (/graph/ and /graph/cosmos/)
  cosmos [--port 4390] [--open]      launch standalone 3D Solar-System KG Cosmos explorer

Query (add --json for machine output; nodes carry a freshness verdict)
  node <id>                          one node (accepts bare IDs like task_x)
  guidance <id> [--at step] [--hops 2] [--json]
                                     procedural DAG guidance & governing rules for a playbook/skill/step
  rules [target] [--kind k] [--json] active rule:* propositions governing or encoded by target (or all)
  frames [--pred v] [--stance s] [--where slot=val...] [--vary slot] [--limit n] [--json]
                                     query N-ary grammatical frames & run slot commutation (--vary)
  analogues <id> [--facet f] [--slot s] [--kind k] [--limit n] [--json]
                                     find paradigmatic analogues with FCA facet contrast
  analogy <A> <B> <C> [--limit n] [--json]
                                     solve proportional structural analogy A : B :: C : ?
  search <term> [--ns X] [--kind K] [--limit n]
  neighborhood <id> [--hops 2] [--rel a,b] [--ns a,b] [--dir out|in|both] [--derived]
  backlinks <id>                     incoming edges grouped by relation (* = derived reciprocal)
  children <id>                      parent_of / advanced_by targets
  path <from> <to> [--via-vocab]     shortest undirected path over authored edges
  isolated [--ns mgmt]               nodes with no authored edge

Ids are namespaced: mgmt:task_x, skill:<slug>, vocab:entity:<name>, vocab:repo:<name>, vocab:situation:<id>, vocab:dep:<id>, question:<id>, tacit:<id>, mem:<member>/<stem>, ext:<id>, src:arxiv:<id>, rule:<key>/<id>, proc:<key>/<step>.`;

function buildLookups(mgmtRoot) {
  const rep = { parseErrors: [], unknownTypes: [], idPrefixMismatch: [], duplicateIds: [], unknownRelations: [], migratedRelations: [] };
  const vocab = loadVocab(mgmtRoot, rep);
  const skills = loadSkills(mgmtRoot, rep, { repoLookup: vocab.repoLookup });
  const mgmt = loadMgmt(mgmtRoot, rep, {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
  });
  const baseLookups = {
    entityLookup: vocab.entityLookup,
    repoLookup: vocab.repoLookup,
    skillSlugs: skills.skillSlugs,
    mgmtIds: new Set(mgmt.nodes.map((n) => n.id)),
    depIds: new Set(vocab.nodes.filter((n) => n.kind === 'external_dep').map((n) => n.id)),
  };
  return collectEncodedVocabulary(mgmtRoot, baseLookups);
}

export function validateGraphReport(cfg, opts = {}) {
  const strictEncoded = Boolean(opts.strict || opts.strictEncoded || cfg?.strictEncoded);
  const { report } = assemble({ ...cfg, strictEncoded });
  const hard =
    report.parseErrors.length +
    report.unknownTypes.length +
    report.idPrefixMismatch.length +
    report.duplicateIds.length +
    report.dangling.length +
    report.identityViolations.length +
    (report.encodedErrors?.length ?? 0);
  const warn =
    report.unknownRelations.length +
    report.migratedRelations.length +
    (report.unresolvedRefs?.length ?? 0) +
    (report.encodedWarnings?.length ?? 0);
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
      console.log(`built ${s.nodes} nodes, ${s.edges_authored} authored + ${s.edges_derived} derived edges -> ${cfg.dbPath}`);
      console.log(`isolated ${s.isolated_nodes} (${(s.isolated_share * 100).toFixed(1)}%), untyped links_to share ${(s.untyped_share * 100).toFixed(1)}%, dangling ${s.dangling_edges}, unresolved ${s.unresolved_refs}, migrated ${s.migrated_relations}, unknown rel ${s.unknown_relations}, identity violations ${s.identity_violations}`);
      break;
    }
    case 'stats': {
      const db = getDb(cfg, opts);
      const rep = dbReport(db);
      out(rep?.stats ?? { error: 'no report in build_meta' }, { json: true });
      break;
    }
    case 'export': {
      const db = getDb(cfg, opts);
      const scope = opts.scope || 'public';
      const format = opts.format || 'jsonl';
      const outPath = opts.out ? resolve(opts.out) : resolve(REPO_ROOT, `dist/export-graph-${scope}.${format}`);
      const includeNamespaces = opts.ns ? opts.ns.split(',').map((s) => s.trim()) : null;
      const { stats } = exportFromDb(db, {
        scope,
        format,
        out: outPath,
        includeNamespaces,
        mgmtRoot: cfg.mgmtRoot,
      });
      console.log(`Exported knowledge graph to ${outPath}`);
      console.log(`Scope: ${stats.scope}, Format: ${stats.format}`);
      console.log(`Nodes: ${stats.exported_nodes} / ${stats.total_nodes} (filtered ${stats.excluded_nodes})`);
      console.log(`Edges: ${stats.exported_edges} / ${stats.total_edges} (filtered ${stats.excluded_edges})`);
      break;
    }
    case 'validate': {
      const res = validateGraphReport(cfg, {
        strict: Boolean(opts.strict || opts['strict-encoded'] || opts.strictEncoded),
      });
      out(res, { json: true });
      if (res.hard_errors > 0) process.exit(1);
      break;
    }
    case 'pending': {
      const lookups = buildLookups(cfg.mgmtRoot);
      const status = scanEncodedStatus(cfg.mgmtRoot, lookups);
      const summary = {
        total_targets: status.targets.length,
        fresh: status.fresh.length,
        missing: status.missing.map((t) => ({
          source_id: t.source_id,
          source_path: t.source_path,
          encoded_path: t.encoded_path,
          kind: t.kind,
          expected_sha256: t.expected_sha256,
          expects_procedure: t.expects_procedure,
          expects_propositions: t.expects_propositions,
        })),
        stale: status.stale.map((t) => ({
          source_id: t.source_id,
          source_path: t.source_path,
          encoded_path: t.encoded_path,
          kind: t.kind,
          expected_sha256: t.expected_sha256,
          errors: t.errors,
        })),
        invalid: status.invalid.map((t) => ({
          source_id: t.source_id,
          source_path: t.source_path,
          encoded_path: t.encoded_path,
          kind: t.kind,
          errors: t.errors,
        })),
        orphans: status.orphans,
      };
      if (opts.json) {
        out(summary, { json: true });
      } else {
        console.log(`targets=${summary.total_targets} fresh=${summary.fresh} missing=${summary.missing.length} stale=${summary.stale.length} invalid=${summary.invalid.length} orphans=${summary.orphans.length}`);
        for (const m of summary.missing) console.log(`  MISSING  ${m.encoded_path} <- ${m.source_path}`);
        for (const s of summary.stale) console.log(`  STALE    ${s.encoded_path} <- ${s.source_path}`);
        for (const inv of summary.invalid) console.log(`  INVALID  ${inv.encoded_path}: ${inv.errors.join('; ')}`);
        for (const o of summary.orphans) console.log(`  ORPHAN   ${o}`);
      }
      break;
    }
    case 'stamp': {
      if (args.length === 0) fail('usage: hey graph stamp <encoded-yml-path...>');
      const lookups = buildLookups(cfg.mgmtRoot);
      const targets = discoverEncodingTargets(cfg.mgmtRoot);
      const byEncodedPath = new Map(targets.map((t) => [t.encoded_path, t]));
      const byAbsPath = new Map(targets.map((t) => [resolve(cfg.mgmtRoot, t.encoded_path), t]));
      const results = [];
      let hasErrors = false;
      for (const rawPath of args) {
        const abs = resolve(cfg.mgmtRoot, rawPath);
        const target = byAbsPath.get(abs) ?? byEncodedPath.get(rawPath);
        if (!target) {
          results.push({ path: rawPath, ok: false, errors: [`No active encoding target matches ${rawPath}`] });
          hasErrors = true;
          continue;
        }
        if (!existsSync(abs)) {
          results.push({ path: target.encoded_path, ok: false, errors: [`File does not exist: ${target.encoded_path}`] });
          hasErrors = true;
          continue;
        }
        let doc;
        try {
          doc = YAML.parse(readFileSync(abs, 'utf8'));
        } catch (err) {
          results.push({ path: target.encoded_path, ok: false, errors: [`YAML parse error: ${err.message}`] });
          hasErrors = true;
          continue;
        }
        if (!doc || typeof doc !== 'object') {
          results.push({ path: target.encoded_path, ok: false, errors: ['YAML document is not an object'] });
          hasErrors = true;
          continue;
        }
        doc.source_id = target.source_id;
        doc.source_path = target.source_path;
        doc.source_sha256 = target.expected_sha256;
        writeFileSync(abs, YAML.stringify(doc, { lineWidth: 0 }), 'utf8');
        const check = validateEncodedDoc(doc, target, lookups);
        if (check.errors.length > 0) hasErrors = true;
        results.push({
          path: target.encoded_path,
          ok: check.errors.length === 0,
          sha256: target.expected_sha256,
          errors: check.errors,
          warnings: check.warnings,
        });
      }
      out(results, { json: true });
      if (hasErrors) process.exit(1);
      break;
    }
    case 'scaffold': {
      const rawTarget = args[0];
      if (!rawTarget) fail('usage: hey graph scaffold <source-id|source-path|encoded-path> [--force]');
      const targets = discoverEncodingTargets(cfg.mgmtRoot);
      const target = targets.find((t) =>
        t.source_id === rawTarget ||
        t.source_id === `mgmt:${rawTarget}` ||
        t.source_id === `skill:${rawTarget}` ||
        t.source_path === rawTarget ||
        t.encoded_path === rawTarget
      );
      if (!target) fail(`No active encoding target matches: ${rawTarget}`);
      const absOut = resolve(cfg.mgmtRoot, target.encoded_path);
      if (existsSync(absOut) && !opts.force) {
        fail(`File already exists: ${target.encoded_path} (pass --force to overwrite)`);
      }
      const member = process.env.MEMBER || target.owner || 'team';
      const today = new Date().toISOString().slice(0, 10);
      const skeleton = {
        schema: 'kg-encoded/v1',
        source_id: target.source_id,
        source_path: target.source_path,
        source_sha256: 'placeholder',
        encoded_by: `member:${member}`,
        encoded_at: today,
        summary: 'TODO: summarize core knowledge',
      };
      if (target.expects_propositions) {
        skeleton.propositions = [
          {
            id: 'todo_rule',
            kind: 'rule',
            statement: 'TODO: extract concrete invariant or rule from Markdown',
            when: 'TODO',
            must_not: 'TODO',
            verify: 'TODO',
            severity: 'required',
            governs: [],
          },
        ];
      }
      if (target.expects_procedure) {
        skeleton.procedure = {
          cycle_policy: 'acyclic',
          nodes: [
            { id: 'start', kind: 'start', title: 'TODO: start' },
            { id: 'step_1', kind: 'action', title: 'TODO: step 1' },
            { id: 'end', kind: 'end', title: 'TODO: end' },
          ],
          edges: [
            { src: 'start', rel: 'leads_to', dst: 'step_1', guidance: 'TODO' },
            { src: 'step_1', rel: 'leads_to', dst: 'end', guidance: 'TODO' },
          ],
        };
      }
      if (!target.expects_propositions && !target.expects_procedure && target.kind === 'decision') {
        const frameStance = target.decision_status === 'superseded' ? 'superseded' : 'rejected';
        skeleton.frames = [
          {
            id: 'historical_frame',
            predicate: 'decide',
            stance: frameStance,
            statement: 'TODO: summarize historical decision frame',
            args: {
              subject: `@${target.source_id}`,
              object: '@concept:historical_policy',
            },
          },
        ];
      }
      mkdirSync(dirname(absOut), { recursive: true });
      writeFileSync(absOut, YAML.stringify(skeleton, { lineWidth: 0 }), 'utf8');
      out({
        scaffolded: target.encoded_path,
        source_path: target.source_path,
        expects_procedure: target.expects_procedure,
        expects_propositions: target.expects_propositions,
        next: `Fill propositions/procedure via AI agent, then run: ./hey graph stamp ${target.encoded_path}`,
      }, { json: true });
      break;
    }
    case 'prune-orphans': {
      const status = scanEncodedStatus(cfg.mgmtRoot, {});
      const dryRun = Boolean(opts['dry-run'] || opts.dryRun);
      const removed = [];
      for (const rel of status.orphans) {
        if (!dryRun) {
          rmSync(resolve(cfg.mgmtRoot, rel), { force: true });
        }
        removed.push(rel);
      }
      out({ dry_run: dryRun, removed, count: removed.length }, { json: true });
      break;
    }
    case 'guidance': {
      const id = args[0];
      if (!id) fail('usage: hey graph guidance <id> [--at step] [--hops 2]');
      const db = getDb(cfg, opts);
      const hops = Number(opts.hops ?? 2);
      const at = opts.at && opts.at !== true ? String(opts.at) : null;
      const res = guidance(db, id, { at, hops });
      if (res.missing) fail(`node not found: ${id}`);
      if (opts.json) out(res, { json: true });
      else console.log(res.text);
      break;
    }
    case 'rules': {
      const target = args[0] ?? null;
      const db = getDb(cfg, opts);
      const kind = opts.kind && opts.kind !== true ? String(opts.kind) : null;
      const rows = rulesFor(db, target, { kind });
      if (opts.json) { out(rows, { json: true }); break; }
      if (!rows.length) { console.log(target ? `no rules for ${target}` : 'no rules found'); break; }
      for (const r of rows) {
        const sev = r.meta?.severity ?? 'required';
        console.log(`- [${r.kind}:${sev}] ${r.id}: ${r.title}`);
        if (r.meta?.when) console.log(`    when: ${r.meta.when}`);
        if (r.meta?.must_not) console.log(`    must_not: ${r.meta.must_not}`);
        if (r.meta?.verify) console.log(`    verify: ${r.meta.verify}`);
      }
      break;
    }
    case 'frames': {
      const db = getDb(cfg, opts);
      const predicate = opts.pred && opts.pred !== true ? String(opts.pred) : null;
      const stances = opts.stance && opts.stance !== true ? String(opts.stance).split(',').map((s) => s.trim()).filter(Boolean) : null;
      const where = opts.where === undefined || opts.where === true ? [] : (Array.isArray(opts.where) ? opts.where : [String(opts.where)]);
      const vary = opts.vary && opts.vary !== true ? String(opts.vary) : null;
      const sourceId = opts.source && opts.source !== true ? String(opts.source) : null;
      const limit = Number(opts.limit ?? 50);
      const res = queryFrames(db, { predicate, stances, where, vary, sourceId, limit });
      if (opts.json) { out(res, { json: true }); break; }
      if (res.substitutions) {
        if (!res.substitutions.length) { console.log(`no substitutions found for --vary ${vary}`); break; }
        console.log(`Substitutions for slot "${vary}" (${res.substitutions.length}):`);
        for (const s of res.substitutions) {
          const facets = s.filler_facets.length ? ` [${s.filler_facets.join(', ')}]` : '';
          console.log(`- ${s.filler_title} (${s.filler_id ?? 'literal'})${facets} | ${s.predicate} [${s.stance}]`);
          console.log(`  frame: ${s.frame_id} — ${s.statement}`);
          if (s.meta_frames?.length) {
            for (const mf of s.meta_frames) console.log(`  meta-frame [${mf.stance}]: ${mf.predicate} — ${mf.statement}`);
          }
        }
        break;
      }
      if (!res.frames.length) { console.log('no frames found'); break; }
      for (const fr of res.frames) {
        console.log(`- [${fr.stance}] ${fr.predicate} (${fr.id}): ${fr.statement}`);
        for (const a of fr.args) {
          console.log(`    ${a.slot} = ${a.ref_title ? `${a.ref_title} (${a.ref_id})` : a.lit_val}`);
        }
        for (const mf of fr.meta_frames) {
          console.log(`    meta [${mf.stance}] ${mf.predicate}: ${mf.statement}`);
        }
      }
      break;
    }
    case 'analogues': {
      const id = args[0];
      if (!id) fail('usage: hey graph analogues <id> [--facet f] [--slot s] [--kind k] [--limit n]');
      const db = getDb(cfg, opts);
      const facet = opts.facet && opts.facet !== true ? String(opts.facet) : null;
      const slot = opts.slot && opts.slot !== true ? String(opts.slot) : null;
      const kind = opts.kind && opts.kind !== true ? String(opts.kind) : null;
      const limit = Number(opts.limit ?? 10);
      const res = findAnalogues(db, id, { facet, slot, kind, limit });
      if (res.missing) fail(`node not found: ${id}`);
      if (opts.json) { out(res, { json: true }); break; }
      console.log(`Seed: ${res.seed.title} (${res.seed.id})`);
      console.log(`  facets: ${res.seed.facets.length ? res.seed.facets.join(', ') : '(none)'}`);
      console.log(`  slots:  ${res.seed.slots.length ? res.seed.slots.join(', ') : '(none)'}`);
      if (!res.analogues.length) { console.log('No analogues found.'); break; }
      console.log(`Analogues (${res.analogues.length}):`);
      for (const a of res.analogues) {
        console.log(`- ${a.title} (${a.id}) [${a.kind}] score=${a.score} (facet=${a.facet_sim}, slot=${a.slot_sim}, ctx=${a.context_sim})`);
        if (a.shared_facets.length) console.log(`    shared facets: ${a.shared_facets.join(', ')}`);
        if (a.only_in_seed.length) console.log(`    missing vs seed: ${a.only_in_seed.join(', ')}`);
        if (a.only_in_candidate.length) console.log(`    unique to candidate: ${a.only_in_candidate.join(', ')}`);
        if (a.shared_slots.length) console.log(`    shared slots: ${a.shared_slots.join(', ')}`);
      }
      break;
    }
    case 'analogy': {
      const [a, b, c] = args;
      if (!a || !b || !c) fail('usage: hey graph analogy <A> <B> <C> [--limit n]');
      const db = getDb(cfg, opts);
      const limit = Number(opts.limit ?? 5);
      const res = solveAnalogy(db, a, b, c, { limit });
      if (res.missing) fail(`node(s) not found: ${res.missing.join(', ')}`);
      if (opts.json) { out(res, { json: true }); break; }
      console.log(`Analogy: ${res.query.a} : ${res.query.b} :: ${res.query.c} : ?`);
      if (!res.answers.length) { console.log('No structural analogy answers found.'); break; }
      for (const ans of res.answers) {
        console.log(`- ${ans.answer_title} (${ans.answer_id ?? 'literal'}) [conf=${ans.confidence}, ${ans.predicate}, ${ans.matched_signature}]`);
        if (ans.statement) console.log(`    ${ans.statement}`);
      }
      break;
    }
    case 'node': {
      const id = args[0];
      if (!id) fail('usage: hey graph node <id>');
      const db = getDb(cfg, opts);
      const n = getNode(db, id);
      if (!n) fail(`node not found: ${id}`);
      out(withFresh(n), opts);
      break;
    }
    case 'search': {
      const term = args[0];
      if (!term) fail('usage: hey graph search <term>');
      const db = getDb(cfg, opts);
      const limit = Number(opts.limit ?? 20);
      const ns = opts.ns && opts.ns !== true ? String(opts.ns) : null;
      const kind = opts.kind && opts.kind !== true ? String(opts.kind) : null;
      out(search(db, term, { limit, ns, kind }), { json: true });
      break;
    }
    case 'neighborhood': {
      const id = args[0];
      if (!id) fail('usage: hey graph neighborhood <id>');
      const db = getDb(cfg, opts);
      const hops = Number(opts.hops ?? 2);
      const rels = opts.rel ? opts.rel.split(',').map((s) => s.trim()) : null;
      const namespaces = opts.ns ? opts.ns.split(',').map((s) => s.trim()) : null;
      const direction = opts.dir ?? 'out';
      const includeDerived = Boolean(opts.derived);
      const r = neighborhood(db, id, { hops, rels, namespaces, direction, includeDerived });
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
      const db = getDb(cfg, opts);
      const grouped = backlinks(db, id);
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
      const db = getDb(cfg, opts);
      const ch = children(db, id);
      if (opts.json) { out(ch, { json: true }); break; }
      if (!ch.length) { console.log(`no children for ${id}`); break; }
      for (const c of ch) console.log(`- [${c.ns}:${c.kind}] ${c.id}: ${c.title}${c.status ? ` (${c.status})` : ''}`);
      break;
    }
    case 'path': {
      const [from, to] = args;
      if (!from || !to) fail('usage: hey graph path <from> <to>');
      const db = getDb(cfg, opts);
      const viaVocab = Boolean(opts['via-vocab'] || opts.viaVocab);
      const p = findPath(db, from, to, { viaVocab });
      if (opts.json) { out(p, { json: true }); break; }
      if (p === null) { console.log('no path'); break; }
      if (!p.length) { console.log('same node'); break; }
      for (const e of p) console.log(`${e.src} -${e.rel}-> ${e.dst}`);
      break;
    }
    case 'isolated': {
      const db = getDb(cfg, opts);
      const ns = opts.ns && opts.ns !== true ? opts.ns : null;
      const list = isolated(db, ns);
      if (opts.json) { out(list, { json: true }); break; }
      console.log(`isolated nodes (${list.length}${ns ? ` in ${ns}` : ''}):`);
      for (const n of list) console.log(`  ${n.id}  [${n.ns}:${n.kind}]  ${n.title}`);
      break;
    }
    case 'serve':
    case 'cosmos': {
      if (!existsSync(cfg.dbPath) || graphNeedsBuild(cfg)) {
        build(cfg);
      }
      const port = opts.port ? Number(opts.port) : 4390;
      await startKgWebServer(cfg, {
        port: Number.isFinite(port) ? port : 4390,
        defaultPath: cmd === 'cosmos' ? '/graph/cosmos/' : '/graph/',
        open: Boolean(opts.open),
      });
      await new Promise(() => {});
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
