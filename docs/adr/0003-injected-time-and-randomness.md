# 0003 — Clock and Random live in `@colophon/contracts`

- **Status:** accepted
- **Date:** 2026-12-18
- **Phase:** 0

## Context

CLAUDE.md §6 requires time and randomness to be injected so tests are deterministic. The
interfaces must be importable by every package, including low-level ones (`fetcher`,
`rate-limit`) that may not depend on `core`, and by apps. Fakes belong in `@colophon/testing`,
which production code may not import.

## Decision

- `Clock` and `Random` interfaces, plus `systemClock` and `systemRandom`, live in
  `@colophon/contracts` (already a dependency-free shared package).
- `FakeClock` and `seededRandom` live in `@colophon/testing`.
- Only composition roots (`apps/*/src/main.ts`) reference `systemClock` / `systemRandom`.
  Lint forbids `new Date()`, `Date.now()`, and `Math.random()` in `@colophon/core`; other
  packages follow the rule by review.

## Consequences

- Any package can accept a `Clock` without new dependency edges.
- `@colophon/contracts` holds both API DTOs (from Phase 2) and these runtime primitives; if it
  grows unwieldy, the primitives can move to their own package.
