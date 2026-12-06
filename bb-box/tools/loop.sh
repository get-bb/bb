#!/usr/bin/env bash
# Run from bb-box. Rebuild prerequisites once before using the loop and after editing built
# assets. A file filter narrows a platform or Machines loop while working on one change.
set -eu
area=${1:?area: platform or machines}; shift
: "${BB_BOX_TEST_PORT:?Set BB_BOX_TEST_PORT to the start of your assigned 100 ports}"
export BB_BOX_ENGINES=chromium
case $area in
  platform) dir=platform;; machines) dir=apps/machines;;
  *) echo "unknown area: $area" >&2; exit 2;;
esac
exec pnpm --dir "$dir" exec vitest run "$@"
