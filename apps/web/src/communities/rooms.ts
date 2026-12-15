import { cleanMessage } from '../message-text.ts';
import { hashToken } from '../auth.ts';
import { wakeLive } from '../live-wake.ts';
import { accessLockError } from '../access-lock.ts';
import type { Database, Queryable } from '../database.ts';
import { containsLink, messageLimit, slugify } from './rules.ts';
import { CommunityError, audit, auditBudget, lockMembers, outranks, roleOf, run, session, unavailable } from './shared.ts';
import type { MemberState } from './shared.ts';

export async function createRoom(db: Database, account: string, token: string, community: string, rawName: string) {
  const name = slugify(rawName).slice(0, 32).replace(/-+$/, '');
  if (!name || name === 'geral') throw new CommunityError(400, 'Nome de sala inválido.');
  try {
    return await run(db, async tx => {
      await session(tx, account, token);
      const { rows: [owner] } = await tx.query('SELECT id FROM community WHERE id=$1 AND owner_id=$2 FOR UPDATE', [community, account])
        .catch(accessLockError);
      if (!owner || roleOf((await lockMembers(tx, community, [account])).get(account)) !== 'owner') {
        throw new CommunityError(403, 'Só o dono cria salas.');
      }
      const { rows: [room] } = await tx.query<{ id: string }>(`
        INSERT INTO community_room (community_id, name, position)
        SELECT $1, $2, coalesce(max(position), 0) + 1 FROM community_room WHERE community_id=$1
        HAVING coalesce(max(position), 0) < 20 RETURNING id`, [community, name]);
      if (!room) throw new CommunityError(409, 'Limite de 20 salas atingido.');
      await audit(tx, community, account, null, 'room', name);
      return room.id;
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new CommunityError(409, 'Já existe uma sala com esse nome.');
    throw error;
  }
}

export async function sendCommunityMessage(db: Database, account: string, token: string, community: string, room: string, raw: string) {
  const body = cleanMessage(raw.replace(/\0/g, ''));
  if (!body || body.length > 2000) throw new CommunityError(400, 'A mensagem deve ter de 1 a 2000 caracteres.');
  const limit = messageLimit();
  return run(db, async tx => {
    await session(tx, account, token);
    // Serialize the count and the insert per account, across rooms and communities.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.community.rate'), hashtext($1))", [account]);
    const { rows: [rate] } = await tx.query<{ total: number; wait: number }>(`
      SELECT count(*)::int AS total,
        ceil(extract(epoch FROM min(created_at) + interval '60 seconds' - clock_timestamp()))::int AS wait
      FROM (SELECT created_at FROM community_message WHERE author_id=$1 AND created_at > clock_timestamp() - interval '60 seconds'
        ORDER BY created_at DESC LIMIT $2) recent`, [account, limit]);
    if (Number(rate.total) >= limit) {
      const wait = Math.max(1, Number(rate.wait));
      throw new CommunityError(429, `Limite de mensagens atingido. Aguarde ${wait} s.`, wait);
    }
    const { rows: [member] } = await tx.query<{ state: MemberState; muted: boolean; until: Date | null; fresh: boolean }>(`
      SELECT m.state, m.muted_until > clock_timestamp() AS muted, m.muted_until AS until,
        coalesce(a.registered_at > clock_timestamp() - interval '1 hour', false) AS fresh
      FROM community_member m JOIN account a ON a.id=m.account_id
      WHERE m.community_id=$1 AND m.account_id=$2 FOR SHARE OF m`, [community, account]).catch(accessLockError);
    if (!member || member.state !== 'active') throw unavailable();
    if (member.muted) throw new CommunityError(403, `Você está silenciado até ${member.until?.toISOString()}.`);
    if (member.fresh && containsLink(body)) throw new CommunityError(403, 'Contas criadas há menos de uma hora não podem enviar links.');
    // Allocate IDs only after earlier writers in this room commit or roll back.
    const { rows: [target] } = await tx.query('SELECT id FROM community_room WHERE id=$1 AND community_id=$2 FOR UPDATE', [room, community])
      .catch(accessLockError);
    if (!target) throw unavailable();
    const { rows: [inserted] } = await tx.query<{ id: string }>(`
      INSERT INTO community_message (community_id, room_id, author_id, body)
      SELECT $1, $2, $3, $4 FROM session WHERE account_id=$3 AND token_hash=$5 AND expires_at > clock_timestamp()
      RETURNING id::text`, [community, room, account, body, hashToken(token)]);
    if (!inserted) throw new CommunityError(403, 'Sessão inválida.');
    await wakeLive(tx, 'community', room);
    return inserted.id;
  });
}

export async function removeMessage(db: Database, actor: string, token: string, community: string, message: string) {
  if (!/^\d{1,18}$/.test(message)) throw unavailable();
  return run(db, async tx => {
    await session(tx, actor, token);
    await auditBudget(tx, actor);
    const { rows: [found] } = await tx.query<{ author_id: string }>(
      'SELECT author_id FROM community_message WHERE id=$1 AND community_id=$2 AND removed_at IS NULL', [message, community]);
    if (!found) throw unavailable();
    const rows = await lockMembers(tx, community, [actor, found.author_id]);
    const me = roleOf(rows.get(actor));
    const author = rows.get(found.author_id);
    const authorRole = author?.owner ? 'owner' : author?.state === 'active' ? author.role : 'none';
    if (!me || (found.author_id !== actor && !outranks(me, authorRole))) throw new CommunityError(403, 'Sem permissão para remover.');
    await removeLocked(tx, community, actor, message, found.author_id);
    return true;
  });
}

export async function removeLocked(tx: Queryable, community: string, actor: string, message: string, author: string) {
  await tx.query(`UPDATE community_message SET body=NULL, removed_at=clock_timestamp(), removed_by=$3
    WHERE id=$1 AND community_id=$2 AND removed_at IS NULL`, [message, community, actor]);
  await wakeLive(tx, 'community', community);
  await audit(tx, community, actor, author, 'delete-message', message);
}
