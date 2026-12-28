# The computer `pnpm ci:local` runs on: like GitHub's (Ubuntu, Docker, git), with the tools the
# checks need. It has a Docker of its own, so nothing it starts, stops or deletes is yours.
FROM node:26.15.1-trixie-slim AS node

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      age ca-certificates curl git iptables libatomic1 netcat-openbsd openssl shellcheck sudo unzip xz-utils \
 && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" \
      > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin \
 && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/ /usr/local/
RUN npm install -g pnpm@12.29.0

# The same version as on GitHub (.github/workflows/ci.yml).
RUN case "$(dpkg --print-architecture)" in arm64) arch=arm64 ;; *) arch=x64 ;; esac \
 && curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_$arch.tar.gz" \
    | tar -xz -C /usr/local/bin gitleaks

# Downloads are kept in the volume at /cache between runs.
RUN pnpm config set --global store-dir /cache/pnpm
ENV CI=true TURBO_TELEMETRY_DISABLED=1 NEXT_TELEMETRY_DISABLED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/cache/browsers TESTCONTAINERS_HOST_OVERRIDE=127.0.0.1
COPY --chmod=755 inside.sh /usr/local/bin/ci-inside
ENTRYPOINT ["ci-inside"]
