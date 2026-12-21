import { hashToken } from './auth.ts';
import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';
import { lockRate, maxPinsPerRoom, ResourceLimit } from './limits.ts';
import { wakeLive } from './live-wake.ts';

// Mensagens fixadas em canais (migração 1056). Só dono e administrador do workspace fixam ou desafixam.
// Ordem de travas: sessão → taxa (advisory por conta) → associação (FOR SHARE) → canal (FOR UPDATE, o mesmo que serializa o INSERT) → mensagem.
// Fixar move `changed_at` da mensagem; o evento `updated` já existente leva `pinned` e o autor aos outros leitores.
// Mensagem apagada não é fixada (apagar limpa a fixação). A ação vai para a trilha de auditoria pela rota (audit_event, sem conteúdo).
const managers = ['owner', 'administrator'];

export type Pin = { id: string; author: string; body: string; created_at: Date; pinned_at: Date };

// Devolve o canal (para voltar à tela) ou undefined quando não existe, foi apagada ou a conta não tem permissão (a mesma resposta).
export async function setChannelPin(
  db: Database, workspace: string, account: string, token: string, id: string, pinned: boolean
): Promise<{ channel: string; changed: boolean } | undefined> {
  const tokenHash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, tokenHash, workspace)) return undefined;
    await lockRate(tx, 'message.pin', account);
    const { rows: [home] } = await tx.query<{ scope: string }>('SELECT channel_id::text AS scope FROM message WHERE id = $1::bigint', [id]);
    if (!home) return undefined;
    await tx.query('SELECT account_id FROM membership WHERE workspace_id = $1 AND account_id = $2 FOR SHARE', [workspace, account]).catch(accessLockError);
    const { rows: [room] } = await tx.query<{ id: string }>(`
      SELECT c.id::text AS id FROM channel c JOIN workspace_access access ON access.workspace_id = c.workspace_id
      WHERE c.workspace_id = $1 AND access.account_id = $2 AND c.id = $3::uuid AND access.role::text = ANY($4::text[])
      FOR UPDATE OF c`, [workspace, account, home.scope, managers]).catch(accessLockError);
    if (!room) return undefined;
    const { rows: [message] } = await tx.query<{ pinned: boolean }>(
      'SELECT pinned_at IS NOT NULL AS pinned FROM message WHERE id = $1::bigint AND channel_id = $2::uuid AND deleted_at IS NULL FOR UPDATE', [id, room.id]);
    if (!message) return undefined;
    if (message.pinned === pinned) return { channel: room.id, changed: false };
    if (pinned) {
      const { rows: [count] } = await tx.query<{ total: number }>('SELECT count(*)::int AS total FROM message WHERE channel_id = $1::uuid AND pinned_at IS NOT NULL', [room.id]);
      if (Number(count.total) >= maxPinsPerRoom) throw new ResourceLimit(`Este canal já tem ${maxPinsPerRoom} mensagens fixadas. Desafixe uma antes.`, 409);
    }
    const saved = pinned
      ? await tx.query(`UPDATE message SET pinned_at = clock_timestamp(), pinned_by = $2, changed_at = clock_timestamp() WHERE id = $1::bigint AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM session WHERE account_id = $2 AND token_hash = $3 AND expires_at > clock_timestamp())`, [id, account, tokenHash])
      : await tx.query(`UPDATE message SET pinned_at = NULL, pinned_by = NULL, changed_at = clock_timestamp() WHERE id = $1::bigint AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM session WHERE account_id = $2 AND token_hash = $3 AND expires_at > clock_timestamp())`, [id, account, tokenHash]);
    if (!saved.affectedRows) return undefined;
    await wakeLive(tx, 'channel', room.id);
    return { channel: room.id, changed: true };
  }).catch(denyConflict(undefined));
}

// Lista do topo do canal, mais recente primeiro. `tx` pode ser a transação com o papel de chat (RLS): só vê o que o papel enxerga.
export async function listChannelPins(tx: Queryable, channel: string): Promise<Pin[]> {
  const { rows } = await tx.query<Pin>(`
    SELECT m.id::text AS id, a.name AS author, m.body, m.created_at, m.pinned_at
    FROM message m JOIN account a ON a.id = m.author_id
    WHERE m.channel_id = $1::uuid AND m.pinned_at IS NOT NULL AND m.deleted_at IS NULL
    ORDER BY m.pinned_at DESC, m.id DESC LIMIT $2`, [channel, maxPinsPerRoom]);
  return rows;
}
