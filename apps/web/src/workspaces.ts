import { invalidate } from './workspace-events.ts';
import { hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import { accessLockError, denyConflict } from './access-lock.ts';
import { hasHidden } from './text-safety.ts';

export async function insertWorkspace(tx: Queryable, account: string, name: string) {
  const { rows: [space] } = await tx.query<{ id: string }>(
    'INSERT INTO workspace(owner_id,name) VALUES ($1,$2) RETURNING id', [account, name]);
  await tx.query('INSERT INTO organization(workspace_id) VALUES ($1)', [space.id]);
  await tx.query("INSERT INTO channel(workspace_id,name) VALUES ($1,'geral')", [space.id]);
  return space.id;
}

export const maxOwnedWorkspaces = 20;
export class WorkspaceLimit extends Error {}

export type Selection = { create: string } | { select: string };

export function selectWorkspace(db: Database, account: string, token: string, choice: Selection) {
  const hash = hashToken(token);
  return db.transaction(async tx => {
    const session = await tx.query<{scope_version: string}>(
      'SELECT scope_version FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE',
      [account, hash]).catch(accessLockError);
    if (!session.rows.length) return;
    let id: string;
    if ('create' in choice) {
      const name = choice.create.trim();
      if (!name || name.length > 80 || hasHidden(name)) return;
      // Ordem de travas: sessão (acima) → taxa por conta (advisory) → contagem. Duas abas não passam do teto juntas.
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.workspace.create'), hashtext($1))", [account]);
      const { rows: [owned] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM workspace WHERE owner_id=$1', [account]);
      if (Number(owned.total) >= maxOwnedWorkspaces) throw new WorkspaceLimit();
      id = await insertWorkspace(tx, account, name);
    } else {
      id = choice.select;
      const { rows } = await tx.query(
        'SELECT role FROM membership WHERE account_id=$1 AND workspace_id=$2 FOR SHARE',
        [account, id]).catch(accessLockError);
      // A view (dono ou associação ainda válida) decide depois da trava: convidado vencido não seleciona o workspace.
      if (rows.length ? !(await tx.query('SELECT 1 FROM workspace_access WHERE account_id=$1 AND workspace_id=$2', [account, id])).rows.length
        : !(await tx.query('SELECT id FROM workspace WHERE owner_id=$1 AND id=$2', [account, id])).rows.length) return;
    }
    await tx.query('UPDATE account SET preferred_workspace=$2 WHERE id=$1', [account, id]);
    const saved = await tx.query(`UPDATE session SET active_workspace=$2,scope_version=gen_random_uuid()
      WHERE token_hash=$1 AND expires_at>clock_timestamp()`, [hash, id]);
    if (!saved.affectedRows) throw new ExpiredSelection();
    await invalidate(tx, session.rows[0].scope_version);
    return id;
  }).catch(error => error instanceof ExpiredSelection ? undefined : denyConflict(undefined)(error));
}

class ExpiredSelection extends Error {}
