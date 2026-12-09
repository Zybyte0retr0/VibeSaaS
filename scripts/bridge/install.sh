#!/bin/sh
set -eu
command -v node >/dev/null 2>&1 || { echo 'Instale Node.js 24 ou posterior.' >&2; exit 1; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
exec node "$here/install.mjs" "$@"
