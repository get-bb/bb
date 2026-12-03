#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
export DEBIAN_FRONTEND=noninteractive

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq docker.io docker-compose-v2 >/dev/null
fi

install -m 0644 host/52bb-telemetry-db-upgrades /etc/apt/apt.conf.d/52bb-telemetry-db-upgrades
install -m 0644 host/bb-telemetry-db-*.service host/bb-telemetry-db-*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now bb-telemetry-db-update.timer bb-telemetry-db-backup.timer >/dev/null 2>&1

if [ ! -f .env ]; then
  (
    umask 077
    {
      echo "TELEMETRY_DB_HOSTNAME=${TELEMETRY_DB_HOSTNAME:?the first run needs TELEMETRY_DB_HOSTNAME}"
      echo "CLICKHOUSE_ADMIN_PASSWORD=$(openssl rand -hex 24)"
      echo "CLICKHOUSE_INGEST_PASSWORD=$(openssl rand -hex 24)"
      echo "CLICKHOUSE_READER_PASSWORD=$(openssl rand -hex 24)"
    } > .env
  )
fi

config_hash=$(cat Caddyfile clickhouse/config.d/* | sha256sum | cut -d' ' -f1)
previous_hash=$(cat .config-hash 2>/dev/null || true)

docker compose up -d --remove-orphans --quiet-pull --wait
if [ -n "$previous_hash" ] && [ "$previous_hash" != "$config_hash" ]; then
  docker compose restart
  docker compose up -d --wait
fi
echo "$config_hash" > .config-hash

clickhouse() {
  docker compose exec -T clickhouse sh -c 'exec clickhouse-client --password "$CLICKHOUSE_ADMIN_PASSWORD" "$@"' clickhouse-client "$@"
}

clickhouse --query "CREATE DATABASE IF NOT EXISTS telemetry"
clickhouse --query "CREATE TABLE IF NOT EXISTS telemetry.schema_migrations (name String, applied_at DateTime DEFAULT now()) ENGINE = MergeTree ORDER BY name"

for file in migrations/*.sql; do
  name=$(basename "$file")
  applied=$(clickhouse --param_name="$name" --query "SELECT count() FROM telemetry.schema_migrations WHERE name = {name:String}")
  if [ "$applied" = "0" ]; then
    clickhouse --multiquery < "$file"
    clickhouse --param_name="$name" --query "INSERT INTO telemetry.schema_migrations (name) VALUES ({name:String})"
    echo "applied $name"
  fi
done

clickhouse --query "SELECT concat('clickhouse ', version(), ', ', toString(count()), ' migrations applied') FROM telemetry.schema_migrations"
