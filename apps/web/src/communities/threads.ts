import { olderPageSize } from '../older.ts';
import { cleanMessage } from '../message-text.ts';
import { hashToken } from '../auth.ts';
import { wakeLive } from '../live-wake.ts';
import { accessLockError } from '../access-lock.ts';
import { lockRate, maxMessageChangesPerHour } from '../limits.ts';
import type { Database, Queryable } from '../database.ts';
import { containsLink, messageLimit } from './rules.ts';
import {
  CommunityError, audit, auditBudget, lockMembers, outranks, postBudget, roleOf, run, session, unavailable
} from './shared.ts';
import type { CommunityReply, MemberState } from './shared.ts';
import { attachCommunityReactions, purgeReactions } from './reactions.ts';

// Respostas em fio nas salas de comunidade (migração 1055). Só tabelas de comunidade: nenhuma consulta daqui lê workspace.
// Ordem de travas: sessão → taxa (advisory) → associações (FOR SHARE ou FOR UPDATE, por id de conta) → sala (FOR UPDATE) → mensagem/resposta.
// A sala é a mesma que serializa o INSERT das mensagens: o cursor (changed_at, id) do tempo real nunca é pulado.
export const maxRepliesPerThread = 1000;

const idPattern = /^\d{1,18}$/;
export const validId = (value: string) => idPattern.test(value);

function cleanReply(raw: string) {
  const body = cleanMessage(raw.replace(/\0/g, ''));
  if (!body || body.length > 2000) throw new CommunityError(400, 'A resposta deve ter de 1 a 2000 caracteres.');
  return body;
}

// Membro ativo, sem silêncio e (conta nova) sem links: as mesmas regras de enviar mensagem na sala.
async function writer(tx: Queryable, community: string, account: string, body: string) {
  const { rows: [member] } = await tx.query<{ state: MemberState; muted: boolean; until: Date | null; fresh: boolean }>(`
    SELECT m.state, m.muted_until > clock_timestamp() AS muted, m.muted_until AS until,
      coalesce(a.registered_at > clock_timestamp() - interval '1 hour', false) AS fresh
    FROM community_member m JOIN account a ON a.id=m.account_id
    WHERE m.community_id=$1 AND m.account_id=$2 FOR SHARE OF m`, [community, account]).catch(accessLockError);
  if (!member || member.state !== 'active') throw unavailable();
  if (member.muted) throw new CommunityError(403, `Você está silenciado até ${member.until?.toISOString()}.`);
  if (member.fresh && containsLink(body)) throw new CommunityError(403, 'Contas criadas há menos de uma hora não podem enviar links.');
}

async function lockRoom(tx: Queryable, community: string, room: string) {
  const { rows: [target] } = await tx.query('SELECT id FROM community_room WHERE id=$1 AND community_id=$2 FOR UPDATE', [room, community])
    .catch(accessLockError);
  if (!target) throw unavailable();
}

export async function createReply(db: Database, account: string, token: string, community: string, room: string, message: string, raw: string) {
  if (!validId(message)) throw unavailable();
  const body = cleanReply(raw);
  const limit = messageLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    await postBudget(tx, account, limit);
    await writer(tx, community, account, body);
    await lockRoom(tx, community, room);
    const { rows: [parent] } = await tx.query<{ removed: boolean }>(`
      SELECT removed_at IS NOT NULL AS removed FROM community_message WHERE id=$1 AND room_id=$2 AND community_id=$3 FOR SHARE`,
    [message, room, community]).catch(accessLockError);
    if (!parent) throw unavailable();
    if (parent.removed) throw new CommunityError(409, 'A mensagem foi removida. O fio ficou somente para leitura.');
    const { rows: [thread] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM community_reply WHERE message_id=$1', [message]);
    if (Number(thread.total) >= maxRepliesPerThread) throw new CommunityError(409, `Este fio atingiu o limite de ${maxRepliesPerThread} respostas.`);
    const { rows: [inserted] } = await tx.query<{ id: string }>(`
      INSERT INTO community_reply (community_id, room_id, message_id, author_id, body)
      SELECT $1, $2, $3, $4, $5 FROM session WHERE account_id=$4 AND token_hash=$6 AND expires_at > clock_timestamp()
      RETURNING id::text`, [community, room, message, account, body, hashToken(token)]);
    if (!inserted) throw new CommunityError(403, 'Sessão inválida.');
    await wakeLive(tx, 'community', room);
    return inserted.id;
  });
}

