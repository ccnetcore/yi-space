#!/bin/sh
set -eu
root=$(dirname -- "$(readlink -f -- "$0")")
entry=headless
if [ "${0##*/}" = yispace ]; then entry=headless-cli; fi
if [ -x "$root/runtime/bin/node" ]; then
  export PATH="$root/runtime/bin:$PATH"
fi
exec node "$root/dist/headless/$entry.js" "$@"
