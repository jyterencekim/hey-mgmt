// Read-side queries over .kg/graph.sqlite.
import { DatabaseSync } from 'node:sqlite';

export function openDb(path) {
  return new DatabaseSync(path, { readOnly: true });
}

const rowNode = (r) => r && ({
  ...r,
  tags: JSON.parse(r.tags_json ?? '[]'),
  meta: JSON.parse(r.meta_json ?? '{}'),
  tags_json: undefined,
  meta_json: undefined,
});

const rowEdge = (r) => ({
  ...r,
  attrs: JSON.parse(r.attrs_json ?? '{}'),
  evidence: JSON.parse(r.evidence_json ?? '[]'),
  derived: Boolean(r.derived),
  attrs_json: undefined,
  evidence_json: undefined,
});

/**
 * Resolve a raw or bare ID (e.g. `task_foo`, `desk-daily`, `EarnJPYC`, `ergonomics`)
 * to a canonical namespaced node ID in the DB, or null if not found.
 */
export function resolveNodeId(db, rawId) {
  if (!rawId) return null;
  const s = String(rawId).trim();
  if (!s) return null;
  const q = db.prepare('SELECT id FROM nodes WHERE id = ?');
  if (q.get(s)) return s;
  if (!s.includes(':')) {
    const candidates = [
      `mgmt:${s}`,
      `skill:${s}`,
      `vocab:entity:${s}`,
      `vocab:repo:${s}`,
      `vocab:dep:${s}`,
      `vocab:situation:${s}`,
      `concept:${s}`,
      `question:${s}`,
      `tacit:${s}`,
      `rule:${s}`,
      `proc:${s}`,
      `frame:${s}`,
    ];
    for (const c of candidates) {
      if (q.get(c)) return c;
    }
    const ciTitle = db.prepare(
      `SELECT id FROM nodes WHERE ns IN ('vocab', 'concept', 'skill') AND LOWER(title) = LOWER(?) LIMIT 1`
    ).get(s);
    if (ciTitle) return ciTitle.id;
    const entityRows = db.prepare(`SELECT id, meta_json FROM nodes WHERE ns = 'vocab' AND kind IN ('entity', 'repo')`).all();
    const lower = s.toLowerCase();
    for (const row of entityRows) {
      try {
        const meta = JSON.parse(row.meta_json ?? '{}');
        if (Array.isArray(meta.aliases) && meta.aliases.some((a) => String(a).toLowerCase() === lower)) {
          return row.id;
        }
      } catch {
        // ignore malformed meta
      }
    }
  }
  return null;
}

