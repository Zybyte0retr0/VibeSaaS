import type { Database, OpenOptions, Queryable } from './database.ts';
import { loadSecretBox, missingKeyNotice, SecretBox, SecretKeyError, SecretKeyMissing, wrongKeyNotice } from './secret-box.ts';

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

const sealedKeyIds = `SELECT DISTINCT split_part(secret, ':', 2) AS id FROM account_totp WHERE secret LIKE 'v1:%'`;

/**
 * Cofre da abertura (depois das migrações). Nunca derruba o app por causa da chave:
 * - banco com segredos `v1:` e sem chave (arquivo apagado, sem TALKBYTE_SECRET_KEY): NÃO cria chave nova; abre degradado;
 * - chave presente mas que não decifra algum `keyId` gravado (e sem chave antiga que decifre): abre degradado, sem tocar em linha alguma;
 * - caso normal: cifra o legado em claro e recifra chaves antigas (sealStoredSecrets).
 * Degradado: o que usa o segredo falha fechado com SecretUnavailable; contas sem 2FA não são afetadas. Log só com keyIds.
 */
export async function prepareSecrets(db: Pick<Database, 'transaction'> & Queryable, options: OpenOptions): Promise<SecretBox> {
  const ids = async () => (await db.query<{ id: string }>(sealedKeyIds)).rows.map(row => row.id);
  const degrade = (notice: string, detail: string) => {
    console.warn(`AVISO ao administrador: segredos do servidor indisponíveis (${detail}). 2FA fora do ar; o restante funciona. Restaure server-secret.key ou TALKBYTE_SECRET_KEY.`);
    return SecretBox.unavailable(notice);
  };
  let box = options.secrets;
  if (!box) {
    if (!options.keyDir && !process.env.TALKBYTE_SECRET_KEY) box = SecretBox.ephemeral();
    else {
      const stored = await ids();
      try {
        box = await loadSecretBox(options.keyDir, process.env, stored.length === 0);
      } catch (error) {
        if (stored.length === 0 || !(error instanceof SecretKeyError)) throw error;
        return degrade(error instanceof SecretKeyMissing ? missingKeyNotice : wrongKeyNotice,
          error instanceof SecretKeyMissing ? `chave ausente; gravadas: ${stored.join(',')}` : `chave inválida; gravadas: ${stored.join(',')}`);
      }
    }
  }
  const unknown = (await ids()).filter(id => !box.knows(id));
  if (unknown.length) return degrade(wrongKeyNotice, `chave ${box.keyId} não confere; gravadas: ${unknown.join(',')}`);
  await sealStoredSecrets(db, box);
  return box;
}
