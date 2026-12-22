import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { recordAuditStrict, type AuditEntry } from './audit.ts';
import type { DeviceJob } from './bridge.ts';
import type { Database, Queryable } from './database.ts';
import { aiProviderList as aiProviders } from './claude-code-migration.ts';
import { lockRate } from './limits.ts';
import { restrictRows, scopedRead } from './row-security.ts';

// Painel de integrações por conta (LGPD-111, 032, 085) e política de IA do workspace (LGPD-127).
// Granularidade real do produto: DISPOSITIVO x OPERAÇÃO (diagnóstico, geração de texto) x MODELO. O Bridge não tem a noção de subagente:
// o servidor só enxerga o dispositivo pareado, a operação pedida e o modelo local anunciado; por isso não existe permissão por subagente.
// A regra mora no banco (talkbyte_device_allows, migração 1061) e é aplicada no servidor em cada passo: abrir a sessão, emitir a concessão
// de despacho de uso único, entregar a tarefa ao Bridge e aprovar o diagnóstico. Falha de autorização impede o envio. Pausar ou revogar
// só mexe no dispositivo: nada aqui toca a central de privacidade (exportar, corrigir, excluir), que segue valendo.
// Ordem de travas nas escritas: sessão (FOR SHARE) -> taxa (advisory) -> associação/recurso (FOR SHARE) -> linha de permissão.
// A trilha é gravada na MESMA transação (recordAuditStrict): sem trilha, a mudança não vale. Com TALKBYTE_SCOPED_RLS=1 a linha de
// permissão é escrita sob o papel talkbyte_integration (restrictRows), que só enxerga o que a conta dona do dispositivo ou workspace possui.

export const maxModels = 20;
export const modelName = /^[\w./:-]{1,100}$/;
export type Operation = 'diagnostic' | 'generate';

export type DevicePermission = { allowDiagnostic: boolean; allowGenerate: boolean; models: string[] | null; paused: Date | null };
export const openPermission: DevicePermission = { allowDiagnostic: true, allowGenerate: true, models: null, paused: null };

/** Lista de modelos digitada (vírgula, espaço ou linha). Vazia = qualquer modelo. Devolve undefined se algum nome for inválido ou houver mais de 20. */
export function parseModels(text: string): string[] | null | undefined {
  const names = [...new Set(text.split(/[\s,;]+/).map(item => item.trim()).filter(Boolean))];
  if (!names.length) return null;
  if (names.length > maxModels || names.some(name => !modelName.test(name) || name.toLowerCase().endsWith('-cloud'))) return undefined;
  return names;
}

/** Por que a operação foi negada, para a mensagem da tela. A decisão final é sempre a função do banco (talkbyte_device_allows). */
export async function deviceDenial(db: Queryable, device: string, operation: Operation, model: string | null, provider = 'ollama'): Promise<'device' | 'workspace' | null> {
  const { rows: [row] } = await db.query<{ allowed: boolean; device_ok: boolean }>(`
    SELECT talkbyte_device_allows(d.id, $2, $3, $4) AS allowed,
      talkbyte_device_allows(d.id, $2, $3, $4) OR NOT EXISTS (SELECT 1 FROM device_permission p WHERE p.device_id = d.id
        AND (p.paused_at IS NOT NULL OR (CASE WHEN $2 = 'diagnostic' THEN NOT p.allow_diagnostic
          ELSE NOT p.allow_generate OR (p.models IS NOT NULL AND NOT $3::text = ANY(p.models)) END))) AS device_ok
    FROM device d WHERE d.id = $1`, [device, operation, model, provider]);
  if (!row || row.allowed) return null;
  return row.device_ok ? 'workspace' : 'device';
}

export type IntegrationDevice = {
  id: string; name: string; workspaceId: string; workspaceName: string; lastSeen: Date; revoked: Date | null; permission: DevicePermission;
  remote: 'pending' | 'running' | null; jobs: DeviceJob[]; grantOpen: boolean;
};

