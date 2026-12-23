import type { Theme } from './themes.ts';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Database, Queryable } from './database.ts';

const deriveKey = promisify(scrypt);

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64) as Buffer;
  return `${salt}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, encoded: string) {
  const [salt, hash] = encoded.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await deriveKey(password, salt, expected.length) as Buffer;
  return timingSafeEqual(expected, actual);
}

// Como a sessão foi aberta (privileged.ts). Só 'totp' e 'passkey' valem para acesso privilegiado; o padrão é o mais fraco.
export type AuthMethod = 'password' | 'trusted' | 'totp' | 'passkey';

export async function createSession(db: Queryable, accountId: string, method: AuthMethod = 'password') {
  const token = randomBytes(32).toString('base64url');
  await db.query(`INSERT INTO session (token_hash, account_id, issued_at, auth_method, active_workspace)
    SELECT $1, id, clock_timestamp(), $3, COALESCE(preferred_workspace,
      (SELECT w.id FROM workspace w WHERE w.owner_id=account.id ORDER BY w.name,w.id LIMIT 1))
    FROM account WHERE id=$2`, [
    hashToken(token), accountId, method
  ]);
  return token;
}

// Depois de conferir a senha (scrypt, fora de transação): a sessão só nasce se ela ainda for a mesma. A trava na conta faz esperar uma
// troca em curso; sem isso um login com a senha antiga sobreviveria à troca (num celular que era ligado, sem a restrição).
export const samePassword = async (tx: Queryable, accountId: string, passwordHash: string) =>
  (await tx.query('SELECT 1 FROM account WHERE id = $1 AND password = $2 FOR SHARE', [accountId, passwordHash])).rows.length > 0;

export function createPasswordSession(db: Database, accountId: string, method: AuthMethod, passwordHash: string): Promise<string | undefined> {
  return db.transaction(async tx => await samePassword(tx, accountId, passwordHash) ? createSession(tx, accountId, method) : undefined);
}

export const roles = ['administrator', 'member', 'guest'] as const;
export type InviteRole = typeof roles[number];
export type Role = 'owner' | InviteRole;
// blocked: a política do workspace exige 2FA e esta conta (que não é a dona) ainda não a ativou. retention: apagamento automático de mensagens
// escolhido pelo dono (days) e a data em que passa a valer (from); aparece como aviso a todos os membros. Só entram quando existem.
export type Access = { workspace_id: string; workspace_name: string; role: Role; access_version: string;
  blocked?: 'two_factor'; retention?: { days: number; from: Date } };
// Avisos que aparecem em todas as páginas de todas as sessões da conta (exclusão agendada, 2FA recém-ativada).
export type SecurityAlertNotice = { id: string; kind: string; detail: string | null; at: Date };
export type AccountNotice = {
  remote?: Access[]; alerts?: { total: number; items: SecurityAlertNotice[] }; deletionDue?: Date; blockKind?: 'workspace' | 'community'; blockName?: string; twoFactorSince?: Date;
};
export type Viewer = { rotateDue?: boolean; id: string; name: string; access: Access[]; active: Access | undefined; scope: string; theme: Theme; notice?: AccountNotice };

const permissions = {
  owner: ['read', 'write', 'channels', 'members', 'manage'],
  administrator: ['read', 'write', 'channels', 'members'],
  member: ['read', 'write'],
  guest: ['read']
} as const satisfies Record<Role, readonly string[]>;

export function permits(role: Role, action: 'read' | 'write' | 'channels' | 'members' | 'manage') {
  return (permissions[role] as readonly string[]).includes(action);
}

// Idade (em segundos) a partir da qual o token de sessão é trocado por um novo (session-rotation.ts). A sessão dura 24 h no total, então o
// padrão é 6 h: quatro tokens por sessão. TALKBYTE_SESSION_ROTATE_SECONDS muda o valor (piso de 1 segundo, para os testes).
export const defaultRotateSeconds = 6 * 3600;
export function rotateSeconds(env: NodeJS.ProcessEnv = process.env) {
  const raw = env.TALKBYTE_SESSION_ROTATE_SECONDS?.trim() ?? '';
  return /^\d{1,6}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : defaultRotateSeconds;
}

export async function getViewer(db: Database, token: string, rotateAfter = rotateSeconds()): Promise<Viewer | undefined> {
  if (!token) return undefined;
  const { rows } = await db.query<{ id: string; name: string; active_workspace: string | null; scope_version: string; theme: Theme;
    deletion_due_at: Date | null; deletion_block_kind: 'workspace' | 'community' | null; deletion_block_name: string | null; totp_since: Date | null;
    policy_two_factor: boolean | null; has_totp: boolean; rotate_due: boolean; unseen_alerts: number; retention_days: number | null; retention_from: Date | null } & Access>(`
    SELECT account.id, account.name, account.theme, account.deletion_due_at, account.deletion_block_kind, account.deletion_block_name,
      (SELECT t.enabled_at FROM account_totp t WHERE t.account_id = account.id AND t.enabled_at > now() - interval '7 days') AS totp_since,
      EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = account.id AND t.enabled_at IS NOT NULL) AS has_totp,
      (session.rotated_to IS NULL AND COALESCE(session.issued_at, session.created_at, '-infinity'::timestamptz) <= clock_timestamp() - make_interval(secs => $2::int)) AS rotate_due,
      (SELECT count(*)::int FROM security_alert a WHERE a.account_id = account.id AND a.seen_at IS NULL) AS unseen_alerts,
      policy.require_two_factor AS policy_two_factor, policy.message_retention_days AS retention_days, policy.retention_effective_at AS retention_from,
      workspace.id AS workspace_id,
      workspace.name AS workspace_name, access.role, access.access_version, session.active_workspace, session.scope_version
    FROM session
    JOIN account ON account.id = session.account_id
    JOIN workspace_access access ON access.account_id = account.id
    JOIN workspace ON workspace.id = access.workspace_id
    LEFT JOIN workspace_policy policy ON policy.workspace_id = workspace.id
    WHERE session.token_hash = $1 AND session.expires_at > now()
    ORDER BY (access.role = 'owner') DESC, workspace.name, workspace.id
  `, [hashToken(token), rotateAfter]);
  const first = rows[0];
  if (!first) return;
  const access = rows.map(({ workspace_id, workspace_name, role, access_version, policy_two_factor, has_totp, retention_days, retention_from }): Access => ({
    workspace_id, workspace_name, role, access_version,
    ...(policy_two_factor && role !== 'owner' && !has_totp ? { blocked: 'two_factor' as const } : {}),
    ...(retention_days !== null && retention_from ? { retention: { days: retention_days, from: retention_from } } : {})
  }));
  const active = first.active_workspace === null ? access[0] : access.find(item => item.workspace_id === first.active_workspace);
  const notice: AccountNotice = {};
  const owned = access.filter(item => item.role === 'owner');
  if (owned.length) {
    const activeDevices = await db.query<{ workspace_id: string }>(`
      SELECT DISTINCT d.workspace_id FROM device d WHERE d.workspace_id = ANY($1::uuid[]) AND d.revoked_at IS NULL
        AND (EXISTS (SELECT 1 FROM remote_session r WHERE r.device_id=d.id AND r.state='running' AND r.expires_at>now())
          OR EXISTS (SELECT 1 FROM agent_job j WHERE j.device_id=d.id AND j.state IN ('running','cancelling') AND j.expires_at>now()))`,
    [owned.map(item => item.workspace_id)]);
    const ids = new Set(activeDevices.rows.map(row => row.workspace_id));
    notice.remote = owned.filter(item => ids.has(item.workspace_id));
  }
  if (first.deletion_due_at) {
    notice.deletionDue = first.deletion_due_at;
    if (first.deletion_block_kind && first.deletion_block_name) { notice.blockKind = first.deletion_block_kind; notice.blockName = first.deletion_block_name; }
  }
  if (first.totp_since) notice.twoFactorSince = first.totp_since;
  if (first.unseen_alerts > 0) {
    const { rows: items } = await db.query<{ id: string; kind: string; detail: string | null; created_at: Date }>(
      'SELECT id::text, kind, detail, created_at FROM security_alert WHERE account_id = $1 AND seen_at IS NULL ORDER BY id DESC LIMIT 3', [first.id]);
    notice.alerts = { total: first.unseen_alerts, items: items.map(item => ({ id: item.id, kind: item.kind, detail: item.detail, at: item.created_at })) };
  }
  return { rotateDue: first.rotate_due, id: first.id, name: first.name, access, active, scope: first.scope_version, theme: first.theme, notice };
}
