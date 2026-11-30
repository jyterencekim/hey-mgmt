import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

describe("Board focus & locus wiring", () => {
  const boardRoot = resolve(import.meta.dirname, "../..")

  it("mounts FocusLocusBar in main layout and FocusPlaneView on dashboard, me, and inbox pages", () => {
    const mainAstro = readFileSync(resolve(boardRoot, "src/layouts/main.astro"), "utf8")
    expect(mainAstro).toContain("FocusLocusBar")
    expect(mainAstro).toContain("loadFocusForMember")

    const indexAstro = readFileSync(resolve(boardRoot, "src/pages/index.astro"), "utf8")
    expect(indexAstro).toContain("Dashboard</h1>")
    expect(indexAstro).toContain("data-dashboard-inbox-open")
    expect(indexAstro).toContain("FocusPlaneView")
    expect(indexAstro).toContain('plane="work"')
    expect(indexAstro).toContain('plane="inbox"')

    const inboxRootAstro = readFileSync(resolve(boardRoot, "src/pages/inbox/index.astro"), "utf8")
    expect(inboxRootAstro).toContain("FocusPlaneView")
    expect(inboxRootAstro).toContain('data-focus-all-list="inbox-root"')

    const meAstro = readFileSync(resolve(boardRoot, "src/pages/me/[member].astro"), "utf8")
    expect(meAstro).toContain("FocusPlaneView")
    expect(meAstro).toContain('plane="work"')
    expect(meAstro).toContain('plane="inbox"')

    const inboxAstro = readFileSync(resolve(boardRoot, "src/pages/inbox/[member]/index.astro"), "utf8")
    expect(inboxAstro).toContain("FocusPlaneView")
    expect(inboxAstro).toContain('data-focus-all-list="inbox"')
  })

  it("wires FocusBreadthSettings on settings and Where-Am-I overlay on graph", () => {
    const settingsAstro = readFileSync(resolve(boardRoot, "src/pages/settings/index.astro"), "utf8")
    expect(settingsAstro).toContain("FocusBreadthSettings")

    const graphAstro = readFileSync(resolve(boardRoot, "src/pages/graph/index.astro"), "utf8")
    expect(graphAstro).toContain("member={member}")

    const graphTsx = readFileSync(resolve(boardRoot, "src/components/islands/TaskGraph/index.tsx"), "utf8")
    expect(graphTsx).toContain("locus-here")
    expect(graphTsx).toContain("locus-spine")
    expect(graphTsx).toContain("onLocateMe")
  })

  it("exposes focus endpoints and actions in api", () => {
    const apiRoot = resolve(boardRoot, "../api/src")
    expect(existsSync(resolve(apiRoot, "server.ts"))).toBe(true)
    const serverTs = readFileSync(resolve(apiRoot, "server.ts"), "utf8")
    expect(serverTs).toContain("/api/focus/:member")
    expect(serverTs).toContain("/api/focus/:member/suggest")

    const actionsTs = readFileSync(resolve(apiRoot, "repo/actions.ts"), "utf8")
    for (const action of [
      "focus/dive",
      "focus/ascend",
      "focus/swap",
      "focus/park",
      "focus/fold",
      "focus/unfold",
      "focus/plane",
      "focus/bridge",
      "focus/breadth",
    ]) {
      expect(actionsTs).toContain(`"${action}"`)
    }
  })
})
