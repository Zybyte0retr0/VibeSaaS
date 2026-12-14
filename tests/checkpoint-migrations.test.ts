import { Client } from "pg";
import { openPostgres } from "../apps/web/src/postgres.ts";
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, openDatabase } from '../apps/web/src/database.ts';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { createProject, createProjectTask, listProjects, readProject, updateProjectTask } from '../apps/web/src/projects.ts';

const versions = [1, 2, 3, 4, 5, 6, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014, 1015, 1016, 1017];

// Recreate isolated checkpoints and the last schema before private chats.
for (const checkpoint of [1003, 1004, 1005, 1013]) {
  test(`upgrade from isolated migration ${checkpoint} fills gaps and preserves data`, async () => {
    const folder = await mkdtemp(join(tmpdir(), 'talkbyte-upgrade-'));
    try {
      const db = new PGlite(folder);
      try {
        await db.exec('CREATE TABLE talkbyte_migration (version integer PRIMARY KEY, applied_at timestamptz DEFAULT now() NOT NULL)');
        for (const { version, sql } of orderedMigrations) {
          if (checkpoint === 1013 ? version > checkpoint : version > 1002 && version !== checkpoint) continue;
          await db.exec(sql);
          await db.query('INSERT INTO talkbyte_migration(version) VALUES ($1)', [version]);
        }
        await db.exec(`
          INSERT INTO account(email, name, password) VALUES ('owner@example.test', 'Owner', 'fixture');
          INSERT INTO workspace(owner_id, name) SELECT id, 'Fixture' FROM account;
          INSERT INTO channel(workspace_id, name) SELECT id, 'General' FROM workspace;
          INSERT INTO message(channel_id, author_id, body) SELECT c.id, w.owner_id, 'root'
            FROM channel c JOIN workspace w ON w.id = c.workspace_id;
        `);
        if (checkpoint === 1003) await db.exec(`
          INSERT INTO channel_reply(parent_id, author_id, body) SELECT id, author_id, 'saved' FROM message;
        `);
        if (checkpoint === 1004) await db.exec(`
          INSERT INTO project(workspace_id, title) SELECT id, 'project' FROM workspace;
          INSERT INTO project_task(project_id, title) SELECT id, 'saved' FROM project;
        `);
        if (checkpoint === 1013) await db.exec(`
          INSERT INTO device(workspace_id,name,token_hash) SELECT id,'First','one' FROM workspace;
          INSERT INTO device(workspace_id,name,token_hash) SELECT id,'Second','two' FROM workspace;
          INSERT INTO agent_connection(owner_id,device_id,adapter_id,instance_label,model,version,contract_version,capabilities,auth_state)
            SELECT w.owner_id,d.id,'codex','test','small','1',3,'[]','unknown'
            FROM workspace w JOIN device d ON d.workspace_id=w.id;
        `);
        if (checkpoint === 1005) await db.exec(`
          INSERT INTO device(workspace_id, name, token_hash) SELECT id, 'fixture', 'fixture' FROM workspace;
          INSERT INTO agent_job(owner_id, workspace_id, device_id, model, state, dispatched_at)
          SELECT w.owner_id, w.id, d.id, 'saved', 'completed', now()
            FROM workspace w JOIN device d ON d.workspace_id = w.id;
        `);
      } finally {
        await db.close();
      }
      const upgraded = await openDatabase(folder);
      try {
        await migrate(upgraded);
        const applied = await upgraded.query('SELECT version FROM talkbyte_migration ORDER BY version');
        assert.deepEqual(applied.rows.map(row => row.version), versions);
        if (checkpoint === 1013) {
          const chats = await upgraded.query('SELECT connection_id, keep_history FROM agent_chat');
          assert.equal(new Set(chats.rows.map(c => c.connection_id)).size, 2);
          assert(chats.rows.every(c => c.keep_history === false));
          return;
        }
        const data = await upgraded.query(`
          SELECT body AS value FROM channel_reply UNION ALL
          SELECT title FROM project_task UNION ALL
          SELECT model FROM agent_job WHERE dispatched_at IS NOT NULL
        `);
        assert.deepEqual(data.rows, [{ value: 'saved' }]);
      } finally {
        await upgraded.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
}

test('project data remains scoped to the workspace, role and current membership', async () => {
  const db = await openDatabase();
  try {
    const { rows: [owner, other, guest] } = await db.query<{ id: string }>(`
      INSERT INTO account (email, name, password)
      SELECT 'user' || i || '@example.test', 'Fixture', 'fixture' FROM generate_series(1, 3) i RETURNING id
    `);
    const { rows: [workspace, second] } = await db.query<{ id: string }>(`
      INSERT INTO workspace (owner_id, name) VALUES ($1, 'First'), ($2, 'Second') RETURNING id
    `, [owner.id, other.id]);
    await db.exec('INSERT INTO organization SELECT id FROM workspace');
    await db.query("INSERT INTO membership VALUES ($1, $2, 'guest')", [workspace.id, guest.id]);
    const project = await createProject(db, workspace.id, owner.id, 'Internal');
    assert(project);
    assert.equal(await createProjectTask(db, workspace.id, owner.id, project, 'Private'), true);
    const page = await readProject(db, workspace.id, guest.id, project, null);
    assert(page);
    const task = page.tasks[0].id;
    for (const [space, user] of [[workspace.id, guest.id], [workspace.id, other.id], [second.id, other.id]]) {
      assert.equal(await createProjectTask(db, space, user, project, 'Denied'), false);
      assert.equal(await updateProjectTask(db, space, user, project, task, true), false);
    }
    assert.equal(await createProject(db, workspace.id, guest.id, 'Denied'), undefined);
    assert.equal(await readProject(db, second.id, other.id, project, null), undefined);
    assert.equal(await listProjects(db, workspace.id, other.id, null), undefined);
    await db.query("UPDATE membership SET role = 'member' WHERE account_id = $1", [guest.id]);
    assert.equal(await updateProjectTask(db, workspace.id, guest.id, project, task, true), true);
    await db.query('DELETE FROM membership WHERE account_id = $1', [guest.id]);
    assert.equal(await readProject(db, workspace.id, guest.id, project, null), undefined);
    assert.equal(await updateProjectTask(db, workspace.id, guest.id, project, task, false), false);
  } finally {
    await db.close();
  }
});

// TALKBYTE_TEST_SOCKET is restricted to the isolated, networkless test cluster.
// Use a separate empty database so the pre-1015 fixture never rewinds a schema.
test('1015 preserva a 1014 e isola medidores, avisos e entregas por conta', async t => {
  const socket = process.env.TALKBYTE_TEST_SOCKET;
  if (socket) assert.match(socket, /^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  const path = socket ? undefined : await mkdtemp(join(tmpdir(),'talkbyte-notices-'));
  if (path) t.after(()=>rm(path,{recursive:true,force:true}));
  const raw = socket ? new Client({host:socket,database:'notices_test',user:'postgres',ssl:false}) : new PGlite(path);
  if (raw instanceof Client) await raw.connect();
  const execute = async (sql:string) => {
    if (raw instanceof Client) await raw.query(sql);
    else await raw.exec(sql);
  };
  try {
    await execute('CREATE TABLE talkbyte_migration (version integer PRIMARY KEY, applied_at timestamptz DEFAULT now() NOT NULL)');
    for (const {version,sql} of orderedMigrations) {
      if (version > 1014) continue;
      await execute(sql);
      const mark = 'INSERT INTO talkbyte_migration(version) VALUES ($1)';
      if (raw instanceof Client) await raw.query(mark,[version]);
      else await raw.query(mark,[version]);
    }
    await execute(`
      INSERT INTO account(name,email,password) VALUES ('Owner','fixture@example.test','fixture');
      INSERT INTO workspace(owner_id,name) SELECT id,'Synthetic' FROM account;
      INSERT INTO device(workspace_id,name,token_hash) SELECT id,'Fixture','fixture' FROM workspace;
      INSERT INTO agent_connection(owner_id,device_id,adapter_id,instance_label,model,version,contract_version,capabilities,auth_state)
        SELECT w.owner_id,d.id,'codex','fixture','small','1',3,'[]','unknown'
        FROM workspace w JOIN device d ON d.workspace_id=w.id;
      INSERT INTO agent_chat(owner_id,connection_id,keep_history,retention_days)
        SELECT owner_id,id,true,30 FROM agent_connection;
      INSERT INTO agent_job(owner_id,workspace_id,device_id,model,state,adapter,connection_id,chat_id)
        SELECT c.owner_id,d.workspace_id,c.device_id,c.model,'completed',c.adapter_id,c.id,h.id
        FROM agent_chat h JOIN agent_connection c ON c.id=h.connection_id JOIN device d ON d.id=c.device_id;
      INSERT INTO agent_chat_message(chat_id,attempt_id,role,body,expires_at)
        SELECT chat_id,id,'user','synthetic',now()+interval '30 days' FROM agent_job;
    `);
  } finally {
    if (raw instanceof Client) await raw.end();
    else await raw.close();
  }
  const open = ()=>socket ? openPostgres(socket,'notices_test','postgres') : openDatabase(path);
  const db = await open();
  try {
    assert.deepEqual((await db.query('SELECT * FROM limit_meter')).rows,[]);
    assert.deepEqual((await db.query('SELECT * FROM limit_notice')).rows,[]);
    await db.exec(`
      UPDATE notification_pref SET feeds=true;
      INSERT INTO account(name,email,password) VALUES ('Second','second@example.test','fixture');
      INSERT INTO session(token_hash,account_id) SELECT gen_random_uuid()::text,id FROM account;
      INSERT INTO limit_meter(connection_id,owner_id,model,cycle,state,observation_seq,observed_at)
        SELECT id,owner_id,model,1,'limited',1,now() FROM agent_connection;
      INSERT INTO push_subscription(account_id,installation_id,session_family,endpoint_hash,encrypted_subscription)
        SELECT account_id,gen_random_uuid(),family_id,decode(repeat('ab',32),'hex'),decode(repeat('cd',40),'hex')
        FROM session WHERE account_id NOT IN (SELECT owner_id FROM agent_connection);
    `);
    const insert = `INSERT INTO limit_notice(connection_id,owner_id,model,cycle,kind)
      SELECT id,owner_id,model,1,'confirmed' FROM agent_connection`;
    await db.query(insert);
    await assert.rejects(db.query(insert),{code:'23505'});
    await assert.rejects(db.query(`UPDATE limit_notice SET owner_id=(SELECT account_id FROM push_subscription)`),{code:'23503'});
    await assert.rejects(db.query(`UPDATE limit_meter SET model='different'`),{code:'23503'});
    await assert.rejects(db.query(`INSERT INTO notification_delivery(notice_id,subscription_id,account_id)
      SELECT n.id,s.id,n.owner_id FROM limit_notice n CROSS JOIN push_subscription s`),{code:'23503'});
  } finally { await db.close(); }

  const reopened = await open();
  try {
    assert.deepEqual((await reopened.query(`
      SELECT h.retention_days,j.state,m.body FROM agent_chat h
      JOIN agent_job j ON j.chat_id=h.id JOIN agent_chat_message m ON m.attempt_id=j.id
    `)).rows,[{retention_days:30,state:'completed',body:'synthetic'}]);
    assert.deepEqual((await reopened.query(`
      SELECT feeds FROM notification_pref WHERE limit_notices AND agent_done AND mentions ORDER BY feeds
    `)).rows,[{feeds:false},{feeds:true}]);
    assert.equal((await reopened.query('SELECT id FROM limit_notice')).rows.length,1);
    assert.deepEqual((await reopened.query('SELECT notice_id FROM notification_delivery')).rows,[]);
  } finally { await reopened.close(); }
});
