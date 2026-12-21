import { hashToken, type AuthMethod } from './auth.ts';
import type { Queryable } from './database.ts';

// Acesso privilegiado exige um segundo fator forte (LGPD, seção 3). Vale para responsáveis de privacidade (TALKBYTE_PRIVACY_OFFICERS) e moderadores
// (TALKBYTE_FEED_MODERATORS). Duas condições, as duas conferidas no servidor, por operação, dentro da transação da decisão:
//  1. A CONTA tem um fator forte: verificação em duas etapas CONFIRMADA (account_totp.enabled_at) OU ao menos uma passkey. Toda passkey do
//     TalkByte exige verificação do usuário (PIN ou biometria; webauthn.ts recusa sem o bit UV), então "passkey com UV" é qualquer passkey.
//     Segredo apenas gerado e ainda não confirmado não conta.
//  2. A SESSÃO em uso foi aberta com um fator forte (session.auth_method, migração 1053): passkey, ou senha mais código do aplicativo ou de
//     recuperação. Sessão aberta só com senha (conta sem 2FA) ou por dispositivo lembrado não basta; sessões anteriores à 1053 não têm o
//     registro (nulo) e também não bastam: a pessoa entra de novo. A rotação do token herda o valor (session-rotation.ts).
// Remote Control (decisão documentada em docs/SECURITY_AUDIT.md): a aprovação de dispositivo continua exigindo a senha (e o código da 2FA
// quando ativa) e a aprovação local no computador; exigir 2FA ativa de todo dono seria barrar quem ainda não a configurou, então por ora é recomendação.

export const strongMethods: readonly AuthMethod[] = ['totp', 'passkey'];

export class FactorRequired extends Error {
  status = 403;
  role: 'officer' | 'moderator';
  /** account: falta ativar a 2FA ou cadastrar uma passkey. session: a conta tem, mas esta sessão não foi aberta com ela. */
  gap: 'account' | 'session';
  constructor(role: 'officer' | 'moderator', gap: 'account' | 'session' = 'account') {
    super(gap === 'account' ? 'Esta função exige a verificação em duas etapas ativa ou uma passkey na sua conta.'
      : 'Esta função exige uma sessão aberta com a verificação em duas etapas ou com uma passkey. Saia e entre de novo.');
    this.role = role;
    this.gap = gap;
  }
}

export type FactorKinds = { totp: boolean; passkey: boolean };

/** Quais fatores fortes a conta tem: 2FA confirmada e/ou ao menos uma passkey (toda passkey exige verificação do usuário). */
export async function factorKinds(db: Queryable, account: string): Promise<FactorKinds> {
  const { rows } = await db.query<FactorKinds>(`SELECT EXISTS (SELECT 1 FROM account_totp WHERE account_id = $1 AND enabled_at IS NOT NULL) AS totp,
    EXISTS (SELECT 1 FROM account_passkey WHERE account_id = $1) AS passkey`, [account]);
  return rows[0] ?? { totp: false, passkey: false };
}

export async function hasActiveFactor(db: Queryable, account: string) {
  const kinds = await factorKinds(db, account);
  return kinds.totp || kinds.passkey;
}

/** A sessão (pelo token do cookie) foi aberta com fator forte? Linha ausente, vencida, de outra conta ou sem registro: não. */
export async function sessionIsStrong(db: Queryable, account: string, token: string) {
  const { rows } = await db.query<{ auth_method: AuthMethod | null }>(
    'SELECT auth_method FROM session WHERE token_hash = $1 AND account_id = $2 AND expires_at > clock_timestamp()', [hashToken(token), account]);
  const method = rows[0]?.auth_method;
  return method !== undefined && method !== null && strongMethods.includes(method);
}

export async function requireActiveFactor(db: Queryable, account: string, role: 'officer' | 'moderator', token: string) {
  if (!await hasActiveFactor(db, account)) throw new FactorRequired(role, 'account');
  if (!await sessionIsStrong(db, account, token)) throw new FactorRequired(role, 'session');
}
