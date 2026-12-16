import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import {
  addBusinessDays, addEvent, authorize, clean, codePattern, dataCategoryLabels, type Category, type Containment, type DataCategory, type Severity
} from './incidents.ts';
import { PrivacyError } from './privacy.ts';

// Modelo B (LGPD fase 5): o cliente é o CONTROLADOR e a CEZBYTE a operadora. Quando um incidente da plataforma afeta workspaces, os responsáveis
// de privacidade (2FA ativa) marcam quais e escrevem a mensagem ao dono. O dono vê o aviso no painel do workspace e na central de privacidade,
// registra a ciência (uma vez) e decide, no registro próprio do workspace, o que comunicar à ANPD e aos titulares. O aviso mostra só o resumo
// já preparado para o cliente (tipo, gravidade, categorias de dados, situação, mensagem): nunca a linha do tempo interna, as decisões da
// CEZBYTE, quantidades de titulares de outros clientes, nem outros workspaces. Ordem de travas: sessão -> workspace (FOR SHARE) -> aviso.
// PENDENTE_DE_VALIDACAO (jurídico): prazo de ciência e o conteúdo mínimo do aviso ao controlador (Res. CD/ANPD nº 15/2024 e contrato).

export const maxFlaggedWorkspaces = 50;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Prazo de ciência de referência em dias úteis; TALKBYTE_INCIDENT_ACK_BUSINESS_DAYS de 1 a 30 (padrão 2). Não é prazo legal.
export function ackBusinessDays(env: NodeJS.ProcessEnv = process.env) {
  const raw = (env.TALKBYTE_INCIDENT_ACK_BUSINESS_DAYS ?? '').trim();
  if (!/^\d{1,2}$/.test(raw)) return 2;
  const value = Number(raw);
  return value >= 1 && value <= 30 ? value : 2;
}

export type FlagInput = { workspaces?: string; message?: string };
export type FlagResult = { added: number; already: number };

export function parseWorkspaceIds(text: unknown) {
  const items = typeof text === 'string' ? text.split(/[\s,;]+/).map(item => item.trim().toLowerCase()).filter(Boolean) : [];
  const unique = [...new Set(items)];
  if (!unique.length) throw new PrivacyError(400, 'Informe ao menos um identificador de workspace.');
  if (unique.length > maxFlaggedWorkspaces) throw new PrivacyError(400, `No máximo ${maxFlaggedWorkspaces} workspaces por vez.`);
  if (unique.some(item => !uuidPattern.test(item))) throw new PrivacyError(400, 'Identificador de workspace inválido (use o identificador exibido no painel do dono).');
  return unique.sort();
}

