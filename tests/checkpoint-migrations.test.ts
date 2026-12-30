import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, openDatabase } from '../apps/web/src/database.ts';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { createProject, createProjectTask, listProjects, readProject, updateProjectTask } from '../apps/web/src/projects.ts';

const versions = [1, 2, 3, 4, 5, 6, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010, 1011, 1016, 1018, 1019, 1020, 1021, 1022, 1024, 1026, 1027, 1028, 1029, 1030, 1031, 1032, 1033, 1034, 1035, 1036, 1037, 1038, 1039, 1040, 1041, 1042, 1043, 1044, 1045, 1046, 1047, 1048, 1049, 1050, 1051, 1052, 1053, 1054, 1055, 1056, 1060, 1061, 1062, 1063, 1064, 1067, 1068, 1069, 1070, 1071, 1072, 1073, 1074, 1076, 1077, 1078, 1079, 1080, 1082];

// Recreate the three distinct pre-integration schemas, without deleting any migration markers.
for (const checkpoint of [1003, 1004, 1005]) {
  test(`upgrade from isolated migration ${checkpoint} fills gaps and preserves data`, async () => {
    const folder = await mkdtemp(join(tmpdir(), 'talkbyte-upgrade-'));
    try {
      const db = new PGlite(folder);
      try {
        await db.exec('CREATE TABLE talkbyte_migration (version integer PRIMARY KEY, applied_at timestamptz DEFAULT now() NOT NULL)');
        for (const { version, sql } of orderedMigrations) {
          if (version > 1002 && version !== checkpoint) continue;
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

test('1029 cria community_action_actor para o teto por ator e hora', async () => {
  const db = await openDatabase();
  try {
    const { rows } = await db.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE indexname='community_action_actor'");
    assert.equal(rows.length, 1);
    assert.match(rows[0].indexdef, /\(actor_id, created_at\)/);
  } finally { await db.close(); }
});
