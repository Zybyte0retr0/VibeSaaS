import { hashToken } from '../auth.ts';
import { accessLockError } from '../access-lock.ts';
import { lockRate } from '../limits.ts';
import { wakeLive } from '../live-wake.ts';
import { reactionCodes, type Reaction, type ReactionCode } from '../reaction-codes.ts';
import type { Database, Queryable } from '../database.ts';
import { CommunityError, run, session, unavailable } from './shared.ts';
import type { MemberState } from './shared.ts';

// Reações em mensagens da sala e em respostas de fio (migração 1063). Só tabelas de comunidade: nenhuma consulta daqui lê workspace.
// Ordem de travas: sessão → taxa (advisory por conta) → associação da conta (FOR SHARE) → sala (FOR UPDATE) → linha do alvo (FOR UPDATE).
// A sala é a mesma que serializa o INSERT das mensagens e das respostas: o cursor (reaction_changed_at, id) do tempo real nunca é pulado.
// Reage quem é membro ativo e não está silenciado; quem sai, é expulso ou está pendente não reage. Alvo removido, de pessoa que a conta
// bloqueou ou fora da sala não recebe reação (mesma resposta de ausência). O banco guarda só o código da lista fechada.
export type ReactionKind = 'message' | 'reply';
const idPattern = /^\d{1,18}$/;
const guard = 'EXISTS (SELECT 1 FROM session WHERE account_id = $2 AND token_hash = $3 AND expires_at > clock_timestamp())';

// SQL fixo por tipo (sem interpolação de nomes). As contagens ignoram as pessoas que o leitor bloqueou ($2).
const statements = {
  message: {
    home: 'SELECT room_id::text AS room, id::text AS message, author_id FROM community_message WHERE id = $1::bigint AND community_id = $2',
    lock: 'SELECT id FROM community_message WHERE id = $1::bigint AND community_id = $2 AND removed_at IS NULL FOR UPDATE',
    touch: `UPDATE community_message SET reaction_changed_at = clock_timestamp() WHERE id = $1::bigint AND removed_at IS NULL AND ${guard}`,
    remove: 'DELETE FROM community_reaction WHERE message_id = $1::bigint AND account_id = $2 AND code = $3',
    add: 'INSERT INTO community_reaction (message_id, community_id, account_id, code) VALUES ($1::bigint, $4, $2, $3) ON CONFLICT DO NOTHING',
    summary: `SELECT code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM community_reaction
      WHERE message_id = $1::bigint AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id = $2 AND b.blocked_id = community_reaction.account_id)
      GROUP BY code`,
    many: `SELECT message_id::text AS id, code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM community_reaction
      WHERE message_id = ANY($1::bigint[]) AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id = $2 AND b.blocked_id = community_reaction.account_id)
      GROUP BY message_id, code`
  },
  reply: {
    home: 'SELECT room_id::text AS room, message_id::text AS message, author_id FROM community_reply WHERE id = $1::bigint AND community_id = $2',
    lock: `SELECT r.id FROM community_reply r JOIN community_message p ON p.id = r.message_id
      WHERE r.id = $1::bigint AND r.community_id = $2 AND r.removed_at IS NULL AND p.removed_at IS NULL FOR UPDATE OF r`,
    touch: `UPDATE community_reply SET reaction_changed_at = clock_timestamp() WHERE id = $1::bigint AND removed_at IS NULL AND ${guard}`,
    remove: 'DELETE FROM community_reply_reaction WHERE reply_id = $1::bigint AND account_id = $2 AND code = $3',
    add: 'INSERT INTO community_reply_reaction (reply_id, community_id, account_id, code) VALUES ($1::bigint, $4, $2, $3) ON CONFLICT DO NOTHING',
    summary: `SELECT code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM community_reply_reaction
      WHERE reply_id = $1::bigint AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id = $2 AND b.blocked_id = community_reply_reaction.account_id)
      GROUP BY code`,
    many: `SELECT reply_id::text AS id, code, count(*)::int AS count, bool_or(account_id = $2) AS mine FROM community_reply_reaction
      WHERE reply_id = ANY($1::bigint[]) AND NOT EXISTS (SELECT 1 FROM account_block b WHERE b.blocker_id = $2 AND b.blocked_id = community_reply_reaction.account_id)
      GROUP BY reply_id, code`
  }
} as const;

