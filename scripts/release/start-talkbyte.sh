#!/bin/sh
set -eu
umask 077
command -v node >/dev/null 2>&1 || {
    printf '%s\n' 'TalkByte: instale Node.js 24 ou posterior com npm.' >&2
    exit 1
}
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
exec node "$here/scripts/release/launch.mjs" "$@"
