import { useEffect, useState } from "react"
import type { BothPlanesFocusView } from "@/lib/focus"

interface Props {
  member: string
  initialData: BothPlanesFocusView
}

export default function FocusLocusBar({ member, initialData }: Props) {
  const [data, setData] = useState<BothPlanesFocusView>(initialData)
  const [busy, setBusy] = useState(false)

  const plane = data.active_plane ?? "work"
  const view = data.planes?.[plane] ?? data.planes?.work
  const otherPlane = plane === "work" ? "inbox" : "work"
  const otherView = data.planes?.[otherPlane]

  const mapSummary =
    view && view.structural_lineage.length > 0
      ? view.structural_lineage.map((n) => n.title).join(" → ")
      : "Root"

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

    const onRemoteAscend = () => {
      void handleAscend(false)
    }

    window.addEventListener("board:focus-changed", onFocusChanged)
    window.addEventListener("board:action-complete", refresh)
    window.addEventListener("board:focus-ascend", onRemoteAscend)
    return () => {
      window.removeEventListener("board:focus-changed", onFocusChanged)
      window.removeEventListener("board:action-complete", refresh)
      window.removeEventListener("board:focus-ascend", onRemoteAscend)
    }
  }, [member, plane, view?.depth])

  useEffect(() => {
    if (!view) return
    const inboxPlane = data.planes?.inbox
    const inboxOpen = inboxPlane
      ? inboxPlane.active_slots.length + inboxPlane.folded_shelf.leaf_count
      : 0
    window.dispatchEvent(
      new CustomEvent("board:focus-summary", {
        detail: {
          member,
          plane,
          depth: view.depth,
          breadth: view.breadth_limit,
          activeSlots: view.active_slots.map((s) => ({
            slot: s.slot,
            id: s.id,
            title: s.title,
          })),
          drift: view.drift.status,
          mapLabel: mapSummary,
          urgentCount:
            view.preemption_alerts.length +
            (otherView?.preemption_alerts.length ?? 0),
          inboxOpen,
        },
      })
    )
  }, [data, member, plane, view, otherView, mapSummary])

  if (!view) return null

  async function handleAscend(toRoot = false) {
    if (busy || !view || view.depth === 0) return
    setBusy(true)
    try {
      const res = await fetch("/api/focus/ascend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          member,
          plane,
          ...(toRoot ? { to: "root" } : {}),
        }),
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

  async function handleSwitchPlane(nextPlane: "work" | "inbox") {
    if (busy || nextPlane === plane) return
    setBusy(true)
    try {
      const res = await fetch("/api/focus/plane", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member, plane: nextPlane }),
      })
      if (res.ok) {
        window.dispatchEvent(new CustomEvent("board:focus-changed"))
      }
    } finally {
      setBusy(false)
    }
  }

  const driftBadge =
    view.drift.status === "detour"
      ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
      : view.drift.status === "aligned"
        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
        : "bg-muted text-muted-foreground border-border"

  const graphHref = view.focus_node_id
    ? `/graph/?focus=${encodeURIComponent(view.focus_node_id)}`
    : "/graph/"

  return (
    <div
      data-focus-locus-bar
      className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card/60 px-3 py-2 text-xs"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <div className="inline-flex rounded border border-border bg-background/60 p-0.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleSwitchPlane("work")}
            className={`rounded px-2 py-0.5 font-mono font-semibold uppercase transition-colors ${
              plane === "work"
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            WORK {data.planes.work.active_slots.length}/{data.planes.work.breadth_limit}
            {data.planes.work.preemption_alerts.length > 0 ? " !" : ""}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleSwitchPlane("inbox")}
            className={`rounded px-2 py-0.5 font-mono font-semibold uppercase transition-colors ${
              plane === "inbox"
                ? "bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            INBOX {data.planes.inbox.active_slots.length}/{data.planes.inbox.breadth_limit}
            {data.planes.inbox.preemption_alerts.length > 0 ? " !" : ""}
          </button>
        </div>

        <span className={`shrink-0 rounded border px-1.5 py-0.5 font-mono ${driftBadge}`}>
          {view.drift.status === "detour"
            ? `detour +${view.drift.detour_hops}`
            : view.drift.status === "aligned"
              ? `aligned d${view.depth}`
              : "root"}
        </span>

        {view.staleness?.is_stale && (
          <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-amber-300">
            stale {view.staleness.stale_hours}h
          </span>
        )}

        {data.cognitive_load?.dual_plane_overload && (
          <span
            className="shrink-0 rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-muted-foreground"
            title="Both work and inbox planes hold active slots simultaneously"
          >
            dual-plane {data.cognitive_load.combined_active}
          </span>
        )}

        <a
          href={`/me/${member}/?view=${plane === "inbox" ? "inbox" : "tasks"}`}
          className="min-w-0 truncate text-muted-foreground hover:text-foreground"
          title={mapSummary}
        >
          {mapSummary}
        </a>

        {view.parallel_slots && view.parallel_slots.length > 0 && (
          <span
            className="hidden max-w-[200px] truncate rounded border border-border bg-background/50 px-1.5 py-0.5 text-[11px] text-muted-foreground xl:inline-block"
            title={view.parallel_slots[0].title}
          >
            ∥ Slot {view.parallel_slots[0].slot}: {view.parallel_slots[0].title}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {view.depth > 0 && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleAscend(false)}
              className="rounded border border-border bg-background px-2 py-0.5 text-foreground hover:bg-muted disabled:opacity-50"
            >
              ↑ Ascend
            </button>
            {view.depth >= 2 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleAscend(true)}
                className="rounded border border-border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                ↑ Root
              </button>
            )}
          </>
        )}
        <a
          href={graphHref}
          className="rounded border border-border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          title="Locate active focus node on the full Graph"
        >
          ↗ Map
        </a>
      </div>
    </div>
  )
}
