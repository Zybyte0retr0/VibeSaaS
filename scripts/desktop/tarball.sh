#!/usr/bin/env bash
# Gera o .tar.gz portátil a partir de um bundle já preparado (bundle/TalkByte + resources/app).
# Uso: bash scripts/desktop/tarball.sh [bundle] [packages] [versão]
# O conteúdo vem do bundle local; nada é baixado aqui. Não versione o resultado.
set -euo pipefail
bundle=${1:-bundle}
out=${2:-packages}
version=${3:-0.1.0-preview.7}
name="TalkByte-$version-linux-x64"
here=$(cd "$(dirname "$0")" && pwd)
[ -x "$bundle/TalkByte" ] || { echo "Falta $bundle/TalkByte (renomeie o electron)." >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -a "$bundle" "$work/$name"
cp "$here/talkbyte-launcher.sh" "$work/$name/talkbyte-launcher"
chmod 755 "$work/$name/talkbyte-launcher"
ln -sf talkbyte-launcher "$work/$name/talkbyte"
cp "$here/LEIAME-linux.txt" "$work/$name/LEIAME-linux.txt"
[ -f "$work/$name/talkbyte.png" ] || cp "$here/../../apps/web/public/pwa/icon-512.png" "$work/$name/talkbyte.png"
chmod 4755 "$work/$name/chrome-sandbox" 2>/dev/null || chmod 755 "$work/$name/chrome-sandbox"
mkdir -p "$out"
tar --owner=0 --group=0 --numeric-owner --sort=name -C "$work" -cf - "$name" | gzip -9n >"$out/$name.tar.gz"
(cd "$out" && sha256sum "$name.tar.gz")
