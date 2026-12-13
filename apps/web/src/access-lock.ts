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
