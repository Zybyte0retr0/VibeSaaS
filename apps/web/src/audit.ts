import { AsyncLocalStorage } from 'node:async_hooks';
import { isIP } from 'node:net';
import { auditActions } from './audit-migration.ts';
import type { Queryable } from './database.ts';
import { requireActiveFactor } from './privileged.ts';
import { isOfficer, PrivacyError } from './privacy.ts';

// Trilha de auditoria operacional (LGPD, seção 12). Registra ator, ação, alvo, resultado, hora, id de correlação da requisição e o IP
// já truncado. NUNCA recebe conteúdo: a tabela não tem coluna de texto, as ações são um conjunto fechado e o alvo é só tipo + identificador.
// O registro é feito pela rota, depois do resultado conhecido, e falha em silêncio para o usuário (a operação auditada não deve cair
// por causa do log); a falha vai ao log do servidor sem dados. Consulta: só responsável de privacidade com 2FA ativa.

export type AuditAction = typeof auditActions[number];
export type AuditResult = 'ok' | 'denied' | 'failed';
export type AuditEntry = { action: AuditAction; actor?: string | null; targetKind?: string; targetRef?: string | number; result?: AuditResult;
  workspace?: string };

type Context = { id: string; ip: string | null };
const context = new AsyncLocalStorage<Context>();
export const runWithRequest = <T>(id: string, ip: string, work: () => T) => context.run({ id, ip: ipPrefix(ip) }, work);
export const currentCorrelation = () => context.getStore()?.id;

// Endereço já resolvido (clientAddress respeita TALKBYTE_TRUSTED_PROXIES) -> prefixo: IPv4 /24, IPv6 /48. Nunca o endereço inteiro.
export function ipPrefix(address: string): string | null {
  const family = isIP(address);
  if (family === 4) return address.split('.').slice(0, 3).join('.') + '.0/24';
  if (family === 6) {
    const [head, tail = ''] = address.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
    return groups.slice(0, 3).map(group => (group || '0').replace(/^0+(?=.)/, '')).join(':') + '::/48';
  }
  return null;
}

// Mesma gravação, mas deixa o erro subir: para quem grava DENTRO de uma transação que não pode existir sem a trilha (revogação emergencial).
export async function recordAuditStrict(db: Queryable, entry: AuditEntry) {
  const store = context.getStore();
  await db.query(`INSERT INTO audit_event (correlation_id, actor_id, action, target_kind, target_ref, result, ip_prefix, workspace_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [store?.id ?? null, entry.actor ?? null, entry.action, entry.targetKind ?? null, entry.targetRef === undefined ? null : String(entry.targetRef),
      entry.result ?? 'ok', store?.ip ?? null, entry.workspace ?? null]);
}

export async function recordAudit(db: Queryable, entry: AuditEntry) {
  try { await recordAuditStrict(db, entry); } catch { console.error('Falha ao registrar evento de auditoria.'); }
}

// ---- Consulta (responsáveis) ------------------------------------------------------------------------------------------------

export const auditPageSize = 50;
export type TrailRow = { source: string; source_id: string; at: Date; key: string; correlation_id: string | null; actor_id: string | null; action: string;
  target_kind: string | null; target_ref: string | null; result: AuditResult; ip_prefix: string | null };
export type TrailFilter = { action?: string; actor?: string; result?: string; from?: string; to?: string; correlation?: string; cursor?: string };

const idStart = /^[0-9a-fA-F-]{8,36}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const keyPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const sources = new Set(['audit_event', 'privacy_request_event', 'community_action', 'post_action', 'incident_event', 'deletion_ledger']);

export const encodeCursor = (row: Pick<TrailRow, 'key' | 'source' | 'source_id'>) => Buffer.from(`${row.key}|${row.source}|${row.source_id}`).toString('base64url');
export function decodeCursor(value: string | undefined) {
  if (!value) return undefined;
  const [key, source, id, extra] = Buffer.from(value.slice(0, 200), 'base64url').toString('utf8').split('|');
  if (extra !== undefined || !keyPattern.test(key ?? '') || !sources.has(source ?? '') || !/^[0-9a-f-]{1,40}$/.test(id ?? '')) throw new PrivacyError(400, 'Cursor inválido.');
  return { key, source, id };
}

// A consulta usa a view audit_trail. Ordem estável (at, source, source_id) em ordem decrescente; o cursor é a última linha vista.
export async function queryTrail(db: Queryable, actor: string, token: string, filter: TrailFilter) {
  if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.');
  await requireActiveFactor(db, actor, 'officer', token);
  // Incidentes do próprio workspace são registro do controlador (o dono): não aparecem na trilha da plataforma.
  const where: string[] = ["NOT (source = 'incident_event' AND workspace_id IS NOT NULL)"];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => { params.push(value); where.push(sql.replace('?', '$' + params.length)); };
  if (filter.action) {
    if (!/^[a-z_]{2,30}(?:[.][a-z_]{2,30})?$/.test(filter.action)) throw new PrivacyError(400, 'Ação inválida.');
    add(filter.action.includes('.') ? 'action = ?::text' : "split_part(action, '.', 1) = ?::text", filter.action);
  }
  // Conta e correlação aceitam o id inteiro ou o começo dele (8 a 36 caracteres hexadecimais): a tela mostra só os 8 primeiros.
  if (filter.actor) { if (!idStart.test(filter.actor)) throw new PrivacyError(400, 'Identificador de conta inválido.'); add("actor_id::text LIKE ?::text || '%'", filter.actor.toLowerCase()); }
  if (filter.correlation) { if (!idStart.test(filter.correlation)) throw new PrivacyError(400, 'Identificador de correlação inválido.'); add("correlation_id::text LIKE ?::text || '%'", filter.correlation.toLowerCase()); }
  if (filter.result) { if (!['ok', 'denied', 'failed'].includes(filter.result)) throw new PrivacyError(400, 'Resultado inválido.'); add('result = ?::text', filter.result); }
  if (filter.from) { if (!dayPattern.test(filter.from)) throw new PrivacyError(400, 'Data inicial inválida.'); add("at >= ?::date::timestamp AT TIME ZONE 'UTC'", filter.from); }
  if (filter.to) { if (!dayPattern.test(filter.to)) throw new PrivacyError(400, 'Data final inválida.'); add("at < (?::date + 1)::timestamp AT TIME ZONE 'UTC'", filter.to); }
  const cursor = decodeCursor(filter.cursor);
  if (cursor) {
    params.push(cursor.key, cursor.source, cursor.id);
    const n = params.length;
    where.push(`(at, source, source_id) < ($${n - 2}::timestamptz, $${n - 1}::text, $${n}::text)`);
  }
  let rows: TrailRow[];
  try {
    ({ rows } = await db.query<TrailRow>(`SELECT source, source_id, at, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS key, correlation_id::text,
      actor_id::text, action, target_kind, target_ref, result, ip_prefix FROM audit_trail ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY at DESC, source DESC, source_id DESC LIMIT ${auditPageSize + 1}`, params));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error.code === '22007' || error.code === '22008' || error.code === '22P02')) throw new PrivacyError(400, 'Filtro inválido.');
    throw error;
  }
  const more = rows.length > auditPageSize;
  rows = rows.slice(0, auditPageSize);
  return { rows, next: more ? encodeCursor(rows[rows.length - 1]) : undefined };
}
