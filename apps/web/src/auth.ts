import type { Theme } from './themes.ts';
import { createHash, randomBytes } from 'node:crypto';
import type { Database, Queryable } from './database.ts';

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

// Senhas: password.ts (scrypt versionado, fila e regravação do formato antigo).
export { hashPassword, verifyPassword } from './password.ts';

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
  remote?: Pick<Access, 'workspace_id' | 'workspace_name'>[]; alerts?: { total: number; items: SecurityAlertNotice[] }; deletionDue?: Date; blockKind?: 'workspace' | 'community'; blockName?: string; twoFactorSince?: Date;
  recovery?: { kind: 'key' | 'operator'; ready: Date }[];
};
// getViewer roda em toda requisição e por isso carrega só o workspace ativo. A lista completa (listAccess) é lida só pelas telas que a mostram.
export type Viewer = { rotateDue?: boolean; id: string; name: string; active: Access | undefined; scope: string; theme: Theme; notice?: AccountNotice; photo?: { v: string; animated: boolean } };
export type ListedViewer = Viewer & { access: Access[] };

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

type AccessRow = Omit<Access, 'blocked' | 'retention'> &
  { policy_two_factor: boolean | null; retention_days: number | null; retention_from: Date | null };

function toAccess({ workspace_id, workspace_name, role, access_version, policy_two_factor, retention_days, retention_from }: AccessRow, hasTotp: boolean): Access {
  return {
    workspace_id, workspace_name, role, access_version,
    ...(policy_two_factor && role !== 'owner' && !hasTotp ? { blocked: 'two_factor' as const } : {}),
    ...(retention_days !== null && retention_from ? { retention: { days: retention_days, from: retention_from } } : {})
  };
}

const accessColumns = `workspace.id AS workspace_id, workspace.name AS workspace_name, access.role, access.access_version,
  policy.require_two_factor AS policy_two_factor, policy.message_retention_days AS retention_days, policy.retention_effective_at AS retention_from`;
const accessOrder = `ORDER BY (access.role = 'owner') DESC, workspace.name, workspace.id`;

// Todos os workspaces da conta, na ordem das telas. Lido no momento, sem cache.
export async function listAccess(db: Queryable, account: string): Promise<Access[]> {
  const { rows } = await db.query<AccessRow & { has_totp: boolean }>(`
    SELECT ${accessColumns},
      EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = $1 AND t.enabled_at IS NOT NULL) AS has_totp
    FROM workspace_access access
    JOIN workspace ON workspace.id = access.workspace_id
    LEFT JOIN workspace_policy policy ON policy.workspace_id = workspace.id
    WHERE access.account_id = $1
    ${accessOrder}
  `, [account]);
  return rows.map(row => toAccess(row, row.has_totp));
}

