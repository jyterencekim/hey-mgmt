// Standalone web server for KG Studio (/graph/) and KG Cosmos 3D (/graph/cosmos/).
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { build } from './build.mjs';
import {
  findAnalogues,
  openDb,
  queryFrames,
  resolveNodeId,
  rulesFor,
  solveAnalogy,
} from './query.mjs';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
};

function normalizeId(id, ns) {
  return ns === 'mgmt' && id.startsWith('mgmt:') ? id.slice(5) : id;
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function hasTable(db, name) {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function extractMarkdownExcerpt(mgmtRoot, repoPath) {
  const candidates = [
    resolve(mgmtRoot, repoPath),
    join(mgmtRoot, 'content/tasks', `${repoPath}.md`),
    join(mgmtRoot, 'content/notes', `${repoPath}.md`),
    join(mgmtRoot, 'content/decisions', `${repoPath}.md`),
    join(mgmtRoot, 'content/initiatives', `${repoPath}.md`),
    join(mgmtRoot, 'content/playbooks', `${repoPath}.md`),
    join(mgmtRoot, 'content/meetings', `${repoPath}.md`),
    join(mgmtRoot, 'content/goals', `${repoPath}.md`),
  ];
  for (const fullPath of candidates) {
    if (!fullPath.startsWith(mgmtRoot) || !existsSync(fullPath)) continue;
    try {
      const text = readFileSync(fullPath, 'utf8');
      const body = text.startsWith('---')
        ? text.replace(/^---[\s\S]*?\n---\n?/, '').trim()
        : text.trim();
      return {
        excerpt: body.slice(0, 1000),
        filePath: fullPath.slice(mgmtRoot.length + 1),
      };
    } catch {
      continue;
    }
  }
  return { excerpt: '', filePath: null };
}

function buildGraphPayload(db, includeExt) {
  const nodeRows = db.prepare(`
    SELECT id, ns, kind, memory, title, status, owner, tags_json, created_at, updated_at, source, meta_json
    FROM nodes
    WHERE status IS NULL OR status != 'retired'
  `).all();

  const edgeRows = db.prepare(`
    SELECT src, rel, dst, origin, strength, attrs_json
    FROM edges
    WHERE derived = 0
  `).all();

  const builtAtRow = db.prepare(`SELECT value FROM build_meta WHERE key = 'built_at'`).get();

  const facetsMap = new Map();
  if (hasTable(db, 'node_facets')) {
    for (const r of db.prepare(`SELECT node_id, facet FROM node_facets ORDER BY node_id, facet`).all()) {
      let list = facetsMap.get(r.node_id);
      if (!list) {
        list = [];
        facetsMap.set(r.node_id, list);
      }
      list.push(r.facet);
    }
  }

  const ruleCountByParent = new Map();
  const stepCountByParent = new Map();
  const frameCountByParent = new Map();
  const governingRuleCountByTarget = new Map();

  for (const row of nodeRows) {
    if (row.ns !== 'rule' && row.ns !== 'proc' && row.ns !== 'frame') continue;
    const meta = parseJsonSafe(row.meta_json, {});
    const pid = typeof meta.parent_id === 'string' ? meta.parent_id : null;
    if (!pid) continue;
    if (row.ns === 'rule') ruleCountByParent.set(pid, (ruleCountByParent.get(pid) ?? 0) + 1);
    if (row.ns === 'proc') stepCountByParent.set(pid, (stepCountByParent.get(pid) ?? 0) + 1);
    if (row.ns === 'frame') frameCountByParent.set(pid, (frameCountByParent.get(pid) ?? 0) + 1);
  }

  for (const er of edgeRows) {
    if (er.rel === 'governs' && er.src.startsWith('rule:')) {
      governingRuleCountByTarget.set(er.dst, (governingRuleCountByTarget.get(er.dst) ?? 0) + 1);
    }
  }

  const idToNorm = new Map();
  const included = new Set();
  const nsCounts = {};
  const kindCounts = {};
  const nodes = [];

  for (const row of nodeRows) {
    if (!includeExt && row.ns === 'ext') continue;
    const normId = normalizeId(row.id, row.ns);
    idToNorm.set(row.id, normId);
    included.add(normId);

    const meta = parseJsonSafe(row.meta_json, {});
    const tags = parseJsonSafe(row.tags_json, []);
    const parentRaw = typeof meta.parent_id === 'string' ? meta.parent_id : null;
    const parentId = parentRaw ? (parentRaw.startsWith('mgmt:') ? parentRaw.slice(5) : parentRaw) : null;
    const hasChangeContract = Boolean(
      meta.x_change_contract || meta.change_contract || (Array.isArray(tags) && tags.includes('ChangeContract'))
    );

    nsCounts[row.ns] = (nsCounts[row.ns] ?? 0) + 1;
    kindCounts[row.kind] = (kindCounts[row.kind] ?? 0) + 1;

    nodes.push({
      id: normId,
      rawId: row.id,
      ns: row.ns,
      kind: row.kind,
      type: row.kind,
      memory: row.memory ?? undefined,
      title: row.title || normId,
      status: row.status ?? null,
      owner: row.owner ?? null,
      tags,
      project: typeof meta.project === 'string' ? meta.project : null,
      area: typeof meta.area === 'string' ? meta.area : null,
      priority: typeof meta.priority === 'string' ? meta.priority : null,
      iteration: typeof meta.iteration === 'string' ? meta.iteration : null,
      parentId,
      ruleCount: ruleCountByParent.get(row.id) ?? 0,
      stepCount: stepCountByParent.get(row.id) ?? 0,
      frameCount: frameCountByParent.get(row.id) ?? 0,
      governingRuleCount: governingRuleCountByTarget.get(row.id) ?? 0,
      facets: facetsMap.get(row.id) ?? [],
      predicate: typeof meta.predicate === 'string' ? meta.predicate : null,
      stance: typeof meta.stance === 'string' ? meta.stance : null,
      role: typeof meta.role === 'string' ? meta.role : null,
      hasChangeContract,
      updated_at: row.updated_at ?? row.created_at ?? null,
      source: row.source ?? null,
      openable: row.ns === 'mgmt',
    });
  }

  const edges = [];
  for (const row of edgeRows) {
    const srcNorm = idToNorm.get(row.src);
    const dstNorm = idToNorm.get(row.dst);
    if (!srcNorm || !dstNorm) continue;
    if (!included.has(srcNorm) || !included.has(dstNorm)) continue;
    const attrs = parseJsonSafe(row.attrs_json, {});
    const theta = typeof attrs.theta === 'string' ? attrs.theta : null;
    const role =
      Array.isArray(attrs.roles) && attrs.roles.length > 0
        ? attrs.roles.map(String).join(', ')
        : typeof attrs.subrole === 'string' && attrs.subrole && theta
          ? `${theta}:${attrs.subrole}`
          : theta ?? (typeof attrs.condition === 'string' ? attrs.condition : null);
    edges.push({
      source: srcNorm,
      target: dstNorm,
      type: row.rel,
      origin: row.origin ?? 'authored',
      strength: typeof row.strength === 'number' ? row.strength : 1,
      theta,
      role,
    });
  }

  return {
    nodes,
    edges,
    built_at: builtAtRow?.value ?? null,
    stats: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      namespaces: nsCounts,
      kinds: kindCounts,
    },
  };
}

function buildNodeDetailPayload(db, mgmtRoot, rawParam) {
  const resolved = resolveNodeId(db, rawParam) ?? (rawParam.includes(':') ? rawParam : `mgmt:${rawParam}`);
  const nodeRow = db.prepare(`SELECT * FROM nodes WHERE id = ?`).get(resolved);
  if (!nodeRow) return null;

  const meta = parseJsonSafe(nodeRow.meta_json, {});
  const tags = parseJsonSafe(nodeRow.tags_json, []);
  const normId = normalizeId(nodeRow.id, nodeRow.ns);

  const outgoingRows = db.prepare(`
    SELECT e.rel, e.dst, e.origin, n.ns, n.kind, n.title, n.status
    FROM edges e LEFT JOIN nodes n ON n.id = e.dst
    WHERE e.src = ?
  `).all(nodeRow.id);

  const incomingRows = db.prepare(`
    SELECT e.rel, e.src, e.origin, n.ns, n.kind, n.title, n.status
    FROM edges e LEFT JOIN nodes n ON n.id = e.src
    WHERE e.dst = ?
  `).all(nodeRow.id);

  const docSource =
    (typeof nodeRow.source === 'string' && nodeRow.source) ||
    (typeof meta.path === 'string' && meta.path) ||
    (nodeRow.ns === 'mgmt' ? normId : '');
  const { excerpt, filePath } = docSource ? extractMarkdownExcerpt(mgmtRoot, docSource) : { excerpt: '', filePath: null };

  const parentRawId =
    (nodeRow.ns === 'proc' || nodeRow.ns === 'rule' || nodeRow.ns === 'frame') && typeof meta.parent_id === 'string'
      ? meta.parent_id
      : nodeRow.id;

  const propRows = rulesFor(db, parentRawId);
  const govStmt = db.prepare(`SELECT dst FROM edges WHERE derived = 0 AND src = ? AND rel = 'governs'`);
  const propositions = propRows.map((pr) => {
    const pMeta = pr.meta ?? {};
    const govs = govStmt.all(pr.id).map((g) => (g.dst.startsWith('mgmt:') ? g.dst.slice(5) : g.dst));
    const srcNodeRaw = typeof pMeta.parent_id === 'string' ? pMeta.parent_id : parentRawId;
    return {
      id: pr.id,
      rawId: pr.id,
      kind: pr.kind,
      statement: pr.title,
      severity: typeof pMeta.severity === 'string' ? pMeta.severity : 'required',
      when: typeof pMeta.when === 'string' ? pMeta.when : null,
      mustNot: typeof pMeta.must_not === 'string' ? pMeta.must_not : null,
      verify: typeof pMeta.verify === 'string' ? pMeta.verify : null,
      governs: govs,
      sourceNodeId: srcNodeRaw.startsWith('mgmt:') ? srcNodeRaw.slice(5) : srcNodeRaw,
    };
  });

  const procRows = db.prepare(`SELECT id, kind, title, meta_json FROM nodes WHERE ns = 'proc'`).all()
    .map((r) => ({ row: r, pMeta: parseJsonSafe(r.meta_json, {}) }))
    .filter(({ pMeta }) => pMeta.parent_id === parentRawId)
    .sort((a, b) => Number(a.pMeta.step_index ?? 0) - Number(b.pMeta.step_index ?? 0));

  let procedure = null;
  if (procRows.length > 0) {
    const stepIds = new Set(procRows.map((s) => s.row.id));
    const edgeStmt = db.prepare(`SELECT src, rel, dst, attrs_json FROM edges WHERE derived = 0 AND src = ?`);
    const transitions = [];
    for (const s of procRows) {
      for (const er of edgeStmt.all(s.row.id)) {
        if (!stepIds.has(er.dst)) continue;
        const attrs = parseJsonSafe(er.attrs_json, {});
        transitions.push({
          src: er.src,
          dst: er.dst,
          rel: er.rel,
          condition: typeof attrs.condition === 'string' ? attrs.condition : null,
          guidance: typeof attrs.guidance === 'string' ? attrs.guidance : null,
          pitfalls: typeof attrs.pitfalls === 'string' ? attrs.pitfalls : null,
        });
      }
    }
    procedure = {
      parentId: parentRawId.startsWith('mgmt:') ? parentRawId.slice(5) : parentRawId,
      cyclePolicy: typeof procRows[0].pMeta.cycle_policy === 'string' ? procRows[0].pMeta.cycle_policy : 'acyclic',
      steps: procRows.map(({ row: sr, pMeta }) => ({
        id: sr.id,
        stepId: typeof pMeta.step_id === 'string' ? pMeta.step_id : sr.id,
        kind: sr.kind,
        title: sr.title,
        tool: typeof pMeta.tool === 'string' ? pMeta.tool : null,
      })),
      transitions,
    };
  }

  const facets = hasTable(db, 'node_facets')
    ? db.prepare(`SELECT facet FROM node_facets WHERE node_id = ? ORDER BY facet`).all(nodeRow.id).map((r) => r.facet)
    : [];

  const qFrames = queryFrames(db, { sourceId: parentRawId, limit: 100 }).frames;
  const argFrames = queryFrames(db, { where: [`*=${nodeRow.id}`], limit: 100 }).frames;
  const frameById = new Map();
  for (const fr of [...qFrames, ...argFrames]) frameById.set(fr.id, fr);
  const frames = [...frameById.values()].map((fr) => ({
    id: fr.id,
    predicate: fr.predicate,
    stance: fr.stance,
    statement: fr.statement,
    sourceNodeId: normalizeId(fr.source_id),
    args: fr.args.map((a) => ({
      slot: a.slot,
      theta: a.theta,
      subrole: a.subrole,
      ord: a.ord,
      refId: a.ref_id ? normalizeId(a.ref_id) : null,
      rawRefId: a.ref_id ?? null,
      refTitle: a.ref_title ?? null,
      refKind: a.ref_kind ?? null,
      litVal: a.lit_val ?? null,
    })),
    metaFrames: fr.meta_frames ?? [],
  }));

  const anRes = findAnalogues(db, nodeRow.id, { limit: 8 });
  const analogues = (anRes.analogues ?? []).map((a) => ({
    id: normalizeId(a.id),
    rawId: a.id,
    kind: a.kind,
    title: a.title,
    role: a.role ?? null,
    score: a.score,
    facetSim: a.facet_sim,
    slotSim: a.slot_sim,
    contextSim: a.context_sim,
    sharedFacets: a.shared_facets,
    onlyInSeed: a.only_in_seed,
    onlyInCandidate: a.only_in_candidate,
    sharedSlots: a.shared_slots,
  }));

  return {
    node: {
      id: normId,
      rawId: nodeRow.id,
      ns: nodeRow.ns,
      kind: nodeRow.kind,
      type: nodeRow.kind,
      title: nodeRow.title || normId,
      status: nodeRow.status ?? 'unknown',
      owner: nodeRow.owner ?? '',
      tags,
      facets,
      role: typeof meta.role === 'string' ? meta.role : null,
      created_at: nodeRow.created_at,
      updated_at: nodeRow.updated_at,
      source: nodeRow.source,
      filePath,
      meta,
      excerpt,
    },
    encoded: {
      propositions,
      procedure,
      frames,
    },
    analogues,
    outgoing: outgoingRows.map((r) => ({
      relation: r.rel,
      id: normalizeId(r.dst, r.ns ?? ''),
      rawId: r.dst,
      ns: r.ns ?? 'unknown',
      kind: r.kind ?? 'unknown',
      title: r.title ?? r.dst,
      status: r.status ?? 'unknown',
      origin: r.origin ?? 'authored',
    })),
    incoming: incomingRows.map((r) => ({
      relation: r.rel,
      id: normalizeId(r.src, r.ns ?? ''),
      rawId: r.src,
      ns: r.ns ?? 'unknown',
      kind: r.kind ?? 'unknown',
      title: r.title ?? r.src,
      status: r.status ?? 'unknown',
      origin: r.origin ?? 'authored',
    })),
  };
}

export function createKgWebServer(cfg, { distDir = join(cfg.mgmtRoot, 'apps/board/dist') } = {}) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(url.pathname);

    if (req.method === 'GET' && pathname === '/api/kg/graph') {
      const db = openDb(cfg.dbPath);
      try {
        const includeExt = url.searchParams.get('ext') === '1';
        return sendJson(res, 200, buildGraphPayload(db, includeExt));
      } finally {
        db.close();
      }
    }

    if (req.method === 'GET' && pathname.startsWith('/api/kg/node/')) {
      const id = pathname.slice('/api/kg/node/'.length);
      const db = openDb(cfg.dbPath);
      try {
        const detail = buildNodeDetailPayload(db, cfg.mgmtRoot, id);
        if (!detail) return sendJson(res, 404, { error: `Node not found: ${id}` });
        return sendJson(res, 200, detail);
      } finally {
        db.close();
      }
    }

    if (req.method === 'GET' && pathname === '/api/kg/analogy') {
      const a = url.searchParams.get('a')?.trim() ?? '';
      const b = url.searchParams.get('b')?.trim() ?? '';
      const c = url.searchParams.get('c')?.trim() ?? '';
      if (!a || !b || !c) return sendJson(res, 400, { error: 'Query params a, b, and c are required.' });
      const db = openDb(cfg.dbPath);
      try {
        const raw = solveAnalogy(db, a, b, c, 6);
        return sendJson(res, 200, {
          ...raw,
          answers: (raw.answers ?? []).map((ans) => ({
            answerId: ans.answer_id ? normalizeId(ans.answer_id) : null,
            rawAnswerId: ans.answer_id ?? null,
            answerTitle: ans.answer_title,
            confidence: ans.confidence,
            predicate: ans.predicate,
            stance: ans.stance,
            matchedSignature: ans.matched_signature,
            viaFrame: ans.via_frame,
            statement: ans.statement,
          })),
        });
      } finally {
        db.close();
      }
    }

    if (req.method === 'POST' && pathname === '/api/kg/rebuild') {
      try {
        const resBuild = build(cfg);
        return sendJson(res, 200, { ok: true, stats: resBuild.stats ?? {} });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (!existsSync(distDir)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Board dist not built yet. Run: pnpm --dir apps/board build');
      return;
    }

    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidates = [
      resolve(distDir, relPath),
      resolve(distDir, relPath, 'index.html'),
      resolve(distDir, `${relPath}.html`),
    ];
    let targetFile = null;
    for (const c of candidates) {
      if (!c.startsWith(resolve(distDir))) continue;
      if (existsSync(c) && statSync(c).isFile()) {
        targetFile = c;
        break;
      }
    }
    if (!targetFile) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Not found: ${pathname}`);
      return;
    }

    const ext = extname(targetFile).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
    res.end(readFileSync(targetFile));
  });

  return server;
}

export async function startKgWebServer(cfg, { port = 4390, defaultPath = '/graph/cosmos/', open = false, staticOnly = false } = {}) {
  const distDir = join(cfg.mgmtRoot, 'apps/board/dist');
  const boardDir = join(cfg.mgmtRoot, 'apps/board');

  if (staticOnly) {
    if (!existsSync(join(distDir, 'graph/cosmos/index.html'))) {
      throw new Error('apps/board/dist/graph/cosmos/index.html not found. Run: pnpm --dir apps/board build');
    }
    const server = createKgWebServer(cfg, { distDir });
    await new Promise((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(port, '127.0.0.1', resolveListen);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const cosmosUrl = `${baseUrl}${defaultPath}`;
    console.log(`KG Web Explorer running (static):`);
    console.log(`  Cosmos 3D : ${baseUrl}/graph/cosmos/`);
    console.log(`  Studio 2D : ${baseUrl}/graph/`);
    if (open && process.platform === 'darwin') {
      execFile('open', [cosmosUrl], () => {});
    }
    return { server, baseUrl, cosmosUrl };
  }

  // Start live SQLite API server on an ephemeral port, then launch Astro dev wired to it.
  const apiServer = createKgWebServer(cfg, { distDir });
  await new Promise((resolveListen, rejectListen) => {
    apiServer.once('error', rejectListen);
    apiServer.listen(0, '127.0.0.1', resolveListen);
  });
  const apiPort = apiServer.address().port;
  const apiUrl = `http://127.0.0.1:${apiPort}`;

  const env = { ...process.env, HEY_API_URL: apiUrl };
  delete env.HEY_DESKTOP_TOKEN;
  delete env.HEY_BOARD_ORIGIN;

  const child = spawn(
    'pnpm',
    ['--dir', boardDir, 'exec', 'astro', 'dev', '--host', '127.0.0.1', '--port', String(port)],
    { env, stdio: 'inherit' }
  );

  const cleanup = () => {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    try { apiServer.close(); } catch { /* ignore */ }
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  const baseUrl = `http://127.0.0.1:${port}`;
  const cosmosUrl = `${baseUrl}${defaultPath}`;
  console.log(`KG Web Explorer launching on ${baseUrl} (API: ${apiUrl})`);
  console.log(`  Cosmos 3D : ${baseUrl}/graph/cosmos/`);
  console.log(`  Studio 2D : ${baseUrl}/graph/`);
  if (open && process.platform === 'darwin') {
    setTimeout(() => execFile('open', [cosmosUrl], () => {}), 1800);
  }
  return { server: apiServer, child, baseUrl, cosmosUrl };
}
