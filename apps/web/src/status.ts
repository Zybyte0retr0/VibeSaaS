import { hashToken } from './auth.ts';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { validNickname } from './identity.ts';
import { statusEmojiCodes } from './personal-migration.ts';

// Status personalizado: um emoji da lista fechada, texto curto e validade. Só vê quem divide um workspace ou uma conversa direta
// com o dono e não está bloqueado em nenhum dos sentidos. Vencido não aparece na leitura; a retenção apaga depois.
export const statusEmojis: readonly { code: string; label: string }[] = statusEmojiCodes.map((code, index) => ({
  code, label: ['Conversando', 'Pausa para café', 'Almoçando', 'Em reunião', 'Focado', 'Em deslocamento', 'Em casa', 'Indisposto', 'De folga', 'Em uma meta'][index]
}));
export const statusDurations = [['30m', '30 minutos'], ['1h', '1 hora'], ['today', 'Hoje'], ['week', 'Esta semana'], ['none', 'Sem prazo']] as const;
export const maxStatusLength = 80;
export type Status = { emoji: string; body: string; expires_at: Date | null };

// O "hoje" e a "semana" seguem o fuso das telas (America/Sao_Paulo); a semana termina na segunda às 00:00.
const until: Record<string, string> = {
  '30m': "clock_timestamp() + interval '30 minutes'", '1h': "clock_timestamp() + interval '1 hour'", none: 'NULL::timestamptz',
  today: "(date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo'",
  week: "(date_trunc('week', clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') + interval '7 days') AT TIME ZONE 'America/Sao_Paulo'"
};

// Instruções montadas uma vez, só com os trechos fixos acima: os valores entram sempre por parâmetro.
const upserts = new Map(Object.entries(until).map(([duration, expires]) => [duration, `
  INSERT INTO account_status (account_id, emoji, body, expires_at)
  SELECT $1, $2, $3, ${expires} FROM session WHERE account_id = $1 AND token_hash = $4 AND expires_at > clock_timestamp()
  ON CONFLICT (account_id) DO UPDATE SET emoji = EXCLUDED.emoji, body = EXCLUDED.body, expires_at = EXCLUDED.expires_at, updated_at = clock_timestamp()`]));

export type StatusInput = { emoji: string; body: string; duration: string };
export function checkStatus(input: StatusInput): { emoji: string; body: string; duration: string } | { error: string } {
  const body = input.body.trim();
  if (!statusEmojis.some(item => item.code === input.emoji)) return { error: 'Escolha um emoji da lista.' };
  if (!Object.hasOwn(until, input.duration)) return { error: 'Escolha por quanto tempo o status vale.' };
  if (body && !validNickname(body, maxStatusLength)) {
    return { error: `Use até ${maxStatusLength} caracteres, sem e-mail, telefone, endereço da internet, caracteres invisíveis ou ofensas.` };
  }
  return { emoji: input.emoji, body, duration: input.duration };
}

export async function setStatus(db: Database, account: string, token: string, value: { emoji: string; body: string; duration: string }) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return false;
    const saved = await tx.query(upserts.get(value.duration)!, [account, value.emoji, value.body, tokenHash]);
    return Boolean(saved.affectedRows);
  }).catch(denyConflict(false));
}

export async function clearStatus(db: Database, account: string, token: string) {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash)) return false;
    await tx.query(`DELETE FROM account_status WHERE account_id = $1
      AND EXISTS (SELECT 1 FROM session WHERE account_id = $1 AND token_hash = $2 AND expires_at > clock_timestamp())`, [account, tokenHash]);
    return true;
  }).catch(denyConflict(false));
}

// A autorização está na própria consulta: quem não divide nada com a conta não recebe linha.
export async function visibleStatuses(db: Queryable, viewer: string, accounts: readonly string[]): Promise<Map<string, Status>> {
  const out = new Map<string, Status>();
  if (!accounts.length) return out;
  const { rows } = await db.query<Status & { account_id: string }>(`
    SELECT s.account_id, s.emoji, s.body, s.expires_at FROM account_status s
    WHERE s.account_id = ANY($2::uuid[]) AND (s.expires_at IS NULL OR s.expires_at > clock_timestamp())
      AND (s.account_id = $1
        OR EXISTS (SELECT 1 FROM workspace_access mine JOIN workspace_access theirs ON theirs.workspace_id = mine.workspace_id
          WHERE mine.account_id = $1 AND theirs.account_id = s.account_id)
        OR EXISTS (SELECT 1 FROM direct_read_access d WHERE d.account_id = $1 AND d.peer_id = s.account_id))
      AND NOT EXISTS (SELECT 1 FROM account_block b WHERE (b.blocker_id = $1 AND b.blocked_id = s.account_id)
        OR (b.blocker_id = s.account_id AND b.blocked_id = $1))
  `, [viewer, accounts]);
  for (const { account_id, ...status } of rows) out.set(account_id, status);
  return out;
}

export async function statusOfUsername(db: Queryable, viewer: string, username: string) {
  const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE username = $1 AND removed_at IS NULL', [username]);
  return row ? (await visibleStatuses(db, viewer, [row.id])).get(row.id) : undefined;
}

export async function directPeer(db: Queryable, account: string, conversation: string) {
  const { rows: [row] } = await db.query<{ peer_id: string }>('SELECT peer_id FROM direct_read_access WHERE account_id = $1 AND id = $2::uuid', [account, conversation]);
  return row?.peer_id;
}
