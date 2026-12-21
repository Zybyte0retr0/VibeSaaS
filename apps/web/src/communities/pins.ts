import { wakeLive } from '../live-wake.ts';
import { accessLockError } from '../access-lock.ts';
import { maxPinsPerRoom } from '../limits.ts';
import type { Database, Queryable } from '../database.ts';
import { CommunityError, audit, auditBudget, lockMembers, roleOf, run, session, unavailable } from './shared.ts';
import { hashToken } from '../auth.ts';

// Mensagens fixadas nas salas de comunidade (migração 1056). Só tabelas de comunidade. Dono e moderadores fixam e desafixam.
// Ordem de travas: sessão → taxa (advisory, junto do teto de ações de moderação) → associação (FOR UPDATE, por conta) → sala (FOR UPDATE)
// → mensagem. Fixar move `pin_changed_at` (cursor composto (pin_changed_at, id) do evento `pins`); a ação vai para community_action.
// Remover a mensagem limpa a fixação sem mexer no cursor: o evento `removed` já avisa os leitores.
export type CommunityPin = { id: string; author: string; author_id: string; body: string; created_at: Date; pinned_at: Date };

export async function setCommunityPin(db: Database, actor: string, token: string, community: string, room: string, message: string, pinned: boolean) {
  if (!/^\d{1,18}$/.test(message)) throw unavailable();
  return run(db, async tx => {
    await session(tx, actor, token);
    await auditBudget(tx, actor);
    const me = roleOf((await lockMembers(tx, community, [actor])).get(actor));
    if (!me) throw unavailable();
    if (me === 'member') throw new CommunityError(403, 'Só o dono e os moderadores fixam mensagens.');
    const { rows: [target] } = await tx.query('SELECT id FROM community_room WHERE id=$1 AND community_id=$2 FOR UPDATE', [room, community]).catch(accessLockError);
    if (!target) throw unavailable();
    const { rows: [found] } = await tx.query<{ pinned: boolean }>(`
      SELECT pinned_at IS NOT NULL AS pinned FROM community_message
      WHERE id=$1 AND room_id=$2 AND community_id=$3 AND removed_at IS NULL FOR UPDATE`, [message, room, community]).catch(accessLockError);
    if (!found) throw unavailable();
    if (found.pinned === pinned) return false;
    if (pinned) {
      const { rows: [count] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM community_message WHERE room_id=$1 AND pinned_at IS NOT NULL', [room]);
      if (Number(count.total) >= maxPinsPerRoom) throw new CommunityError(409, `Esta sala já tem ${maxPinsPerRoom} mensagens fixadas. Desafixe uma antes.`);
    }
    const saved = pinned
      ? await tx.query(`UPDATE community_message SET pinned_at=clock_timestamp(), pinned_by=$2, pin_changed_at=clock_timestamp()
          WHERE id=$1 AND removed_at IS NULL AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$3 AND expires_at > clock_timestamp())`, [message, actor, hashToken(token)])
      : await tx.query(`UPDATE community_message SET pinned_at=NULL, pinned_by=NULL, pin_changed_at=clock_timestamp()
          WHERE id=$1 AND removed_at IS NULL AND EXISTS (SELECT 1 FROM session WHERE account_id=$2 AND token_hash=$3 AND expires_at > clock_timestamp())`, [message, actor, hashToken(token)]);
    if (!saved.affectedRows) throw new CommunityError(403, 'Sessão inválida.');
    await audit(tx, community, actor, null, pinned ? 'pin' : 'unpin', message);
    await wakeLive(tx, 'community', room);
    return true;
  });
}

// Lista da sala, mais recente primeiro, sem as de pessoas que `viewer` bloqueou (quando informado).
export async function listCommunityPins(db: Queryable, room: string, viewer: string) {
  const { rows } = await db.query<CommunityPin>(`
    SELECT msg.id::text AS id, a.name AS author, msg.author_id, msg.body, msg.created_at, msg.pinned_at
    FROM community_message msg JOIN account a ON a.id=msg.author_id
    WHERE msg.room_id=$1 AND msg.pinned_at IS NOT NULL AND msg.removed_at IS NULL
      AND NOT EXISTS (SELECT FROM account_block b WHERE b.blocker_id=$2 AND b.blocked_id=msg.author_id)
    ORDER BY msg.pinned_at DESC, msg.id DESC LIMIT $3`, [room, viewer, maxPinsPerRoom]);
  return rows;
}
