#!/bin/bash
# GitHub's checks on your own computer: `pnpm ci:local`. Needs only Docker.
#
#   pnpm ci:local            the checks GitHub runs on every push (30 to 60 minutes at first)
#   pnpm ci:local --full     also the two long ones GitHub runs on `main`
#   pnpm ci:local --clean    delete what it keeps between runs to be faster
#
# It checks the last commit, not unsaved changes, in a container with a Docker of its own: your
# own Colophon, its data and its ports are not touched. Written for the bash of macOS (3.2).
set -euo pipefail
cd "$(dirname "$0")/../.."
name=colophon-ci
full=no
case "${1:-}" in
  '') ;;
  --full) full=yes ;;
  --clean)
    docker rm -f "$name" > /dev/null 2>&1 || true
    docker volume rm -f "$name-docker" "$name-cache" > /dev/null
    docker image rm -f "$name" > /dev/null 2>&1 || true
    echo 'Cleaned up.'
    exit 0
    ;;
  *) sed -n '2,6p' "$0"; exit 2 ;;
esac

docker info > /dev/null 2>&1 || { echo 'Please start Docker Desktop first, then try again.'; exit 1; }
memory=$(docker info --format '{{.MemTotal}}')
if [ "$memory" -lt 5800000000 ]; then
  echo "Docker may use only $((memory / 1000000000)) GB of memory; the checks need 6."
  echo 'Docker Desktop: Settings, Resources, Memory limit. Then try again.'
  exit 1
fi
if [ -n "$(docker ps -q --filter "name=^$name\$")" ]; then
  echo 'The checks are already running in another window.'
  exit 1
fi
docker rm -f "$name" > /dev/null 2>&1 || true

commit=$(git rev-parse HEAD)
[ -z "$(git status --porcelain)" ] || echo 'Note: changes you have not committed are not checked.'
echo "Checking $(git log -1 --format='%h %s')"
docker build --quiet --tag "$name" tooling/ci > /dev/null

log=ci-local.log
keep_awake=''
# A Mac that falls asleep would stop the checks half-way.
if command -v caffeinate > /dev/null; then keep_awake='caffeinate -i'; fi
set +e
# --privileged: the only way to run a Docker inside. It runs nothing but this repository.
$keep_awake docker run --rm --init --name "$name" --privileged --shm-size 1g \
  --volume "$PWD:/source:ro" \
  --volume "$name-docker:/var/lib/docker" \
  --volume "$name-cache:/cache" \
  "$name" "$commit" "$full" 2>&1 | tee "$log"
code=${PIPESTATUS[0]}
echo "Everything it said is in $log."
exit "$code"