export async function getViewer(db: Database, token: string, rotateAfter = rotateSeconds()): Promise<Viewer | undefined> {
  if (!token) return undefined;
  // O ativo é o da sessão; sem escolha, o primeiro da ordem das telas. Ativo perdido: a conta continua conectada, sem workspace ativo.
  // O acesso é conferido no banco a cada requisição: remoção, bloqueio e vencimento valem na seguinte.
  const { rows: [first] } = await db.query<{ id: string; name: string; scope_version: string; theme: Theme;
    deletion_due_at: Date | null; deletion_block_kind: 'workspace' | 'community' | null; deletion_block_name: string | null; totp_since: Date | null;
    has_totp: boolean; rotate_due: boolean; unseen_alerts: number; recovery_pending: boolean; photo: { v: string; animated: boolean } | null } & (AccessRow | { workspace_id: null })>(`
    SELECT account.id, account.name, account.theme, account.deletion_due_at, account.deletion_block_kind, account.deletion_block_name,
      (SELECT t.enabled_at FROM account_totp t WHERE t.account_id = account.id AND t.enabled_at > now() - interval '7 days') AS totp_since,
      EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = account.id AND t.enabled_at IS NOT NULL) AS has_totp,
      (session.rotated_to IS NULL AND COALESCE(session.issued_at, session.created_at, '-infinity'::timestamptz) <= clock_timestamp() - make_interval(secs => $2::int)) AS rotate_due,
      (SELECT count(*)::int FROM security_alert a WHERE a.account_id = account.id AND a.seen_at IS NULL) AS unseen_alerts,
      EXISTS (SELECT 1 FROM account_recovery_pending p WHERE p.account_id = account.id
        AND (p.expires_at > now() OR (p.expires_at IS NULL AND p.ready_at > now()))) AS recovery_pending,
      (SELECT json_build_object('v', p.version, 'animated', p.animated) FROM account_photo p WHERE p.account_id = account.id) AS photo,
      session.scope_version, chosen.*
    FROM session
    JOIN account ON account.id = session.account_id
    LEFT JOIN LATERAL (
      SELECT ${accessColumns}
      FROM workspace_access access
      JOIN workspace ON workspace.id = access.workspace_id
      LEFT JOIN workspace_policy policy ON policy.workspace_id = workspace.id
      WHERE access.account_id = account.id AND (session.active_workspace IS NULL OR access.workspace_id = session.active_workspace)
      ${accessOrder} LIMIT 1
    ) chosen ON true
    WHERE session.token_hash = $1 AND session.expires_at > now()
      AND EXISTS (SELECT 1 FROM workspace_access any_access WHERE any_access.account_id = account.id)
  `, [hashToken(token), rotateAfter]);
  if (!first) return;
  const active = first.workspace_id === null ? undefined : toAccess(first, first.has_totp);
  const notice: AccountNotice = {};
  // Avisa sobre controle remoto ativo em qualquer workspace próprio, sem carregar a lista de workspaces.
  const { rows: remote } = await db.query<{ workspace_id: string; workspace_name: string }>(`
    SELECT w.id AS workspace_id, w.name AS workspace_name FROM workspace w
    WHERE w.owner_id = $1 AND EXISTS (SELECT 1 FROM device d WHERE d.workspace_id = w.id AND d.revoked_at IS NULL
      AND (EXISTS (SELECT 1 FROM remote_session r WHERE r.device_id=d.id AND r.state='running' AND r.expires_at>now())
        OR EXISTS (SELECT 1 FROM agent_job j WHERE j.device_id=d.id AND j.state IN ('running','cancelling') AND j.expires_at>now())))
    ORDER BY w.name, w.id`, [first.id]);
  if (remote.length) notice.remote = remote;
  if (first.deletion_due_at) {
    notice.deletionDue = first.deletion_due_at;
    if (first.deletion_block_kind && first.deletion_block_name) { notice.blockKind = first.deletion_block_kind; notice.blockName = first.deletion_block_name; }
  }
  if (first.totp_since) notice.twoFactorSince = first.totp_since;
  if (first.recovery_pending) {
    const { rows: waiting } = await db.query<{ kind: 'key' | 'operator'; ready_at: Date }>(`SELECT kind, ready_at FROM account_recovery_pending
      WHERE account_id = $1 AND (expires_at > now() OR (expires_at IS NULL AND ready_at > now())) ORDER BY kind`, [first.id]);
    notice.recovery = waiting.map(item => ({ kind: item.kind, ready: item.ready_at }));
  }
  if (first.unseen_alerts > 0) {
    const { rows: items } = await db.query<{ id: string; kind: string; detail: string | null; created_at: Date }>(
      'SELECT id::text, kind, detail, created_at FROM security_alert WHERE account_id = $1 AND seen_at IS NULL ORDER BY id DESC LIMIT 3', [first.id]);
    notice.alerts = { total: first.unseen_alerts, items: items.map(item => ({ id: item.id, kind: item.kind, detail: item.detail, at: item.created_at })) };
  }
  return { rotateDue: first.rotate_due, id: first.id, name: first.name, active, scope: first.scope_version, theme: first.theme, notice, ...(first.photo ? { photo: first.photo } : {}) };
}
