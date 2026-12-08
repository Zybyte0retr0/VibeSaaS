import { randomBytes } from 'node:crypto';
import { hashToken, type InviteRole } from './auth.ts';
import type { Database } from './database.ts';

export type Invite = {
  id: string;
  role: InviteRole;
  expires_at: Date;
  state: 'active' | 'expired' | 'revoked' | 'used';
};
export type Member = { id: string; name: string; role: InviteRole };

export async function createInvite(db: Database, workspace: string, actor: string, role: InviteRole) {
  const code = randomBytes(32).toString('base64url');
  const result = await db.query(`
    INSERT INTO invitation (workspace_id, creator_id, role, token_hash)
    SELECT id, $2, $3, $4 FROM workspace WHERE id = $1 AND owner_id = $2
  `, [workspace, actor, role, hashToken(code)]);
  return result.affectedRows ? code : undefined;
}

export async function acceptInvite(db: Database, account: string, code: string) {
  return db.transaction(async tx => {
    const { rows: [invite] } = await tx.query<{ id: string; workspace_id: string; role: InviteRole }>(`
      SELECT id, workspace_id, role FROM invitation
      WHERE token_hash = $1 AND revoked_at IS NULL AND used_at IS NULL AND expires_at > now()
      FOR UPDATE
    `, [hashToken(code)]);
    if (!invite) return;
    const result = await tx.query(`
      INSERT INTO membership (workspace_id, account_id, role)
      SELECT workspace.id, $2, $3 FROM workspace WHERE workspace.id = $1 AND owner_id <> $2
      ON CONFLICT DO NOTHING
    `, [invite.workspace_id, account, invite.role]);
    if (!result.affectedRows) return;
    await tx.query('UPDATE invitation SET used_at = now() WHERE id = $1', [invite.id]);
    return invite.workspace_id;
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
