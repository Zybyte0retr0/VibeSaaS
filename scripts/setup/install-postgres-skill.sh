#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
rev=c9be0e931b7930f7d02126d04774d904c381e7d7
name=supabase-postgres-best-practices
target=".agents/skills/$name"
if [[ -e "$target" ]]; then
  test "$(cat "$target/.source-revision")" = "$rev"
  exit
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -C "$work" init -q
git -C "$work" fetch -q --depth 1 https://github.com/supabase/agent-skills.git "$rev"
test "$(git -C "$work" rev-parse FETCH_HEAD)" = "$rev"
git -C "$work" archive "$rev" "skills/$name" LICENSE | tar -xf - -C "$work"
test -f "$work/skills/$name/SKILL.md"
test -z "$(find "$work/skills/$name" ! -type d ! \( -type f -name '*.md' \) -print)"
mkdir -p .agents/skills
cp "$work/LICENSE" "$work/skills/$name/LICENSE"
printf '%s\n' "$rev" > "$work/skills/$name/.source-revision"
mv -T "$work/skills/$name" "$target"
