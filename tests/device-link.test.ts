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

import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { confirmLink, issueLink, redeemLink, linkedDevices, revokeLink } from '../apps/web/src/device-link.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { randomUUID } from 'node:crypto';
import type { Database } from '../apps/web/src/database.ts';

async function setup(db:Database) {
  const {rows:[{id:owner}]} = await db.query<{id:string}>(
    "INSERT INTO account(name,email,password) VALUES ('Demo',$1,'fixture') RETURNING id",[randomUUID()+'@example.test']);
  const workspace = await db.transaction(tx => insertWorkspace(tx,owner,'Demo'));
  const {rows:[{id:device}]} = await db.query<{id:string}>(
    "INSERT INTO device(name,token_hash,workspace_id) VALUES ('Demo',$1,$2) RETURNING id",[randomUUID(),workspace]);
  const session = async () => ({owner,workspace,hash:hashToken(await createSession(db,owner))});
  return { desktop:await session(), phone:await session(), device, session };
}

test('código de uso único, prazo, isolamento, confirmação física e revogação',async t=>{
  const db=await open();
  t.after(()=>db.close());
  const {desktop,phone,device,session}=await setup(db);
  const other=await setup(db);
  const expired=await issueLink(db,desktop,device);
  assert(expired);
  await db.query("UPDATE device_link_code SET expires_at=now()-interval '1 second' WHERE desktop_device_id=$1",[device]);
  assert.equal(await redeemLink(db,phone,expired.code,'X'),undefined);
  const issued=await issueLink(db,desktop,device);
  assert(issued);
  assert.equal(await redeemLink(db,other.phone,issued.code,'X'),undefined);
  const second=await session();
  const ids=await Promise.all([phone,second].map(p=>redeemLink(db,p,issued.code,'Phone')));
  assert.equal(ids.filter(Boolean).length,1);
  const id=ids.find(Boolean)!;
  const winner=ids[0]?phone:second;
  assert.equal((await linkedDevices(db,winner))[0].active,false);
  assert.equal(await confirmLink(db,other.device,id,true),false);
  assert.equal(await confirmLink(db,device,id,true),true);
  assert.equal(await confirmLink(db,device,id,true),false);
  assert.equal((await linkedDevices(db,desktop))[0].active,true);
  assert.equal(await issueLink(db,winner,device),undefined);
  assert.equal(await revokeLink(db,other.phone,id),undefined);
  assert(await revokeLink(db,winner,id));
  assert.deepEqual(await linkedDevices(db,desktop),[]);
  assert.equal(await redeemLink(db,winner,issued.code,'X'),undefined);
});
