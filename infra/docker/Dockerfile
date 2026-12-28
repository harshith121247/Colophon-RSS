# syntax=docker/dockerfile:1
# One Dockerfile for every app. The `base` and `deps` stages are shared, so when Compose
# builds all four images, pnpm and the dependencies are downloaded only once.
#
#   docker build -f infra/docker/Dockerfile --target node-runtime --build-arg APP=api .
#   docker build -f infra/docker/Dockerfile --target web-runtime .
#   docker build -f infra/docker/Dockerfile --target migrate .
#
# Debian slim (glibc), not Alpine: pnpm 12 ships native binaries, and its musl build
# crashes on Apple Silicon (ADR 0004).
ARG NODE_IMAGE=node:26.15.1-trixie-slim

FROM ${NODE_IMAGE} AS base
RUN npm install -g pnpm@12.29.0 && pnpm --version
WORKDIR /repo

# Dependencies. The fetch layer is cached until the lockfile changes, and the pnpm store
# lives in a BuildKit cache mount, so rebuilds never re-download packages.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm fetch --store-dir /pnpm/store
COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile --ignore-scripts --store-dir /pnpm/store

# --- One-off database migration (run before the API starts) ---
# Uses the full dependency tree (tsx + migrations folder); not a long-running service.
FROM deps AS migrate
USER node
CMD ["pnpm", "--filter", "@colophon/db", "db:migrate"]

# --- Node apps: api, worker, scheduler ---
FROM deps AS node-build
ARG APP
RUN test -n "$APP" || (echo "APP build arg is required (api|worker|scheduler)" && exit 1)
RUN pnpm --filter "@colophon/${APP}" build
# Production dependencies only, flattened so the bundle's external imports resolve.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter "@colophon/${APP}" deploy --prod --legacy --ignore-scripts \
      --store-dir /pnpm/store --config.node-linker=hoisted /out \
 && cp -r "apps/${APP}/dist" /out/dist

FROM ${NODE_IMAGE} AS node-runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=node-build --chown=node:node /out /app
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]

# --- Web app (Next.js standalone) ---
FROM deps AS web-build
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @colophon/web build

FROM ${NODE_IMAGE} AS web-runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=web-build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=web-build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
