import { createSession, hashToken } from '../apps/web/src/auth.ts';
import assert from 'node:assert/strict';
import { announce, manageConnection } from '../apps/web/src/agent-connections.ts';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import type { Database } from '../apps/web/src/database.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';

export async function exerciseGateway(db: Database) {
  const { rows: [{id:owner}] } = await db.query<{id:string}>(
    "INSERT INTO account(name,email,password) VALUES ('Test','agent@example.test','fixture') RETURNING id");
  const space = await db.transaction(tx => insertWorkspace(tx,owner,'Fixture'));
  const { rows: [{id:device}] } = await db.query<{id:string}>(
    "INSERT INTO device(workspace_id,name,token_hash) VALUES ($1,'Fixture','fixture') RETURNING id",[space]);
  const offer = (adapter:string, capabilities='detect,chat.text,auth.status') => announce(db,device,new URLSearchParams({
    adapter, model:'small', auth:'ok', contractVersion:'3', instance:'test', version:'1.0', capabilities
  }));
  assert.equal(await offer('codex','detect,cancel.confirm'),undefined);
  assert.equal(await offer('codex','detect,chat.text'),undefined);
  const a = await offer('codex');
  const b = await offer('claude-code');
  assert(a && b);
  const sessionHash = hashToken(await createSession(db,owner));
  const jobs = new AgentSessions(db);
  const create = (id:string) => jobs.create(owner,space,device,'small',id,id,sessionHash);
  assert.equal(await create(b),undefined);
  assert.equal(await manageConnection(db,device,space,a,'connect',sessionHash),undefined);
  for (const id of [a,b]) await manageConnection(db,owner,space,id,'connect',sessionHash);
  await offer('codex','detect');
  assert.equal(await create(a),undefined);
  assert.equal(await offer('codex'),a);
  await db.query("UPDATE agent_connection SET last_seen_at=now()-interval '11 seconds' WHERE id=$1",[a]);
  assert.equal(await create(a),undefined);
  await offer('codex');
  const [first,second] = await Promise.all([create(a),create(b)]);
  assert(first && second);
  const chats = await db.query<{id:string; job:string; keep_history:boolean; retention_days:number|null}>(`
    SELECT c.id, j.id AS job, c.keep_history, c.retention_days FROM agent_chat c
    LEFT JOIN agent_job j ON j.chat_id=c.id AND j.connection_id=c.connection_id
    WHERE c.owner_id=$1`, [owner]);
  assert.equal(chats.rows.length, 2);
  assert.equal(new Set(chats.rows.map(c => c.id)).size, 2);
  assert.deepEqual(chats.rows.map(c => c.job).sort(), [first, second].sort());
  assert(chats.rows.every(c => c.keep_history === false && c.retention_days === null));
  await assert.rejects(db.query('UPDATE agent_job SET chat_id=$1 WHERE id=$2',
    [chats.rows[0].id, chats.rows[1].job]), {code:'23503'});
  assert.equal(await create(a),undefined);
  assert.equal(await jobs.next(device,'small'),undefined);
  for (const id of [a,b]) assert.equal((await jobs.next(device,'small',id))?.prompt,id);
  assert.equal(await jobs.state(first,device,b),undefined);
  assert.equal(await jobs.state(first,device,a),'pending');
  assert.equal(await jobs.state(first,device),undefined);
  assert.equal(await jobs.next(device,'wrong',a),undefined);
  const op='agent.text.generate';
  assert.equal(await jobs.issueDispatchGrant(first,device,op,'small',b),undefined);
  assert.equal(await jobs.issueDispatchGrant(first,device,op,'wrong',a),undefined);
  assert.equal(await jobs.issueDispatchGrant(first,device,'bridge.probe','small',a),undefined);
  const grant = await jobs.issueDispatchGrant(first,device,op,'small',a);
  assert(grant);
  const dispatch = () => jobs.consumeDispatchGrant(first,device,op,'small',grant.token,a);
  assert.deepEqual((await Promise.all([dispatch(),dispatch()])).sort(),[false,true]);
  const send = (seq:number) => jobs.apply(first,device,'text',seq,'synthetic',a);
  assert.equal(await send(2),false);
  assert.equal(await send(1),true);
  assert.deepEqual((await db.query('SELECT id FROM agent_chat_message')).rows, []);
  assert.equal(await send(1),false);
  assert.deepEqual(await manageConnection(db,owner,space,a,'revoke',sessionHash),[first]);
  assert.equal(await send(2),false);
  assert.equal(await offer('codex'),undefined);
  assert.equal(await jobs.state(second,device,b),'pending');
  assert.equal(await jobs.apply(second,device,'deny',1,'',b),true);
  assert.equal(await jobs.apply(second,device,'deny',2,'',b),false);
}
