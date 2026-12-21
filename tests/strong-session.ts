import { hashToken, type AuthMethod } from '../apps/web/src/auth.ts';
import type { Queryable } from '../apps/web/src/database.ts';

// Marca uma sessão de teste como aberta com fator forte (privileged.ts). Os testes de acesso privilegiado criam a sessão por senha ou por
// createSession e dizem aqui como ela "foi aberta": 'totp' (senha mais código) ou 'passkey'.
export async function strongSession(db: Queryable, token: string, method: AuthMethod = 'totp') {
  await db.query('UPDATE session SET auth_method = $2 WHERE token_hash = $1', [hashToken(token), method]);
  return token;
}
