#!/usr/bin/env bash
set -euo pipefail
output=${1:?Informe o caminho absoluto do ZIP privado fora do checkout.}
cd "$(dirname "$0")/../.."
output=$(realpath -m -- "$output")
case "$output" in
  "$(pwd -P)"/*) printf '%s\n' 'Escolha um caminho fora do checkout.' >&2; exit 2 ;;
esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
zip -q "$work/Private-Setup.zip" .env.example docs/PRIVATE_SETUP.md scripts/setup/{private-setup.mjs,private-setup.sh,private-setup.ps1,generate-secret.mjs}
unzip -tq "$work/Private-Setup.zip"
install -m 600 "$work/Private-Setup.zip" "$output"