export function flagWorkspaces(db: Database, actor: string, token: string, code: string, input: FlagInput, env: NodeJS.ProcessEnv = process.env): Promise<FlagResult> {
  if (!codePattern.test(code)) throw new PrivacyError(404, 'Incidente indisponível.');
  return db.transaction(async tx => {
    await authorize(tx, actor, token);
    const ids = parseWorkspaceIds(input.workspaces);
    const message = clean(input.message, 10, 1500, 'Mensagem ao dono do workspace') as string;
    // Associação antes do recurso: workspaces (FOR SHARE, em ordem) e só depois o incidente.
    const { rows: found } = await tx.query<{ id: string }>('SELECT id::text FROM workspace WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [ids]).catch(accessLockError);
    if (found.length !== ids.length) throw new PrivacyError(400, 'Algum identificador não corresponde a um workspace existente.');
    const { rows: [row] } = await tx.query<{ id: string; status: string }>('SELECT id::text, status FROM incident WHERE code = $1 AND workspace_id IS NULL FOR UPDATE', [code]);
    if (!row) throw new PrivacyError(404, 'Incidente indisponível.');
    if (row.status === 'closed') throw new PrivacyError(409, 'O incidente está encerrado e não aceita mudanças.');
    const due = addBusinessDays(new Date(), ackBusinessDays(env));
    const { affectedRows } = await tx.query(`INSERT INTO incident_workspace (incident_id, workspace_id, flagged_by, message, ack_due_at)
      SELECT $1::uuid, w, $2::uuid, $3::text, $4::timestamptz FROM unnest($5::uuid[]) AS w ON CONFLICT (incident_id, workspace_id) DO NOTHING`, [row.id, actor, message, due, ids]);
    const added = affectedRows ?? 0;
    if (added) await addEvent(tx, row.id, actor, 'note', `aviso a ${added} workspace(s)`, `Aviso ao controlador cliente (modelo B). Prazo de ciência de referência: ${ackBusinessDays(env)} dias úteis. ${message}`);
    return { added, already: ids.length - added };
  }).catch(denyConflict('denied' as const)).then(result => { if (result === 'denied') throw new PrivacyError(403, 'Sessão inválida.'); return result; });
}

// Visão dos responsáveis: quais workspaces foram avisados e quem já deu ciência (só identificadores e datas, sem nomes).
export type FlaggedRow = { workspace_id: string; flagged_at: Date; ack_due_at: Date; acknowledged_at: Date | null };
export async function listFlagged(db: Queryable, code: string): Promise<FlaggedRow[]> {
  if (!codePattern.test(code)) return [];
  const { rows } = await db.query<FlaggedRow>(`SELECT w.workspace_id::text, w.flagged_at, w.ack_due_at, w.acknowledged_at FROM incident_workspace w
    JOIN incident i ON i.id = w.incident_id WHERE i.code = $1 AND i.workspace_id IS NULL ORDER BY w.flagged_at, w.workspace_id LIMIT 200`, [code]);
  return rows;
}

export type WorkspaceNotice = {
  code: string; title: string; category: Category; severity: Severity; status: 'open' | 'closed'; detected_at: Date; data_categories: DataCategory[];
  containment: Containment; message: string; flagged_at: Date; ack_due_at: Date; acknowledged_at: Date | null; overdue: boolean;
};
// Avisos do workspace. O dono é conferido no SQL; outro workspace nunca aparece porque o filtro é por workspace_id.
export async function listWorkspaceNotices(db: Queryable, owner: string, workspace: string): Promise<WorkspaceNotice[]> {
  const { rows } = await db.query<WorkspaceNotice>(`SELECT i.code, i.title, i.category, i.severity, i.status, i.detected_at, i.data_categories, i.containment,
      n.message, n.flagged_at, n.ack_due_at, n.acknowledged_at, (n.acknowledged_at IS NULL AND n.ack_due_at < clock_timestamp()) AS overdue
    FROM incident_workspace n JOIN incident i ON i.id = n.incident_id
    WHERE n.workspace_id = $1 AND EXISTS (SELECT 1 FROM workspace w WHERE w.id = $1 AND w.owner_id = $2)
    ORDER BY n.flagged_at DESC, i.code LIMIT 100`, [workspace, owner]);
  return rows;
}

export type NoticeSummary = { workspace_id: string; workspace_name: string; pending: number; overdue: number };
// Central de privacidade: avisos sem ciência nos workspaces de que a conta é DONA.
export async function noticeSummary(db: Queryable, owner: string): Promise<NoticeSummary[]> {
  const { rows } = await db.query<NoticeSummary>(`SELECT w.id::text AS workspace_id, w.name AS workspace_name, count(*)::int AS pending,
      count(*) FILTER (WHERE n.ack_due_at < clock_timestamp())::int AS overdue
    FROM workspace w JOIN incident_workspace n ON n.workspace_id = w.id
    WHERE w.owner_id = $1 AND n.acknowledged_at IS NULL GROUP BY w.id, w.name ORDER BY w.name, w.id LIMIT 50`, [owner]);
  return rows;
}

export type AckResult = { ok: true } | { ok: false; reason: 'denied' | 'missing' | 'already' };
export function acknowledgeNotice(db: Database, owner: string, token: string, workspace: string, code: string): Promise<AckResult> {
  if (!codePattern.test(code)) return Promise.resolve({ ok: false, reason: 'missing' });
  const hash = hashToken(token);
  class Expired extends Error {}
  return db.transaction(async (tx): Promise<AckResult> => {
    if (!await lockSession(tx, owner, hash, workspace)) return { ok: false, reason: 'denied' };
    const { rows: [mine] } = await tx.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2 FOR SHARE', [workspace, owner]).catch(accessLockError);
    if (!mine) return { ok: false, reason: 'denied' };
    const { rows: [notice] } = await tx.query<{ incident_id: string; acknowledged_at: Date | null }>(`SELECT n.incident_id::text, n.acknowledged_at FROM incident_workspace n
      JOIN incident i ON i.id = n.incident_id WHERE n.workspace_id = $1 AND i.code = $2 FOR UPDATE OF n`, [workspace, code]);
    if (!notice) return { ok: false, reason: 'missing' };
    if (notice.acknowledged_at) return { ok: false, reason: 'already' };
    await tx.query('UPDATE incident_workspace SET acknowledged_at = clock_timestamp(), acknowledged_by = $3 WHERE incident_id = $1 AND workspace_id = $2', [notice.incident_id, workspace, owner]);
    if (!await lockSession(tx, owner, hash, workspace)) throw new Expired();
    return { ok: true };
  }).catch(error => error instanceof Expired ? { ok: false, reason: 'denied' } as const : denyConflict({ ok: false, reason: 'denied' } as const)(error));
}

export const noticeCategoryText = (items: DataCategory[]) => items.length ? items.map(item => dataCategoryLabels[item]).join('; ') : 'ainda não informado';
