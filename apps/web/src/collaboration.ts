import { invalidate } from './workspace-events.ts';
import { randomBytes } from 'node:crypto';
import { hashToken, roles, type InviteRole, type Role } from './auth.ts';
import { accessLockError, denyConflict, lockSession, refusePhone } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate, maxActiveInvites, ResourceLimit } from './limits.ts';
import { ownsWorkspace, proveFactor, provePassword, ReauthError, type Proof, type ReauthReason } from './reauth.ts';

export type Invite = {
  id: string;
  role: InviteRole;
  guest_days: number | null;
  expires_at: Date;
  state: 'active' | 'expired' | 'revoked' | 'used';
};
export type Member = { id: string; name: string; username: string; role: InviteRole; expires_at: Date | null; expired?: boolean };
export const maxGuestDays = 365;
export const validGuestDays = (days: number | null): days is number => days !== null && Number.isInteger(days) && days >= 1 && days <= maxGuestDays;

class ExpiredAccess extends Error {}

// A unique constraint or row lock can delay a write past the expiry time.
// Throw inside the transaction so a late failure also undoes any membership change.
async function sessionWrite<T>(db: Database, actor: string, token: string, run: (tx: Queryable) => Promise<T>, workspace?: string) {
  const hash = hashToken(token);
  return db.transaction(async tx => {
    if (!workspace) {
      const locked = await tx.query('SELECT account_id FROM session WHERE account_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE',
        [actor, hash]).catch(accessLockError);
      if (!locked.rows.length) return;
    } else if (!await lockSession(tx, actor, hash, workspace)) return;
    const result = await run(tx);
    if (!await lockSession(tx, actor, hash, workspace)) throw new ExpiredAccess();
    return result;
  }).catch(error => {
    if (error instanceof ExpiredAccess) return undefined;
    return denyConflict(undefined)(error);
  });
}

async function authority(tx: Queryable, workspace: string, actor: string) {
  const { rows: [member] } = await tx.query<{role: Role}>(
    'SELECT role FROM membership WHERE workspace_id=$1 AND account_id=$2 FOR SHARE',
    [workspace, actor]).catch(accessLockError);
  if (member) return member.role;
  const { rows } = await tx.query('SELECT id FROM workspace WHERE id=$1 AND owner_id=$2', [workspace, actor]);
  return rows.length ? 'owner' : undefined;
}

function manages(actor: Role | undefined, role: InviteRole) {
  return roles.includes(role) && (actor === 'owner' || (actor === 'administrator' && role !== 'administrator'));
}

// Conceder o papel de administrador (convite ou promoção) exige senha e, com 2FA, o segundo fator: lança ReauthError. O segundo fator
// é conferido depois da sessão travada e antes da taxa e das associações. Os demais papéis seguem sem pergunta.
export async function createInvite(db: Database, workspace: string, actor: string, token: string, role: InviteRole,
  guestDays: number | null = null, proof?: Proof): Promise<string | undefined> {
  if (guestDays !== null && (role !== 'guest' || !Number.isInteger(guestDays) || guestDays < 1 || guestDays > maxGuestDays)) return;
  const privileged = role === 'administrator';
  if (privileged) {
    if (!await ownsWorkspace(db, workspace, actor)) return;
    await provePassword(db, actor, proof);
  }
  const outcome = await sessionWrite(db, actor, token, async (tx): Promise<string | { denied: ReauthReason } | undefined> => {
    if (privileged) {
      await refusePhone(tx, hashToken(token));
      const denied = await proveFactor(db, tx, actor, token, proof, 'admin_grant');
      if (denied) return { denied };
    }
    // Sessão → taxa (advisory por workspace) → associação: dois convites paralelos não passam juntos do teto.
    await lockRate(tx, 'invite.create', workspace);
    if (!manages(await authority(tx, workspace, actor), role)) return;
    const { rows: [active] } = await tx.query<{ total: number }>(`SELECT count(*)::int AS total FROM invitation
      WHERE workspace_id=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()`, [workspace]);
    if (Number(active.total) >= maxActiveInvites) {
      throw new ResourceLimit(`Limite de ${maxActiveInvites} convites ativos neste workspace. Revogue algum antes de criar outro.`);
    }
    const code = randomBytes(32).toString('base64url');
    await tx.query('INSERT INTO invitation(workspace_id,creator_id,role,token_hash,guest_days) VALUES ($1,$2,$3,$4,NULLIF($5::int,0))',
      [workspace, actor, role, hashToken(code), guestDays ?? 0]);
    return code;
  }, workspace);
  if (typeof outcome === 'object') throw new ReauthError(outcome.denied);
  return outcome;
}

