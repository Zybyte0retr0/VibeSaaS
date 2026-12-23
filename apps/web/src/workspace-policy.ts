import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { decodeCursor, encodeCursor, type TrailRow } from './audit.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate } from './limits.ts';
import { invalidate } from './workspace-events.ts';

// Painel do controlador do workspace (LGPD, seção 9). Só o DONO do workspace decide: administradores gerenciam convites e membros, mas não
// mudam retenção, 2FA obrigatória nem exportam. Toda escrita trava a sessão, depois uma taxa por workspace, depois as associações e confere
// o dono no próprio SQL. Nenhuma função aqui lê conversa direta, e-mail, senha, token nem dado de outro workspace.

export const minRetentionDays = 30;
export const maxRetentionDays = 3650;
export const retentionGraceDays = 7;
export type Policy = { retentionDays: number | null; retentionFrom: Date | null; requireTwoFactor: boolean; updatedAt: Date | null };

export async function getPolicy(db: Queryable, workspace: string): Promise<Policy> {
  const { rows: [row] } = await db.query<{ days: number | null; since: Date | null; two: boolean; at: Date }>(
    'SELECT message_retention_days AS days, retention_effective_at AS since, require_two_factor AS two, updated_at AS at FROM workspace_policy WHERE workspace_id = $1', [workspace]);
  return row ? { retentionDays: row.days, retentionFrom: row.since, requireTwoFactor: row.two, updatedAt: row.at } : { retentionDays: null, retentionFrom: null, requireTwoFactor: false, updatedAt: null };
}

class ExpiredSession extends Error {}

export type PolicyChange = { retentionDays: number | null } | { requireTwoFactor: boolean };
export type PolicyResult = { ok: true } | { ok: false; reason: 'denied' | 'invalid' };

// Retenção: tornar a regra mais rígida (ligar, ou diminuir os dias) só vale 7 dias depois, para avisar os membros antes de apagar qualquer
// coisa; afrouxar vale na hora. Desligar (null) volta ao padrão (manter para sempre); o que já foi apagado não volta.
export function setPolicy(db: Database, owner: string, token: string, workspace: string, change: PolicyChange): Promise<PolicyResult> {
  if ('retentionDays' in change && change.retentionDays !== null
    && (!Number.isInteger(change.retentionDays) || change.retentionDays < minRetentionDays || change.retentionDays > maxRetentionDays)) return Promise.resolve({ ok: false, reason: 'invalid' });
  const hash = hashToken(token);
  return db.transaction(async (tx): Promise<PolicyResult> => {
    if (!await lockSession(tx, owner, hash, workspace)) return { ok: false, reason: 'denied' };
    await lockRate(tx, 'workspace.policy', workspace);
    // Associações (FOR SHARE no workspace) antes do recurso. O dono é conferido no próprio SQL, não pela tela.
    const { rows: [mine] } = await tx.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2 FOR SHARE', [workspace, owner]).catch(accessLockError);
    if (!mine) return { ok: false, reason: 'denied' };
    if ('retentionDays' in change) {
      await tx.query(`INSERT INTO workspace_policy (workspace_id, message_retention_days, retention_announced_at, retention_effective_at, updated_by)
        VALUES ($1, $2::int, CASE WHEN $2::int IS NULL THEN NULL ELSE clock_timestamp() END,
          CASE WHEN $2::int IS NULL THEN NULL ELSE clock_timestamp() + make_interval(days => $3::int) END, $4)
        ON CONFLICT (workspace_id) DO UPDATE SET message_retention_days = $2::int,
          retention_announced_at = CASE WHEN $2::int IS NULL THEN NULL
            WHEN workspace_policy.message_retention_days IS NULL OR $2::int < workspace_policy.message_retention_days THEN clock_timestamp()
            ELSE workspace_policy.retention_announced_at END,
          retention_effective_at = CASE WHEN $2::int IS NULL THEN NULL
            WHEN workspace_policy.message_retention_days IS NULL OR $2::int < workspace_policy.message_retention_days THEN clock_timestamp() + make_interval(days => $3::int)
            ELSE workspace_policy.retention_effective_at END,
          updated_at = clock_timestamp(), updated_by = $4`, [workspace, change.retentionDays, retentionGraceDays, owner]);
    } else {
      if (change.requireTwoFactor) {
        // Quem está dentro e ainda não tem 2FA perde as conexões abertas agora (a próxima requisição já cai na tela de bloqueio).
        const { rows: stale } = await tx.query<{ account_id: string; access_version: string }>(`SELECT m.account_id::text, m.access_version::text FROM membership m
          WHERE m.workspace_id = $1 AND NOT EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = m.account_id AND t.enabled_at IS NOT NULL)
          ORDER BY m.account_id FOR UPDATE`, [workspace]).catch(accessLockError);
        if (stale.length) {
          await tx.query('UPDATE membership SET role = role WHERE workspace_id = $1 AND account_id = ANY($2::uuid[])', [workspace, stale.map(item => item.account_id)]);
          for (const item of stale) await invalidate(tx, item.access_version);
        }
      }
      await tx.query(`INSERT INTO workspace_policy (workspace_id, require_two_factor, updated_by) VALUES ($1, $2::boolean, $3)
        ON CONFLICT (workspace_id) DO UPDATE SET require_two_factor = $2::boolean, updated_at = clock_timestamp(), updated_by = $3`, [workspace, change.requireTwoFactor, owner]);
    }
    if (!await lockSession(tx, owner, hash, workspace)) throw new ExpiredSession();
    return { ok: true };
  }).catch(error => error instanceof ExpiredSession ? { ok: false, reason: 'denied' } as const : denyConflict({ ok: false, reason: 'denied' } as const)(error));
}

