import {
  buildBothPlanesFocusView,
  type BothPlanesFocusView,
} from "../../../../scripts/lib/focus-locus.mjs"
import { resolveFocusBreadth } from "../../../../scripts/lib/members.mjs"
import { repoRoot } from "./repo.js"

export type {
  BothPlanesFocusView,
  BubbleUpSummary,
  FocusCandidate,
  FocusPlaneView,
  FocusSpineFrame,
} from "../../../../scripts/lib/focus-locus.mjs"

export function loadFocusForMember(member: string): BothPlanesFocusView {
  return buildBothPlanesFocusView(repoRoot, { member })
}

export function getMemberFocusBreadth(member: string): {
  work: number
  inbox: number
} {
  return {
    work: resolveFocusBreadth(repoRoot, member, { plane: "work" }),
    inbox: resolveFocusBreadth(repoRoot, member, { plane: "inbox" }),
  }
}
