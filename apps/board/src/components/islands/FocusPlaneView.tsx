import { useEffect, useState } from "react"
import type {
  FocusCandidate,
  FocusPlaneView,
  FocusSuggestion,
} from "@/lib/focus"

interface Props {
  member: string
  plane: "work" | "inbox"
  initialView: FocusPlaneView
  listContainerSelector?: string
}

function itemHref(item: FocusCandidate, member: string): string | null {
  if (item.kind === "task") return `/tasks/${item.id}/`
  if (item.kind === "inbox") return `/inbox/${member}/${item.id}/`
  if (item.kind === "initiative" || item.kind === "goal") return `/artifacts/${item.id}/`
  return null
}

function BubbleBadges({ item }: { item: FocusCandidate }) {
  const b = item.bubble_up
  if (!b) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
      {(item.is_fold || item.has_subtasks) && (
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
          {b.count} items
        </span>
      )}
      {item.status && (
        <span className="rounded border border-border px-1.5 py-0.5 font-mono">
          {item.status}
        </span>
      )}
      {b.max_priority && (
        <span className="rounded border border-border px-1.5 py-0.5 font-mono uppercase">
          {b.max_priority}
        </span>
      )}
      {(b.planned_today_count ?? 0) > 0 && (
        <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-emerald-300">
          planned today
        </span>
      )}
      {((b.direct_member_send_count ?? 0) > 0 || item.direct_member_send) && (
        <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-sky-300">
          direct
        </span>
      )}
      {b.min_due_date && (
        <span
          className={`rounded border px-1.5 py-0.5 font-mono ${
            b.overdue_count > 0
              ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
              : "border-amber-500/30 bg-amber-500/10 text-amber-300"
          }`}
        >
          due {b.min_due_date}
        </span>
      )}
      {b.teammate_waiting && (
        <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
          teammate waiting
        </span>
      )}
      {item.external_owner && (
        <span className="rounded border border-border px-1.5 py-0.5 font-mono">
          @{item.external_owner}
        </span>
      )}
    </div>
  )
}

