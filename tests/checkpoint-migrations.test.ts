import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, openDatabase } from '../apps/web/src/database.ts';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { createProject, createProjectTask, listProjects, readProject, updateProjectTask } from '../apps/web/src/projects.ts';

const versions = [1, 2, 3, 4, 5, 6, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1012, 1013, 1014];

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
