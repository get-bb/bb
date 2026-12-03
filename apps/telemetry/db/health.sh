#!/usr/bin/env bash
set -euo pipefail

url="https://${TELEMETRY_DB_HOSTNAME:-telemetry-db.getbb.app}/"
max_silent_hours="${TELEMETRY_DB_MAX_SILENT_HOURS:-3}"
max_disk_percent="${TELEMETRY_DB_MAX_DISK_PERCENT:-70}"

query() {
  curl --silent --show-error --fail-with-body --max-time 30 \
    -H "X-ClickHouse-User: reader" \
    -H "X-ClickHouse-Key: ${TELEMETRY_DB_READER_PASSWORD:?}" \
    --data-binary "$1" "$url"
}

status=0

recent=$(query "SELECT count() FROM telemetry.events WHERE received_at > now() - INTERVAL $max_silent_hours HOUR")
if [ "$recent" = "0" ]; then
  echo "No telemetry reached ClickHouse in the last $max_silent_hours hours."
  status=1
fi

disk=$(query "SELECT toUInt8(round(100 * (1 - free_space / total_space))) FROM system.disks WHERE name = 'default'")
if [ "$disk" -gt "$max_disk_percent" ]; then
  echo "The ClickHouse disk is $disk% full."
  status=1
fi

echo "$recent events in the last $max_silent_hours hours, disk $disk% full"
exit "$status"
