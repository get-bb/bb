#!/usr/bin/env bash
set -euo pipefail
node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).serverDataDir)' "${1:?backend readiness file}"