type Row = { code: ReactionCode; count: number; mine: boolean };
const order = new Map<string, number>(reactionCodes.map((item, index) => [item.code, index]));
const sorted = (rows: Row[]): Reaction[] => rows
  .map(row => ({ code: row.code, count: Number(row.count), mine: row.mine }))
  .sort((a, b) => (order.get(a.code) ?? 99) - (order.get(b.code) ?? 99));

// Reações dos alvos já lidos e autorizados pela página (ids vêm do banco). Uma consulta por tipo.
export async function loadCommunityReactions(db: Queryable, kind: ReactionKind, ids: string[], viewer: string) {
  const out = new Map<string, Reaction[]>();
  if (!ids.length) return out;
  const { rows } = await db.query<Row & { id: string }>(statements[kind].many, [ids, viewer]);
  for (const row of rows) out.set(row.id, [...(out.get(row.id) ?? []), row]);
  for (const [id, list] of out) out.set(id, sorted(list));
  return out;
}

export async function attachCommunityReactions<T extends { id: string; removed: boolean; reactions?: Reaction[] }>(
  db: Queryable, kind: ReactionKind, items: T[], viewer: string
) {
  const live = items.filter(item => !item.removed);
  const found = await loadCommunityReactions(db, kind, live.map(item => item.id), viewer);
  for (const item of live) item.reactions = found.get(item.id) ?? [];
}

export type ReactionResult = { room: string; message: string; reactions: Reaction[] };

// Liga ou desliga a reação da conta. Falha com 404 genérico quando o alvo não existe, foi removido, é de pessoa bloqueada ou a conta
// perdeu o acesso; 403 quando está silenciada.
export async function toggleCommunityReaction(
  db: Database, account: string, token: string, community: string, kind: ReactionKind, id: string, code: ReactionCode
): Promise<ReactionResult> {
  if (!idPattern.test(id) || !reactionCodes.some(item => item.code === code)) throw unavailable();
  const sql = statements[kind];
  return run(db, async tx => {
    await session(tx, account, token);
    await lockRate(tx, 'community.react', account);
    const { rows: [home] } = await tx.query<{ room: string; message: string; author_id: string }>(sql.home, [id, community]);
    if (!home) throw unavailable();
    const { rows: [member] } = await tx.query<{ state: MemberState; muted: boolean; until: Date | null }>(`
      SELECT state, muted_until > clock_timestamp() AS muted, muted_until AS until FROM community_member
      WHERE community_id = $1 AND account_id = $2 FOR SHARE`, [community, account]).catch(accessLockError);
    if (!member || member.state !== 'active') throw unavailable();
    if (member.muted) throw new CommunityError(403, `Você está silenciado até ${member.until?.toISOString()}.`);
    const { rows: [blocked] } = await tx.query('SELECT 1 FROM account_block WHERE blocker_id = $1 AND blocked_id = $2', [account, home.author_id]);
    if (blocked) throw unavailable();
    const { rows: [room] } = await tx.query('SELECT id FROM community_room WHERE id = $1::uuid AND community_id = $2 FOR UPDATE', [home.room, community])
      .catch(accessLockError);
    if (!room) throw unavailable();
    const { rows: [target] } = await tx.query(sql.lock, [id, community]).catch(accessLockError);
    if (!target) throw unavailable();
    // `touch` confere de novo a sessão depois das esperas e só então a reação é escrita.
    const touched = await tx.query(sql.touch, [id, account, hashToken(token)]);
    if (!touched.affectedRows) throw new CommunityError(403, 'Sessão inválida.');
    const removed = await tx.query(sql.remove, [id, account, code]);
    if (!removed.affectedRows) await tx.query(sql.add, [id, account, code, community]);
    const { rows } = await tx.query<Row>(sql.summary, [id, account]);
    await wakeLive(tx, 'community', home.room);
    return { room: home.room, message: home.message, reactions: sorted(rows) };
  });
}

// Remove as reações de um alvo que acabou de ser removido (texto e reações somem juntos).
export async function purgeReactions(tx: Queryable, kind: ReactionKind, id: string) {
  await tx.query(kind === 'message'
    ? 'DELETE FROM community_reaction WHERE message_id = $1::bigint'
    : 'DELETE FROM community_reply_reaction WHERE reply_id = $1::bigint', [id]);
}
