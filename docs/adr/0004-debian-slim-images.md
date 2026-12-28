# 0004 — Debian slim base images and one shared Dockerfile

- **Status:** accepted
- **Date:** 2026-12-18
- **Phase:** 0 (follow-up)

## Context

Phase 0 built the app images on `node:*-alpine` with two Dockerfiles. On an Apple Silicon
Mac, `pnpm fetch` crashed instantly with a segmentation fault (exit code 139) inside the
Alpine image. pnpm 12 ships as a native binary per platform (`@pnpm/exe.*`), and the
musl/arm64 combination is the one that failed; CI on x86-64 never saw it. Separately, the
four images each downloaded pnpm and every dependency on their own, which made a first
build on a slow connection take a very long time.

## Decision

- Base all app images on **`node:26.15.1-trixie-slim`** (Debian, glibc). Every pnpm and
  Next.js native binary has first-class glibc builds for both x86-64 and arm64.
- Use **one Dockerfile** (`infra/docker/Dockerfile`) with shared `base` and `deps` stages
  and two final targets: `node-runtime` (api, worker, scheduler, selected with the `APP`
  build arg) and `web-runtime`. BuildKit builds the shared stages once for all four images.
- Keep the pnpm store in a **BuildKit cache mount**, so rebuilds never re-download packages.
- Healthchecks use Node's built-in `fetch`, because slim images have no `wget` or `curl`.

## Consequences

- Images are somewhat larger than Alpine (roughly +50–80 MB each); acceptable for v1.
- The stack builds on both Apple Silicon and x86-64. CI only exercises x86-64, so arm64
  regressions surface on developer Macs; an arm64 CI build can be added in Phase 10.
- Third-party service images (Redis, Caddy) stay on Alpine; they do not run pnpm.