// ---- Dados do painel -----------------------------------------------------------------------------------------------------------

export type PanelData = { members: number; withoutTwoFactor: number; channels: number; messages: number };

// Só contagens do próprio workspace (nunca nomes de quem não tem 2FA, nunca conteúdo).
export async function panelCounts(db: Queryable, workspace: string): Promise<PanelData> {
  const { rows: [row] } = await db.query<PanelData>(`SELECT
    (SELECT count(*)::int FROM workspace_access WHERE workspace_id = $1) AS members,
    (SELECT count(*)::int FROM workspace_access a WHERE a.workspace_id = $1 AND a.role <> 'owner'
      AND NOT EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = a.account_id AND t.enabled_at IS NOT NULL)) AS "withoutTwoFactor",
    (SELECT count(*)::int FROM channel WHERE workspace_id = $1) AS channels,
    (SELECT count(*)::int FROM message m JOIN channel c ON c.id = m.channel_id WHERE c.workspace_id = $1 AND m.deleted_at IS NULL) AS messages`, [workspace]);
  return row;
}

// ---- Relatório do painel ---------------------------------------------------------------------------------------------------------

export type PanelReport = {
  roles: Record<'owner' | 'administrator' | 'member' | 'guest', number>; twoFactorActive: number; twoFactorInactive: number; openInvites: number;
  guestsWithExpiry: number; guestsExpiringIn7Days: number; requestsByStatus: Record<string, number>; openIncidents: number; unacknowledgedNotices: number;
};
// Só contagens do próprio workspace (nunca nomes, e-mails nem conteúdo). O dono é conferido no SQL: quem não é dono recebe undefined.
export async function panelReport(db: Queryable, owner: string, workspace: string): Promise<PanelReport | undefined> {
  const { rows: [mine] } = await db.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2', [workspace, owner]);
  if (!mine) return undefined;
  const { rows: roleRows } = await db.query<{ role: string; total: number }>('SELECT role, count(*)::int AS total FROM workspace_access WHERE workspace_id = $1 GROUP BY role', [workspace]);
  const { rows: [other] } = await db.query<Omit<PanelReport, 'roles' | 'requestsByStatus'>>(`SELECT
    (SELECT count(*)::int FROM workspace_access a WHERE a.workspace_id = $1 AND EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = a.account_id AND t.enabled_at IS NOT NULL)) AS "twoFactorActive",
    (SELECT count(*)::int FROM workspace_access a WHERE a.workspace_id = $1 AND NOT EXISTS (SELECT 1 FROM account_totp t WHERE t.account_id = a.account_id AND t.enabled_at IS NOT NULL)) AS "twoFactorInactive",
    (SELECT count(*)::int FROM invitation WHERE workspace_id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()) AS "openInvites",
    (SELECT count(*)::int FROM membership WHERE workspace_id = $1 AND role = 'guest' AND expires_at > clock_timestamp()) AS "guestsWithExpiry",
    (SELECT count(*)::int FROM membership WHERE workspace_id = $1 AND role = 'guest' AND expires_at > clock_timestamp() AND expires_at <= clock_timestamp() + interval '7 days') AS "guestsExpiringIn7Days",
    (SELECT count(*)::int FROM incident WHERE workspace_id = $1 AND status = 'open') AS "openIncidents",
    (SELECT count(*)::int FROM incident_workspace WHERE workspace_id = $1 AND acknowledged_at IS NULL) AS "unacknowledgedNotices"`, [workspace]);
  const { rows: requestRows } = await db.query<{ status: string; total: number }>('SELECT status, count(*)::int AS total FROM privacy_request WHERE workspace_id = $1 GROUP BY status', [workspace]);
  const roles = { owner: 0, administrator: 0, member: 0, guest: 0 };
  for (const row of roleRows) if (row.role in roles) roles[row.role as keyof typeof roles] = row.total;
  return { roles, ...other, requestsByStatus: Object.fromEntries(requestRows.map(row => [row.status, row.total])) };
}

