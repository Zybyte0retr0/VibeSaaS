import type { Queryable } from './database.ts';
import { stepupPurposes as baseStepupPurposes } from './stepup-migration.ts';

// 1052 (exportar, excluir, trocar a senha) mais 'emergency' (1053): revogação emergencial do responsável de privacidade.
export const stepupPurposes = [...baseStepupPurposes, 'emergency'] as const;

// Concessão de passkey para ações sensíveis (migração 1052). A verificação da passkey está em passkeys.ts (stepUpOptions e stepUpVerify);
// aqui fica só o que two-factor.ts e account-data.ts precisam para aceitar a concessão no lugar do código, sem importar passkeys.ts.
export type StepUpPurpose = typeof stepupPurposes[number];
export const isStepUpPurpose = (value: string): value is StepUpPurpose => (stepupPurposes as readonly string[]).includes(value);
export const stepUpMinutes = 5;

/** Dentro da transação do chamador (sessão já travada): consome a concessão vigente da sessão para a finalidade. Uso único. */
export async function consumeStepUp(tx: Queryable, account: string, sessionHash: string, purpose: StepUpPurpose) {
  const { rows } = await tx.query(`DELETE FROM account_stepup_grant WHERE account_id = $1 AND purpose = $3 AND expires_at > clock_timestamp()
    AND family = (SELECT family FROM session WHERE token_hash = $2 AND account_id = $1) RETURNING 1`, [account, sessionHash, purpose]);
  return rows.length === 1;
}
