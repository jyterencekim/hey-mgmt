---
name: plain-tech-copy
description: Edit landing copy, technical docs, and external replies to be anti-hype, concise, unit-explicit, and verifiable.
owner: team
applies_to: [landing, docs, api-docs, external-replies]
updated: '2026-12-07'
---

# Plain Technical Copy (`plain-tech-copy`)

Applies to product landing copy, technical/accounting docs, API field specs, and external partner replies.

## 1. Anti-Hype Rules

- **Ban contrast clichés:** Never use `"is A, not B"` or `"not A but B"` sentence templates.
- **Cut hype & filler:** Remove hyperbolic guarantees, repeated emphasis adjectives across sections, unnecessary badge labels, and redundant commas.
- **State principles plainly:** Describe facts and invariants calmly without condescending to the reader or oversimplifying mechanics.

## 2. Formulas & Formatting

- **Substantive math only:** Keep formal equations strictly for critical invariants. Convert routine derivations and symbol lists into plain prose, bullet points, or compact tables.
- **Resilient Markdown:** Prefer plain Markdown over fragile inline TeX or ASCII box-drawing that breaks across renderers.
- **Explicit units:** State each field's exact unit alongside its name in API and product documentation.

## 3. External Replies

- Use polite, direct tone appropriate to the audience language.
- Cite only verified identifiers, live API paths, and direct documentation links — never placeholders.
