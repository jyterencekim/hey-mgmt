import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { loadAll } from "@/lib/manifest"
import { repoRoot } from "@/lib/repo"
import type { ManifestEntry } from "@/lib/types"
import type { GraphEdge, GraphNode } from "@/components/islands/TaskGraph/types"

const PROJECTION_TYPES = new Set(["task", "initiative", "decision", "note", "meeting", "playbook", "goal"])
const VALID_PRIORITIES = new Set(["do", "plan", "routine", "drop"])

function normalizePriority(val: unknown): GraphNode["priority"] {
  return typeof val === "string" && VALID_PRIORITIES.has(val) ? (val as GraphNode["priority"]) : null
}

function fromSqlite(dbPath: string): { nodes: GraphNode[]; edges: GraphEdge[] } | null {
  if (!existsSync(dbPath)) return null
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const nodeRows = db
      .prepare("SELECT id, ns, kind, title, status, owner, meta_json FROM nodes WHERE ns = 'mgmt'")
      .all() as Array<{
      id: string
      ns: string
      kind: string
      title: string | null
      status: string | null
      owner: string | null
      meta_json: string | null
    }>

    const nodes: GraphNode[] = []
    const known = new Set<string>()
    for (const r of nodeRows) {
      if (!PROJECTION_TYPES.has(r.kind)) continue
      const id = r.id.slice("mgmt:".length)
      let meta: Record<string, unknown> = {}
      if (r.meta_json) {
        try {
          meta = JSON.parse(r.meta_json) as Record<string, unknown>
        } catch {
          meta = {}
        }
      }
      known.add(id)
      nodes.push({
        id,
        title: r.title || id,
        type: r.kind,
        status: r.status ?? null,
        priority: normalizePriority(meta.priority),
        owner: r.owner ?? null,
        iteration: typeof meta.iteration === "string" ? meta.iteration : null,
        area: typeof meta.area === "string" ? meta.area : null,
      })
    }

    const edgeRows = db.prepare("SELECT src, rel, dst FROM edges WHERE derived = 0").all() as Array<{
      src: string
      rel: string
      dst: string
    }>
    const edges: GraphEdge[] = []
    for (const e of edgeRows) {
      if (!e.src.startsWith("mgmt:") || !e.dst.startsWith("mgmt:")) continue
      const source = e.src.slice("mgmt:".length)
      const target = e.dst.slice("mgmt:".length)
      if (known.has(source) && known.has(target)) {
        edges.push({ source, target, type: e.rel })
      }
    }
    return { nodes, edges }
  } catch {
    return null
  } finally {
    db?.close()
  }
}

/**
 * Reads every mgmt artifact type and authored edge from a KG JSONL projection.
 */
function fromProjection(path: string): { nodes: GraphNode[]; edges: GraphEdge[] } | null {
  if (!existsSync(path)) return null
  try {
    const lines = readFileSync(path, "utf8").split("\n").filter(Boolean)
    const nodes: GraphNode[] = []
    const known = new Set<string>()
    const edges: GraphEdge[] = []
    for (const line of lines) {
      const r = JSON.parse(line)
      if (r.record === "node" && r.ns === "mgmt" && PROJECTION_TYPES.has(r.kind)) {
        const id = String(r.id).slice("mgmt:".length)
        known.add(id)
        nodes.push({
          id,
          title: r.title,
          type: r.kind,
          status: r.status ?? null,
          priority: normalizePriority(r.meta?.priority),
          owner: r.owner ?? null,
          iteration: r.meta?.iteration ?? null,
          area: r.meta?.area ?? null,
        })
      }
    }
    for (const line of lines) {
      const r = JSON.parse(line)
      if (r.record !== "edge" || r.derived) continue
      const s = String(r.src), t = String(r.dst)
      if (!s.startsWith("mgmt:") || !t.startsWith("mgmt:")) continue
      const source = s.slice(5), target = t.slice(5)
      if (known.has(source) && known.has(target)) edges.push({ source, target, type: r.rel })
    }
    return { nodes, edges }
  } catch {
    return null
  }
}

export async function GET() {
  const projection =
    (process.env.KG_GRAPH_JSONL ? fromProjection(process.env.KG_GRAPH_JSONL) : null) ??
    fromSqlite(resolve(repoRoot, ".kg/graph.sqlite")) ??
    fromProjection(resolve(repoRoot, ".kg/graph.jsonl"))
  if (projection) {
    return new Response(JSON.stringify(projection), { headers: { "Content-Type": "application/json" } })
  }
  const entries = loadAll()
  const known = new Set(entries.map((e) => e.id))

  const nodes: GraphNode[] = entries
    .filter((e) => e.type === "task" || e.type === "initiative")
    .map((e: ManifestEntry) => ({
      id: e.id,
      title: e.title,
      type: e.type,
      status: e.status,
      priority: e.priority,
      owner: e.owner,
      iteration: e.iteration,
      area: e.area,
    }))

  const edges: GraphEdge[] = []
  for (const entry of entries) {
    if (entry.type !== "task" && entry.type !== "initiative") continue
    for (const relation of entry.relations_out ?? []) {
      if (!known.has(relation.target)) continue
      edges.push({
        source: entry.id,
        target: relation.target,
        type: relation.type,
      })
    }
  }

  return new Response(JSON.stringify({ nodes, edges }), {
    headers: { "Content-Type": "application/json" },
  })
}
