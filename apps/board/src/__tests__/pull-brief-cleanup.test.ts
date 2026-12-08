import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const boardRoot = resolve(import.meta.dirname, "../..")
const repoRoot = resolve(boardRoot, "../..")

describe("v3 Pull Brief cleanup", () => {
  it("removes FocusLocusBar, FocusPlaneView, and FocusBreadthSettings from board and pages", () => {
    expect(existsSync(resolve(boardRoot, "src/components/islands/FocusLocusBar.tsx"))).toBe(false)
    expect(existsSync(resolve(boardRoot, "src/components/islands/FocusPlaneView.tsx"))).toBe(false)
    expect(existsSync(resolve(boardRoot, "src/components/islands/FocusBreadthSettings.tsx"))).toBe(false)
    expect(existsSync(resolve(boardRoot, "src/lib/focus.ts"))).toBe(false)

    const mainAstro = readFileSync(resolve(boardRoot, "src/layouts/main.astro"), "utf8")
    const indexAstro = readFileSync(resolve(boardRoot, "src/pages/index.astro"), "utf8")
    const settingsAstro = readFileSync(resolve(boardRoot, "src/pages/settings/index.astro"), "utf8")

    expect(mainAstro).not.toContain("FocusLocusBar")
    expect(indexAstro).not.toContain("FocusPlaneView")
    expect(settingsAstro).not.toContain("FocusBreadthSettings")
  })

  it("replaces /api/focus* endpoints with /api/brief/:member and removes focus/* actions", () => {
    const serverTs = readFileSync(resolve(repoRoot, "apps/api/src/server.ts"), "utf8")
    const actionsTs = readFileSync(resolve(repoRoot, "apps/api/src/repo/actions.ts"), "utf8")

    expect(serverTs).toContain("/api/brief/:member")
    expect(serverTs).not.toContain("/api/focus/:member")
    expect(actionsTs).not.toContain('"focus/dive"')
    expect(actionsTs).not.toContain('"focus/fold"')
    expect(actionsTs).not.toContain('"focus/breadth"')
  })
})
