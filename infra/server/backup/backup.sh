#!/bin/bash
# Copies the database, checks the copy, encrypts it, and sends it away.
# The key that opens backups is not on this server: whoever breaks in can't read them.
#
# Kept: 7 days here, and at the other place 7 daily and 4 weekly ones.
set -euo pipefail
umask 077
dir=${BACKUP_DIR:-/backups}

# One backup or restore at a time; a second one waits for the first.
if [ -z "${BACKUP_LOCKED:-}" ]; then
  exec 9> "$dir/.lock"
  flock 9
  export BACKUP_LOCKED=yes
fi
stamp=$(date -u +%Y-%m-%d)
work=$(mktemp -d "$dir/work.XXXXXX")
trap 'rm -rf "$work"' EXIT

# The fetch history is only a log; everything else is needed to start again.
pg_dump --format=custom --compress=6 --no-owner \
  --exclude-table-data='fetch_log*' --file="$work/db.dump"

# A backup nobody can restore is none. Every night: is it complete and readable? On Sundays:
# is it really a working database?
pg_restore --list "$work/db.dump" > "$work/list"
for table in users subscriptions entries entry_user_state; do
  grep -q " TABLE DATA public $table " "$work/list"
done
if [ "$(date -u +%u)" = 7 ] || [ "${BACKUP_CHECK:-}" = full ]; then
  restore.sh --into colophon_check "$work/db.dump"
fi

age --recipient "$BACKUP_PUBLIC_KEY" --output "$work/colophon-$stamp.dump.age" "$work/db.dump"
mv "$work/colophon-$stamp.dump.age" "$dir/"
file="$dir/colophon-$stamp.dump.age"
find "$dir" -maxdepth 1 -name 'colophon-*.dump.age' -mtime +6 -delete

offsite=false
if [ -n "${BACKUP_BUCKET:-}" ]; then
  to="offsite:$BACKUP_BUCKET"
  rclone copyto "$file" "$to/daily/colophon-$stamp.dump.age"
  [ "$(date -u +%u)" != 7 ] || rclone copyto "$file" "$to/weekly/colophon-$stamp.dump.age"
  rclone delete --min-age 7d "$to/daily" 2>/dev/null || true
  rclone delete --min-age 29d "$to/weekly" 2>/dev/null || true
  offsite=true
fi

printf '{"finishedAt":"%s","bytes":%s,"offsite":%s}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(stat -c %s "$file")" "$offsite" > "$work/status"
chmod 644 "$work/status"
mv "$work/status" "$dir/status.json"
echo "backup of $stamp done, $(du -h "$file" | cut -f1), offsite: $offsite"