function hasTable(db, name) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?`).get(name));
}

export function getNode(db, rawId) {
  const id = resolveNodeId(db, rawId);
  if (!id) return null;
  const node = rowNode(db.prepare('SELECT * FROM nodes WHERE id = ?').get(id) ?? null);
  if (!node) return null;
  if (hasTable(db, 'node_facets')) {
    node.facets = db.prepare('SELECT facet FROM node_facets WHERE node_id = ? ORDER BY facet').all(id).map((r) => r.facet);
  }
  if (hasTable(db, 'frames') && hasTable(db, 'frame_args')) {
    node.frames = db.prepare(`
      SELECT DISTINCT f.id, f.predicate, f.stance, f.statement, fa.theta, fa.subrole
      FROM frame_args fa
      JOIN frames f ON f.id = fa.frame_id
      WHERE fa.ref_id = ? OR f.source_id = ?
      ORDER BY f.id
    `).all(id, id);
  }
  return node;
}

export function report(db) {
  const r = db.prepare("SELECT value FROM build_meta WHERE key = 'report'").get();
  return r ? JSON.parse(r.value) : null;
}

/** Edges touching `rawId`, grouped by relation, with the other endpoint's title. */
export function backlinks(db, rawId) {
  const id = resolveNodeId(db, rawId) ?? rawId;
  const rows = db.prepare(`
    SELECT e.*, n.title AS src_title, n.kind AS src_kind FROM edges e JOIN nodes n ON n.id = e.src
    WHERE e.dst = ? ORDER BY e.rel, e.src`).all(id);
  const grouped = {};
  for (const r of rows) {
    (grouped[r.rel] ??= []).push({ ...rowEdge(r), src_title: r.src_title, src_kind: r.src_kind });
  }
  return grouped;
}

export function children(db, rawId) {
  const id = resolveNodeId(db, rawId) ?? rawId;
  return db.prepare(`
    SELECT n.id, n.ns, n.kind, n.title, n.status, n.owner, e.rel FROM edges e JOIN nodes n ON n.id = e.dst
    WHERE e.src = ? AND e.rel IN ('parent_of', 'advanced_by') ORDER BY n.kind, n.id`).all(id);
}

/**
 * Bounded typed walk. direction: out | in | both.
 * rels: optional relation allowlist. namespaces: optional namespace allowlist for neighbor nodes.
 * Returns { nodes: {id: node}, edges: [edge with hop] }.
 */
export function neighborhood(db, rawId, { hops = 2, rels = null, namespaces = null, direction = 'out', includeDerived = false } = {}) {
  const id = resolveNodeId(db, rawId);
  const nodes = {};
  const edges = [];
  if (!id) return { nodes, edges, missing: rawId };
  const start = rowNode(db.prepare('SELECT * FROM nodes WHERE id = ?').get(id));
  nodes[id] = start;
  let frontier = [id];
  const seenEdges = new Set();
  const relFilter = rels?.length ? ` AND rel IN (${rels.map(() => '?').join(',')})` : '';
  const derivedFilter = includeDerived ? '' : ' AND derived = 0';
  const nsAllow = namespaces?.length ? new Set(namespaces) : null;
  const qOut = db.prepare(`SELECT * FROM edges WHERE src = ?${relFilter}${derivedFilter}`);
  const qIn = db.prepare(`SELECT * FROM edges WHERE dst = ?${relFilter}${derivedFilter}`);
  const qNode = db.prepare('SELECT * FROM nodes WHERE id = ?');

  for (let h = 1; h <= hops && frontier.length; h++) {
    const next = new Set();
    for (const cur of frontier) {
      const rows = [];
      const args = rels?.length ? [cur, ...rels] : [cur];
      if (direction !== 'in') rows.push(...qOut.all(...args));
      if (direction !== 'out') rows.push(...qIn.all(...args));
      for (const r of rows) {
        const otherId = r.src === cur ? r.dst : r.src;
        const otherNode = nodes[otherId] ?? rowNode(qNode.get(otherId));
        if (!otherNode) continue;
        if (nsAllow && !nsAllow.has(otherNode.ns)) continue;
        const k = `${r.src}|${r.rel}|${r.dst}`;
        if (seenEdges.has(k)) continue;
        seenEdges.add(k);
        edges.push({ ...rowEdge(r), hop: h });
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
export function path(db, rawFrom, rawTo, { maxDepth = 6, viaVocab = false } = {}) {
  const from = resolveNodeId(db, rawFrom) ?? rawFrom;
  const to = resolveNodeId(db, rawTo) ?? rawTo;
  if (from === to) return [];
  const q = db.prepare(`
    SELECT e.src, e.rel, e.dst, ns_src.ns AS src_ns, ns_dst.ns AS dst_ns
    FROM edges e
    JOIN nodes ns_src ON ns_src.id = e.src
    JOIN nodes ns_dst ON ns_dst.id = e.dst
    WHERE e.derived = 0 AND (e.src = ? OR e.dst = ?)
  `);
  const prev = new Map([[from, null]]);
  let frontier = [from];
  for (let d = 0; d < maxDepth && frontier.length; d++) {
    const next = [];
    for (const cur of frontier) {
      for (const r of q.all(cur, cur)) {
        const isOut = r.src === cur;
        const other = isOut ? r.dst : r.src;
        const otherNs = isOut ? r.dst_ns : r.src_ns;
        if (prev.has(other)) continue;
        prev.set(other, { via: cur, edge: { src: r.src, rel: r.rel, dst: r.dst } });
        if (other === to) {
          const out = [];
          for (let x = to; prev.get(x); x = prev.get(x).via) out.unshift(prev.get(x).edge);
          return out;
        }
        if (!viaVocab && otherNs === 'vocab') continue;
        next.push(other);
      }
    }
    frontier = next;
  }
  return null;
}

export function isolated(db, ns = null) {
  const where = ns ? 'WHERE n.ns = ?' : '';
  return db.prepare(`
    SELECT n.id, n.ns, n.kind, n.title FROM nodes n ${where}
    ${ns ? 'AND' : 'WHERE'} NOT EXISTS (SELECT 1 FROM edges e WHERE e.derived = 0 AND (e.src = n.id OR e.dst = n.id))
    ORDER BY n.id`).all(...(ns ? [ns] : []));
}

export function search(db, term, { limit = 20, ns = null, kind = null } = {}) {
  const clauses = ['(id LIKE ? OR title LIKE ?)'];
  const args = [`%${term}%`, `%${term}%`];
  if (ns) { clauses.push('ns = ?'); args.push(ns); }
  if (kind) { clauses.push('kind = ?'); args.push(kind); }
  args.push(limit);
  return db.prepare(`SELECT id, ns, kind, memory, title, status, owner FROM nodes WHERE ${clauses.join(' AND ')} ORDER BY id LIMIT ?`)
    .all(...args);
}

/**
 * Retrieve procedural DAG guidance and governing propositions for a playbook, skill, or proc step.
 */
export function guidance(db, rawId, { at = null, hops = 2 } = {}) {
  const id = resolveNodeId(db, rawId);
  if (!id) return { missing: rawId };
  const target = rowNode(db.prepare('SELECT * FROM nodes WHERE id = ?').get(id));
  const parentId = target.ns === 'proc' ? (target.meta?.parent_id ?? id) : id;
  const parentNode = parentId === id
    ? target
    : rowNode(db.prepare('SELECT * FROM nodes WHERE id = ?').get(parentId));

  const procRows = db.prepare(`SELECT * FROM nodes WHERE ns = 'proc'`).all().map(rowNode)
    .filter((n) => n.meta?.parent_id === parentId)
    .sort((a, b) => (a.meta?.step_index ?? 0) - (b.meta?.step_index ?? 0));

  const procIds = new Set(procRows.map((n) => n.id));
  const stepById = new Map(procRows.map((n) => [n.id, n]));
  const edges = [];
  const qOut = db.prepare(`SELECT * FROM edges WHERE derived = 0 AND src = ?`);
  for (const s of procRows) {
    for (const r of qOut.all(s.id)) {
      if (procIds.has(r.dst)) edges.push(rowEdge(r));
    }
  }

  let activeStep = target.ns === 'proc' ? target : null;
  if (!activeStep && at) {
    activeStep = procRows.find((n) => n.id === at || n.meta?.step_id === at || n.meta?.tool === at) ?? null;
  }

  // Bounded hop walk when activeStep is known
  let filteredEdges = edges;
  if (activeStep) {
    const allowedSrc = new Set([activeStep.id]);
    let frontier = [activeStep.id];
    for (let h = 0; h < hops && frontier.length; h++) {
      const next = [];
      for (const cur of frontier) {
        for (const e of edges) {
          if (e.src === cur && !allowedSrc.has(e.dst)) {
            allowedSrc.add(e.dst);
            next.push(e.dst);
          }
        }
      }
      frontier = next;
    }
    filteredEdges = edges.filter((e) => allowedSrc.has(e.src));
  }

  const propositions = rulesFor(db, parentId);
  const lines = [];
  lines.push(`Procedure: ${parentNode?.title ?? parentId} (${parentId})`);
  if (propositions.length > 0) {
    lines.push('Invariants & Rules:');
    for (const p of propositions) {
      lines.push(`- [${p.kind}:${p.meta?.severity ?? 'required'}] ${p.title}`);
    }
  }
  if (activeStep) {
    lines.push(`Active Step: [${activeStep.meta?.step_id ?? activeStep.id}] (${activeStep.kind.toUpperCase()}) ${activeStep.title}${activeStep.meta?.tool ? ` | tool: ${activeStep.meta.tool}` : ''}`);
  } else {
    lines.push(`Steps (${procRows.length}):`);
    for (const s of procRows) {
      lines.push(`- [${s.meta?.step_id ?? s.id}] (${s.kind.toUpperCase()}) ${s.title}${s.meta?.tool ? ` | tool: ${s.meta.tool}` : ''}`);
    }
  }
  lines.push('Transitions:');
  for (const e of filteredEdges) {
    const srcStep = stepById.get(e.src)?.meta?.step_id ?? e.src;
    const dstStep = stepById.get(e.dst)?.meta?.step_id ?? e.dst;
    const cond = e.attrs?.condition ? ` (Condition: ${e.attrs.condition})` : '';
    lines.push(`- [${srcStep}] -${e.rel}-> [${dstStep}]${cond}`);
    if (e.attrs?.guidance) lines.push(`  * Guidance: ${e.attrs.guidance}`);
    if (e.attrs?.pitfalls) lines.push(`  * Pitfall: ${e.attrs.pitfalls}`);
  }

  return {
    target: parentNode ?? target,
    activeStep,
    steps: procRows,
    transitions: filteredEdges,
    propositions,
    text: lines.join('\n'),
  };
}

/**
 * Retrieve active rule:* propositions governing or encoded by rawTarget (or all if omitted).
 */
export function rulesFor(db, rawTarget = null, { kind = null, includeInactive = false } = {}) {
  const statusClause = includeInactive ? '' : ` AND status = 'active'`;
  const edgeStatusClause = includeInactive ? '' : ` AND n.status = 'active'`;
  let rows;
  if (!rawTarget) {
    rows = db.prepare(`SELECT * FROM nodes WHERE ns = 'rule'${statusClause} ORDER BY id`).all().map(rowNode);
  } else {
    const id = resolveNodeId(db, rawTarget) ?? rawTarget;
    const matched = db.prepare(`
      SELECT DISTINCT n.*
      FROM nodes n
      JOIN edges e ON (
        (e.src = n.id AND e.rel = 'governs' AND e.dst = ?)
        OR (e.dst = n.id AND e.rel = 'encodes' AND e.src = ?)
      )
      WHERE n.ns = 'rule' AND e.derived = 0${edgeStatusClause}
      ORDER BY n.id
    `).all(id, id).map(rowNode);
    rows = matched;
  }
  if (kind) {
    rows = rows.filter((r) => r.kind === kind);
  }
  return rows;
}

function parseSlotSpec(rawSlot) {
  const s = String(rawSlot ?? '').trim();
  if (!s || s === '*' || s === 'any') return { theta: null, subrole: null };
  const idx = s.indexOf(':');
  if (idx === -1) return { theta: s, subrole: null };
  return { theta: s.slice(0, idx), subrole: s.slice(idx + 1) };
}

function jaccard(setA, setB) {
  if (!setA.size && !setB.size) return 0;
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function loadFacetsMap(db) {
  const map = new Map();
  if (!hasTable(db, 'node_facets')) return map;
  for (const r of db.prepare('SELECT node_id, facet FROM node_facets').all()) {
    let set = map.get(r.node_id);
    if (!set) {
      set = new Set();
      map.set(r.node_id, set);
    }
    set.add(r.facet);
  }
  return map;
}

/**
 * Query N-ary grammatical frames with optional predicate, stance, --where slot=val filters,
 * and --vary paradigmatic commutation across a target slot.
 */
export function queryFrames(db, { predicate = null, stances = null, where = [], vary = null, sourceId = null, limit = 50 } = {}) {
  if (!hasTable(db, 'frames') || !hasTable(db, 'frame_args')) {
    return { frames: [], substitutions: null };
  }

  const clauses = [];
  const params = [];
  if (predicate) {
    clauses.push('f.predicate = ?');
    params.push(predicate);
  }
  if (stances?.length) {
    clauses.push(`f.stance IN (${stances.map(() => '?').join(',')})`);
    params.push(...stances);
  }
  if (sourceId) {
    const src = resolveNodeId(db, sourceId) ?? sourceId;
    clauses.push('f.source_id = ?');
    params.push(src);
  }

  for (const cond of where) {
    const eq = String(cond ?? '').indexOf('=');
    if (eq === -1) continue;
    const rawSlot = cond.slice(0, eq).trim();
    const rawVal = cond.slice(eq + 1).trim();
    const { theta, subrole } = parseSlotSpec(rawSlot);
    const resolvedVal = resolveNodeId(db, rawVal);

    const subClauses = ['fa.frame_id = f.id'];
    if (theta) { subClauses.push('fa.theta = ?'); params.push(theta); }
    if (subrole !== null) { subClauses.push('fa.subrole = ?'); params.push(subrole); }
    if (resolvedVal) {
      subClauses.push('(fa.ref_id = ? OR LOWER(fa.lit_val) = LOWER(?))');
      params.push(resolvedVal, rawVal);
    } else {
      subClauses.push('LOWER(fa.lit_val) = LOWER(?)');
      params.push(rawVal);
    }
    clauses.push(`EXISTS (SELECT 1 FROM frame_args fa WHERE ${subClauses.join(' AND ')})`);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const frameRows = db.prepare(`
    SELECT f.id, f.predicate, f.stance, f.statement, f.source_id, f.encoded_path
    FROM frames f
    ${whereSql}
    ORDER BY f.id
    LIMIT ?
  `).all(...params, limit);

  const qArgs = db.prepare(`
    SELECT fa.theta, fa.subrole, fa.ord, fa.ref_id, fa.lit_val, n.title AS ref_title, n.kind AS ref_kind
    FROM frame_args fa
    LEFT JOIN nodes n ON n.id = fa.ref_id
    WHERE fa.frame_id = ?
    ORDER BY fa.theta, fa.subrole, fa.ord
  `);
  const qMeta = db.prepare(`
    SELECT DISTINCT f.id, f.predicate, f.stance, f.statement
    FROM frame_args fa
    JOIN frames f ON f.id = fa.frame_id
    WHERE fa.ref_id = ?
    ORDER BY f.id
  `);

  const facetsMap = loadFacetsMap(db);
  const frames = frameRows.map((fr) => ({
    ...fr,
    args: qArgs.all(fr.id).map((a) => ({
      slot: a.subrole ? `${a.theta}:${a.subrole}` : a.theta,
      theta: a.theta,
      subrole: a.subrole,
      ord: a.ord,
      ref_id: a.ref_id,
      ref_title: a.ref_title,
      ref_kind: a.ref_kind,
      lit_val: a.lit_val,
    })),
    meta_frames: qMeta.all(fr.id),
  }));

  let substitutions = null;
  if (vary) {
    const { theta, subrole } = parseSlotSpec(vary);
    substitutions = [];
    for (const fr of frames) {
      const matchedArgs = fr.args.filter((a) =>
        (!theta || a.theta === theta) && (subrole === null || a.subrole === subrole)
      );
      for (const hit of matchedArgs) {
        const fillerKey = hit.ref_id ?? hit.lit_val;
        substitutions.push({
          slot: hit.slot,
          filler_id: hit.ref_id,
          filler_title: hit.ref_title ?? hit.lit_val,
          filler_facets: hit.ref_id ? [...(facetsMap.get(hit.ref_id) ?? [])].sort() : [],
          frame_id: fr.id,
          predicate: fr.predicate,
          stance: fr.stance,
          statement: fr.statement,
          meta_frames: fr.meta_frames,
          co_args: fr.args.filter((a) => a !== hit && (a.ref_id ?? a.lit_val) !== fillerKey),
        });
      }
    }
  }

  return { frames, substitutions };
}

function buildCoArgContext(db) {
  const byNode = new Map();
  if (!hasTable(db, 'frames') || !hasTable(db, 'frame_args')) return byNode;

  const allArgs = db.prepare(`
    SELECT fa.frame_id, f.predicate, f.stance, fa.theta, fa.subrole, fa.ref_id, fa.lit_val
    FROM frame_args fa
    JOIN frames f ON f.id = fa.frame_id
  `).all();

  const argsByFrame = new Map();
  for (const a of allArgs) {
    let list = argsByFrame.get(a.frame_id);
    if (!list) { list = []; argsByFrame.set(a.frame_id, list); }
    list.push(a);
  }

  for (const [, fargs] of argsByFrame.entries()) {
    const sources = new Set(fargs.filter((a) => a.theta === 'source').map((a) => a.ref_id ?? a.lit_val));
    const targets = new Set(fargs.filter((a) => a.theta === 'target').map((a) => a.ref_id ?? a.lit_val));
    const lociSrc = new Set(fargs.filter((a) => a.theta === 'locus' && a.subrole === 'source').map((a) => a.ref_id ?? a.lit_val));
    const lociDst = new Set(fargs.filter((a) => a.theta === 'locus' && a.subrole === 'target').map((a) => a.ref_id ?? a.lit_val));
    const sigTags = [];
    if (sources.size && targets.size) {
      const disjoint = [...sources].some((s) => !targets.has(s));
      sigTags.push(disjoint ? 'cross_asset' : 'same_asset');
    }
    if (lociSrc.size && lociDst.size) {
      const disjoint = [...lociSrc].some((s) => !lociDst.has(s));
      sigTags.push(disjoint ? 'cross_locus' : 'same_locus');
    }
    const objects = fargs.filter((a) => a.theta === 'object' && a.ref_id).map((a) => a.ref_id);
    const criteria = fargs.filter((a) => a.theta === 'criterion' && a.ref_id).map((a) => a.ref_id);
    const mechs = fargs.filter((a) => a.theta === 'instrument' && a.subrole === 'mechanism' && a.ref_id).map((a) => a.ref_id);

    for (const a of fargs) {
      if (!a.ref_id) continue;
      let entry = byNode.get(a.ref_id);
      if (!entry) {
        entry = { slots: new Set(), rootSlots: new Set(), contexts: new Set() };
        byNode.set(a.ref_id, entry);
      }
      const slot = a.subrole ? `${a.theta}:${a.subrole}` : a.theta;
      entry.slots.add(slot);
      entry.rootSlots.add(a.theta);
      for (const st of sigTags) entry.contexts.add(`${slot}[${st}]`);
      for (const o of objects) if (o !== a.ref_id) entry.contexts.add(`${slot}[obj=${o}]`);
      for (const c of criteria) if (c !== a.ref_id) entry.contexts.add(`${slot}[crit=${c}]`);
      for (const m of mechs) if (m !== a.ref_id) entry.contexts.add(`${slot}[mech=${m}]`);
      entry.contexts.add(`${a.predicate}:${slot}`);
    }
  }
  return byNode;
}

/**
 * Find paradigmatic analogues of a seed node using FCA facet contrast, grammatical slot parity,
 * and co-argument structural invariants.
 */
export function findAnalogues(db, rawTarget, { facet = null, slot = null, kind = null, limit = 10 } = {}) {
  const seedId = resolveNodeId(db, rawTarget);
  if (!seedId) return { missing: rawTarget };
  const seed = rowNode(db.prepare('SELECT * FROM nodes WHERE id = ?').get(seedId));
  const facetsMap = loadFacetsMap(db);
  const coArgByNode = buildCoArgContext(db);

  const seedFacets = facetsMap.get(seedId) ?? new Set();
  const seedCtx = coArgByNode.get(seedId) ?? { slots: new Set(), rootSlots: new Set(), contexts: new Set() };

  const candidateRows = db.prepare(`
    SELECT id, ns, kind, title, status, meta_json
    FROM nodes
    WHERE id != ?
      AND ns IN ('vocab', 'concept', 'skill', 'mgmt')
      AND (status IS NULL OR status NOT IN ('retired', 'archived', 'cancelled'))
  `).all(seedId);

  const slotSpec = slot ? parseSlotSpec(slot) : null;
  const results = [];

  for (const row of candidateRows) {
    if (kind && row.kind !== kind) continue;
    // By default compare within compatible semantic categories unless explicit filter is set
    if (!kind && !facet && !slot && seed.ns === 'vocab' && row.ns !== 'vocab') continue;
    if (!kind && !facet && !slot && seed.ns === 'vocab' && seed.kind === 'repo' && row.kind !== 'repo') continue;

    const candFacets = facetsMap.get(row.id) ?? new Set();
    if (facet && !candFacets.has(facet.toLowerCase())) continue;

    const candCtx = coArgByNode.get(row.id) ?? { slots: new Set(), rootSlots: new Set(), contexts: new Set() };
    if (slotSpec) {
      const matchedSlot = [...candCtx.slots].some((s) => {
        const sp = parseSlotSpec(s);
        return (!slotSpec.theta || sp.theta === slotSpec.theta) && (slotSpec.subrole === null || sp.subrole === slotSpec.subrole);
      });
      if (!matchedSlot) continue;
    }

    const facetSim = jaccard(seedFacets, candFacets);
    const slotSim = jaccard(seedCtx.slots, candCtx.slots);
    const ctxSim = jaccard(seedCtx.contexts, candCtx.contexts);
    const score = Number((0.45 * facetSim + 0.25 * slotSim + 0.30 * ctxSim).toFixed(3));
    if (score <= 0 && !facet && !slot) continue;

    const sharedFacets = [...seedFacets].filter((x) => candFacets.has(x)).sort();
    const onlyInSeed = [...seedFacets].filter((x) => !candFacets.has(x)).sort();
    const onlyInCand = [...candFacets].filter((x) => !seedFacets.has(x)).sort();
    const sharedSlots = [...seedCtx.slots].filter((x) => candCtx.slots.has(x)).sort();

    let role = null;
    try { role = JSON.parse(row.meta_json ?? '{}').role ?? null; } catch { role = null; }

    results.push({
      id: row.id,
      kind: row.kind,
      title: row.title,
      role,
      score,
      facet_sim: Number(facetSim.toFixed(3)),
      slot_sim: Number(slotSim.toFixed(3)),
      context_sim: Number(ctxSim.toFixed(3)),
      shared_facets: sharedFacets,
      only_in_seed: onlyInSeed,
      only_in_candidate: onlyInCand,
      shared_slots: sharedSlots,
    });
  }

  results.sort((a, b) => b.score - a.score || b.shared_facets.length - a.shared_facets.length || a.id.localeCompare(b.id));
  return {
    seed: { id: seed.id, kind: seed.kind, title: seed.title, facets: [...seedFacets].sort(), slots: [...seedCtx.slots].sort() },
    analogues: results.slice(0, limit),
  };
}

/**
 * Solve proportional structural analogy A : B :: C : ? deterministically over N-ary frames
 * (with binary edge fallback).
 */
export function solveAnalogy(db, rawA, rawB, rawC, { limit = 5 } = {}) {
  const aId = resolveNodeId(db, rawA);
  const bId = resolveNodeId(db, rawB);
  const cId = resolveNodeId(db, rawC);
  if (!aId || !bId || !cId) {
    return {
      missing: [!aId ? rawA : null, !bId ? rawB : null, !cId ? rawC : null].filter(Boolean),
    };
  }

  const answers = new Map();
  if (hasTable(db, 'frames') && hasTable(db, 'frame_args')) {
    const sharedAB = db.prepare(`
      SELECT f.id AS frame_id, f.predicate, a.theta AS theta_a, a.subrole AS sub_a,
             b.theta AS theta_b, b.subrole AS sub_b
      FROM frame_args a
      JOIN frame_args b ON b.frame_id = a.frame_id
      JOIN frames f ON f.id = a.frame_id
      WHERE a.ref_id = ? AND b.ref_id = ?
        AND (a.theta != b.theta OR a.subrole != b.subrole OR a.ord != b.ord)
    `).all(aId, bId);

    const qMatchC = db.prepare(`
      SELECT f.id AS frame_id, f.predicate, f.stance, f.statement,
             d.ref_id, d.lit_val, n.title AS ref_title,
             c.subrole AS c_sub, d.subrole AS d_sub
      FROM frame_args c
      JOIN frame_args d ON d.frame_id = c.frame_id
      JOIN frames f ON f.id = c.frame_id
      LEFT JOIN nodes n ON n.id = d.ref_id
      WHERE c.ref_id = ? AND c.theta = ? AND d.theta = ?
        AND (d.ref_id IS NULL OR d.ref_id != ?)
    `);

    for (const pair of sharedAB) {
      const slotA = pair.sub_a ? `${pair.theta_a}:${pair.sub_a}` : pair.theta_a;
      const slotB = pair.sub_b ? `${pair.theta_b}:${pair.sub_b}` : pair.theta_b;
      for (const m of qMatchC.all(cId, pair.theta_a, pair.theta_b, cId)) {
        const samePred = m.predicate === pair.predicate;
        const sameSub = m.c_sub === pair.sub_a && m.d_sub === pair.sub_b;
        const confidence = samePred && sameSub ? 1.0 : sameSub ? 0.85 : 0.7;
        const ansId = m.ref_id ?? m.lit_val;
        if (!ansId) continue;
        const prev = answers.get(ansId);
        if (!prev || confidence > prev.confidence) {
          answers.set(ansId, {
            answer_id: m.ref_id,
            answer_title: m.ref_title ?? m.lit_val,
            confidence,
            predicate: m.predicate,
            stance: m.stance,
            matched_signature: `${slotA} -> ${slotB}`,
            via_frame: m.frame_id,
            statement: m.statement,
          });
        }
      }
    }
  }

  // Fallback to binary edge relation parity if no N-ary frame answer matched
  if (answers.size === 0) {
    const rels = db.prepare(`SELECT rel FROM edges WHERE src = ? AND dst = ?`).all(aId, bId).map((r) => r.rel);
    const qEdge = db.prepare(`
      SELECT e.rel, e.dst, n.title AS dst_title FROM edges e JOIN nodes n ON n.id = e.dst
      WHERE e.src = ? AND e.rel = ? AND e.dst != ?
    `);
    for (const rel of rels) {
      for (const m of qEdge.all(cId, rel, cId)) {
        if (!answers.has(m.dst)) {
          answers.set(m.dst, {
            answer_id: m.dst,
            answer_title: m.dst_title,
            confidence: 0.6,
            predicate: rel,
            stance: 'observed',
            matched_signature: `edge:${rel}`,
            via_frame: null,
            statement: null,
          });
        }
      }
    }
  }

  const ranked = [...answers.values()]
    .sort((a, b) => b.confidence - a.confidence || String(a.answer_title).localeCompare(String(b.answer_title)))
    .slice(0, limit);

  return {
    query: { a: aId, b: bId, c: cId },
    answers: ranked,
  };
}
