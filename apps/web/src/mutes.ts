import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

// Silenciar canal ou conversa direta (migração 1082). Silenciado não soma no contador; nos canais a menção direta continua contando,
// a menos que a pessoa silencie também as menções. É só da própria conta: ninguém fica sabendo.
// Ordem de travas: sessão → associação (FOR SHARE) → linha própria.
export const muteDurations = ['1h', 'tomorrow', 'forever'] as const;
export type MuteDuration = typeof muteDurations[number];
export type MuteKind = 'channel' | 'direct';
export type Mute = { until: Date | null; mentions: boolean };
export type Mutes = { channels: Map<string, Mute>; directs: Map<string, Mute> };

export const isMuteDuration = (value: string): value is MuteDuration => (muteDurations as readonly string[]).includes(value);
export const activeMute = (alias: string) => `(${alias}.until_at IS NULL OR ${alias}.until_at > clock_timestamp())`;
// "Até amanhã": 8h do dia seguinte no fuso das telas.
const until: Record<MuteDuration, string> = {
  '1h': "clock_timestamp() + interval '1 hour'", forever: 'NULL::timestamptz',
  tomorrow: "(date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Sao_Paulo') + interval '1 day 8 hours') AT TIME ZONE 'America/Sao_Paulo'"
};

// Instruções fixas por tipo de sala e por prazo; os valores entram sempre por parâmetro. $1 = conta, $2 = sala, $3 = sessão.
const column = { channel: 'channel_id', direct: 'conversation_id' } as const;
const live = 'EXISTS (SELECT 1 FROM session WHERE account_id = $1 AND token_hash = $3 AND expires_at > clock_timestamp())';
const statements = (kind: MuteKind) => ({
  remove: `DELETE FROM account_mute WHERE account_id = $1 AND ${column[kind]} = $2::uuid AND ${live}`,
  save: new Map(muteDurations.map(duration => [duration, `
    INSERT INTO account_mute (account_id, ${column[kind]}, mentions, until_at)
    SELECT $1, $2::uuid, $4::boolean, ${until[duration]} WHERE ${live}
    ON CONFLICT (account_id, ${column[kind]}) WHERE ${column[kind]} IS NOT NULL
      DO UPDATE SET mentions = EXCLUDED.mentions, until_at = EXCLUDED.until_at, created_at = clock_timestamp()
    RETURNING until_at, mentions`]))
});
const writes = { channel: statements('channel'), direct: statements('direct') };

// undefined: sem sessão ou sem acesso ao canal ou à conversa (a mesma resposta). `mute` null: reativado.
export async function setMute(
  db: Database, workspace: string, account: string, token: string, kind: MuteKind, target: string, duration: MuteDuration | 'off', mentions: boolean
): Promise<{ mute: Mute | null } | undefined> {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return undefined;
    await tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE', [workspace, account]).catch(accessLockError);
    const { rows: [room] } = await tx.query(kind === 'channel'
      ? 'SELECT c.id FROM channel c JOIN workspace_access a ON a.workspace_id = c.workspace_id WHERE c.workspace_id = $1 AND a.account_id = $2 AND c.id = $3::uuid'
      : 'SELECT id FROM direct_read_access WHERE workspace_id = $1 AND account_id = $2 AND id = $3::uuid', [workspace, account, target]);
    if (!room) return undefined;
    if (duration === 'off') {
      await tx.query(writes[kind].remove, [account, target, tokenHash]);
      return { mute: null };
    }
    const { rows: [row] } = await tx.query<{ until_at: Date | null; mentions: boolean }>(
      writes[kind].save.get(duration)!, [account, target, tokenHash, kind === 'channel' && mentions]);
    return row ? { mute: { until: row.until_at, mentions: row.mentions } } : undefined;
  }).catch(denyConflict(undefined));
}

export async function activeMutes(db: Queryable, account: string): Promise<Mutes> {
  const { rows } = await db.query<{ channel_id: string | null; conversation_id: string | null; mentions: boolean; until_at: Date | null }>(
    `SELECT channel_id, conversation_id, mentions, until_at FROM account_mute m WHERE account_id = $1 AND ${activeMute('m')}`, [account]);
  const out: Mutes = { channels: new Map(), directs: new Map() };
  for (const row of rows) {
    const mute = { until: row.until_at, mentions: row.mentions };
    if (row.channel_id) out.channels.set(row.channel_id, mute);
    else out.directs.set(row.conversation_id!, mute);
  }
  return out;
}

// Menções ainda não lidas nos canais silenciados (sem os que silenciam menções), para o contador da lista. O acesso é o da consulta.
export async function mutedMentions(db: Queryable, workspace: string, account: string): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: string; total: number }>(`
    SELECT mn.channel_id AS id, count(*)::int AS total FROM account_mute mu
    JOIN mention mn ON mn.channel_id = mu.channel_id AND mn.account_id = mu.account_id
    JOIN workspace_access access ON access.workspace_id = mn.workspace_id AND access.account_id = mn.account_id
    JOIN message m ON m.id = mn.message_id AND m.deleted_at IS NULL
    JOIN account me ON me.id = mu.account_id
    LEFT JOIN channel_read r ON r.channel_id = mu.channel_id AND r.account_id = mu.account_id
    WHERE mu.account_id = $2 AND mn.workspace_id = $1 AND NOT mu.mentions AND ${activeMute('mu')}
      AND CASE WHEN r.last_id IS NULL THEN m.created_at > GREATEST(me.read_baseline, clock_timestamp() - interval '7 days') ELSE m.id > r.last_id END
    GROUP BY mn.channel_id`, [workspace, account]);
  return new Map(rows.map(row => [row.id, Number(row.total)]));
}
