import { randomBytes } from 'node:crypto';
import { hashToken, type InviteRole } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

export type Invite = {
  id: string;
  role: InviteRole;
  expires_at: Date;
  state: 'active' | 'expired' | 'revoked' | 'used';
};
export type Member = { id: string; name: string; role: InviteRole };

class ExpiredAccess extends Error {}

// A unique constraint or row lock can delay a write past the expiry time.
// Throw inside the transaction so a late failure also undoes any membership change.
async function sessionWrite<T>(db: Database, actor: string, token: string, run: (tx: Queryable) => Promise<T>) {
  const hash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, actor, hash)) return;
    const result = await run(tx);
    if (!await lockSession(tx, actor, hash)) throw new ExpiredAccess();
    return result;
  }).catch(error => {
    if (error instanceof ExpiredAccess) return undefined;
    return denyConflict(undefined)(error);
  });
}

export function createInvite(db: Database, workspace: string, actor: string, token: string, role: InviteRole) {
  return sessionWrite(db, actor, token, async tx => {
    const code = randomBytes(32).toString('base64url');
    const result = await tx.query(`
      INSERT INTO invitation (workspace_id, creator_id, role, token_hash)
      SELECT id, $2, $3, $4 FROM workspace WHERE id = $1 AND owner_id = $2
    `, [workspace, actor, role, hashToken(code)]);
    return result.affectedRows ? code : undefined;
  });
}

export function acceptInvite(db: Database, account: string, token: string, code: string) {
  return sessionWrite(db, account, token, async tx => {
    const { rows: [invite] } = await tx.query<{ id: string; workspace_id: string; role: InviteRole }>(`
      SELECT id, workspace_id, role FROM invitation
      WHERE token_hash = $1 AND revoked_at IS NULL AND used_at IS NULL AND expires_at > clock_timestamp()
      FOR UPDATE
    `, [hashToken(code)]).catch(accessLockError);
    if (!invite) return;
    const result = await tx.query(`
      INSERT INTO membership (workspace_id, account_id, role)
      SELECT workspace.id, $2, $3 FROM workspace WHERE workspace.id = $1 AND owner_id <> $2
      ON CONFLICT DO NOTHING
    `, [invite.workspace_id, account, invite.role]);
    if (!result.affectedRows) return;
    const used = await tx.query(`
      UPDATE invitation SET used_at = clock_timestamp()
      WHERE id = $1 AND expires_at > clock_timestamp()
    `, [invite.id]);
    if (!used.affectedRows) throw new ExpiredAccess();
    return invite.workspace_id;
  });
}

export function revokeAccess(db: Database, workspace: string, actor: string, token: string,
  target: 'invite' | 'member', id: string) {
  return sessionWrite(db, actor, token, async tx => {
    const result = await tx.query(target === 'invite' ? `
      UPDATE invitation SET revoked_at = clock_timestamp()
      FROM workspace WHERE invitation.workspace_id = workspace.id AND workspace.id = $1
        AND workspace.owner_id = $2 AND invitation.id = $3
        AND revoked_at IS NULL AND used_at IS NULL AND expires_at > clock_timestamp()
    ` : `
      DELETE FROM membership USING workspace
      WHERE membership.workspace_id = workspace.id AND workspace.id = $1
        AND workspace.owner_id = $2 AND membership.account_id = $3
    `, [workspace, actor, id]).catch(accessLockError);
    return Boolean(result.affectedRows);
  });
}

export async function listCollaboration(db: Database, workspace: string, actor: string) {
  const { rows: invites } = await db.query<Invite>(`
    SELECT invitation.id, role, expires_at,
      CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
           WHEN used_at IS NOT NULL THEN 'used'
           WHEN expires_at <= now() THEN 'expired'
           ELSE 'active' END AS state
    FROM invitation JOIN workspace ON workspace.id = invitation.workspace_id
    WHERE workspace.id = $1 AND owner_id = $2 ORDER BY created_at DESC
  `, [workspace, actor]);
  const { rows: members } = await db.query<Member>(`
    SELECT account.id, account.name, membership.role FROM membership
    JOIN account ON account.id = membership.account_id
    JOIN workspace ON workspace.id = membership.workspace_id
    WHERE workspace.id = $1 AND owner_id = $2 ORDER BY account.name, account.id
  `, [workspace, actor]);
  return { invites, members };
}
