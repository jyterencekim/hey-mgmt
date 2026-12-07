// index/kg-encoded/*.yml -> rule:* (semantic propositions) and proc:* (procedural DAGs).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';
import { makeNode, makeEdge } from '../lib/model.mjs';
import {
  collectEncodedVocabulary,
  discoverEncodingTargets,
  resolveFrameRef,
  resolveGovernanceRef,
  validateEncodedDoc,
} from '../lib/encoded-schema.mjs';

export function loadEncoded(root, report, lookups = {}, options = {}) {
  const nodes = [];
  const edges = [];
  const facets = [];
  const frameRows = [];
  const frameArgRows = [];
  const targets = discoverEncodingTargets(root);
  const byEncodedPath = new Map(targets.map((t) => [t.encoded_path, t]));
  const encodedDir = join(root, 'index/kg-encoded');
  const enforceCompleteness = existsSync(encodedDir);
  const strictEncoded = Boolean(options.strictEncoded);

  const enrichedLookups = collectEncodedVocabulary(root, lookups);
  const emittedNodeIds = new Set(lookups.existingNodeIds ?? []);
  const conceptDefs = enrichedLookups.concepts ?? new Map();

  report.encodedErrors = report.encodedErrors ?? [];
  report.encodedWarnings = report.encodedWarnings ?? [];

  let freshCount = 0;
  let missingCount = 0;
  let staleCount = 0;
  let orphansCount = 0;

  const ensureConceptNode = (slug, owner, assertedAt, asOf, sourcePath) => {
    const id = `concept:${slug}`;
    if (emittedNodeIds.has(id)) return id;
    emittedNodeIds.add(id);
    const def = conceptDefs.get(id);
    const conceptFacets = def ? [...def.facets] : [];
    nodes.push(makeNode({
      id,
      kind: 'concept',
      memory: 'semantic',
      title: def?.title ?? slug.replace(/_/g, ' '),
      status: 'active',
      owner,
      created_at: assertedAt,
      updated_at: assertedAt,
      as_of: asOf,
      source: def?.source ?? sourcePath,
      meta: {
        slug,
        facets: conceptFacets,
      },
    }));
    for (const f of conceptFacets) {
      facets.push({ node_id: id, facet: f, origin: 'kg_encoded' });
    }
    return id;
  };

  let activeTargetsCount = 0;

  for (const target of targets) {
    const absPath = join(root, target.encoded_path);
    if (!existsSync(absPath)) {
      if (target.optional) continue;
      activeTargetsCount++;
      missingCount++;
      if (enforceCompleteness) {
        const msg = `missing kg-encoded/v1 YAML for ${target.source_path} (queued for system kg-sync, or run './hey graph scaffold ${target.source_id}')`;
        if (strictEncoded) {
          report.encodedErrors.push({ path: target.encoded_path, error: msg });
        } else {
          report.encodedWarnings.push({ path: target.encoded_path, warning: msg });
        }
      }
      continue;
    }
    activeTargetsCount++;
    let doc = null;
    try {
      doc = YAML.parse(readFileSync(absPath, 'utf8'));
    } catch (err) {
      report.encodedErrors.push({ path: target.encoded_path, error: `YAML parse error: ${err.message}` });
      continue;
    }

    const res = validateEncodedDoc(doc, target, enrichedLookups);
    for (const w of res.warnings) {
      report.encodedWarnings.push({ path: target.encoded_path, warning: w });
    }
    if (res.structuralErrors.length > 0) {
      for (const e of res.structuralErrors) {
        report.encodedErrors.push({ path: target.encoded_path, error: e });
      }
      continue;
    }

    if (res.stale) {
      staleCount++;
      const staleMsg = `stale source_sha256 for ${target.source_path} (queued for system kg-sync, or run './hey graph stamp ${target.encoded_path}')`;
      if (strictEncoded) {
        report.encodedErrors.push({ path: target.encoded_path, error: staleMsg });
      } else {
        report.encodedWarnings.push({ path: target.encoded_path, warning: staleMsg });
      }
    } else {
      freshCount++;
    }
    const owner = target.owner ?? 'team';
    // D3: asserted_by reflects canonical markdown owner; encoding agent identity stays in meta.encoded_by
    const assertedBy = `member:${owner}`;
    const assertedAt = String(doc.encoded_at).slice(0, 10);
    const asOf = statSync(absPath).mtime.toISOString();

    // 1. Project propositions -> rule:<local_key>/<prop.id>
    const propStatus = target.optional && target.decision_status ? target.decision_status : 'active';
    for (const p of Array.isArray(doc.propositions) ? doc.propositions : []) {
      const ruleId = `rule:${target.local_key}/${p.id}`;
      const governsResolved = [];
      for (const g of Array.isArray(p.governs) ? p.governs : []) {
        const resolved = resolveGovernanceRef(g, lookups);
        if (resolved && !governsResolved.includes(resolved)) governsResolved.push(resolved);
      }
      nodes.push(makeNode({
        id: ruleId,
        kind: p.kind,
        memory: 'semantic',
        title: p.statement,
        status: propStatus,
        owner,
        created_at: assertedAt,
        updated_at: assertedAt,
        as_of: asOf,
        source: target.source_path,
        meta: {
          parent_id: target.source_id,
          summary: doc.summary,
          when: p.when ?? null,
          must_not: p.must_not ?? null,
          verify: p.verify ?? null,
          severity: p.severity,
          triggers: p.triggers ?? null,
          encoded_by: doc.encoded_by,
          encoded_path: target.encoded_path,
          ...(res.stale ? { stale_encoded: true } : {}),
        },
      }));

      edges.push(makeEdge({
        src: target.source_id,
        rel: 'encodes',
        dst: ruleId,
        asserted_by: assertedBy,
        asserted_at: assertedAt,
        origin: 'kg_encoded',
      }));

      for (const dst of governsResolved) {
        if (dst === ruleId) continue;
        edges.push(makeEdge({
          src: ruleId,
          rel: 'governs',
          dst,
          asserted_by: assertedBy,
          asserted_at: assertedAt,
          origin: 'kg_encoded',
        }));
      }
    }

    // 2. Project procedure DAG -> proc:<local_key>/<step.id>
    if (doc.procedure && Array.isArray(doc.procedure.nodes)) {
      const cyclePolicy = doc.procedure.cycle_policy ?? 'acyclic';
      const stepIdMap = new Map();

      doc.procedure.nodes.forEach((step, idx) => {
        const procId = `proc:${target.local_key}/${step.id}`;
        stepIdMap.set(step.id, procId);
        nodes.push(makeNode({
          id: procId,
          kind: step.kind,
          memory: 'procedural',
          title: step.title,
          status: 'active',
          owner,
          created_at: assertedAt,
          updated_at: assertedAt,
          as_of: asOf,
          source: target.source_path,
          meta: {
            parent_id: target.source_id,
            step_id: step.id,
            step_index: idx,
            tool: step.tool ?? null,
            cycle_policy: cyclePolicy,
            summary: doc.summary,
            encoded_by: doc.encoded_by,
            encoded_path: target.encoded_path,
            ...(res.stale ? { stale_encoded: true } : {}),
          },
        }));

        // Connect container -> start node(s) only so the procedure topology stays a clean chain
        if (step.kind === 'start') {
          edges.push(makeEdge({
            src: target.source_id,
            rel: 'encodes',
            dst: procId,
            asserted_by: assertedBy,
            asserted_at: assertedAt,
            origin: 'kg_encoded',
          }));
        }
      });

      for (const edge of Array.isArray(doc.procedure.edges) ? doc.procedure.edges : []) {
        const src = stepIdMap.get(edge.src);
        const dst = stepIdMap.get(edge.dst);
        if (!src || !dst) continue;
        edges.push(makeEdge({
          src,
          rel: edge.rel,
          dst,
          attrs: {
            ...(edge.condition ? { condition: edge.condition } : {}),
            guidance: edge.guidance,
            ...(edge.pitfalls ? { pitfalls: edge.pitfalls } : {}),
          },
          asserted_by: assertedBy,
          asserted_at: assertedAt,
          origin: 'kg_encoded',
        }));
      }
    }

    // 3. Project open_entities -> vocab:entity:<canonical> (if not already in vocab) + facets
    for (const oe of Array.isArray(doc.open_entities) ? doc.open_entities : []) {
      const canonical = String(oe?.canonical ?? '').trim();
      if (!canonical) continue;
      const id = `vocab:entity:${canonical}`;
      const oeFacets = Array.isArray(oe.facets)
        ? oe.facets.map((f) => String(f ?? '').trim().toLowerCase()).filter(Boolean)
        : [];
      if (!emittedNodeIds.has(id)) {
        emittedNodeIds.add(id);
        const aliases = Array.isArray(oe.aliases) ? oe.aliases.map((a) => String(a ?? '').trim()).filter(Boolean) : [];
        nodes.push(makeNode({
          id,
          kind: 'entity',
          memory: 'semantic',
          title: canonical,
          status: 'active',
          owner,
          created_at: assertedAt,
          updated_at: assertedAt,
          as_of: asOf,
          source: target.source_path,
          meta: {
            entity_type: oe.type ?? 'unknown',
            aliases,
            facets: oeFacets,
            open_entity: true,
            encoded_path: target.encoded_path,
          },
        }));
      }
      for (const f of oeFacets) {
        facets.push({ node_id: id, facet: f, origin: 'kg_encoded' });
      }
    }

    // 4. Project entity_facets -> node_facets
    if (doc.entity_facets && typeof doc.entity_facets === 'object' && !Array.isArray(doc.entity_facets)) {
      for (const [rawEnt, rawFacets] of Object.entries(doc.entity_facets)) {
        const resolved = resolveGovernanceRef(rawEnt, enrichedLookups) ??
          enrichedLookups.openEntityLookup?.get(rawEnt.toLowerCase()) ??
          null;
        if (!resolved || !Array.isArray(rawFacets)) continue;
        for (const f of rawFacets) {
          const clean = String(f ?? '').trim().toLowerCase();
          if (clean) facets.push({ node_id: resolved, facet: clean, origin: 'kg_encoded' });
        }
      }
    }

    // 5. Project explicit concepts -> concept:<slug>
    for (const c of Array.isArray(doc.concepts) ? doc.concepts : []) {
      const slug = String(c?.slug ?? '').trim();
      if (!slug) continue;
      ensureConceptNode(slug, owner, assertedAt, asOf, target.source_path);
    }

    // 6. Project N-ary grammatical frames -> frame:<local_key>/<f.id> + has_arg edges + relational frame_args
    const localContext = { ...enrichedLookups, localKey: target.local_key };
    for (const f of Array.isArray(doc.frames) ? doc.frames : []) {
      const frameId = `frame:${target.local_key}/${f.id}`;
      const resolvedArgs = {};
      const argEdgesByDst = new Map();

      for (const [rawKey, rawVal] of Object.entries(f.args ?? {})) {
        const colonIdx = rawKey.indexOf(':');
        const theta = colonIdx === -1 ? rawKey : rawKey.slice(0, colonIdx);
        const subrole = colonIdx === -1 ? '' : rawKey.slice(colonIdx + 1);
        const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
        const outVals = [];

        vals.forEach((item, idx) => {
          const s = String(item).trim();
          if (s.startsWith('@')) {
            const ref = resolveFrameRef(s, localContext);
            const refId = ref?.id ?? null;
            if (ref?.conceptSlug) {
              ensureConceptNode(ref.conceptSlug, owner, assertedAt, asOf, target.source_path);
            }
            outVals.push(refId ?? s);
            frameArgRows.push({
              frame_id: frameId,
              theta,
              subrole,
              ord: idx,
              ref_id: refId,
              lit_val: refId ? null : s,
            });
            if (refId && refId !== frameId) {
              const list = argEdgesByDst.get(refId) ?? [];
              list.push({ theta, subrole, role: rawKey });
              argEdgesByDst.set(refId, list);
            }
          } else {
            outVals.push(s);
            frameArgRows.push({
              frame_id: frameId,
              theta,
              subrole,
              ord: idx,
              ref_id: null,
              lit_val: s,
            });
          }
        });
        resolvedArgs[rawKey] = Array.isArray(rawVal) ? outVals : outVals[0];
      }

      nodes.push(makeNode({
        id: frameId,
        kind: 'frame',
        memory: 'semantic',
        title: f.statement,
        status: f.stance,
        owner,
        created_at: assertedAt,
        updated_at: assertedAt,
        as_of: asOf,
        source: target.source_path,
        meta: {
          parent_id: target.source_id,
          frame_id: f.id,
          predicate: f.predicate,
          stance: f.stance,
          args: resolvedArgs,
          encoded_by: doc.encoded_by,
          encoded_path: target.encoded_path,
          ...(res.stale ? { stale_encoded: true } : {}),
        },
      }));

      frameRows.push({
        id: frameId,
        predicate: f.predicate,
        stance: f.stance,
        statement: f.statement,
        source_id: target.source_id,
        encoded_path: target.encoded_path,
      });

      edges.push(makeEdge({
        src: target.source_id,
        rel: 'encodes',
        dst: frameId,
        asserted_by: assertedBy,
        asserted_at: assertedAt,
        origin: 'kg_encoded',
      }));

      for (const [dst, roleInfos] of argEdgesByDst.entries()) {
        edges.push(makeEdge({
          src: frameId,
          rel: 'has_arg',
          dst,
          attrs: {
            theta: roleInfos[0].theta,
            subrole: roleInfos[0].subrole,
            roles: roleInfos.map((r) => r.role),
          },
          asserted_by: assertedBy,
          asserted_at: assertedAt,
          origin: 'kg_encoded',
        }));
      }
    }
  }

  if (enforceCompleteness) {
    for (const entry of readdirSync(encodedDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.yml')) continue;
      const rel = `index/kg-encoded/${entry.name}`;
      if (!byEncodedPath.has(rel)) {
        orphansCount++;
        const msg = `orphan encoded YAML has no active/accepted source target (run './hey graph prune-orphans' or remove ${rel})`;
        if (strictEncoded) {
          report.encodedErrors.push({ path: rel, error: msg });
        } else {
          report.encodedWarnings.push({ path: rel, warning: msg });
        }
      }
    }
  }

  return {
    nodes,
    edges,
    facets,
    frames: frameRows,
    frameArgs: frameArgRows,
    stats: {
      targets: activeTargetsCount,
      fresh: freshCount,
      missing: missingCount,
      stale: staleCount,
      orphans: orphansCount,
      encoded_dir_tracked: byEncodedPath.size,
      frames: frameRows.length,
    },
  };
}
