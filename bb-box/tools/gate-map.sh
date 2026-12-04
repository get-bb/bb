#!/usr/bin/env bash
# Read a NUL-delimited git diff --no-renames --name-only -z. Unknown means all, never none.
set -eu
all='check package docode web'
suites=' '
while IFS= read -r -d '' file; do
  case "$file" in
    bb-box/apps/machines/*|bb-box/apps/hello/*|bb-box/package/*|bb-box/packages/starter/*) add='check package';;
    bb-box/apps/do-code/*) add='check package web';;
    bb-box/do-code/apps/web/*|bb-box/do-code/check-web.ts) add='check package web';;
    bb-box/do-code/check.ts|bb-box/do-code/plugins/test/*|bb-box/do-code/packages/server/test/*) add='check docode';;
    *) add="$all";;
  esac
  suites+="$add "
done
result=(); for s in $all; do [[ $suites != *" $s "* ]] || result+=("$s"); done
# No changes is *not* evidence that this hash passed. An explicit run still runs everything.
echo "${result[*]:-$all}"