export async function listIntegrations(db: Database, account: string): Promise<IntegrationDevice[]> {
  const { rows } = await db.query<{ id: string; name: string; workspace_id: string; workspace_name: string; last_seen_at: Date; revoked_at: Date | null;
    remote: 'pending' | 'running' | null; jobs: DeviceJob[]; grant_open: boolean | null }>(`
    SELECT d.id, d.name, d.workspace_id, w.name AS workspace_name, d.last_seen_at, d.revoked_at, r.state AS remote,
      coalesce(j.jobs, '[]'::json) AS jobs, j.grant_open
    FROM device d JOIN workspace w ON w.id = d.workspace_id AND w.owner_id = $1
    LEFT JOIN remote_session r ON r.device_id = d.id AND r.state IN ('pending','running') AND r.expires_at > clock_timestamp()
    LEFT JOIN LATERAL (SELECT json_agg(json_build_object('adapter', adapter, 'state', state) ORDER BY adapter) AS jobs,
        bool_or(dispatch_hash IS NOT NULL AND dispatch_expires_at > clock_timestamp()) AS grant_open FROM agent_job
      WHERE device_id = d.id AND state IN ('pending','running','cancelling') AND expires_at > clock_timestamp()) j ON true
    ORDER BY w.name, d.revoked_at IS NOT NULL, d.name, d.id LIMIT 100`, [account]);
  const permissions = rows.length ? await scopedRead(db, 'integration', account, undefined, async tx => (await tx.query<{ device_id: string; allow_diagnostic: boolean;
    allow_generate: boolean; models: string[] | null; paused_at: Date | null }>(
    'SELECT device_id, allow_diagnostic, allow_generate, models, paused_at FROM device_permission WHERE device_id = ANY($1::uuid[])', [rows.map(row => row.id)])).rows) : [];
  const byDevice = new Map(permissions.map(row => [row.device_id, row]));
  return rows.map(row => {
    const stored = byDevice.get(row.id);
    return { id: row.id, name: row.name, workspaceId: row.workspace_id, workspaceName: row.workspace_name, lastSeen: row.last_seen_at, revoked: row.revoked_at,
      permission: stored ? { allowDiagnostic: stored.allow_diagnostic, allowGenerate: stored.allow_generate, models: stored.models, paused: stored.paused_at } : openPermission,
      remote: row.remote, jobs: row.jobs, grantOpen: Boolean(row.grant_open) };
  });
}

export type ChangeResult = { ok: true } | { ok: false; reason: 'denied' | 'invalid' };
const denied: ChangeResult = { ok: false, reason: 'denied' };
class Gone extends Error {}

type DeviceChange = { allowDiagnostic: boolean; allowGenerate: boolean; models: string[] | null } | { paused: boolean };

/** Muda as permissões ou pausa/retoma um dispositivo ativo da conta. Só o dono do workspace do dispositivo; revogado não muda. */
export function setDevicePermission(db: Database, account: string, token: string, device: string, change: DeviceChange, audit: Omit<AuditEntry, 'actor' | 'targetKind' | 'targetRef'>): Promise<ChangeResult> {
  if ('models' in change && change.models && (change.models.length > maxModels || change.models.some(name => !modelName.test(name)))) return Promise.resolve({ ok: false, reason: 'invalid' });
  const hash = hashToken(token);
  return db.transaction(async (tx): Promise<ChangeResult> => {
    if (!await lockSession(tx, account, hash)) return denied;
    await lockRate(tx, 'integration.edit', account);
    const { rows: [mine] } = await tx.query<{ workspace_id: string }>(`SELECT d.workspace_id FROM device d JOIN workspace w ON w.id = d.workspace_id
      WHERE d.id = $1::uuid AND w.owner_id = $2 AND d.revoked_at IS NULL FOR SHARE OF d`, [device, account]).catch(accessLockError);
    if (!mine) return denied;
    // A trilha entra antes do papel restrito (o papel não escreve em audit_event); tudo é uma transação só.
    await recordAuditStrict(tx, { ...audit, actor: account, targetKind: 'device', targetRef: device, workspace: mine.workspace_id });
    // Esperas por travas já passaram: confere a sessão de novo ANTES de trocar de papel (o papel restrito não lê a tabela de sessões).
    if (!await lockSession(tx, account, hash)) throw new Gone();
    await restrictRows(db, tx, 'integration', account);
    if ('paused' in change) {
      await tx.query(`INSERT INTO device_permission (device_id, paused_at) VALUES ($1::uuid, CASE WHEN $2::boolean THEN clock_timestamp() END)
        ON CONFLICT (device_id) DO UPDATE SET paused_at = CASE WHEN $2::boolean THEN COALESCE(device_permission.paused_at, clock_timestamp()) END, updated_at = clock_timestamp()`, [device, change.paused]);
    } else {
      await tx.query(`INSERT INTO device_permission (device_id, allow_diagnostic, allow_generate, models) VALUES ($1::uuid, $2::boolean, $3::boolean, $4::text[])
        ON CONFLICT (device_id) DO UPDATE SET allow_diagnostic = $2::boolean, allow_generate = $3::boolean, models = $4::text[], updated_at = clock_timestamp()`,
      [device, change.allowDiagnostic, change.allowGenerate, change.models]);
    }
    return { ok: true };
  }).catch(error => error instanceof Gone ? denied : denyConflict(denied)(error));
}

