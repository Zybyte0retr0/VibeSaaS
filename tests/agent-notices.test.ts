import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  return openPostgres(socket,'pool_test','postgres');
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
    assert(!await inbox.read(b.owner,notices[0].id));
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
