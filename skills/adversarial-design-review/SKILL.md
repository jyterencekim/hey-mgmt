---
name: adversarial-design-review
description: Run critical, literature-first design reviews that surface hidden assumptions, verify terminology, and design scenario checks.
owner: team
applies_to: [architecture, specs, ops-runtime, hey-mgmt]
updated: '2026-12-07'
---

# Adversarial Design Review (`adversarial-design-review`)

Use before committing to new system architectures, allocation/accounting policies, or prioritization mechanics.

## 1. Zero-Sycophancy Posture

- Never rubber-stamp user hypotheses, arbitrary weights, or magic thresholds.
- Lead with what breaks: hidden assumptions, boundary regimes (staleness, rate limits, race conditions, failure recovery), and unverified trust boundaries.

## 2. Literature & Reference Benchmark

- Search academic/industry literature and canonical sibling implementations before inventing abstractions.
- Verify domain terminology via established references so terms stay precise and portable across implementations.

## 3. Formal & Scenario Verification Plan

- Define concrete scenario checks (state invariants, concurrency, partial failure, idempotency) before approving a design.
- State every open risk or unverified assumption explicitly.
