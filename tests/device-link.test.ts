import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, migrate } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

const socket = process.env.TALKBYTE_TEST_SOCKET;
async function open() {
  if (!socket) return openDatabase();
  assert.match(socket, /^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  return openPostgres(socket,'pool_test','postgres');
}

test('1013 mantém sessões, histórico e pareamento independentes do vínculo', async t => {
  const db = await open();
  t.after(() => db.close());
  await db.exec(`
    INSERT INTO account(name,email,password) VALUES ('Test','legacy@example.test','fixture');
    INSERT INTO session(token_hash,account_id) SELECT 'fixture',id FROM account;
    INSERT INTO workspace(owner_id,name) SELECT id,'Fixture' FROM account;
    INSERT INTO device(workspace_id,token_hash,name) SELECT id,'fixture','Fixture' FROM workspace;
    INSERT INTO agent_job(owner_id,workspace_id,device_id,model,state)
      SELECT w.owner_id,w.id,d.id,'legacy','completed' FROM workspace w JOIN device d ON d.workspace_id=w.id;
  `);
  await migrate(db);
  assert.deepEqual((await db.query('SELECT mobile,device_link_id FROM session,agent_job')).rows,
    [{mobile:false,device_link_id:null}]);
  assert.equal((await db.query('SELECT id FROM active_device_link')).rows.length,0);
});