// ---- Política de IA do workspace (só o dono) -----------------------------------------------------------------------------------------

export type AiPolicy = { enabled: boolean; providers: string[] | null; models: string[] | null; updatedAt: Date | null };
export const openAiPolicy: AiPolicy = { enabled: true, providers: null, models: null, updatedAt: null };

export async function getAiPolicy(db: Database, owner: string, workspace: string): Promise<AiPolicy> {
  return scopedRead(db, 'integration', owner, undefined, async tx => {
    const { rows: [row] } = await tx.query<{ ai_enabled: boolean; providers: string[] | null; models: string[] | null; updated_at: Date }>(
      'SELECT ai_enabled, providers, models, updated_at FROM workspace_ai_policy WHERE workspace_id = $1', [workspace]);
    return row ? { enabled: row.ai_enabled, providers: row.providers, models: row.models, updatedAt: row.updated_at } : openAiPolicy;
  });
}

export const isProvider = (value: string): value is typeof aiProviders[number] => (aiProviders as readonly string[]).includes(value);

export function setAiPolicy(db: Database, owner: string, token: string, workspace: string, change: { enabled: boolean; providers: string[] | null; models: string[] | null }, audit: Pick<AuditEntry, 'action'>): Promise<ChangeResult> {
  if ((change.providers && (!change.providers.length || change.providers.length > aiProviders.length || !change.providers.every(isProvider)))
    || (change.models && (change.models.length > maxModels || change.models.some(name => !modelName.test(name))))) return Promise.resolve({ ok: false, reason: 'invalid' });
  const hash = hashToken(token);
  return db.transaction(async (tx): Promise<ChangeResult> => {
    if (!await lockSession(tx, owner, hash, workspace)) return denied;
    await lockRate(tx, 'workspace.ai', workspace);
    const { rows: [mine] } = await tx.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2 FOR SHARE', [workspace, owner]).catch(accessLockError);
    if (!mine) return denied;
    await recordAuditStrict(tx, { ...audit, actor: owner, targetKind: 'workspace', targetRef: workspace, workspace });
    if (!await lockSession(tx, owner, hash, workspace)) throw new Gone();
    await restrictRows(db, tx, 'integration', owner);
    await tx.query(`INSERT INTO workspace_ai_policy (workspace_id, ai_enabled, providers, models) VALUES ($1::uuid, $2::boolean, $3::text[], $4::text[])
      ON CONFLICT (workspace_id) DO UPDATE SET ai_enabled = $2::boolean, providers = $3::text[], models = $4::text[], updated_at = clock_timestamp()`,
    [workspace, change.enabled, change.providers, change.models]);
    return { ok: true };
  }).catch(error => error instanceof Gone ? denied : denyConflict(denied)(error));
}
