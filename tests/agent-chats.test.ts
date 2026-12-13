import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { announce, manageConnection } from '../apps/web/src/agent-connections.ts';
import { purgeChatBatch, readChat, setRetention } from '../apps/web/src/agent-chats.ts';

const socket = process.env.TALKBYTE_TEST_SOCKET;
function open() {
  if (!socket) return openDatabase();
  assert.match(socket,/^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  return openPostgres(socket,'pool_test','postgres');
}

async function setup(db:Database) {
  const {rows:[{id:owner}]} = await db.query<{id:string}>(
    "INSERT INTO account(name,email,password) VALUES ('Test',$1,'fixture') RETURNING id",[randomUUID()+'@example.test']);
  const workspace = await db.transaction(tx=>insertWorkspace(tx,owner,'Fixture'));
  const {rows:[{id:device}]} = await db.query<{id:string}>(
    "INSERT INTO device(name,token_hash,workspace_id) VALUES ('Test',$1,$2) RETURNING id",[randomUUID(),workspace]);
  const hash = hashToken(await createSession(db,owner));
  const connection = await announce(db,device,new URLSearchParams({adapter:'codex',version:'1',model:'small',
    contractVersion:'3',instance:'test',auth:'ok',capabilities:'detect,auth.status,chat.text'}));
  assert(connection);
  await manageConnection(db,owner,workspace,connection,'connect',hash);
  const {rows:[{id:chat}]} = await db.query<{id:string}>('SELECT id FROM agent_chat WHERE connection_id=$1',[connection]);
  return {owner,workspace,hash,device,connection,chat};
}

test('histórico privado desativado por padrão, expiração e exclusão seletiva',async t=>{
  const db = await open();
  t.after(()=>db.close());
  const a = await setup(db);
  const b = await setup(db);
  assert.deepEqual(await readChat(db,a,a.chat),{id:a.chat,retention_days:null,messages:[]});
  assert.equal(await setRetention(db,a,a.chat,31),false);
  assert.equal(await setRetention(db,b,a.chat,7),false);
  assert.equal(await readChat(db,{...a,workspace:b.workspace},a.chat),undefined);
  for (const user of [a,b]) {
    for (const days of [7,30,90]) assert(await setRetention(db,user,user.chat,days));
    await db.query(`INSERT INTO agent_chat_message(chat_id,attempt_id,role,body,created_at,expires_at)
      VALUES ($1,gen_random_uuid(),'user','expired',now()-interval '8 days',now()-interval '1 day'),
             ($1,gen_random_uuid(),'user','active',now(),now()+interval '1 day')`,[user.chat]);
    assert.deepEqual((await readChat(db,user,user.chat))?.messages.map(m=>m.body),['active']);
  }
  assert.equal(await readChat(db,b,a.chat),undefined);
  assert.equal(await purgeChatBatch(db),2);
  assert.equal(await purgeChatBatch(db),0);
  assert(await setRetention(db,a,a.chat,null));
  assert(await setRetention(db,a,a.chat,30));
  assert.deepEqual((await readChat(db,a,a.chat))?.messages,[]);
  assert.equal((await readChat(db,b,b.chat))?.messages.length,1);
  await manageConnection(db,b.owner,b.workspace,b.connection,'disconnect',b.hash);
  assert.equal(await readChat(db,b,b.chat),undefined);
  assert.equal(await setRetention(db,b,b.chat,7),false);
  assert(await setRetention(db,b,b.chat,null));
});
