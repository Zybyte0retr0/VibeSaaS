#!/usr/bin/env bash
set -euo pipefail
socket=$(mktemp -d /tmp/talkbyte-holder.XXXXXXXX)
id=$(docker run --rm -d --pull never --network none --user "$(id -u):$(id -g)" \
  --tmpfs /var/lib/postgresql/data:uid="$(id -u)",gid="$(id -g)",mode=0700 \
  -v "$socket:/var/run/postgresql" -e POSTGRES_HOST_AUTH_METHOD=trust \
  postgres:17.6-bookworm -c listen_addresses='')
trap 'docker stop "$id" >/dev/null; rmdir "$socket"' EXIT
for i in {1..60}; do
  if docker exec "$id" grep -qx postgres /proc/1/comm && docker exec "$id" pg_isready -U postgres -q; then break; fi
  sleep 1
done
docker exec "$id" createuser -U postgres --createrole --no-superuser --no-createdb fixture_owner
docker exec "$id" createdb -U postgres -O fixture_owner holder_test
TALKBYTE_RLS_TEST_SOCKET="$socket" node --test tests/holder-rls.test.ts
