#!/usr/bin/env bash
# Disposable only. No TCP listener, persistent volume or port mapping.
set -euo pipefail
socket=$(mktemp -d /tmp/talkbyte-pg.XXXXXXXX)
id=$(docker run --rm -d --pull never --network none --user "$(id -u):$(id -g)" \
  --tmpfs /var/lib/postgresql/data:uid="$(id -u)",gid="$(id -g)",mode=0700 \
  -v "$socket:/var/run/postgresql" -e POSTGRES_HOST_AUTH_METHOD=trust \
  postgres:17.6-bookworm -c listen_addresses='')
trap 'docker stop "$id" >/dev/null; rmdir "$socket"' EXIT
for i in {1..60}; do
  if docker exec "$id" grep -qx postgres /proc/1/comm && docker exec "$id" pg_isready -U postgres -q; then break; fi
  sleep 1
done
docker exec "$id" createdb -U postgres talkbyte_test
export TALKBYTE_PG_PSQL="docker exec -i $id psql -U postgres -d talkbyte_test"
node --experimental-transform-types --test tests/postgres-concurrency.test.ts
docker exec "$id" createdb -U postgres pool_test
TALKBYTE_TEST_SOCKET="$socket" node --experimental-transform-types --test tests/postgres-pool.test.ts
docker exec "$id" createdb -U postgres notices_test
TALKBYTE_TEST_SOCKET="$socket" node --experimental-transform-types --test --test-name-pattern=1015 tests/checkpoint-migrations.test.ts
# Each suite below seeds fixtures and expects an empty database of its own.
for suite in agent-chats agent-notices device-link notifications; do
  docker exec "$id" createdb -U postgres "${suite//-/_}_test"
  TALKBYTE_TEST_SOCKET="$socket" node --experimental-transform-types --test "tests/$suite.test.ts"
done
