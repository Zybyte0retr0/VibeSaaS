import type { Database } from './database.ts';
import { invalidate } from './workspace-events.ts';

// Convidados com validade (LGPD fase 5; migração 1045). Roda no agendador de retenção (retention.ts), com a trava consultiva própria e
// SKIP LOCKED, em lotes: remove a associação de quem é convidado e já passou de membership.expires_at, encerra as conexões abertas dele
// (mesma notificação de acesso da remoção manual) e grava na trilha o evento member.expire (quem: ninguém, sistema; alvo: a conta; workspace).
// A trilha não leva nome nem e-mail. Idempotente: rodar de novo só trata quem ainda venceu. Pode haver atraso de até o intervalo do
// agendador (padrão 10 minutos) entre o vencimento e a remoção; documentado em docs/PRIVACY.md.
export async function expireGuests(db: Database, batch = 500): Promise<number> {
  let total = 0;
  for (let round = 0; round < 20; round++) {
    const count = await db.transaction(async tx => {
      const { rows: [lock] } = await tx.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext('talkbyte.retention'), 23) AS locked");
      if (!lock?.locked) return -1;
      const { rows } = await tx.query<{ workspace_id: string; account_id: string; access_version: string }>(`SELECT workspace_id::text, account_id::text, access_version::text
        FROM membership WHERE role = 'guest' AND expires_at IS NOT NULL AND expires_at <= clock_timestamp()
        ORDER BY expires_at, workspace_id, account_id LIMIT $1::int FOR UPDATE SKIP LOCKED`, [batch]);
      for (const row of rows) {
        await tx.query('DELETE FROM membership WHERE workspace_id = $1 AND account_id = $2', [row.workspace_id, row.account_id]);
        await invalidate(tx, row.access_version);
        await tx.query(`INSERT INTO audit_event (actor_id, action, target_kind, target_ref, result, workspace_id) VALUES (NULL, 'member.expire', 'account', $1, 'ok', $2)`, [row.account_id, row.workspace_id]);
      }
      return rows.length;
    });
    if (count < 0) return total || -1;
    total += count;
    if (count < batch) break;
  }
  return total;
}
