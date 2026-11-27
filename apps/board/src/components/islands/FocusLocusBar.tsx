import { useEffect, useState } from "react"
import type { BothPlanesFocusView } from "@/lib/focus"

interface Props {
  member: string
  initialData: BothPlanesFocusView
}

export default function FocusLocusBar({ member, initialData }: Props) {
  const [data, setData] = useState<BothPlanesFocusView>(initialData)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const refresh = () => {
      fetch(`/api/focus/${encodeURIComponent(member)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((res) => {
          if (res?.ok && res.planes) {
            setData(res as BothPlanesFocusView)
          }
        })
        .catch(() => {
          // Offline / static preview fallback: keep initialData
        })
    }

    const onFocusChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ data?: BothPlanesFocusView }>).detail
      if (detail?.data?.planes) {
        setData(detail.data)
      } else {
        refresh()
      }
    }

    window.addEventListener("board:focus-changed", onFocusChanged)
    window.addEventListener("board:action-complete", refresh)
    return () => {
      window.removeEventListener("board:focus-changed", onFocusChanged)
      window.removeEventListener("board:action-complete", refresh)
    }
  }, [member])

  const plane = data.active_plane ?? "work"
  const view = data.planes?.[plane] ?? data.planes?.work
  if (!view) return null

  const otherPlane = plane === "work" ? "inbox" : "work"
  const otherView = data.planes?.[otherPlane]

  async function handleAscend() {
    if (busy || view.depth === 0) return
    setBusy(true)
    try {
      const res = await fetch("/api/focus/ascend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member, plane }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        stdout?: string
      }
      if (res.ok && json.ok && json.stdout) {
        const parsed = JSON.parse(json.stdout) as { view?: BothPlanesFocusView["planes"]["work"] }
        if (parsed.view) {
          window.dispatchEvent(new CustomEvent("board:focus-changed"))
        }
      }
    } finally {
      setBusy(false)
    }
  }

  const mapSummary =
    view.structural_lineage.length > 0
      ? view.structural_lineage.map((n) => n.title).join(" → ")
      : "Root"

  const driftBadge =
    view.drift.status === "detour"
      ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
      : view.drift.status === "aligned"
        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
        : "bg-muted text-muted-foreground border-border"

  return (
    <div
      data-focus-locus-bar
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/60 px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <a
          href={`/me/${member}/?view=${plane === "inbox" ? "inbox" : "tasks"}`}
          className="shrink-0 rounded border border-border bg-muted px-2 py-0.5 font-mono font-semibold uppercase text-foreground hover:bg-accent"
        >
          {plane} {view.active_slots.length}/{view.breadth_limit}
        </a>
        <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono ${driftBadge}`}>
          {view.drift.status === "detour"
            ? `detour d${view.depth}`
            : view.drift.status === "aligned"
              ? `aligned d${view.depth}`
              : "root"}
        </span>
        {view.staleness?.is_stale && (
          <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-amber-300">
            stale {view.staleness.stale_hours}h
          </span>
        )}
        <span className="truncate text-muted-foreground" title={mapSummary}>
          {mapSummary}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {view.depth > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={handleAscend}
            className="rounded border border-border bg-background px-2 py-0.5 text-foreground hover:bg-muted disabled:opacity-50"
          >
            ↑ Ascend
          </button>
        )}
        {otherView && (
          <a
            href={`/me/${member}/?view=${otherPlane === "inbox" ? "inbox" : "tasks"}`}
            className="text-muted-foreground hover:text-foreground"
          >
            {otherPlane.toUpperCase()} {otherView.active_slots.length}/{otherView.breadth_limit}
            {otherView.folded_shelf.count > 0 ? ` (${otherView.folded_shelf.count} folded)` : ""}
          </a>
        )}
      </div>
    </div>
  )
}
