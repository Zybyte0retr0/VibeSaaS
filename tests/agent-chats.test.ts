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
  return openPostgres(socket,'agent_chats_test','postgres');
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

import { AgentSessions } from '../apps/web/src/agent-sessions.ts';

async function generate(db:Database, p:Awaited<ReturnType<typeof setup>>) {
  const {owner,workspace,device,connection,hash,chat} = p;
  const jobs = new AgentSessions(db);
  const id = await jobs.create(owner,workspace,device,'small','synthetic-input',connection,hash,null,chat);
  assert(id);
  const op = 'agent.text.generate';
  const grant = await jobs.issueDispatchGrant(id,device,op,'small',connection);
  assert(grant && await jobs.consumeDispatchGrant(id,device,op,'small',grant.token,connection));
  assert(await jobs.apply(id,device,'text',1,'synthetic-',connection));
  jobs.closeChat(id);
  assert(await jobs.apply(id,device,'text',2,'answer',connection));
  return {id, finish:()=>jobs.apply(id,device,'completed',3,'',connection)};
}

test('consentimento sem retroatividade, conclusão única e retenção independente da auditoria',async t=>{
  const db = await open();
  t.after(()=>db.close());
  const p = await setup(db);
  const policy = (days:number|null)=>setRetention(db,p,p.chat,days);
  const read = async ()=>(await readChat(db,p,p.chat))!.messages;
  const off = await generate(db,p);
  assert(await policy(7));
  assert(await off.finish());
  assert.deepEqual(await read(),[]);
  const removed = await generate(db,p);
  assert(await policy(null));
  assert(await policy(30));
  assert(await removed.finish());
  assert.deepEqual(await read(),[]);
  for (const days of [7,30,90]) {
    assert(await policy(days));
    const run = await generate(db,p);
    assert.deepEqual((await read()).map(m=>m.body),['synthetic-input']);
    assert(await run.finish());
    assert.equal(await run.finish(),false);
    await db.query('DELETE FROM agent_job WHERE id=$1',[run.id]);
    const messages = await read();
    assert.deepEqual(messages.map(m=>m.body),['synthetic-input','synthetic-answer']);
    for (const m of messages) assert.equal(m.expires_at.getTime()-messages[0].created_at.getTime(),days*86400000);
    assert(await policy(null));
  }
});

// Pause the first transaction after its writes and before COMMIT, while the second starts.
test('duas ordens de commit entre exclusão e conclusão',async t=>{
  const db = await open();
  const second = socket ? await open() : db;
  t.after(async()=>{ if (socket) await second.close(); await db.close(); });
  const p = await setup(db);
  for (const eraseFirst of [true,false]) {
    assert(await setRetention(db,p,p.chat,7));
    let pause = false;
    const ready = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const held:Database = {...db,transaction:fn=>db.transaction(async tx=>{
      const result = await fn(tx);
      if (pause) { ready.resolve(); await resume.promise; }
      return result;
    })};
    const run = await generate(eraseFirst ? second : held,p);
    const erase = ()=>setRetention(eraseFirst ? held : second,p,p.chat,null);
    pause = true;
    const first = eraseFirst ? erase() : run.finish();
    await Promise.race([ready.promise,first.then(()=>assert.fail('transação não foi suspensa'))]);
    const last = eraseFirst ? run.finish() : erase();
    let waited = false;
    try {
      if (socket) {
        for (let i=0;i<80 && !waited;i++) {
          waited = (await db.query(`
            SELECT pid FROM pg_stat_activity
            WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0
          `)).rows.length > 0;
          if (!waited) await new Promise(resolve=>setTimeout(resolve,10));
        }
      }
    } finally { resume.resolve(); }
    assert.deepEqual(await Promise.all([first,last]),[true,true]);
    if (socket) assert(waited,'a segunda conexão deve aguardar a primeira');
    assert.deepEqual((await db.query('SELECT body FROM agent_chat_message WHERE chat_id=$1',[p.chat])).rows,[]);
  }
});
