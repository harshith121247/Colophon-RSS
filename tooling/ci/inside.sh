#!/bin/bash
# The checklist itself, inside the container made by local.sh. It mirrors the jobs in
# .github/workflows/ci.yml: change one, change the other.
set -uo pipefail
commit=$1 full=$2

# A Docker inside Docker needs its processes in a group of their own before it may limit the
# memory of its containers (as Docker's official `dind` image does it).
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
  mkdir -p /sys/fs/cgroup/init
  xargs -rn1 < /sys/fs/cgroup/cgroup.procs > /sys/fs/cgroup/init/cgroup.procs 2> /dev/null || true
  sed -e 's/ / +/g' -e 's/^/+/' < /sys/fs/cgroup/cgroup.controllers \
    > /sys/fs/cgroup/cgroup.subtree_control 2> /dev/null || true
fi
rm -f /var/run/docker.pid
dockerd > /tmp/dockerd.log 2>&1 &
for _ in $(seq 1 60); do docker info > /dev/null 2>&1 && break; sleep 1; done
docker info > /dev/null 2>&1 || { tail -30 /tmp/dockerd.log; echo 'Docker did not start.'; exit 1; }
# Left over when an earlier run was stopped half-way.
docker ps -aq | xargs -r docker rm -f > /dev/null
docker volume prune -af > /dev/null

# A fresh copy of exactly this commit: what was never committed must not be what makes it pass.
git config --global --add safe.directory '*'
git config --global advice.detachedHead false
git clone -q /source /work && cd /work && git checkout -q "$commit" || exit 1

results=()
failed=no
check() { # check <name> <command…>: go on after a failure, to report everything at once
  local name=$1 began=$SECONDS took
  shift
  printf '\n\n======== %s ========\n' "$name"
  if "$@"; then result=PASSED; else result=FAILED; failed=yes; fi
  took=$((SECONDS - began))
  results+=("$(printf '%s  %-34s %3dm %02ds' "$result" "$name" $((took / 60)) $((took % 60)))")
  [ "$result" = PASSED ]
}

retry() { "$@" || { sleep 5; "$@"; } || { sleep 20; "$@"; }; }
# The databases the tests start. Fetched first, or a slow connection uses up the tests' own time.
test_images() {
  local images image
  images=$(
    grep -oE "_IMAGE = '[^']+'" packages/testing/src/containers.ts | cut -d "'" -f 2
    grep -ohE 'testcontainers/ryuk:[0-9.]+' \
      node_modules/.pnpm/testcontainers@*/node_modules/testcontainers/build/reaper/reaper.js
  ) || return 1
  for image in $images; do retry docker pull -q "$image" || return 1; done
}
code() {
  pnpm typecheck && pnpm lint && pnpm format:check \
    && PERF_TIMES=report pnpm test --concurrency=2 && pnpm build
}
browser() {
  pnpm --filter @colophon/web exec playwright install --with-deps chromium && pnpm test:e2e
}

check 'Secret scan' gitleaks git --redact --no-banner
if check 'Install' pnpm install --frozen-lockfile; then
  check 'Fetch the test databases' test_images
  check 'Typecheck, lint, tests, build' code
  check 'Browser tests' browser
  check 'Docker stack' tooling/ci/stack.sh
  check 'Server setup, backup, restore' tooling/ci/server.sh
  if [ "$full" = yes ]; then
    check 'Feed farm (25k feeds)' pnpm farm
    check 'Search speed (5M articles)' env PERF_TIMES=report pnpm perf:search
  fi
fi

printf '\n\n======== Result for %s ========\n' "$(git log -1 --format='%h %s')"
printf '%s\n' "${results[@]}"
if [ "$failed" = no ]; then
  printf '\nALL CHECKS PASSED\n'
else
  printf '\nSOMETHING FAILED (look for its heading above)\n'
  exit 1
fi
