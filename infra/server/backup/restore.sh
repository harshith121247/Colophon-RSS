#!/bin/bash
# Puts a backup back.
#   restore.sh --into <name> <file>   into a scratch database: count what is there, throw it away
#   restore.sh --replace <file>       replaces the real database
# An encrypted file (.age) needs the backup key on standard input.
set -euo pipefail
umask 077
case "${1:-}" in
  --into) target=$2 file=$3 scratch=yes ;;
  --replace) target=$PGDATABASE file=$2 scratch=no ;;
  *) sed -n '2,5p' "$0"; exit 2 ;;
esac
[ "$scratch" = no ] || [ "$target" != "$PGDATABASE" ] || { echo 'that is the real database'; exit 2; }
dir=${BACKUP_DIR:-/backups}

# One backup or restore at a time; a second one waits for the first.
if [ -z "${BACKUP_LOCKED:-}" ]; then
  exec 9> "$dir/.lock"
  flock 9
  export BACKUP_LOCKED=yes
fi
sql() { psql --no-psqlrc --set ON_ERROR_STOP=1 --quiet --tuples-only --no-align "$@"; }

open=''
if [[ $file == *.age ]]; then
  open=$(mktemp "$dir/open.XXXXXX")
  trap 'rm -f "$open"' EXIT
  age --decrypt --identity /dev/stdin --output "$open" "$file"
  file=$open
fi

# First into a fresh database: if anything fails, the real one was never touched.
fresh="${target}_new"
sql -d postgres -c "drop database if exists \"$fresh\" with (force)"
sql -d postgres -c "create database \"$fresh\""
pg_restore --exit-on-error --no-owner --dbname="$fresh" "$file"
counts=$(sql -d "$fresh" -c "select (select count(*) from users) || ' accounts, '
  || (select count(*) from subscriptions) || ' feeds followed, '
  || (select count(*) from entries) || ' articles'")
echo "in the backup: $counts"
if [ "$scratch" = yes ]; then
  sql -d postgres -c "drop database \"$fresh\" with (force)"
  echo 'restore works'
else
  sql -d postgres -c "drop database if exists \"${target}_before\" with (force)"
  sql -d postgres -c "alter database \"$target\" rename to \"${target}_before\""
  sql -d postgres -c "alter database \"$fresh\" rename to \"$target\""
  echo "restored; the database from before is kept as ${target}_before"
fi
