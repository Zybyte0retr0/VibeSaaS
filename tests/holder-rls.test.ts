import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { getMine, holderRead, listMine } from '../apps/web/src/privacy.ts';

const socket = process.env.TALKBYTE_RLS_TEST_SOCKET;
test('PostgreSQL descartável: RLS do titular, eventos, concorrência e rollback', { skip: !socket }, async t => {
  const db = await openPostgres(socket!, 'holder_test', 'postgres');
  t.after(() => db.close());
  const { rows: users } = await db.query<{ id: string }>(`INSERT INTO account(name,email,password)
    VALUES ('A','a@example.test','fixture'),('B','b@example.test','fixture') RETURNING id`);
  for (const [index, user] of users.entries()) {
    await db.query(`WITH created AS (INSERT INTO privacy_request(protocol,account_id,channel,kind)
      VALUES ($1,$2,'account','access') RETURNING id)
      INSERT INTO privacy_request_event(request_id,actor_role,action) SELECT id,'holder','opened' FROM created`,
    ['LGPD-2026-0000000' + index, user.id]);
  }
  await db.exec(await readFile('scripts/setup/privacy-reader.sql', 'utf8'));
  process.env.TALKBYTE_HOLDER_RLS = '1';
  const [a,b] = users;
  assert.equal((await listMine(db, a.id)).length, 1);
  assert.equal((await getMine(db, a.id, 'LGPD-2026-00000000'))?.events.length, 1);
  assert.equal(await getMine(db, b.id, 'LGPD-2026-00000000'), undefined);
  await Promise.all(Array.from({ length: 8 }, (_, i) => {
    const account = users[i % 2].id;
    return holderRead(db, account, async tx => {
      assert.deepEqual((await tx.query('SELECT account_id FROM privacy_request')).rows, [{ account_id: account }]);
      assert.equal((await tx.query('SELECT id FROM privacy_request_event')).rows.length, 1);
    });
  }));
  await assert.rejects(holderRead(db, a.id, tx => tx.query("UPDATE privacy_request SET detail='x'")), /permission denied/);
  await db.transaction(async tx => {
    await tx.exec('SET LOCAL ROLE talkbyte_holder');
    assert.deepEqual((await tx.query('SELECT id FROM privacy_request')).rows, []);
    assert.deepEqual((await tx.query('SELECT id FROM privacy_request_event')).rows, []);
  });
  assert.equal((await db.query('SELECT id FROM privacy_request')).rows.length, 2);
});
