#!/bin/sh
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
cd "$here"
exec node dist/apps/web/src/main.js
