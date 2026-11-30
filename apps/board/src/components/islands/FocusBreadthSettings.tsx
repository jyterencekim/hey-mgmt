import { useState } from "react"

interface Props {
  member: string
  initialWork: number
  initialInbox: number
}

const BREADTH_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8]

export default function FocusBreadthSettings({
  member,
  initialWork,
  initialInbox,
}: Props) {
  const [work, setWork] = useState<number>(initialWork)
  const [inbox, setInbox] = useState<number>(initialInbox)
  const [busy, setBusy] = useState(false)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleSave() {
    setBusy(true)
    setSavedMsg(null)
    setError(null)
    try {
      const res = await fetch("/api/focus/breadth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          member,
          work: String(work),
          inbox: String(inbox),
        }),
      })
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? "Failed to update focus breadth")
        return
      }
      setSavedMsg(`Saved (${work} / ${inbox})`)
      window.dispatchEvent(new CustomEvent("board:focus-changed"))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="font-medium text-foreground">
            Bounded focus breadth (1–8)
          </div>
          <p className="text-xs text-muted-foreground">
            Default is 2 parallel slots per plane (`work` and `inbox`).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Work
            <select
              value={work}
              onChange={(e) => setWork(Number((e.target as HTMLSelectElement).value))}
              className="rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
            >
              {BREADTH_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            Inbox
            <select
              value={inbox}
              onChange={(e) => setInbox(Number((e.target as HTMLSelectElement).value))}
              className="rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
            >
              {BREADTH_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="rounded border border-border bg-foreground px-3 py-1 text-xs font-medium text-background hover:opacity-90 disabled:opacity-50"
          >
            {busy ? "Saving..." : "Save"}
          </button>
        </div>
      </div>

      {savedMsg && (
        <div className="text-xs text-emerald-400">{savedMsg}</div>
      )}
      {error && (
        <div className="text-xs text-rose-400">{error}</div>
      )}
    </div>
  )
}