export function acceptInvite(db: Database, account: string, token: string, code: string) {
  return sessionWrite(db, account, token, async tx => {
    // Read the issuer before locking the invitation. Demotion takes the same locks in this order.
    const { rows: [source] } = await tx.query<{creator_id: string; workspace_id: string}>(
      'SELECT creator_id,workspace_id FROM invitation WHERE token_hash=$1', [hashToken(code)]);
    if (!source?.creator_id || source.creator_id === account) return;
    const issuer = await authority(tx, source.workspace_id, source.creator_id);
    const { rows: [invite] } = await tx.query<{ id: string; role: InviteRole; guest_days: number | null }>(`
      SELECT id,role,guest_days FROM invitation WHERE token_hash=$1 AND creator_id=$2 AND workspace_id=$3
        AND revoked_at IS NULL AND used_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE
    `, [hashToken(code), source.creator_id, source.workspace_id]).catch(accessLockError);
    if (!invite || !manages(issuer, invite.role)) return;
    const result = await tx.query(`
      INSERT INTO membership (workspace_id, account_id, role, expires_at)
      SELECT id,$2,$3,CASE WHEN $3='guest' AND $4::int > 0 THEN clock_timestamp()+make_interval(days=>$4::int) END
        FROM workspace WHERE id=$1 AND owner_id<>$2 ON CONFLICT DO NOTHING
    `, [source.workspace_id, account, invite.role, invite.guest_days ?? 0]);
    // Quem já é membro também consome o código (e mantém o papel atual): um convite apresentado não fica valendo para depois de uma remoção.
    if (!result.affectedRows) {
      const { rows: [current] } = await tx.query('SELECT 1 FROM workspace_access WHERE workspace_id=$1 AND account_id=$2', [source.workspace_id, account]);
      if (!current) return;
    }
    const used = await tx.query(`UPDATE invitation SET used_at=clock_timestamp()
      WHERE id=$1 AND expires_at>clock_timestamp()`, [invite.id]);
    if (!used.affectedRows) throw new ExpiredAccess();
    await tx.query("SELECT pg_notify('talkbyte_access',scope_version::text) FROM session WHERE token_hash=$1", [hashToken(token)]);
    await tx.query('UPDATE session SET active_workspace=$2,scope_version=gen_random_uuid() WHERE token_hash=$1',
      [hashToken(token), source.workspace_id]);
    return source.workspace_id;
  });
}

// Virar convidado exige prazo (1 a 365 dias): rebaixar nunca cria, de lado, um acesso sem fim. Tirar o prazo é escolha explícita em setGuestExpiry.
export async function changeMember(db: Database, workspace: string, actor: string, token: string,
  id: string, action: InviteRole | 'remove' | 'leave', guestDays: number | null = null, proof?: Proof): Promise<boolean | undefined> {
  if (action === 'guest' && !validGuestDays(guestDays)) return false;
  const privileged = action === 'administrator';
  if (privileged) {
    if (actor === id || !await ownsWorkspace(db, workspace, actor)) return false;
    await provePassword(db, actor, proof);
  }
  const outcome = await sessionWrite(db, actor, token, async (tx): Promise<boolean | { denied: ReauthReason }> => {
    if ((actor === id) !== (action === 'leave')) return false;
    if (privileged) {
      await refusePhone(tx, hashToken(token));
      const denied = await proveFactor(db, tx, actor, token, proof, 'admin_grant');
      if (denied) return { denied };
    }
    const manager = action === 'leave' ? undefined : await authority(tx, workspace, actor);
    if (action !== 'leave' && manager !== 'owner' && manager !== 'administrator') return false;
    const { rows: [member] } = await tx.query<{role: InviteRole; access_version: string}>(`
      SELECT role,access_version FROM membership WHERE workspace_id=$1 AND account_id=$2
      AND ($3 OR role<>'administrator') FOR UPDATE`, [workspace, id, manager === 'owner' || action === 'leave']).catch(accessLockError);
    if (!member || member.role === action) return false;
    if (action === 'remove' || action === 'leave') {
      await tx.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [workspace, id]);
    } else {
      if (!manages(manager, action)) return false;
      await tx.query(`UPDATE membership SET role=$3,expires_at=CASE WHEN $4::int > 0 THEN clock_timestamp()+make_interval(days=>$4::int) END
        WHERE workspace_id=$1 AND account_id=$2`, [workspace, id, action, action === 'guest' ? guestDays : 0]);
    }
    if (member.role === 'administrator') {
      await tx.query(`UPDATE invitation SET revoked_at=clock_timestamp() WHERE workspace_id=$1
        AND creator_id=$2 AND used_at IS NULL AND revoked_at IS NULL`, [workspace,id]);
    }
    await invalidate(tx, member.access_version);
    return true;
  }, workspace);
  if (typeof outcome === 'object') throw new ReauthError(outcome.denied);
  return outcome;
}