// ---- Trilha do workspace ---------------------------------------------------------------------------------------------------------

export const workspaceTrailPage = 25;
export type WorkspaceTrailRow = Pick<TrailRow, 'source' | 'source_id' | 'at' | 'key' | 'action' | 'target_kind' | 'target_ref' | 'result'> & { actor_id: string | null; actor_name: string | null };

// Eventos do workspace (audit_event com workspace_id e solicitações do titular ligadas a ele). Sem correlação e sem prefixo de IP: isso fica
// só com os responsáveis de privacidade. O dono é conferido no SQL; outro workspace nunca entra porque o filtro é por workspace_id.
export async function workspaceTrail(db: Queryable, owner: string, workspace: string, cursorText?: string) {
  const cursor = decodeCursor(cursorText);
  const { rows } = await db.query<WorkspaceTrailRow>(`SELECT t.source, t.source_id, t.at, to_char(t.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS key,
      t.actor_id::text, (SELECT a.name FROM account a WHERE a.id = t.actor_id) AS actor_name, t.action, t.target_kind, t.target_ref, t.result
    FROM audit_trail t WHERE t.workspace_id = $1 AND EXISTS (SELECT 1 FROM workspace w WHERE w.id = $1 AND w.owner_id = $2)
      AND ($3::timestamptz IS NULL OR (t.at, t.source, t.source_id) < ($3::timestamptz, $4::text, $5::text))
    ORDER BY t.at DESC, t.source DESC, t.source_id DESC LIMIT $6::int`,
  [workspace, owner, cursor?.key ?? null, cursor?.source ?? null, cursor?.id ?? null, workspaceTrailPage + 1]);
  const next = rows.length > workspaceTrailPage ? encodeCursor(rows[workspaceTrailPage - 1]) : undefined;
  return { rows: rows.slice(0, workspaceTrailPage), next };
}

// ---- Exportação dos dados do workspace --------------------------------------------------------------------------------------------

