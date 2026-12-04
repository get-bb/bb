#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

clickhouse() {
  docker compose exec -T clickhouse sh -c 'exec clickhouse-client --password "$CLICKHOUSE_ADMIN_PASSWORD" "$@"' clickhouse-client "$@"
}

if [ $# -eq 0 ]; then
  clickhouse --query "SELECT DISTINCT splitByChar('/', _path)[-2] AS backup FROM s3(telemetry_backups, filename = '*/.backup', format = 'RawBLOB') ORDER BY backup"
  exit 0
fi

name="$1"
table="${2:-telemetry.events}"
clickhouse --query "RESTORE TABLE telemetry.events AS $table FROM S3(telemetry_backups, '$name') SETTINGS allow_non_empty_tables = 1 FORMAT Null"
clickhouse --query "SELECT concat('restored ', toString(count()), ' rows into $table, newest from ', toString(max(received_at))) FROM $table"
