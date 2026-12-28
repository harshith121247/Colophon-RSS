#!/bin/bash
# The full Docker stack, end to end (infra/docker/compose.yml).
# Used by GitHub (.github/workflows/ci.yml) and by `pnpm ci:local`, so both check the same.
set -euo pipefail
# It deletes the containers and data of the project `colophon` when it is done, so never by hand
# on a computer that has some: use `pnpm ci:local`.
[ "${CI:-}" = true ] || { echo 'Only for CI. Use: pnpm ci:local'; exit 1; }
cd "$(dirname "$0")/../.."
compose=infra/docker/compose.yml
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
  rm -rf "$tmp"
  exit "$code"
}
trap finish EXIT
psql() {
  docker compose -f "$compose" exec -T postgres psql -U colophon -d colophon -tAqc "$1" < /dev/null
}
# No test ever reaches the public internet, not even for the catalog's websites.
export KEEP_CATALOG_READY=false

step 'Build and start the full stack'
docker compose -f "$compose" up -d --build --wait --wait-timeout 300

step 'API health through Caddy'
body=$(curl -fsS --retry 15 --retry-all-errors --retry-delay 1 http://localhost:8080/api/health)
echo "$body"
test "$body" = '{"status":"ok","service":"api"}'

step 'Web page through Caddy'
curl -fsS http://localhost:8080/login | match 'Colophon'
# Without a session: the front page, and its pictures.
curl -fsS http://localhost:8080/ | match 'Then be done'
curl -fsS -o /dev/null -w '%{content_type}' http://localhost:8080/front/list.webp | match -x 'image/webp'
curl -fsS -o /dev/null -w '%{redirect_url}' http://localhost:8080/settings | match -x 'http://localhost:8080/login'

step 'Sign up, verify by email, log in, log out (through Caddy)'
base=http://localhost:8080
email="ci-$(date +%s)@example.test"
password='correct horse battery'
json() { printf '{"email":"%s","password":"%s"}' "$email" "$password"; }
cookie_from() { grep -i '^set-cookie: colophon_session=' | sed 's/^[Ss]et-[Cc]ookie: \([^;]*\).*/\1/'; }

# 1. Sign up.
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/auth/signup" \
  -H 'content-type: application/json' -H "origin: $base" -d "$(json)")
test "$status" = 201

# 2. Verify: read the link from Mailpit's inbox and follow it.
link=""
for _ in $(seq 1 10); do
  link=$(curl -fsS http://localhost:8025/api/v1/message/latest \
    | grep -o "$base/api/auth/verify?token=[A-Za-z0-9_-]*" | head -1 || true)
  [ -n "$link" ] && break
  sleep 1
done
test -n "$link"
verified=$(curl -s -o /dev/null -D - "$link" | cookie_from)
test -n "$verified"
curl -fsS "$base/api/me" -H "cookie: $verified" | match "\"email\":\"$email\""
# Kept for the reader step below (this session is never logged out).
echo "$verified" > "$tmp/session"

# 3. Log in with the password (a fresh session).
session=$(curl -s -o /dev/null -D - -X POST "$base/api/auth/login" \
  -H 'content-type: application/json' -H "origin: $base" -d "$(json)" | cookie_from)
test -n "$session"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/me" -H "cookie: $session")" = 200

# 4. Log out; the session no longer works.
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/auth/logout" \
  -H "cookie: $session" -H "origin: $base" -H 'content-type: application/json' -d '{}')
test "$status" = 204
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/me" -H "cookie: $session")" = 401

step 'Postgres extensions installed'
docker compose -f "$compose" exec -T postgres \
  psql -U colophon -d colophon -tAc "SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension WHERE extname IN ('pg_trgm','unaccent','vector')" \
  | match -x 'pg_trgm,unaccent,vector'

step 'Scheduler → queue → worker → database (fetch pipeline)'
# A feed pointing at cloud metadata: the whole pipeline runs, and the SSRF guard
# must refuse to connect. No test ever reaches the public internet.
psql "INSERT INTO feeds (url, next_fetch_at) VALUES ('http://169.254.169.254/latest/meta-data/', now())"
for _ in $(seq 1 60); do
  result=$(psql "SELECT result || ':' || coalesce(error_class, '') FROM fetch_log ORDER BY fetched_at DESC LIMIT 1")
  [ -n "$result" ] && break
  sleep 2
done
echo "fetch result: $result"
test "$result" = 'error:blocked_ssrf'
test "$(psql "SELECT claim_token IS NULL AND next_fetch_at > now() FROM feeds WHERE url = 'http://169.254.169.254/latest/meta-data/'")" = t

step 'Outbox → scheduler relay → process worker (parse pipeline)'
# No real feed can be downloaded here (no internet, SSRF guard), so hand the
# pipeline a download whose body has already expired: the scheduler must relay
# it and the worker must pick it up and skip it cleanly.
id=$(psql "INSERT INTO outbox (topic, payload, created_at, available_at) VALUES ('feed.fetched',
  jsonb_build_object('feedId', (SELECT id FROM feeds LIMIT 1), 'fetchedAt', '2026-01-01T00:00:00.000Z',
    'bodyHash', 'x', 'rawObjectKey', 'raw/ci/missing.gz', 'contentType', 'application/rss+xml',
    'finalUrl', 'https://example.com/feed', 'bytes', 1), now(), now()) RETURNING id")
for _ in $(seq 1 30); do
  done_at=$(psql "SELECT processed_at IS NOT NULL FROM outbox WHERE id = $id")
  parsed=$(curl -fsS http://localhost:9101/metrics | grep -c 'colophon_parses_total{.*missing_payload' || true)
  [ "$done_at" = t ] && [ "$parsed" -ge 1 ] && break
  sleep 2
done
test "$done_at" = t
test "$parsed" -ge 1

step 'Content pipeline (ingested entry → content worker → sanitized)'
# An entry as ingest leaves it, plus its outbox note: the scheduler relays the note
# and the content worker must store sanitized HTML with signed image URLs.
entry=$(psql "INSERT INTO entries (feed_id, identity_key, url, title, content_hash, ingested_at, updated_at, source_content_html)
  VALUES ((SELECT id FROM feeds LIMIT 1), 'ci-content', 'https://example.com/a', 'CI', 'ci', now(), now(),
    '<p onclick=\"x()\">Hello <script>alert(1)</script><img src=\"https://cdn.example.com/a.jpg\"><img src=\"https://pixel.wp.com/g.gif\" width=\"1\" height=\"1\"></p>')
  RETURNING id")
psql "INSERT INTO outbox (topic, payload, created_at, available_at) VALUES ('entries.ingested',
  jsonb_build_object('feedId', 1, 'entryIds', jsonb_build_array($entry), 'fetchedAt', '2026-01-01T00:00:00.000Z'), now(), now())" > /dev/null
for _ in $(seq 1 30); do
  version=$(psql "SELECT sanitizer_version FROM entries WHERE id = $entry")
  [ "$version" -ge 1 ] && break
  sleep 2
done
html=$(psql "SELECT content_html FROM entries WHERE id = $entry")
echo "$html"
echo "$html" | match '<img src="/api/img/dev/'
refuse grep -qiE 'script|onclick|pixel\.wp\.com' <<< "$html"
test "$(psql "SELECT removal_report->>'trackersRemoved' FROM entries WHERE id = $entry")" = 1

step 'Security headers and the image proxy'
# The web page: a CSP with a fresh nonce, carried by every script on the page.
curl -fsS -D "$tmp/headers.txt" http://localhost:8080/login -o "$tmp/page.html"
nonce=$(grep -i '^content-security-policy' "$tmp/headers.txt" | grep -o "nonce-[A-Za-z0-9+/=]*" | sed -n 1p | cut -c7-)
test -n "$nonce"
grep -i '^content-security-policy' "$tmp/headers.txt" | match "frame-ancestors 'none'"
total=$(grep -o '<script' "$tmp/page.html" | wc -l)
signed=$(grep -o "<script[^>]*nonce=\"$nonce\"" "$tmp/page.html" | wc -l)
test "$total" -ge 1 && test "$total" = "$signed"
# The API: a restrictive policy on data responses.
curl -fsS -D "$tmp/api.txt" http://localhost:8080/api/health -o /dev/null
grep -i '^content-security-policy' "$tmp/api.txt" | match "default-src 'none'"
# The image proxy is reachable and refuses what we didn't sign.
code=$(curl -s -o "$tmp/proxy.json" -w '%{http_code}' http://localhost:8080/api/img/dev/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/aHR0cHM6Ly9ldmlsLmV4YW1wbGUv)
test "$code" = 404
grep -q '"code":"not_found"' "$tmp/proxy.json"

step 'Reader API, OPML import and live updates (through Caddy)'
base=http://localhost:8080
cookie=$(cat "$tmp/session")
api() { curl -fsS "$@" -H "cookie: $cookie" -H "origin: $base"; }
# Private addresses: the import follows them, and the SSRF guard refuses to fetch
# them without even a DNS lookup. No test reaches the public internet.
printf '%s' '<opml version="2.0"><body><outline text="CI"><outline text="One" xmlUrl="http://10.255.0.1/one.xml"/></outline><outline text="Two" xmlUrl="http://10.255.0.2/two.xml"/></body></opml>' > "$tmp/ci.opml"

# A live stream, open before the import starts.
curl -sN --max-time 90 "$base/api/events/stream" -H "cookie: $cookie" > "$tmp/stream.txt" &
stream=$!
for _ in $(seq 1 20); do grep -q '^event: ready' "$tmp/stream.txt" && break; sleep 0.5; done
grep -q '^event: ready' "$tmp/stream.txt"

id=$(api -X POST "$base/api/opml/import" -H 'content-type: text/x-opml' --data-binary @"$tmp/ci.opml" | grep -o '"id":"[^"]*"' | cut -d'"' -f4)
test -n "$id"
for _ in $(seq 1 30); do
  status=$(api "$base/api/opml/imports/$id")
  echo "$status" | match '"status":"done"' && break
  sleep 2
done
echo "$status"
echo "$status" | match '"added":2'
for _ in $(seq 1 10); do grep -q '"status":"done"' "$tmp/stream.txt" && break; sleep 0.5; done
grep -q '^event: import' "$tmp/stream.txt"
grep -q '"status":"done"' "$tmp/stream.txt"

test "$(api "$base/api/subscriptions" | grep -o '"feedUrl"' | wc -l)" = 2
api "$base/api/folders" | match '"name":"CI"'
api "$base/api/counts" | match '"total":0'
api "$base/api/entries?view=all&state=unread" | match '"items":\[\]'
api "$base/api/opml/export" | match 'xmlUrl="http://10.255.0.1/one.xml"'

# One undo removes the whole import.
api -X POST "$base/api/undo" -H 'content-type: application/json' -d '{}' | match '"label":"Follow 2 feeds"'
api "$base/api/subscriptions" | match '"subscriptions":\[\]'
kill "$stream" 2>/dev/null || true