// Define ou tira a validade de um convidado (dono e administrador; nunca de outros papéis). days = null remove o prazo.
export function setGuestExpiry(db: Database, workspace: string, actor: string, token: string, id: string, days: number | null) {
  if (days !== null && !validGuestDays(days)) return Promise.resolve(false);
  return sessionWrite(db, actor, token, async tx => {
    const manager = await authority(tx, workspace, actor);
    if (manager !== 'owner' && manager !== 'administrator') return false;
    const { rows: [member] } = await tx.query<{ access_version: string }>(`SELECT access_version FROM membership
      WHERE workspace_id=$1 AND account_id=$2 AND role='guest' FOR UPDATE`, [workspace, id]).catch(accessLockError);
    if (!member) return false;
    await tx.query(`UPDATE membership SET expires_at=CASE WHEN $3::int IS NULL THEN NULL ELSE clock_timestamp()+make_interval(days=>$3::int) END
      WHERE workspace_id=$1 AND account_id=$2`, [workspace, id, days]);
    await invalidate(tx, member.access_version);
    return true;
  }, workspace);
}

export function revokeAccess(db: Database, workspace: string, actor: string, token: string,
  target: 'invite' | 'member', id: string) {
  if (target === 'member') return changeMember(db, workspace, actor, token, id, 'remove');
  return sessionWrite(db, actor, token, async tx => {
    const manager = await authority(tx, workspace, actor);
    if (manager !== 'owner' && manager !== 'administrator') return false;
    const result = await tx.query(`UPDATE invitation SET revoked_at=clock_timestamp()
      WHERE workspace_id=$1 AND id=$2 AND ($3 OR role<>'administrator')
      AND revoked_at IS NULL AND used_at IS NULL AND expires_at>clock_timestamp()`,
    [workspace, id, manager === 'owner']).catch(accessLockError);
    return Boolean(result.affectedRows);
  }, workspace);
}

export async function listCollaboration(db: Database, workspace: string, actor: string) {
  const { rows: invites } = await db.query<Invite>(`
    SELECT invitation.id, role, guest_days, expires_at,
      CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
           WHEN used_at IS NOT NULL THEN 'used'
           WHEN expires_at <= now() THEN 'expired'
           ELSE 'active' END AS state
    FROM invitation JOIN workspace ON workspace.id = invitation.workspace_id
    WHERE workspace.id = $1 AND (owner_id=$2 OR (invitation.role<>'administrator' AND EXISTS
      (SELECT FROM membership m WHERE m.workspace_id=$1 AND m.account_id=$2 AND m.role='administrator')))
    ORDER BY created_at DESC
  `, [workspace, actor]);
  const { rows: members } = await db.query<Member>(`
    SELECT account.id, account.name, account.username, membership.role, membership.expires_at,
      COALESCE(membership.role='guest' AND membership.expires_at<=clock_timestamp(), false) AS expired FROM membership
    JOIN account ON account.id = membership.account_id
    JOIN workspace ON workspace.id = membership.workspace_id
    WHERE workspace.id = $1 AND (owner_id=$2 OR (membership.role<>'administrator' AND EXISTS
      (SELECT FROM membership m WHERE m.workspace_id=$1 AND m.account_id=$2 AND m.role='administrator')))
    ORDER BY account.name, account.id
  `, [workspace, actor]);
  return { invites, members };
}
