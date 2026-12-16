import type { Queryable } from './database.ts';

// Acesso privilegiado exige 2FA ativa (LGPD, seção 3). Vale para responsáveis de privacidade (TALKBYTE_PRIVACY_OFFICERS) e moderadores
// (TALKBYTE_FEED_MODERATORS): o papel só vira poder quando a conta tem a verificação em duas etapas CONFIRMADA (account_totp.enabled_at).
// Segredo apenas gerado e ainda não confirmado não conta. A checagem é no servidor, por operação, dentro da transação da decisão.
// Remote Control (decisão documentada em docs/SECURITY_AUDIT.md): a aprovação de dispositivo continua exigindo a senha (e o código da 2FA
// quando ativa) e a aprovação local no computador; exigir 2FA ativa de todo dono seria barrar quem ainda não a configurou, então por ora é recomendação.

export class FactorRequired extends Error {
  status = 403;
  role: 'officer' | 'moderator';
  constructor(role: 'officer' | 'moderator') {
    super('Esta função exige a verificação em duas etapas ativa na sua conta.');
    this.role = role;
  }
}

export async function hasActiveFactor(db: Queryable, account: string) {
  const { rows } = await db.query('SELECT 1 FROM account_totp WHERE account_id = $1 AND enabled_at IS NOT NULL', [account]);
  return rows.length === 1;
}

export async function requireActiveFactor(db: Queryable, account: string, role: 'officer' | 'moderator') {
  if (!await hasActiveFactor(db, account)) throw new FactorRequired(role);
}