export type ReplyHome = { room: string; message: string };

async function homeOf(tx: Queryable, community: string, reply: string) {
  const { rows: [home] } = await tx.query<{ room: string; message: string; author_id: string }>(
    'SELECT room_id::text AS room, message_id::text AS message, author_id FROM community_reply WHERE id=$1 AND community_id=$2', [reply, community]);
  return home;
}

// Edições e remoções por hora (as próprias): reações a mensagens e outras escritas não gastam este teto.
async function changeBudget(tx: Queryable, account: string) {
  await lockRate(tx, 'community.reply.change', account);
  const { rows: [recent] } = await tx.query<{ total: number }>(`
    SELECT count(*)::int AS total FROM community_reply WHERE author_id=$1
      AND (edited_at > clock_timestamp() - interval '1 hour' OR (removed_at > clock_timestamp() - interval '1 hour' AND removed_by=$1))`, [account]);
  if (Number(recent.total) >= maxMessageChangesPerHour) {
    throw new CommunityError(429, `Limite de ${maxMessageChangesPerHour} edições ou exclusões por hora. Aguarde.`, 3600);
  }
}

export async function editReply(db: Database, account: string, token: string, community: string, reply: string, raw: string): Promise<ReplyHome> {
  if (!validId(reply)) throw unavailable();
  const body = cleanReply(raw);
  return run(db, async tx => {
    await session(tx, account, token);
    await changeBudget(tx, account);
    const home = await homeOf(tx, community, reply);
    if (!home || home.author_id !== account) throw unavailable();
    await writer(tx, community, account, body);
    await lockRoom(tx, community, home.room);
    const { rows: [current] } = await tx.query(
      'SELECT id FROM community_reply WHERE id=$1 AND community_id=$2 AND author_id=$3 AND removed_at IS NULL FOR UPDATE', [reply, community, account])
      .catch(accessLockError);
    if (!current) throw unavailable();
    const saved = await tx.query(`UPDATE community_reply SET body=$4, edited_at=clock_timestamp(), changed_at=clock_timestamp()
      WHERE id=$1 AND removed_at IS NULL AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$3 AND expires_at > clock_timestamp())`, [reply, account, hashToken(token), body]);
    if (!saved.affectedRows) throw new CommunityError(403, 'Sessão inválida.');
    await wakeLive(tx, 'community', home.room);
    return { room: home.room, message: home.message };
  });
}

// O autor remove a própria resposta; dono e moderadores removem a de quem têm hierarquia sobre (como nas mensagens da sala).
export async function removeReply(db: Database, actor: string, token: string, community: string, reply: string): Promise<ReplyHome> {
  if (!validId(reply)) throw unavailable();
  return run(db, async tx => {
    await session(tx, actor, token);
    const first = await homeOf(tx, community, reply);
    if (!first) throw unavailable();
    if (first.author_id === actor) await changeBudget(tx, actor); else await auditBudget(tx, actor);
    const rows = await lockMembers(tx, community, [actor, first.author_id]);
    const me = roleOf(rows.get(actor));
    const author = rows.get(first.author_id);
    const authorRole = author?.owner ? 'owner' : author?.state === 'active' ? author.role : 'none';
    if (!me || (first.author_id !== actor && !outranks(me, authorRole))) throw new CommunityError(403, 'Sem permissão para remover.');
    await lockRoom(tx, community, first.room);
    const { rows: [current] } = await tx.query(
      'SELECT id FROM community_reply WHERE id=$1 AND community_id=$2 AND removed_at IS NULL FOR UPDATE', [reply, community]).catch(accessLockError);
    if (!current) throw unavailable();
    await removeReplyLocked(tx, community, actor, hashToken(token), reply, first.author_id, first.room);
    return { room: first.room, message: first.message };
  });
}

