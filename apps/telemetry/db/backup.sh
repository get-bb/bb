#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

clickhouse() {
  docker compose exec -T clickhouse sh -c 'exec clickhouse-client --password "$CLICKHOUSE_ADMIN_PASSWORD" "$@"' clickhouse-client "$@"
}

if ! grep -q '^BACKUP_S3_ACCESS_KEY_ID=.' .env; then
  echo "BACKUP_S3_ACCESS_KEY_ID is not set in .env, so nothing can be backed up." >&2
  exit 1
fi

stamp=$(date -u +%Y%m%dT%H%MZ)
base=$(clickhouse --query "SELECT extract(name, 'full-[0-9TZ]+') FROM system.backup_log WHERE status = 'BACKUP_CREATED' AND name LIKE '%full-%' AND event_time > now() - INTERVAL 156 HOUR ORDER BY event_time DESC LIMIT 1" 2>/dev/null || true)

if [ "${1:-}" = "full" ] || [ -z "$base" ]; then
  name="full-$stamp"
  clickhouse --query "BACKUP TABLE telemetry.events TO S3(telemetry_backups, '$name') FORMAT Null"
else
  name="incr-$stamp"
  clickhouse --query "BACKUP TABLE telemetry.events TO S3(telemetry_backups, '$name') SETTINGS base_backup = S3(telemetry_backups, '$base') FORMAT Null"
fi

clickhouse --query "SYSTEM FLUSH LOGS"
echo "backed up to $name${base:+ on top of $base}"
