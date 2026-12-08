#!/usr/bin/env bash
set -euo pipefail

scan_mode=${1:-dir}
case "$scan_mode" in dir|git) ;; *) exit 2 ;; esac
version=8.24.2
archive="gitleaks_${version}_linux_x64.tar.gz"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl --fail --silent --show-error --location --max-time 60 \
  "https://github.com/gitleaks/gitleaks/releases/download/v${version}/${archive}" \
  --output "$work/$archive"
(
  cd "$work"
  printf '%s  %s\n' fa0500f6b7e41d28791ebc680f5dd9899cd42b58629218a5f041efa899151a8e "$archive" |
    sha256sum --check --status
  tar -xzf "$archive" gitleaks
)

if [[ "$scan_mode" == git ]]; then
  "$work/gitleaks" git --redact --no-banner .
else
  files="$work/files"
  mkdir "$files"
  git ls-files --cached --others --exclude-standard -z |
    tar --create --file "$work/source.tar" --null --verbatim-files-from --no-recursion --files-from=-
  tar --extract --file "$work/source.tar" --directory "$files"
  "$work/gitleaks" dir --redact --no-banner "$files"
fi