const pageSize = 500;
const nil = '00000000-0000-0000-0000-000000000000';
type Section = { name: string; start: string; sql: string };
// $1 = workspace, $2 = cursor; a coluna k só pagina e nunca sai. Só o que todo membro já vê no canal: texto das mensagens ainda existentes,
// nome público (apelido e usuário) de quem escreveu e papéis. Fora: mensagens diretas, e-mails, senhas, sessões, dispositivos, convites
// (códigos), solicitações do titular, outros workspaces e comunidades.
const sections: Section[] = [
  { name: 'channels', start: nil, sql: `SELECT c.id::text AS k, c.id, c.name FROM channel c WHERE c.workspace_id = $1 AND c.id > $2::uuid ORDER BY c.id LIMIT ${pageSize}` },
  { name: 'members', start: nil, sql: `SELECT a.account_id::text AS k, p.name, p.username, a.role
    FROM workspace_access a JOIN account p ON p.id = a.account_id WHERE a.workspace_id = $1 AND a.account_id > $2::uuid ORDER BY a.account_id LIMIT ${pageSize}` },
  { name: 'channel_messages', start: '0', sql: `SELECT m.id::text AS k, m.id, m.channel_id, p.name AS author, p.username AS author_username, m.body, m.created_at, m.edited_at
    FROM message m JOIN channel c ON c.id = m.channel_id JOIN account p ON p.id = m.author_id
    WHERE c.workspace_id = $1 AND m.deleted_at IS NULL AND m.id > $2::bigint ORDER BY m.id LIMIT ${pageSize}` },
  { name: 'thread_replies', start: '0', sql: `SELECT r.id::text AS k, r.id, r.parent_id, p.name AS author, p.username AS author_username, r.body, r.created_at, r.edited_at
    FROM channel_reply r JOIN message m ON m.id = r.parent_id JOIN channel c ON c.id = m.channel_id JOIN account p ON p.id = r.author_id
    WHERE c.workspace_id = $1 AND r.deleted_at IS NULL AND r.id > $2::bigint ORDER BY r.id LIMIT ${pageSize}` }
];
export const workspaceExportSections = sections.map(section => section.name);

export class ExportDenied extends Error {}

// JSON aos pedaços (nunca o arquivo inteiro na memória). O primeiro passo confere o dono no banco; quem não é dono não recebe nem o cabeçalho.
export async function* workspaceExportChunks(db: Queryable, owner: string, workspace: string): AsyncGenerator<string> {
  const { rows: [space] } = await db.query<{ id: string; name: string }>('SELECT id, name FROM workspace WHERE id = $1 AND owner_id = $2', [workspace, owner]);
  if (!space) throw new ExportDenied();
  const policy = await getPolicy(db, workspace);
  yield '{"format":"talkbyte-workspace-export-1","generated_at":' + JSON.stringify(new Date().toISOString()) +
    ',"scope":' + JSON.stringify('Somente dados deste workspace, para o dono (controlador). Fora do arquivo: mensagens diretas (privadas entre os dois participantes), mensagens apagadas, ' +
      'e-mails, senhas, sessões, dispositivos, códigos de convite, solicitações de titulares, outros workspaces e comunidades. Pessoas aparecem só com apelido e nome de usuário.') +
    ',"workspace":' + JSON.stringify({ id: space.id, name: space.name }) +
    ',"policy":' + JSON.stringify({ message_retention_days: policy.retentionDays, require_two_factor: policy.requireTwoFactor });
  for (const section of sections) {
    yield `,${JSON.stringify(section.name)}:[`;
    let cursor = section.start;
    let first = true;
    for (;;) {
      const { rows } = await db.query<Record<string, unknown> & { k: string }>(section.sql, [workspace, cursor]);
      if (!rows.length) break;
      yield rows.map(row => { const { k, ...visible } = row; void k; return (first ? (first = false, '') : ',') + JSON.stringify(visible); }).join('');
      cursor = rows[rows.length - 1].k;
      if (rows.length < pageSize) break;
    }
    yield ']';
  }
  yield '}';
}
