#!/usr/bin/env bash
# Run from bb-box. Rebuild prerequisites once before using the loop and after editing built
# assets. A file filter narrows a platform, machines or app loop while working on one change.
set -eu
area=${1:?area: platform, machines, app, server or page}; shift
: "${BB_BOX_TEST_PORT:?Set BB_BOX_TEST_PORT to the start of your assigned 100 ports}"
export BB_BOX_ENGINES=chromium
export DO_CODE_JOIN_PORT=$((BB_BOX_TEST_PORT + 60)) DO_CODE_FRAME_PORT=$((BB_BOX_TEST_PORT + 90))
export DOCODE_BROWSER_TEST_PORT=$((BB_BOX_TEST_PORT + 96)) DOCODE_PREVIEW_TEST_PORT=$((BB_BOX_TEST_PORT + 97)) DOCODE_PANEL_TEST_PORT=$((BB_BOX_TEST_PORT + 98))
case $area in
  platform) dir=platform;; machines) dir=apps/machines;; app) dir=apps/do-code;;
  server) exec node do-code/check.ts;;
  page) exec pnpm --dir do-code/apps/web exec vp test run --config test/frame/vite.config.ts "$@";;
  *) echo "unknown area: $area" >&2; exit 2;;
esac
exec pnpm --dir "$dir" exec vitest run "$@"
