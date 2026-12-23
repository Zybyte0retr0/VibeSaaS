import { accessLockError } from './access-lock.ts';
import type { Queryable } from './database.ts';

// Revogação das credenciais de uma conta (ou de todas), comum à troca de senha (two-factor.ts) e à revogação emergencial (emergency.ts).
// Sempre dentro da transação do chamador. A ordem importa: cada apagamento olha o que já foi confirmado até ali, então o que pode
// GERAR uma credencial (desafio de login, passkey, código de vínculo, pareamento) sai antes da credencial que geraria.

/** Encerra os jobs vivos dos computadores revogados e devolve quais eram, para o servidor avisar o que está em memória. */
export async function revokeDeviceJobs(tx: Queryable, devices: string[]) {
  if (!devices.length) return [] as { id: string; jobs: string[] }[];
  const { rows } = await tx.query<{ device_id: string; session_id: string }>(`
    WITH changed AS (
      UPDATE agent_job SET state = 'revoked', sequence = sequence + 1, finished_at = now(), end_reason = 'device_revoked'
      WHERE device_id = ANY($1::uuid[]) AND state IN ('pending', 'running', 'cancelling') RETURNING id, device_id, sequence, state, end_reason
    ), logged AS (
      INSERT INTO agent_job_event (session_id, sequence, state, kind, reason)
      SELECT id, sequence, state, 'state', end_reason FROM changed RETURNING session_id
    )
    SELECT changed.device_id::text, changed.id::text AS session_id FROM changed JOIN logged ON logged.session_id = changed.id`, [devices]);
  return devices.map(id => ({ id, jobs: rows.filter(row => row.device_id === id).map(row => row.session_id) }));
}

export type RevokeScope = { account?: string; keep?: string; passkeys: boolean };

/** `account` ausente = todas as contas. `keep` = hash do token da sessão que fica de pé. */
export async function revokeCredentials(tx: Queryable, scope: RevokeScope) {
  const account = scope.account ?? null;
  if (account) await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.trusted'), hashtext($1))", [account]);
  const challenges = await tx.query('DELETE FROM account_login_challenge WHERE ($1::uuid IS NULL OR account_id = $1::uuid) RETURNING token_hash', [account]);
  let passkeys = 0;
  if (scope.passkeys && account) {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.passkey'), hashtext($1))", [account]);
    passkeys = (await tx.query('DELETE FROM account_passkey WHERE account_id = $1::uuid RETURNING id', [account])).rows.length;
  }
  // Trava antes de apagar, em comando separado: uma rotação em curso termina primeiro e o DELETE seguinte já enxerga o token novo.
  // Sem isso a sessão trocada sobreviveria (e a de um celular ligado, sem a restrição, porque o aparelho é apagado logo abaixo).
  await tx.query(`SELECT token_hash FROM session WHERE ($1::uuid IS NULL OR account_id = $1::uuid) ORDER BY token_hash FOR UPDATE`, [account])
    .catch(accessLockError);
  const sessions = await tx.query<{ live: boolean }>(`DELETE FROM session WHERE ($1::uuid IS NULL OR account_id = $1::uuid) AND ($2::text IS NULL OR token_hash <> $2::text)
    RETURNING pg_notify('talkbyte_access', scope_version::text), (rotated_to IS NULL) AS live`, [account, scope.keep ?? null]).catch(accessLockError);
  const trusted = await tx.query('DELETE FROM account_trusted_device WHERE ($1::uuid IS NULL OR account_id = $1::uuid) RETURNING id', [account]);
  await tx.query('DELETE FROM account_stepup_grant WHERE ($1::uuid IS NULL OR account_id = $1::uuid)', [account]);
  await tx.query('DELETE FROM account_passkey_challenge WHERE account_id = $1::uuid', [account]);
  // Pedido de nova chave de recuperação ainda em espera (recovery.ts): quem o fez pode ter sido quem está sendo desconectado.
  await tx.query("DELETE FROM account_recovery_pending WHERE ($1::uuid IS NULL OR account_id = $1::uuid) AND kind = 'key' AND ready_at > clock_timestamp()", [account]);
  // Aparelhos ligados (migração 1069) e pareamentos em aberto saem antes dos computadores: um resgate em curso termina antes das
  // leituras seguintes, e o computador que ele criar entra na revogação.
  await tx.query('DELETE FROM device_link_code WHERE ($1::uuid IS NULL OR owner_id = $1::uuid)', [account]);
  await tx.query('DELETE FROM device_phone WHERE ($1::uuid IS NULL OR owner_id = $1::uuid)', [account]);
  const pairings = await tx.query('DELETE FROM device_pairing WHERE ($1::uuid IS NULL OR workspace_id IN (SELECT id FROM workspace WHERE owner_id = $1::uuid)) RETURNING token_hash', [account]);
  const revoked = await tx.query<{ id: string }>(`UPDATE device SET revoked_at = clock_timestamp() FROM workspace
    WHERE device.workspace_id = workspace.id AND device.revoked_at IS NULL AND ($1::uuid IS NULL OR workspace.owner_id = $1::uuid) RETURNING device.id::text AS id`, [account]);
  const devices = await revokeDeviceJobs(tx, revoked.rows.map(row => row.id));
  const count = (result: { rows: unknown[]; affectedRows?: number }) => result.affectedRows ?? result.rows.length;
  return { sessions: sessions.rows.filter(row => row.live !== false).length, trusted: count(trusted), challenges: count(challenges), pairings: count(pairings), devices, passkeys };
}
