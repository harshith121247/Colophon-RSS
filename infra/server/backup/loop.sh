#!/bin/bash
# One backup a night at 21:00 UTC (02:30 in India), and one right away when there is none yet.
set -u
hour=${BACKUP_HOUR_UTC:-21}
[ -f "${BACKUP_DIR:-/backups}/status.json" ] || backup.sh || echo 'backup failed; next try tonight'
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today $hour:00" +%s)
  [ "$next" -gt "$now" ] || next=$((next + 86400))
  sleep $((next - now)) &
  wait $!
  # One more try after ten minutes: most failures are a moment without connection.
  backup.sh || { sleep 600 & wait $!; backup.sh; } || echo 'backup failed; next try tomorrow'
done
