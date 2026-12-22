import { accessLockError, denyConflict, lockSession } from './access-lock.ts';
import { hashToken } from './auth.ts';
import { recordAuditStrict } from './audit.ts';
import type { Database, Queryable } from './database.ts';
import { addEvent, codePattern } from './incidents.ts';
import { requireActiveFactor } from './privileged.ts';
import { isOfficer, PrivacyError } from './privacy.ts';

// Revogação emergencial (LGPD, seção 13): para responsáveis de privacidade com 2FA, quando uma conta (ou a plataforma) pode estar comprometida.
// Encerra TODAS as sessões, apaga os dispositivos lembrados e os desafios de login pendentes, revoga as credenciais dos dispositivos do Bridge
// (e os pareamentos em aberto) e, só se pedido e só para UMA conta, apaga as passkeys. NÃO troca a senha nem apaga a conta: quem tem a senha
// ainda consegue entrar de novo (e o 2FA, se ativo, continua valendo). Combine com bloqueio de dados e com orientação à pessoa.
// A sessão do responsável que executa fica de pé (senão a ação interromperia a si mesma); numa revogação de TODAS as contas isso vale só
// para essa uma sessão. Confirmação forte: senha digitada agora, código da 2FA e a frase "REVOGAR <8 primeiros caracteres do id>" ou "REVOGAR TODAS".
// O ato entra na trilha de auditoria (emergency.revoke) e, se um código de incidente em aberto da plataforma for informado, na linha do tempo
// dele (ação "revocation"), tudo na MESMA transação: sem trilha não há revogação.
// Ordem de travas: sessão do responsável (FOR SHARE) -> trava consultiva dos dispositivos lembrados da conta -> linhas -> incidente (FOR SHARE) -> cadeia da trilha.

export type EmergencyInput = { account?: string; passkeys?: boolean; incident?: string; phrase?: string };
export type EmergencyCounts = { sessions: number; trusted: number; challenges: number; devices: number; pairings: number; passkeys: number };
export const nilActor = '00000000-0000-0000-0000-000000000000';
const accountPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const expectedPhrase = (account?: string) => account ? `REVOGAR ${account.slice(0, 8)}` : 'REVOGAR TODAS';

/** Corpo comum à tela e ao script. `keep` = hash do token da sessão a preservar (a do responsável). */
export async function revokeEverything(tx: Queryable, scope: { account?: string; passkeys: boolean; keep?: string }): Promise<EmergencyCounts> {
  const account = scope.account ?? null;
  if (account) await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.trusted'), hashtext($1))", [account]);
  const sessions = await tx.query(`DELETE FROM session WHERE ($1::uuid IS NULL OR account_id = $1::uuid) AND ($2::text IS NULL OR token_hash <> $2::text)
    RETURNING pg_notify('talkbyte_access', scope_version::text), (rotated_to IS NULL) AS live`, [account, scope.keep ?? null]).catch(accessLockError);
  const trusted = await tx.query('DELETE FROM account_trusted_device WHERE ($1::uuid IS NULL OR account_id = $1::uuid) RETURNING id', [account]);
  const challenges = await tx.query('DELETE FROM account_login_challenge WHERE ($1::uuid IS NULL OR account_id = $1::uuid) RETURNING token_hash', [account]);
  await tx.query('DELETE FROM account_stepup_grant WHERE ($1::uuid IS NULL OR account_id = $1::uuid)', [account]);
  // Alerta persistente (LGPD seção 3): quem tinha sessão aberta vê, no próximo acesso, que houve uma revogação emergencial.
  await tx.query("INSERT INTO security_alert (account_id, kind) SELECT id, 'emergency_revoke' FROM account WHERE removed_at IS NULL AND ($1::uuid IS NULL OR id = $1::uuid)", [account]);
  await tx.query("DELETE FROM account_passkey_challenge WHERE purpose IN ('login','second','stepup') OR ($1::uuid IS NOT NULL AND account_id = $1::uuid)", [account]);
  const devices = await tx.query<{ id: string }>(`UPDATE device SET revoked_at = clock_timestamp() FROM workspace
    WHERE device.workspace_id = workspace.id AND device.revoked_at IS NULL AND ($1::uuid IS NULL OR workspace.owner_id = $1::uuid) RETURNING device.id::text AS id`, [account]);
  if (devices.rows.length) {
    const ids = devices.rows.map(row => row.id);
    await tx.query(`WITH changed AS (
        UPDATE agent_job SET state = 'revoked', sequence = sequence + 1, finished_at = now(), end_reason = 'device_revoked'
        WHERE device_id = ANY($1::uuid[]) AND state IN ('pending', 'running', 'cancelling') RETURNING id, sequence, state, end_reason
      ) INSERT INTO agent_job_event (session_id, sequence, state, kind, reason) SELECT id, sequence, state, 'state', end_reason FROM changed`, [ids]);
  }
  const pairings = await tx.query(`DELETE FROM device_pairing WHERE ($1::uuid IS NULL OR workspace_id IN (SELECT id FROM workspace WHERE owner_id = $1::uuid)) RETURNING token_hash`, [account]);
  // Aparelhos ligados (migração 1069): com os computadores revogados, nenhum vínculo ou código continua.
  await tx.query('DELETE FROM device_link_code WHERE ($1::uuid IS NULL OR owner_id = $1::uuid)', [account]);
  await tx.query('DELETE FROM device_phone WHERE ($1::uuid IS NULL OR owner_id = $1::uuid)', [account]);
  let passkeys = 0;
  if (scope.passkeys && account) passkeys = (await tx.query('DELETE FROM account_passkey WHERE account_id = $1::uuid RETURNING id', [account])).rows.length;
  const count = (result: { rows: unknown[]; affectedRows?: number }) => result.affectedRows ?? result.rows.length;
  return { sessions: (sessions.rows as { live?: boolean }[]).filter(row => row.live !== false).length, trusted: count(trusted), challenges: count(challenges), devices: devices.rows.length, pairings: count(pairings), passkeys };
}

