import type { Database, Queryable } from './database.ts';
import { SecretBox } from './secret-box.ts';

// Contexto (AAD) do segredo TOTP: amarra o valor cifrado à conta dona.
export const totpContext = (account: string) => `totp:${account}`;

const batch = 100;

/**
 * Na abertura, depois das migrações: cifra o que ainda está em claro (legado) e recifra o que foi cifrado com chave antiga
 * (rotação). Idempotente (reconhece a chave atual pelo prefixo `v1:<keyId>:`), em lotes, sob trava consultiva (vários processos
 * sobre o mesmo PostgreSQL) e com SKIP LOCKED para nunca esperar por uma ativação ou exclusão em curso.
 * Chave que não decifra um valor gravado interrompe a abertura (falha fechada) com SecretKeyError, sem expor conteúdo.
 */
export async function sealStoredSecrets(db: Pick<Database, 'transaction'>, box: SecretBox) {
  let total = 0;
  for (;;) {
    const done = await db.transaction(async (tx: Queryable) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.secrets'), 0)");
      const { rows } = await tx.query<{ account_id: string; secret: string }>(`
        SELECT account_id, secret FROM account_totp WHERE secret NOT LIKE $1 ORDER BY account_id LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [`v1:${box.keyId}:%`, batch]);
      for (const row of rows) {
        const plain = SecretBox.isSealed(row.secret) ? box.open(row.secret, totpContext(row.account_id)) : row.secret;
        await tx.query('UPDATE account_totp SET secret = $2 WHERE account_id = $1', [row.account_id, box.seal(plain, totpContext(row.account_id))]);
      }
      return rows.length;
    });
    total += done;
    if (done < batch) return total;
  }
}
