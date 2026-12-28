#!/bin/bash
# The stack that really runs on the server (infra/server): https, made-up secrets, a backup,
# and that backup opened and restored with its key.
# Used by GitHub (.github/workflows/ci.yml) and by `pnpm ci:local`, so both check the same.
set -euo pipefail
# It deletes the containers and data of the project `colophon` when it is done, so never by hand
# on a computer that has some: use `pnpm ci:local`.
[ "${CI:-}" = true ] || { echo 'Only for CI. Use: pnpm ci:local'; exit 1; }
cd "$(dirname "$0")/../.."
compose=infra/server/compose.yml
# A real server's settings must never be touched by a test.
[ ! -e infra/server/.env ] || { echo 'infra/server/.env exists; not testing on a real server'; exit 1; }
tmp=$(mktemp -d)
step() { printf '\n--- %s\n' "$1"; }
# `! command` never stops a script, not even with `set -e`; this does.
refuse() { if "$@"; then echo "this must not happen: $*"; exit 1; fi; }
# Reads everything, unlike `grep -q`, which can make the command before it fail.
match() { grep "$@" > /dev/null; }
finish() {
  code=$?
  if [ "$code" != 0 ]; then
    echo 'It failed. The last lines of every part:'
    docker compose -f "$compose" logs --no-color --tail=200 || true
  fi
  docker compose -f "$compose" down --volumes || true
  rm -f infra/server/.env
  rm -rf "$tmp"
  exit "$code"
}
trap finish EXIT

step 'Check the scripts'
shellcheck --severity=warning infra/server/setup.sh infra/server/colophon infra/server/backup/*.sh

step 'Write the settings as setup.sh does'
command -v age-keygen > /dev/null || { sudo apt-get update -q && sudo apt-get install -yq age; }
printf '%s\n' localhost owner@example.test app@example.test 'not a real one' '' n saved \
  | COLOPHON_ENV=.env infra/server/setup.sh > "$tmp/setup.txt"
grep -o 'AGE-SECRET-KEY-[A-Z0-9]*' "$tmp/setup.txt" > "$tmp/backup.key"
rm "$tmp/setup.txt"
test "$(stat -c %a infra/server/.env)" = 600
# No test ever reaches the public internet.
echo 'KEEP_CATALOG_READY=false' >> infra/server/.env

step 'Start it'
infra/server/colophon start

step 'Https, headers and pages'
# Caddy signs a certificate for localhost itself, hence -k.
curl -fsSk -D "$tmp/headers.txt" https://localhost/api/health | match -x '{"status":"ok","service":"api"}'
grep -qi '^strict-transport-security: max-age=' "$tmp/headers.txt"
refuse grep -qi '^server:' "$tmp/headers.txt"
curl -s -o /dev/null -w '%{http_code} %{redirect_url}' http://localhost/ | match -x '308 https://localhost/'
curl -fsSk https://localhost/terms | match 'mailto:app@example.test'
test "$(curl -sk -o /dev/null -w '%{http_code}' https://localhost/api/admin/overview)" = 401
test "$(curl -sk -o /dev/null -w '%{http_code}' https://localhost/metrics)" = 404
# Only the web is open to the outside.
for port in 5432 6379 8333 4000 9101; do refuse nc -z -w 1 127.0.0.1 "$port"; done

step 'Back up, and open the backup with its key'
infra/server/colophon backup
infra/server/colophon check-backup < "$tmp/backup.key" | tee "$tmp/check.txt"
grep -q 'restore works' "$tmp/check.txt"

step 'Restore it for real'
file=$(infra/server/colophon backups | grep -o 'colophon-[0-9-]*\.dump\.age' | sed -n 1p)
{ echo replace; cat "$tmp/backup.key"; } | infra/server/colophon restore "$file"
curl -fsSk https://localhost/api/health
