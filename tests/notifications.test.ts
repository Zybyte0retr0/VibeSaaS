import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createSession } from '../apps/web/src/auth.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

const defaults = { limitNotices:true, agentDone:true, mentions:true, feeds:false };
const changed = { limitNotices:false, agentDone:false, mentions:false, feeds:true };

async function start(db:Database) {
  const server = createTalkByteServer(db);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:'+address.port;
  return {
    request(cookie:string, body?:URLSearchParams, scope='', from=origin) {
      return fetch(origin+'/api/notification-preferences', {
        method:body ? 'PUT':'GET', body, redirect:'manual',
        headers:{ Cookie:'tb_session='+cookie, Origin:from, ...(scope ? {'X-Notification-Scope':scope} : {}) }
      });
    },
    async close() {
      server.close();
      await once(server,'close');
    }
  };
}

test('preferências são privadas, persistentes e exigem sessão, contexto e origem válidos', async t=>{
  const socket=process.env.TALKBYTE_TEST_SOCKET;
  if (socket) assert.match(socket,/^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  const folder=await mkdtemp(join(tmpdir(),'talkbyte-pref-'));
  const open=()=>socket ? openPostgres(socket,'notifications_test','postgres') : openDatabase(folder);
  let db=await open();
  let app=await start(db);
  t.after(async()=>{await app.close(); await db.close(); await rm(folder,{recursive:true,force:true});});
  async function account() {
    const {rows:[{id}]}=await db.query<{id:string}>(
      "INSERT INTO account(name,email,password) VALUES ('Demo',$1,'fixture') RETURNING id",[randomUUID()+'@example.test']);
    await insertWorkspace(db,id,'Demo');
    return {id,session:await createSession(db,id)};
  }
  const a=await account(), b=await account();
  const initial=await app.request(a.session);
  assert.equal(initial.status,200);
  assert.deepEqual(await initial.json(),defaults);
  const scope=initial.headers.get('X-Notification-Scope');
  assert(scope);
  const data=new URLSearchParams(Object.entries(changed).map(([key,value])=>[key,String(value)]));
  assert.equal((await app.request('')).status,401);
  assert.equal((await app.request(a.session,data,scope,'https://other.invalid')).status,403);
  assert.equal((await app.request(b.session,data,scope)).status,403);
  assert.equal((await app.request(a.session,data)).status,403);
  for (const malformed of [new URLSearchParams(),new URLSearchParams(data)]) {
    if (!malformed.size) malformed.set('mentions','true');
    else malformed.append('feeds','false');
    assert.equal((await app.request(a.session,malformed,scope)).status,400);
  }
  const extra=new URLSearchParams(data);
  extra.set('account',b.id);
  assert.equal((await app.request(a.session,extra,scope)).status,400);
  const invalid=new URLSearchParams(data);
  invalid.set('limitNotices','on');
  assert.equal((await app.request(a.session,invalid,scope)).status,400);
  assert.deepEqual(await (await app.request(a.session)).json(),defaults);
  assert.equal((await app.request(a.session,data,scope)).status,204);
  await app.close();
  await db.close();
  db=await open();
  app=await start(db);
  assert.deepEqual(await (await app.request(await createSession(db,a.id))).json(),changed);
  assert.deepEqual(await (await app.request(b.session)).json(),defaults);
  await db.query('DELETE FROM session WHERE account_id=$1',[a.id]);
  assert.equal((await app.request(a.session,data,scope)).status,401);
});