export const summary = (counts: EmergencyCounts) =>
  `${counts.sessions} sessões, ${counts.trusted} dispositivos lembrados, ${counts.devices} dispositivos do Bridge, ${counts.passkeys} passkeys`;

export async function emergencyRevoke(db: Database, actor: string, token: string, input: EmergencyInput): Promise<EmergencyCounts> {
  const account = (input.account ?? '').trim().toLowerCase() || undefined;
  if (account && !accountPattern.test(account)) throw new PrivacyError(400, 'Identificador de conta inválido: use o id inteiro (campo account.id da exportação dos dados ou da trilha).');
  if (input.passkeys && !account) throw new PrivacyError(400, 'Remover passkeys só é possível para uma conta de cada vez.');
  if ((input.phrase ?? '').trim() !== expectedPhrase(account)) throw new PrivacyError(400, `Digite a frase de confirmação exatamente: ${expectedPhrase(account)}`);
  const incident = (input.incident ?? '').trim().toUpperCase() || undefined;
  if (incident && !codePattern.test(incident)) throw new PrivacyError(400, 'Código de incidente inválido.');
  return db.transaction(async (tx): Promise<EmergencyCounts> => {
    if (!await lockSession(tx, actor, hashToken(token))) throw new PrivacyError(403, 'Sessão inválida.');
    if (!isOfficer(actor)) throw new PrivacyError(404, 'Página indisponível.');
    await requireActiveFactor(tx, actor, 'officer', token);
    if (account) {
      const { rows } = await tx.query('SELECT 1 FROM account WHERE id = $1 AND removed_at IS NULL', [account]);
      if (!rows.length) throw new PrivacyError(404, 'Conta não encontrada.');
    }
    const counts = await revokeEverything(tx, { account, passkeys: Boolean(input.passkeys), keep: hashToken(token) });
    if (incident) {
      const { rows: [found] } = await tx.query<{ id: string }>("SELECT id FROM incident WHERE code = $1 AND workspace_id IS NULL AND status = 'open' FOR SHARE", [incident]);
      if (!found) throw new PrivacyError(404, 'Incidente em aberto da plataforma não encontrado.');
      await addEvent(tx, found.id, actor, 'revocation', account ? 'account' : 'all', summary(counts));
    }
    await recordAuditStrict(tx, { action: 'emergency.revoke', actor, targetKind: account ? 'account' : 'platform', targetRef: account });
    return counts;
  }).catch(denyConflict<undefined>(undefined)).then(counts => { if (!counts) throw new PrivacyError(403, 'Sessão inválida.'); return counts; });
}
