import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, migrate } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

const socket = process.env.TALKBYTE_TEST_SOCKET;
async function open() {
  if (!socket) return openDatabase();
  assert.match(socket, /^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  return openPostgres(socket,'device_link_test','postgres');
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
  const session = async () => { const token=await createSession(db,owner); return {owner,workspace,token,hash:hashToken(token)}; };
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

import { ServerResponse, IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { workspaceEvents } from '../apps/web/src/workspace-events.ts';
import { getViewer } from '../apps/web/src/auth.ts';
import { announce,manageConnection } from '../apps/web/src/agent-connections.ts';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';

async function mobileJob(db:Database, relay=false) {
  const {desktop,phone,device,session}=await setup(db);
  const {workspace,owner}=desktop;
  const issued=await issueLink(db,desktop,device);
  assert(issued);
  const link=await redeemLink(db,phone,issued.code,'Phone');
  assert(link);
  const connection=await announce(db,device,new URLSearchParams({adapter:'codex',version:'1.0',model:'small',
    instance:'fixture',contractVersion:'3',auth:'ok',capabilities:'detect,auth.status,chat.text'+(relay?',approval.relay':'')}),new Set(['codex@1.0']));
  assert(connection);
  await manageConnection(db,owner,workspace,connection,'connect',desktop.hash);
  const jobs=new AgentSessions(db);
  const start=(hash:string,linkId:string|null)=>jobs.create(owner,workspace,device,'small','fixture',connection,hash,linkId);
  assert.equal(await start(phone.hash,link),undefined);
  assert(await confirmLink(db,device,link,true));
  assert.equal(await start(phone.hash,null),undefined);
  assert.equal(await start(desktop.hash,link),undefined);
  const id=await start(phone.hash,link);
  assert(id);
  const op='agent.text.generate';
  const grant=await jobs.issueDispatchGrant(id,device,op,'small',connection);
  assert(grant);
  assert(await jobs.consumeDispatchGrant(id,device,op,'small',grant.token,connection));
  return {desktop,phone,device,id,link,connection,jobs,session};
}

test('corte seletivo de SSE entre instâncias, tentativa e reconexão',async t=>{
  const db=await open();
  t.after(()=>db.close());
  const second=socket ? await open() : db;
  if (socket) t.after(()=>second.close());
  const {desktop,phone,device,id,link,connection,jobs,session}=await mobileJob(db);
  const bind=workspaceEvents(second);
  const response=()=>new ServerResponse(new IncomingMessage(new Socket()));
  async function subscribe(token:string,job:string) {
    const viewer=await getViewer(second,token);
    assert(viewer?.active);
    const res=response();
    if (!await bind(res,viewer,viewer.active,token,undefined,job)) return;
    res.writeHead(200);
    return res;
  }
  const first=await subscribe(phone.token,id);
  assert(first);
  const other=await session();
  assert.equal(await jobs.forOwner(id,desktop.owner,desktop.workspace,phone.hash,randomUUID()),undefined);
  const issued=await issueLink(db,desktop,device);
  assert(issued);
  const otherLink=await redeemLink(db,other,issued.code,'Other');
  assert(otherLink && await confirmLink(db,device,otherLink,true));
  assert.equal(await subscribe(other.token,id),undefined);
  assert.equal(await jobs.cancel(id,desktop.owner,desktop.workspace,other.hash),false);
  assert(await jobs.apply(id,device,'text',1,'fixture',connection));
  assert.deepEqual(await revokeLink(db,desktop,link),[id]);
  for(let i=0;i<100&&!first.writableEnded;i++) await delay(10);
  assert(first.writableEnded);
  assert.equal(await subscribe(phone.token,id),undefined);
  assert.equal(await jobs.apply(id,device,'text',2,'late',connection),false);
  assert.equal((await linkedDevices(db,other))[0].active,true);
  const next=await jobs.create(other.owner,other.workspace,device,'small','test',connection,other.hash,otherLink);
  assert(next);
  assert(await jobs.cancel(next,other.owner,other.workspace,other.hash));
});

import { askPermission, decidePermission, pendingCards, takePermission } from '../apps/web/src/agent-approvals.ts';

test('aprovação simultânea, entrega única e recusa de replay, expiração e revogação',async t=>{
  const db=await open();
  t.after(()=>db.close());
  const second=socket ? await open() : db;
  if (socket) t.after(()=>second.close());
  const {desktop,phone,device,id,link,connection,jobs}=await mobileJob(db,true);
  const target={attempt:id,device,connection};
  const request=await askPermission(db,target,'one','read','fixture');
  assert(request);
  assert.equal(await jobs.apply(id,device,'completed',1,'',connection),false);
  const cards = await pendingCards(db,phone);
  assert.equal(cards.length,1);
  assert(cards[0].chat);
  assert.deepEqual(await pendingCards(db,phone,randomUUID(),id),[]);
  assert.deepEqual(await pendingCards(db,phone,cards[0].chat,randomUUID()),[]);
  assert.deepEqual(await pendingCards(db,desktop,cards[0].chat,id),cards);
  assert.equal(await decidePermission(db,phone,request,randomUUID(),'allow'),undefined);
  assert.equal(await decidePermission(db,phone,request,id,'allow',randomUUID()),undefined);
  const decisions=await Promise.all([decidePermission(db,desktop,request,id,'allow'),
    decidePermission(second,phone,request,id,'deny')]);
  assert.equal(decisions.filter(d=>d?.accepted).length,1);
  assert.equal(decisions[0]?.decision,decisions[1]?.decision);
  const delivered=await Promise.all([takePermission(db,target,request),takePermission(second,target,request)]);
  assert.deepEqual(delivered.filter(Boolean),[decisions[0]?.decision]);
  assert.equal(await askPermission(db,target,'one','read','fixture'),undefined);
  const live=await mobileJob(db,true);
  const pendingTarget={attempt:live.id,device:live.device,connection:live.connection};
  const pending=await askPermission(db,pendingTarget,'pending','read','fixture');
  assert(pending);
  await revokeLink(db,live.phone,live.link);
  assert.equal(await decidePermission(db,live.desktop,pending,live.id,'allow'),undefined);
  assert.deepEqual(await pendingCards(db,live.phone),[]);
  assert.equal(await takePermission(db,pendingTarget,pending),undefined);
  const expired=await askPermission(db,target,'two','read','fixture');
  assert(expired);
  await db.query("UPDATE approval_request SET expires_at=now()-interval '1 second' WHERE id=$1",[expired]);
  assert.equal(await decidePermission(db,phone,expired,id,'allow'),undefined);
  assert.equal(await takePermission(db,target,expired),undefined);
  await revokeLink(db,desktop,link);
  assert.equal(await takePermission(db,target,expired),undefined);
  const other=await mobileJob(db);
  assert.equal(await askPermission(db,{attempt:other.id,device:other.device,connection:other.connection},'one','read','fixture'),undefined);
});
