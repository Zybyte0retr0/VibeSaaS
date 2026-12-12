import { accessLockError, denyConflict } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

export type Project = { id: string; title: string };
type Task = { id: string; title: string; completed_at: Date | null };
const pageSize = 20;

export async function listProjects(db: Database, workspace: string, account: string, before: string | null) {
  const { rows } = await db.query<{ id: string | null; title: string | null }>(`
    SELECT page.id, page.title FROM workspace_access access
    LEFT JOIN LATERAL (
      SELECT p.id, p.title, p.created_at FROM project p
      WHERE p.workspace_id = access.workspace_id
        AND ($3::uuid IS NULL OR (p.created_at, p.id) < (
          SELECT cursor.created_at, cursor.id FROM project cursor
          WHERE cursor.workspace_id = access.workspace_id AND cursor.id = $3
        ))
      ORDER BY p.created_at DESC, p.id DESC LIMIT $4
    ) page ON true
    WHERE access.workspace_id = $1 AND access.account_id = $2
    ORDER BY page.created_at DESC, page.id DESC
  `, [workspace, account, before, pageSize + 1]);
  if (!rows.length) return;
  const projects = rows.slice(0, pageSize).flatMap(({ id, title }) =>
    id && title !== null ? [{ id, title }] : []);
  return { projects, older: rows.length > pageSize ? projects.at(-1)?.id : undefined };
}

export async function readProject(db: Database, workspace: string, account: string, id: string, before: string | null) {
  const { rows } = await db.query<{
    project_id: string; project_title: string; task_id: string | null; title: string | null; completed_at: Date | null
  }>(`
    SELECT p.id AS project_id, p.title AS project_title, page.id AS task_id, page.title, page.completed_at
    FROM project p JOIN workspace_access access ON access.workspace_id = p.workspace_id
    LEFT JOIN LATERAL (
      SELECT t.id, t.title, t.created_at, t.completed_at FROM project_task t
      WHERE t.project_id = p.id
        AND ($4::uuid IS NULL OR (t.created_at, t.id) < (
          SELECT cursor.created_at, cursor.id FROM project_task cursor
          WHERE cursor.project_id = p.id AND cursor.id = $4
        ))
      ORDER BY t.created_at DESC, t.id DESC LIMIT $5
    ) page ON true
    WHERE p.workspace_id = $1 AND access.account_id = $2 AND p.id = $3
    ORDER BY page.created_at DESC, page.id DESC
  `, [workspace, account, id, before, pageSize + 1]);
  const first = rows[0];
  if (!first) return;
  const project = { id: first.project_id, title: first.project_title };
  const tasks: Task[] = rows.slice(0, pageSize).flatMap(({ task_id, title, completed_at }) =>
    task_id && title !== null ? [{ id: task_id, title, completed_at }] : []);
  return { project, tasks, older: rows.length > pageSize ? tasks.at(-1)?.id : undefined };
}

function holdMembership(tx: Queryable, workspace: string, account: string) {
  // Check permissions in the write after locking any revocable membership.
  return tx.query(`
    SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE
  `, [workspace, account]).catch(accessLockError);
}

export async function createProject(db: Database, workspace: string, account: string, title: string) {
  return db.transaction(async tx => {
    await holdMembership(tx, workspace, account);
    const { rows: [project] } = await tx.query<{ id: string }>(`
      INSERT INTO project (workspace_id, title)
      SELECT workspace_id, $3 FROM workspace_access
      WHERE workspace_id = $1 AND account_id = $2 AND role <> 'guest'
      RETURNING id
    `, [workspace, account, title]);
    return project?.id;
  }).catch(denyConflict(undefined));
}

export async function createProjectTask(db: Database, workspace: string, account: string, project: string, title: string) {
  return db.transaction(async tx => {
    await holdMembership(tx, workspace, account);
    const { affectedRows } = await tx.query(`
      INSERT INTO project_task (project_id, title)
      SELECT p.id, $4 FROM project p JOIN workspace_access access ON access.workspace_id = p.workspace_id
      WHERE p.workspace_id = $1 AND access.account_id = $2 AND access.role <> 'guest' AND p.id = $3
    `, [workspace, account, project, title]);
    return Boolean(affectedRows);
  }).catch(denyConflict(false));
}

export async function updateProjectTask(
  db: Database, workspace: string, account: string, project: string, task: string, completed: boolean
) {
  return db.transaction(async tx => {
    await holdMembership(tx, workspace, account);
    const { affectedRows } = await tx.query(`
      UPDATE project_task t
      SET completed_at = CASE WHEN $5::boolean THEN COALESCE(t.completed_at, now()) ELSE NULL END
      FROM project p JOIN workspace_access access ON access.workspace_id = p.workspace_id
      WHERE p.workspace_id = $1 AND access.account_id = $2 AND access.role <> 'guest'
        AND p.id = $3 AND t.project_id = p.id AND t.id = $4
    `, [workspace, account, project, task, completed]);
    return Boolean(affectedRows);
  }).catch(denyConflict(false));
}
