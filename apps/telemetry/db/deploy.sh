#!/usr/bin/env bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
hostname="${TELEMETRY_DB_HOSTNAME:-telemetry-db.getbb.app}"
target="${TELEMETRY_DB_SSH_TARGET:-root@$hostname}"
read -r -a ssh_options <<< "${TELEMETRY_DB_SSH_OPTIONS:-}"

remote() {
  ssh "${ssh_options[@]}" "$target" "$@"
}

remote "command -v rsync >/dev/null || (apt-get update -qq && apt-get install -y -qq rsync >/dev/null)"
rsync -az --delete --exclude .env --exclude .config-hash --exclude README.md \
  -e "ssh ${ssh_options[*]}" "$here/" "$target:/opt/bb-telemetry-db/"
remote "TELEMETRY_DB_HOSTNAME=$hostname /opt/bb-telemetry-db/apply.sh"
