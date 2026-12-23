import { hashToken } from './auth.ts';
import type { Database, Queryable } from './database.ts';
import type { StepUpPurpose } from './stepup.ts';
import { boxOf, checkFactorOrStepUp, checkPassword, maxPasswordLength } from './two-factor.ts';

// Reautenticação das ações que entregam acesso (parear um Bridge, convidar ou promover administrador): a senha atual e, com 2FA ativa,
// o código do aplicativo, de recuperação ou a passkey (concessão de finalidade própria). Os limites de erros são os de sempre.
// A senha é conferida numa transação própria e curta, para o erro ficar registrado. O segundo fator é conferido DENTRO da transação da
// ação, depois da sessão travada; quem chama devolve o motivo (sem lançar lá dentro), para a transação confirmar a tentativa errada.

export type Proof = { password?: string; code?: string };
export type ReauthReason = 'password' | 'password_limited' | 'code' | 'code_limited';

const messages: Record<ReauthReason, string> = {
  password: 'Senha incorreta.',
  password_limited: 'Muitas senhas incorretas. Aguarde alguns minutos.',
  code: 'Informe um código válido do aplicativo ou de recuperação (ou use a passkey). Código já usado não vale de novo.',
  code_limited: 'Muitas tentativas de código erradas. Aguarde 15 minutos.'
};

export class ReauthError extends Error {
  reason: ReauthReason;
  status: 403 | 429;
  constructor(reason: ReauthReason) {
    super(messages[reason]);
    this.reason = reason;
    this.status = reason.endsWith('_limited') ? 429 : 403;
  }
}

export async function provePassword(db: Database, account: string, proof: Proof | undefined) {
  const password = proof?.password ?? '';
  if (!password || password.length > maxPasswordLength) throw new ReauthError('password');
  const result = await checkPassword(db, account, password);
  if (result !== 'ok') throw new ReauthError(result === 'limited' ? 'password_limited' : 'password');
}

/** Só depois da sessão travada. Sem 2FA ativa, passa. */
export async function proveFactor(db: Database, tx: Queryable, account: string, token: string, proof: Proof | undefined,
  purpose: StepUpPurpose): Promise<ReauthReason | undefined> {
  const { rows } = await tx.query('SELECT 1 FROM account_totp WHERE account_id = $1 AND enabled_at IS NOT NULL', [account]);
  if (!rows.length) return undefined;
  const factor = await checkFactorOrStepUp(boxOf(db), tx, account, hashToken(token), proof?.code ?? '', purpose);
  return factor === 'bad' ? 'code' : factor === 'limited' ? 'code_limited' : undefined;
}

/** Só o dono concede o papel de administrador; para os demais a recusa de sempre vem antes de qualquer pergunta de senha. */
export async function ownsWorkspace(db: Queryable, workspace: string, account: string) {
  const { rows } = await db.query('SELECT 1 FROM workspace WHERE id = $1 AND owner_id = $2', [workspace, account]);
  return rows.length === 1;
}
