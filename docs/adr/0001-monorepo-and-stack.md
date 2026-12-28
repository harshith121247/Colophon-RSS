# 0001 — Monorepo layout and toolchain

- **Status:** accepted
- **Date:** 2026-12-18
- **Phase:** 0

## Context

The platform has four deployable processes (web, API, worker, scheduler) sharing domain
code, schemas, and test utilities. We want one repository, strict typing end to end, fast
feedback, and small production images, maintained by a very small team.

## Decision

- **pnpm workspaces + Turborepo.** `apps/*` are deployables, `packages/*` are libraries,
  `tooling/` holds repo tooling. Turborepo runs `typecheck`, `test`, and `build` per
  package with caching.
- **Workspace packages are consumed as TypeScript source** (`exports` → `./src/index.ts`).
  No per-package build step: Vitest, tsx, and Next.js compile on the fly.
- **Node apps are bundled with esbuild** (`tooling/build-node-app.mjs`). `@colophon/*` code is
  bundled; npm dependencies stay external because some (e.g. BullMQ) load files at runtime.
  Docker images install production dependencies with
  `pnpm deploy --prod --legacy --config.node-linker=hoisted`, which flattens
  `node_modules` so the bundle's external imports resolve.
- **Node 26** (current Active LTS) in `.nvmrc`, CI, and images; `engines` also accepts 22.22+
  and 24 for local development (22.22 is the floor: Testcontainers requires it).
- **TypeScript 6.0**, not 7. TypeScript 7 (native compiler) is released, but
  `typescript-eslint` 8.x supports only `<6.1`. Revisit when it adds TS 7 support.
- **`@prometheus-io/client`** for metrics. `prom-client` is deprecated in favour of this
  official Prometheus-organisation package with the same API.
- **Install scripts are deny-by-default** (pnpm 12 `allowBuilds`): only `esbuild` and
  `lefthook` may run them. pnpm's minimum-release-age check stays on; we pin versions that
  satisfy it instead of adding exclusions.
- **Lint enforces architecture**: outbound HTTP only through `@colophon/fetcher`, dependency
  direction between packages, no `@colophon/testing` in production code, and no wall-clock or
  `Math.random()` in `@colophon/core`. `tooling/src/lint-rules.test.ts` proves every rule fires.

## Consequences

- Editing a package is immediately visible to every app with no rebuild.
- Production images contain only one bundled file plus production dependencies.
- Two TypeScript-related upgrades (TS 7, Next.js lint integration in Phase 8) are deferred
  and tracked here.
- Unknown packages that need install scripts fail `pnpm install` until explicitly allowed,
  which is intentional.
