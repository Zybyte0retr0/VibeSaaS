import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { AgentNotices } from '../apps/web/src/agent-notices.ts';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

const socket=process.env.TALKBYTE_TEST_SOCKET;
const sources=new Set(['codex@fixture']);
function open(path?:string) {
  if (!socket) return openDatabase(path);
  assert.match(socket,/^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  return openPostgres(socket,'agent_notices_test','postgres');
}

async function setup(db:Database) {
  const {rows:[fixture]}=await db.query<{owner:string;device:string;connection:string}>(`
    WITH person AS (
      INSERT INTO account(name,email,password) VALUES ('Test',$1,'fixture') RETURNING id
    ), space AS (
      INSERT INTO workspace(owner_id,name) SELECT id,'Test' FROM person RETURNING owner_id,id
    ), machine AS (
      INSERT INTO device(name,token_hash,workspace_id) SELECT 'PC', $2,id FROM space RETURNING id
    )
    INSERT INTO agent_connection(owner_id,device_id,adapter_id,instance_label,model,version,contract_version,capabilities,auth_state,enabled)
    SELECT space.owner_id,machine.id,'codex','test','small','fixture',3,'["limit.read"]','ok',true FROM machine,space
    RETURNING owner_id AS owner,device_id AS device,id AS connection`,[randomUUID()+'@example.test',randomUUID()]);
  return fixture;
}

function sample(connection:string,state:string,cycle:number,observedAt:number,sequence=observedAt) {
  return new URLSearchParams({connection,state,cycle:String(cycle),observedAt:String(observedAt),sequence:String(sequence)});
}

test('limites por instância rejeitam replay, estimativas e vazamento entre dispositivos',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'talkbyte-meter-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const db=await open(folder);
  const other=socket ? await open() : db;
  const a=await setup(db);
  const b=await setup(db);
  try {
    const inbox=new AgentNotices(db,sources);
    const now=Date.now();
    const report=(state:string,offset:number,cycle=1)=>inbox.report(a.device,sample(a.connection,state,cycle,now+offset),now);
    assert(!await report('unknown',-11));
    assert(!await report('estimated',-10));
    assert(!await report('available',100));
    assert(!await new AgentNotices(db).report(a.device,sample(a.connection,'limited',1,now-9)));
    assert(!await inbox.report(b.device,sample(a.connection,'limited',1,now-9)));
    assert(await report('limited',-8));
    assert(await inbox.report(b.device,sample(b.connection,'available',1,now-7)));
    assert.deepEqual(await inbox.list(b.owner),[]);
    assert.deepEqual(await inbox.list(a.owner),[]);
    const returns=await Promise.all([db,other].map(client=>new AgentNotices(client,sources)
      .report(a.device,sample(a.connection,'available',1,now-6))));
    assert.equal(returns.filter(Boolean).length,1);
    assert(!await report('limited',-5));
    assert(await report('available',-4));
    assert(await report('limited',-3,2));
    assert(!await report('available',-2));
    assert(!await inbox.report(a.device,sample(a.connection,'available',2,now-2,1)));
    assert(!await report('available',-20,2));
    const notices=await inbox.list(a.owner);
    assert.equal(notices.length,1);
    assert(!await inbox.read(b.owner,notices[0].id,hashToken(await createSession(db,b.owner))));
  } finally {
    if(socket) await other.close();
    await db.close();
  }
  const restarted=await open(folder);
  try {
    const inbox=new AgentNotices(restarted,sources);
    assert.equal((await inbox.list(a.owner)).length,1);
    assert(await inbox.report(a.device,sample(a.connection,'available',2,Date.now())));
    assert.equal((await inbox.list(a.owner)).length,2);
    await restarted.query('UPDATE device SET revoked_at=now() WHERE id=$1',[a.device]);
    assert.deepEqual(await inbox.list(a.owner),[]);
    assert(!await inbox.report(a.device,sample(a.connection,'limited',3,Date.now())));
  } finally {await restarted.close();}
});

test('adaptador de cota não ganha permissão de execução nem transmite campos extras', async () => {
  const { createRegistry } = await import(new URL('../apps/bridge/adapters/registry.mjs', import.meta.url).href);
  const entry = { id: 'fixture', create: () => ({
    models: async () => ['a'], streamText() { throw new Error('unexpected'); },
    readLimit: async () => ({ cycle: 2, observedAt: Date.now(), state: 'limited', private: 'discard' })
  }) };
  assert.throws(() => createRegistry([entry, entry]));
  const registry = createRegistry([entry]);
  await assert.rejects(registry.connect('unregistered', 'a'));
  await assert.rejects(registry.connect('fixture', 'b'));
  const connection = await registry.connect('fixture', 'a');
  assert.equal(connection.execution, undefined);
  assert(await connection.reportLimit(async (endpoint: string, fields: object) => {
    assert.equal(endpoint, 'limit');
    assert.deepEqual(Object.keys(fields).sort(), ['cycle', 'model', 'observedAt', 'provider', 'state']);
    return { status: 204 };
  }));
});