// Remove a resposta já com sessão, associações e sala travadas (também usada pela decisão de denúncia). Texto e reações somem juntos.
export async function removeReplyLocked(tx: Queryable, community: string, actor: string, tokenHash: string, reply: string, author: string, room: string) {
  const saved = await tx.query(`UPDATE community_reply SET body=NULL, removed_at=clock_timestamp(), removed_by=$2, changed_at=clock_timestamp()
    WHERE id=$1 AND removed_at IS NULL AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$3 AND expires_at > clock_timestamp())`, [reply, actor, tokenHash]);
  if (!saved.affectedRows) throw new CommunityError(403, 'Sessão inválida.');
  await purgeReactions(tx, 'reply', reply);
  if (author !== actor) await audit(tx, community, actor, author, 'delete-reply', reply);
  await wakeLive(tx, 'community', room);
}

export { lockRoom };

export type ThreadRoot = { id: string; author: string; author_id: string; body: string | null; created_at: Date; removed: boolean };

// Mensagem-mãe legível pela conta: membro ativo e autor não bloqueado. Indistinguível de ausência.
export async function threadRoot(db: Queryable, account: string, community: string, room: string, message: string) {
  if (!validId(message)) return;
  const { rows: [row] } = await db.query<ThreadRoot>(`
    SELECT msg.id::text AS id, a.name AS author, msg.author_id, msg.body, msg.created_at, msg.removed_at IS NOT NULL AS removed
    FROM community_message msg JOIN account a ON a.id=msg.author_id
    JOIN community_member m ON m.community_id=msg.community_id AND m.account_id=$1 AND m.state='active'
    WHERE msg.id=$2 AND msg.community_id=$3 AND msg.room_id=$4
      AND NOT EXISTS (SELECT FROM account_block b WHERE b.blocker_id=$1 AND b.blocked_id=msg.author_id)`, [account, message, community, room]);
  return row;
}

const visibleReplies = `
  SELECT r.id::text AS id, a.name AS author, r.author_id, r.body, r.created_at, r.edited_at IS NOT NULL AS edited, r.removed_at IS NOT NULL AS removed
  FROM community_reply r JOIN account a ON a.id=r.author_id
  WHERE r.message_id=$1::bigint AND NOT EXISTS (SELECT FROM account_block b WHERE b.blocker_id=$2 AND b.blocked_id=r.author_id)`;

// As 200 mais recentes; com `before`, a página anterior. O tempo real entrega o que chegar depois.
export async function replyPage(db: Queryable, account: string, message: string, before: string | null = null) {
  const size = before === null ? 200 : olderPageSize;
  const { rows } = await db.query<CommunityReply>(`SELECT * FROM (${visibleReplies} AND r.id < coalesce($3::bigint, 9223372036854775807)
    ORDER BY r.id DESC LIMIT ${size + 1}) recent ORDER BY id::bigint`, [message, account, before]);
  const replies = rows.slice(-size);
  await attachCommunityReactions(db, 'reply', replies, account);
  return { replies, older: rows.length > size ? replies[0].id : undefined };
}

export async function listReplies(db: Queryable, account: string, message: string) {
  return (await replyPage(db, account, message)).replies;
}

// Contagem de respostas por mensagem da sala (as não removidas). Uma consulta para a página inteira.
export async function replyCounts(db: Queryable, messages: string[]) {
  const out = new Map<string, number>();
  if (!messages.length) return out;
  const { rows } = await db.query<{ id: string; total: number }>(`
    SELECT message_id::text AS id, count(*)::int AS total FROM community_reply
    WHERE message_id = ANY($1::bigint[]) AND removed_at IS NULL GROUP BY message_id`, [messages]);
  for (const row of rows) out.set(row.id, Number(row.total));
  return out;
}
