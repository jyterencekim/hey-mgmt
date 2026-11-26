import { describe, expect, it } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

describe("Board focus & locus wiring", () => {
  const boardRoot = resolve(import.meta.dirname, "../..")

  it("mounts FocusLocusBar in main layout and FocusPlaneView on me and inbox pages", () => {
    const mainAstro = readFileSync(resolve(boardRoot, "src/layouts/main.astro"), "utf8")
    expect(mainAstro).toContain("FocusLocusBar")
    expect(mainAstro).toContain("loadFocusForMember")

    const meAstro = readFileSync(resolve(boardRoot, "src/pages/me/[member].astro"), "utf8")
    expect(meAstro).toContain("FocusPlaneView")
    expect(meAstro).toContain('plane="work"')
    expect(meAstro).toContain('plane="inbox"')

    const inboxAstro = readFileSync(resolve(boardRoot, "src/pages/inbox/[member]/index.astro"), "utf8")
    expect(inboxAstro).toContain("FocusPlaneView")
    expect(inboxAstro).toContain('data-focus-all-list="inbox"')
  })

  it("exposes focus endpoints and actions in api", () => {
    const apiRoot = resolve(boardRoot, "../api/src")
    expect(existsSync(resolve(apiRoot, "server.ts"))).toBe(true)
    const serverTs = readFileSync(resolve(apiRoot, "server.ts"), "utf8")
    expect(serverTs).toContain("/api/focus/:member")

    const actionsTs = readFileSync(resolve(apiRoot, "repo/actions.ts"), "utf8")
    for (const action of ["focus/dive", "focus/ascend", "focus/swap", "focus/park", "focus/fold", "focus/unfold", "focus/plane", "focus/bridge"]) {
      expect(actionsTs).toContain(`"${action}"`)
    }
  })
})
