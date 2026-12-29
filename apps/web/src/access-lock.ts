import type { Queryable } from './database.ts';

// Lock before membership. The write must still check expiry after any lock wait.
export async function lockSession(tx: Queryable, account: string, tokenHash: string, workspace?: string) {
  const { rows } = await tx.query(`
    SELECT account_id FROM session
    WHERE account_id = $1 AND token_hash = $2 AND expires_at > clock_timestamp()
      AND ($3::text='' OR active_workspace IS NULL OR active_workspace::text=$3) FOR SHARE
  `, [account, tokenHash, workspace ?? '']).catch(accessLockError);
  return rows.length === 1;
}

// Celular ligado (device-link.ts): a sessão dele não mexe em senha, 2FA, passkeys, pareamento nem papel de administrador, porque várias
// dessas ações desfariam a própria restrição. Conferido DENTRO da transação, depois da sessão travada. Vale o mesmo critério do escopo: família ligada a
// um aparelho, mesmo que o pedido já tenha vencido (a sessão é encerrada no próximo acesso, nunca liberada).
export class PhoneSessionError extends Error {
  status = 403 as const;
  retryAfter?: number;
  constructor() { super('Este aparelho está ligado como celular. Faça isso no computador.'); }
}

export async function refusePhone(tx: Queryable, tokenHash: string) {
  const { rows } = await tx.query('SELECT 1 FROM session s JOIN device_phone_session p ON p.family = s.family WHERE s.token_hash = $1', [tokenHash]);
  if (rows.length) throw new PhoneSessionError();
}

// Trava TODAS as sessões da conta, na ordem de token_hash. A trava consultiva vem antes: um login no meio cria sessões, e quem as trava
// de novo mais tarde (revocation.ts) as encontraria já presas por outra transação que espera pelas primeiras (impasse). Por isso, uma
// transação por conta de cada vez. Nunca chame depois de lockSession: subir de FOR SHARE também trava uma na outra.
export async function lockEverySession(tx: Queryable, account: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.account.sessions'), hashtext($1))", [account]).catch(accessLockError);
  const { rows } = await tx.query<{ token_hash: string; scope_version: string; valid: boolean }>(`
    SELECT token_hash, scope_version, expires_at > clock_timestamp() AS valid FROM session WHERE account_id = $1 ORDER BY token_hash FOR UPDATE`, [account]).catch(accessLockError);
  return rows;
}

// Para quem vai encerrar as outras sessões, antes de qualquer outra trava da conta. Falso se a própria sessão já não vale.
export async function lockAccountSessions(tx: Queryable, account: string, tokenHash: string) {
  const rows = await lockEverySession(tx, account);
  return rows.some(row => row.token_hash === tokenHash && row.valid);
}

// Depois de lockAccountSessions. Fica a família da sessão atual (a rotação mantém o token antigo dela por uma janela curta); o resto sai
// e os fluxos ao vivo dessas sessões são avisados.
export async function endOtherSessions(tx: Queryable, account: string, tokenHash: string) {
  await tx.query(`DELETE FROM session WHERE account_id = $1 AND family IS DISTINCT FROM (SELECT family FROM session WHERE token_hash = $2)
    RETURNING pg_notify('talkbyte_access', scope_version::text)`, [account, tokenHash]);
}

// Let the transaction roll back before returning the usual denial to the caller.
class AccessConflict extends Error {}

export function accessLockError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error && error.code === '40001') {
    throw new AccessConflict('Access changed during authorization', { cause: error });
  }
  throw error;
}

export function denyConflict<T>(denied: T) {
  return (error: unknown) => {
    if (error instanceof AccessConflict) return denied;
    throw error;
  };
}
