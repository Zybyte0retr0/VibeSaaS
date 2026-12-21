#!/usr/bin/env bash
# Gera o pacote Arch (.pkg.tar.zst) a partir do .tar.gz portátil local. Nada é baixado.
# Uso: bash scripts/desktop/arch/empacotar.sh <TalkByte-...-linux-x64.tar.gz> [sha256 esperado]
# O SHA-256 do arquivo é calculado e, se você passar o valor publicado, precisa ser idêntico. Roda como usuário comum
# (makepkg recusa root). Resultado em packages/ (fora do Git).
set -euo pipefail
archive=${1:?Informe o .tar.gz portátil (gerado por scripts/desktop/tarball.sh).}
expected=${2:-}
[ -f "$archive" ] || { echo "Arquivo não encontrado: $archive" >&2; exit 1; }
[ "$(id -u)" != 0 ] || { echo "Rode como usuário comum: o makepkg recusa root." >&2; exit 1; }
command -v makepkg >/dev/null || { echo "makepkg não encontrado (pacote pacman/base-devel do Arch)." >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
actual=$(sha256sum "$archive" | cut -d' ' -f1)
if [ -n "$expected" ] && [ "$expected" != "$actual" ]; then
  printf 'SHA-256 diferente do informado.\n  esperado:  %s\n  calculado: %s\n' "$expected" "$actual" >&2
  exit 1
fi
name=$(basename "$archive")
[[ $name =~ ^TalkByte-(.+)-linux-x64\.tar\.gz$ ]] || { echo "Nome inesperado: $name" >&2; exit 1; }
version=${BASH_REMATCH[1]}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$archive" "$work/$name"
sed -e "s/^sha256sums=.*/sha256sums=('$actual')/" -e "s/^pkgver=.*/pkgver=${version//-/_}/" "$here/PKGBUILD" >"$work/PKGBUILD"
(cd "$work" && PKGDEST="$repo/packages" makepkg --force --clean)
(cd "$repo/packages" && sha256sum talkbyte-preview-*.pkg.tar.*)
