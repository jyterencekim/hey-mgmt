import { existsSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { repoRoot } from "./env.js"

export type SearchResult = {
  id: string
  type: string
  title: string
  path: string
  status: string | null
  priority: string | null
  owner: string | null
  updated_at: string
}

let cachedMtime = 0
let cachedItems: SearchResult[] = []

function getItems(): SearchResult[] {
  const manifestPath = join(repoRoot, "index", "manifest.jsonl")
  if (!existsSync(manifestPath)) return []
  const mtime = statSync(manifestPath).mtimeMs
  if (mtime !== cachedMtime) {
    const lines = readFileSync(manifestPath, "utf8").split("\n").filter(Boolean)
    const parsed: SearchResult[] = []
    for (const line of lines) {
      try {
        const row = JSON.parse(line) as Partial<SearchResult>
        if (row.id && row.type && row.path) {
          parsed.push({
            id: row.id,
            type: row.type,
            title: row.title ?? row.id,
            path: row.path,
            status: row.status ?? null,
            priority: row.priority ?? null,
            owner: row.owner ?? null,
            updated_at: row.updated_at ?? "",
          })
        }
      } catch {
        // skip malformed line
      }
    }
    parsed.sort((a, b) => {
      if (a.updated_at !== b.updated_at) return b.updated_at.localeCompare(a.updated_at)
      const pa = TYPE_PRIORITY[a.type] ?? 99
      const pb = TYPE_PRIORITY[b.type] ?? 99
      return pa - pb
    })
    cachedItems = parsed
    cachedMtime = mtime
  }
  return cachedItems
}

const TYPE_PRIORITY: Record<string, number> = {
  task: 0,
  decision: 1,
  initiative: 2,
  note: 3,
  playbook: 4,
  meeting: 5,
}

export function searchItems(query: string, limit = 20): SearchResult[] {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return []
  const max = Math.max(1, Math.min(100, limit))
  const out: SearchResult[] = []
  for (const item of getItems()) {
    if (item.title.toLowerCase().includes(trimmed) || item.id.toLowerCase().includes(trimmed)) {
      out.push(item)
      if (out.length >= max) break
    }
  }
  return out
}