test('a paginação desempata por ID e duas leituras preservam o aviso concorrente',async t=>{
  const db=await open();
  t.after(()=>db.close());
  const other=socket ? await open() : db;
  if (socket) t.after(()=>other.close());
  const a=await setup(db);
  const inbox=new AgentNotices(db);
  const hash=hashToken(await createSession(db,a.owner));
  const add=(first:number,last:number)=>db.query(`
    INSERT INTO limit_notice(owner_id,connection_id,model,cycle,kind,created_at)
    SELECT $1,$2,'small',n,'confirmed',now() FROM generate_series($3::int,$4::int) n`,
    [a.owner,a.connection,first,last]);
  await add(1,21);
  const first=await inbox.page(a.owner);
  assert.equal(first.unread,21);
  assert.equal(first.items.length,20);
  assert(first.next);
  const id=first.items[0].id;
  const [one,two]=await Promise.all([inbox.read(a.owner,id,hash),new AgentNotices(other).read(a.owner,id,hash),add(22,22)]);
  assert(one && two);
  const last=await inbox.page(a.owner,first.next);
  assert.equal(last.unread,21);
  assert.equal(last.items.length,1);
  assert.equal(last.next,null);
  assert(!first.items.some(item=>item.id===last.items[0].id));
  assert(!await inbox.read(a.owner,last.items[0].id,'invalid'));
});

test('lembrete só por solicitação, sobrevive ao reinício e não confirma nem duplica a cota',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'talkbyte-reminder-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  let db=await open(folder);
  t.after(()=>db.close());
  const a=await setup(db);
  const b=await setup(db);
  const hash=hashToken(await createSession(db,a.owner));
  const otherHash=hashToken(await createSession(db,b.owner));
  let inbox=new AgentNotices(db,sources);
  const now=Date.now();
  const request=(cycle:number,enabled=true,reset=now+cycle*1000)=>new URLSearchParams({
    connection:a.connection,model:'small',cycle:String(cycle),enabled:String(enabled),resetAt:String(reset)
  });
  async function limit(cycle:number) {
    const fields=sample(a.connection,'limited',cycle,now+cycle*1000-500);
    fields.set('resetAt',String(now+cycle*1000));
    assert(await inbox.report(a.device,fields,now+cycle*1000-500));
  }
  const set=(cycle:number,enabled=true)=>inbox.remind(a.owner,hash,request(cycle,enabled),now+cycle*1000-400);
  const ready=(cycle:number)=>inbox.report(a.device,sample(a.connection,'available',cycle,now+cycle*1000),now+cycle*1000);
  await limit(1);
  assert(!await inbox.remind(b.owner,otherHash,request(1),now));
  assert(!await inbox.remind(a.owner,hash,request(1,true,now+42),now));
  assert(!await inbox.remind(a.owner,'invalid',request(1),now));
  assert(!await set(2));
  await inbox.sweep(now+1000);
  assert.deepEqual(await inbox.list(a.owner),[]);
  await limit(2);
  assert(await set(2));
  assert(await set(2,false));
  await inbox.sweep(now+2000);
  assert.deepEqual(await inbox.list(a.owner),[]);
  await limit(3);
  assert(await set(3));
  await limit(4);
  await inbox.sweep(now+3000);
  assert.deepEqual(await inbox.list(a.owner),[]);
  assert(await set(4));
  await db.close();
  db=await open(folder);
  inbox=new AgentNotices(db,sources);
  const second=socket ? await open() : db;
  if (socket) t.after(()=>second.close());
  const worker=new AgentNotices(second,sources);
  await inbox.sweep(now+3999);
  assert.deepEqual(await inbox.list(a.owner),[]);
  await Promise.all([inbox.sweep(now+4000),worker.sweep(now+4000)]);
  assert.deepEqual((await inbox.list(a.owner)).map(n=>n.kind),['estimated']);
  assert(await ready(4));
  await limit(5);
  assert(await set(5));
  assert(await ready(5));
  await inbox.sweep(now+5000);
  assert.deepEqual((await inbox.list(a.owner)).map(n=>n.kind).sort(),['confirmed','confirmed','estimated']);
  await limit(6);
  assert(await set(6));
  const [,confirmed]=await Promise.all([worker.sweep(now+6000),ready(6)]);
  assert(confirmed);
  const notices=await inbox.list(a.owner);
  assert.equal(notices.filter(n=>n.kind==='confirmed').length,3);
  assert([4,5].includes(notices.length));
  await limit(7);
  assert(await set(7));
  await db.query('UPDATE agent_connection SET revoked_at=now() WHERE id=$1',[a.connection]);
  await worker.sweep(now+7000);
  const {rows}=await db.query('SELECT id FROM limit_notice WHERE connection_id=$1 AND cycle=7',[a.connection]);
  assert.equal(rows.length,0);
});
