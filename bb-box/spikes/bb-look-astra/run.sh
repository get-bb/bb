#!/bin/sh
set -eu
cd "$(dirname "$0")"
# Use exactly the shell's installed UI dependencies, without a second lockfile.
[ -e node_modules ] || ln -s ../../platform/node_modules node_modules
exec node_modules/.bin/vite "$@"
