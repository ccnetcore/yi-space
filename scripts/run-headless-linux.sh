#!/bin/sh
set -eu
root=$(dirname -- "$(readlink -f -- "$0")")
entry=headless
if [ "${0##*/}" = yispace ]; then entry=headless-cli; fi
export PATH="$root/nodejs/bin:$PATH"
exec "$root/nodejs/bin/node" "$root/dist/headless/$entry.js" "$@"