export default function FocusPlaneView({
  member,
  plane,
  initialView,
  listContainerSelector,
}: Props) {
  const storageKey = `hey-focus-mode:${member}:${plane}`
  const [mode, setMode] = useState<"focus" | "all">("focus")
  const [view, setView] = useState<FocusPlaneView>(initialView)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [foldTitle, setFoldTitle] = useState("")
  const [intoTarget, setIntoTarget] = useState("")
  const [hintNote, setHintNote] = useState("")
  const [shelfOpen, setShelfOpen] = useState(false)
  const [suggestOpen, setSuggestOpen] = useState(false)
  const [suggestions, setSuggestions] = useState<FocusSuggestion[]>([])
  const [suggestLoading, setSuggestLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved === "all" || saved === "focus") setMode(saved)
    } catch {
      // ignore storage errors
    }
  }, [storageKey])

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, mode)
    } catch {
      // ignore
    }
    if (listContainerSelector) {
      const el = document.querySelector<HTMLElement>(listContainerSelector)
      if (el) el.hidden = mode === "focus"
    }
  }, [mode, listContainerSelector, storageKey])

  useEffect(() => {
    const refresh = () => {
      fetch(`/api/focus/${encodeURIComponent(member)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((res) => {
          if (res?.ok && res.planes?.[plane]) {
            setView(res.planes[plane] as FocusPlaneView)
          }
        })
        .catch(() => undefined)
    }
    window.addEventListener("board:action-complete", refresh)
    window.addEventListener("board:focus-changed", refresh)
    return () => {
      window.removeEventListener("board:action-complete", refresh)
      window.removeEventListener("board:focus-changed", refresh)
    }
  }, [member, plane])

  async function postFocusAction(action: string, payload: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/focus/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ member, plane, ...payload }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
        stdout?: string
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? `Action focus/${action} failed`)
        return
      }
      if (json.stdout) {
        try {
          const parsed = JSON.parse(json.stdout) as { view?: FocusPlaneView }
          if (parsed.view) {
            setView(parsed.view)
          }
        } catch {
          // ignore parse error
        }
      }
      setSelectedIds([])
      setFoldTitle("")
      setIntoTarget("")
      setHintNote("")
      window.dispatchEvent(new CustomEvent("board:focus-changed"))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function postRepoAction(endpoint: string, payload: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? `Action ${endpoint} failed`)
        return
      }
      window.dispatchEvent(new CustomEvent("board:action-complete", { detail: { endpoint } }))
      window.dispatchEvent(new CustomEvent("board:focus-changed"))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleSuggestions() {
    if (suggestOpen) {
      setSuggestOpen(false)
      return
    }
    setSuggestOpen(true)
    setSuggestLoading(true)
    setError(null)
    try {
      const res = await fetch(
        `/api/focus/${encodeURIComponent(member)}/suggest?plane=${encodeURIComponent(plane)}`
      )
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        suggestions?: FocusSuggestion[]
        error?: string
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Failed to load fold suggestions")
      } else {
        setSuggestions(json.suggestions ?? [])
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSuggestLoading(false)
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const allManualOrInitTargets = [
    ...view.active_slots,
    ...view.folded_shelf.items,
  ].filter((c) => c.is_fold || c.kind === "initiative")

  return (
    <div data-focus-plane-view={plane} className="mb-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono font-semibold text-foreground">
            {plane.toUpperCase()} {view.active_slots.length}/{view.breadth_limit}
          </span>
          <span>·</span>
          <span>
            {view.folded_shelf.count} folded ({view.folded_shelf.leaf_count} items)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleSuggestions}
            className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              suggestOpen
                ? "border-foreground bg-muted text-foreground"
                : "border-border bg-card text-muted-foreground hover:text-foreground"
            }`}
          >
            Suggest folds
          </button>

          <div className="inline-flex rounded-full border border-border bg-card p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode("focus")}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                mode === "focus"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Focus (Width {view.breadth_limit})
            </button>
            <button
              type="button"
              onClick={() => setMode("all")}
              className={`rounded-full px-3 py-1 font-medium transition-colors ${
                mode === "all"
                  ? "bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              All List
            </button>
          </div>
        </div>
      </div>

      {mode === "focus" && (
        <div className="space-y-4">
          {error && (
            <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          {suggestOpen && (
            <div className="space-y-2 rounded-lg border border-border bg-card/70 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-foreground">
                  Clue-assisted fold suggestions (non-binding)
                </span>
                <button
                  type="button"
                  onClick={() => setSuggestOpen(false)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  Close
                </button>
              </div>
              {suggestLoading ? (
                <p className="text-muted-foreground">Scanning clues...</p>
              ) : suggestions.length === 0 ? (
                <p className="text-muted-foreground">
                  No standalone clue clusters found on {plane} plane.
                </p>
              ) : (
                <ul className="space-y-2">
                  {suggestions.map((s) => (
                    <li
                      key={`${s.suggested_title}-${s.item_ids.join(",")}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-background/60 px-3 py-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-foreground">
                          {s.suggested_title} ({s.item_ids.length} items)
                        </div>
                        <div className="truncate text-[11px] text-muted-foreground">
                          Clues: {s.clues.join(" · ")}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          postFocusAction("fold", {
                            items: s.item_ids.join(","),
                            title: s.suggested_title,
                          })
                        }
                        className="rounded border border-border bg-foreground px-2.5 py-1 font-medium text-background hover:opacity-90 disabled:opacity-50"
                      >
                        Fold these
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {view.preemption_alerts.length > 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
              <span className="font-semibold">Urgent in Folded Shelf: </span>
              {view.preemption_alerts
                .map((a: { id: string; title: string; reason: string; scope?: string }) =>
                  `${a.scope === "outer_frame" ? "[outer] " : ""}${a.title} (${a.reason})`
                )
                .join(" · ")}
            </div>
          )}

          {view.depth > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-xs">
              <div className="space-y-1">
                <div className="font-mono text-foreground">
                  PATH:{" "}
                  {view.traversal_spine
                    .map((f) => `${f.title} [${f.entered_via?.rel ?? "dive"}]`)
                    .join(" → ")}
                </div>
                <div className="text-muted-foreground">
                  MAP: {view.structural_lineage.map((n) => n.title).join(" → ")}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {view.parallel_slots && view.parallel_slots.length > 0 && (
                    <span className="rounded border border-border bg-background/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                      Parallel Slot {view.parallel_slots[0].slot}: {view.parallel_slots[0].title}
                    </span>
                  )}
                  {view.staleness?.is_stale && (
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] text-amber-300">
                      Stale {view.staleness.stale_hours}h — review context
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  value={hintNote}
                  onChange={(e) => setHintNote((e.target as HTMLInputElement).value)}
                  placeholder="Resume hint (optional)..."
                  className="w-44 rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    postFocusAction("ascend", hintNote ? { hint: hintNote } : {})
                  }
                  className="rounded border border-border bg-background px-2.5 py-1 font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  ↑ Ascend
                </button>
                {view.depth >= 2 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      postFocusAction("ascend", {
                        to: "root",
                        ...(hintNote ? { hint: hintNote } : {}),
                      })
                    }
                    className="rounded border border-border bg-background px-2.5 py-1 font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                  >
                    ↑ Root
                  </button>
                )}
              </div>
            </div>
          )}

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs">
              <span className="font-medium text-sky-200">
                {selectedIds.length} selected
              </span>
              <input
                type="text"
                value={foldTitle}
                onChange={(e) => setFoldTitle((e.target as HTMLInputElement).value)}
                placeholder="New fold title..."
                className="rounded border border-border bg-background px-2 py-1 text-foreground"
              />
              {allManualOrInitTargets.length > 0 && (
                <select
                  value={intoTarget}
                  onChange={(e) => setIntoTarget((e.target as HTMLSelectElement).value)}
                  className="rounded border border-border bg-background px-2 py-1 text-foreground"
                >
                  <option value="">Or fold into existing...</option>
                  {allManualOrInitTargets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  postFocusAction("fold", {
                    items: selectedIds.join(","),
                    ...(intoTarget ? { into: intoTarget } : { title: foldTitle || `Fold (${selectedIds.length})` }),
                  })
                }
                className="rounded bg-foreground px-2.5 py-1 font-medium text-background disabled:opacity-50"
              >
                Fold Selected
              </button>
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="text-muted-foreground hover:text-foreground"
              >
                Clear
              </button>
            </div>
          )}

          {view.active_slots.length === 0 ? (
            view.focused_leaf ? (
              <div className="space-y-3 rounded-lg border border-border bg-card p-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono font-semibold text-foreground">
                      Focused Leaf
                    </span>
                    <span className="font-mono text-muted-foreground">
                      {view.focused_leaf.kind}
                    </span>
                    {view.focused_leaf.status && (
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono">
                        {view.focused_leaf.status}
                      </span>
                    )}
                    {view.focused_leaf.priority && (
                      <span className="rounded border border-border px-1.5 py-0.5 font-mono uppercase">
                        {view.focused_leaf.priority}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {view.focused_leaf.id}
                  </span>
                </div>

                <div className="text-sm font-semibold text-foreground">
                  {view.focused_leaf.kind === "task" ? (
                    <a href={`/tasks/${view.focused_leaf.id}/`} className="hover:underline">
                      {view.focused_leaf.title}
                    </a>
                  ) : view.focused_leaf.kind === "inbox" ? (
                    <a href={`/inbox/${member}/${view.focused_leaf.id}/`} className="hover:underline">
                      {view.focused_leaf.title}
                    </a>
                  ) : (
                    view.focused_leaf.title
                  )}
                </div>

                {view.focused_leaf.resume_hint && (
                  <div className="rounded border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                    hint: {view.focused_leaf.resume_hint}
                  </div>
                )}

                {view.focused_leaf.context_refs && view.focused_leaf.context_refs.length > 0 && (
                  <div className="space-y-1 border-t border-border pt-2.5 text-xs">
                    <div className="font-medium text-muted-foreground">Context Landmarks:</div>
                    <ul className="space-y-1">
                      {view.focused_leaf.context_refs.map((ref) => (
                        <li key={`${ref.rel}-${ref.id}`} className="flex items-center gap-2">
                          <span className="font-mono text-[11px] text-muted-foreground">({ref.rel})</span>
                          <a
                            href={ref.kind === "task" ? `/tasks/${ref.id}/` : `/artifacts/${ref.id}/`}
                            className="text-foreground hover:underline"
                          >
                            {ref.title}
                          </a>
                          {ref.status && (
                            <span className="font-mono text-[11px] text-muted-foreground">[{ref.status}]</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            ) : (
              <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
                No active items on {plane} plane.
              </p>
            )
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {view.active_slots.map((slotItem) => {
                const href = itemHref(slotItem, member)
                const canDive =
                  slotItem.is_fold ||
                  slotItem.has_subtasks ||
                  slotItem.kind === "initiative" ||
                  slotItem.kind === "goal" ||
                  slotItem.kind === "task"
                const isLeafTask = !slotItem.is_fold && slotItem.kind === "task"
                const isLeafInbox = !slotItem.is_fold && slotItem.kind === "inbox"
                return (
                  <div
                    key={slotItem.id}
                    className="flex flex-col justify-between rounded-lg border border-border bg-card p-4 shadow-xs"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(slotItem.id)}
                            onChange={() => toggleSelect(slotItem.id)}
                            aria-label={`Select ${slotItem.title}`}
                          />
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                            Slot {slotItem.slot}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {slotItem.kind}
                          </span>
                          {slotItem.pinned && (
                            <span className="text-[11px] text-emerald-400">pinned</span>
                          )}
                        </div>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {slotItem.id}
                        </span>
                      </div>

                      {href ? (
                        <a
                          href={href}
                          className="block text-sm font-semibold text-foreground hover:underline"
                        >
                          {slotItem.title}
                        </a>
                      ) : (
                        <div className="text-sm font-semibold text-foreground">
                          {slotItem.title}
                        </div>
                      )}

                      <BubbleBadges item={slotItem} />

                      {slotItem.resume_hint && (
                        <div className="rounded border border-border bg-muted/40 px-2 py-1 text-xs text-muted-foreground">
                          hint: {slotItem.resume_hint}
                        </div>
                      )}

                      {(slotItem.is_fold || slotItem.has_subtasks) &&
                        Array.isArray(slotItem.children) &&
                        slotItem.children.length > 0 && (
                        <ul className="space-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
                          {slotItem.children.slice(0, 3).map((c) => (
                            <li key={c.id} className="truncate">
                              • {c.title}
                            </li>
                          ))}
                          {slotItem.children.length > 3 && (
                            <li className="font-mono text-[11px]">
                              +{slotItem.children.length - 3} more
                            </li>
                          )}
                        </ul>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs">
                      {canDive && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => postFocusAction("dive", { target: slotItem.id })}
                          className="rounded border border-border bg-foreground px-2.5 py-1 font-medium text-background hover:opacity-90 disabled:opacity-50"
                        >
                          Dive ↘
                        </button>
                      )}
                      {isLeafTask && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            postRepoAction("/api/task/status", {
                              task: slotItem.id,
                              status: "done",
                              by: member,
                            })
                          }
                          className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                        >
                          Done ✓
                        </button>
                      )}
                      {isLeafInbox && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              postRepoAction("/api/inbox/ack", {
                                workspace: member,
                                item: slotItem.id,
                              })
                            }
                            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            Ack
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              postRepoAction("/api/inbox/promote", {
                                workspace: member,
                                item: slotItem.id,
                                type: "note",
                              })
                            }
                            className="rounded border border-border bg-background px-2.5 py-1 text-foreground hover:bg-muted disabled:opacity-50"
                          >
                            Promote note
                          </button>
                          {slotItem.task_ref && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                postFocusAction("bridge", {
                                  to: "work",
                                  from: "inbox",
                                  target: slotItem.task_ref,
                                })
                              }
                              className="rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                            >
                              → Work
                            </button>
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          postFocusAction("park", {
                            target: slotItem.id,
                            ...(hintNote ? { hint: hintNote } : {}),
                          })
                        }
                        className="rounded border border-border bg-background px-2.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                      >
                        Park
                      </button>
                      {slotItem.kind === "manual" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => postFocusAction("unfold", { fold: slotItem.id })}
                          className="rounded border border-border bg-background px-2.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                        >
                          Unfold
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {view.folded_shelf.items.length > 0 && (
            <div className="rounded-lg border border-border bg-card/50">
              <button
                type="button"
                onClick={() => setShelfOpen((o) => !o)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                <span>
                  {shelfOpen ? "▾" : "▸"} Folded Shelf ({view.folded_shelf.count} groups /{" "}
                  {view.folded_shelf.leaf_count} items)
                  {view.folded_shelf.bubble_up.min_due_date
                    ? ` · min due ${view.folded_shelf.bubble_up.min_due_date}`
                    : ""}
                </span>
                <span className="font-mono text-[11px]">click to {shelfOpen ? "collapse" : "expand"}</span>
              </button>

              {shelfOpen && (
                <ul className="divide-y divide-border border-t border-border">
                  {view.folded_shelf.items.map((item) => (
                    <li
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(item.id)}
                          onChange={() => toggleSelect(item.id)}
                          aria-label={`Select ${item.title}`}
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-foreground">
                            {item.title}
                            {item.parked && (
                              <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
                                (parked)
                              </span>
                            )}
                          </div>
                          <BubbleBadges item={item} />
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {Array.from({ length: view.breadth_limit }, (_, idx) => idx + 1).map(
                          (slotNum) => (
                            <button
                              key={slotNum}
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                postFocusAction("swap", {
                                  slot: String(slotNum),
                                  target: item.id,
                                })
                              }
                              className="rounded border border-border bg-background px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted disabled:opacity-50"
                            >
                              → Slot {slotNum}
                            </button>
                          )
                        )}
                        {item.kind === "manual" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => postFocusAction("unfold", { fold: item.id })}
                            className="rounded border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted"
                          >
                            Unfold
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
