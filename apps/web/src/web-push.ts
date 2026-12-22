// Web Push opcional (RFC 8030 + VAPID, RFC 8292), sem dependência: o envio vai SEM corpo. O serviço do navegador só recebe o aviso de
// "há algo novo"; o texto fixo é montado pelo service worker no aparelho. Assim nenhum provedor, modelo, computador ou conversa sai do
// servidor. Desligado até o dono do servidor definir TALKBYTE_WEB_PUSH=1. O par VAPID nasce no primeiro uso e fica em `vapid.key`
// (0600) no diretório de dados, fora do Git.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database } from './database.ts';
import { lockRate } from './limits.ts';

export const vapidFileName = 'vapid.key';
export const maxPushDevices = 10;
const maxFailures = 10;
// Só serviços de push dos navegadores. Sem isto, um endereço inscrito faria o servidor chamar qualquer host, inclusive da rede interna.
const pushHosts = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
const pushSuffixes = ['.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com'];

export function allowedEndpoint(value: string) {
  if (value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password
      && (pushHosts.includes(url.hostname) || pushSuffixes.some(suffix => url.hostname.endsWith(suffix)));
  } catch { return false; }
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString('base64url');

async function loadKey(dir: string | undefined): Promise<KeyObject> {
  const generate = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  if (!dir) return generate();
  const path = join(dir, vapidFileName);
  try {
    if (process.platform !== 'win32') await chmod(path, 0o600);
    return createPrivateKey(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  try {
    await writeFile(path, generate().export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return createPrivateKey(await readFile(path, 'utf8'));
}

export type PushOptions = { enabled?: boolean; contact?: string; send?: typeof fetch };

export class WebPush {
  readonly enabled: boolean;
  private readonly db: Database;
  private readonly contact: string;
  private readonly send: typeof fetch;
  private key: Promise<KeyObject> | undefined;

  constructor(db: Database, options: PushOptions = {}) {
    this.db = db;
    this.enabled = options.enabled ?? process.env.TALKBYTE_WEB_PUSH === '1';
    this.contact = options.contact ?? process.env.TALKBYTE_PUSH_CONTACT ?? 'mailto:admin@talkbyte.invalid';
    this.send = options.send ?? fetch;
  }

  private privateKey() {
    return this.key ??= loadKey(this.db.keyDir).catch(error => { this.key = undefined; throw error; });
  }

  // Ponto não comprimido em base64url, o formato de applicationServerKey.
  async publicKey() {
    const jwk = createPublicKey(await this.privateKey()).export({ format: 'jwk' });
    return base64url(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]));
  }

  private async authorization(endpoint: string) {
    const head = base64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = base64url(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: this.contact }));
    const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key: await this.privateKey(), dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${claims}.${base64url(signature)}, k=${await this.publicKey()}`;
  }

  // Ordem de travas: sessão → taxa (advisory) → inscrição. Um endereço pertence a uma conta por vez.
  async subscribe(account: string, tokenHash: string, endpoint: string, label: string) {
    const box = this.db.secrets;
    if (!this.enabled || !box || box.degraded || !allowedEndpoint(endpoint)) return false;
    const hash = createHash('sha256').update(endpoint).digest('hex');
    return this.db.transaction(async tx => {
      if (!await lockSession(tx, account, tokenHash)) return false;
      await lockRate(tx, 'push.subscribe', account);
      const { rows: [session] } = await tx.query<{ family: string }>(
        'SELECT family FROM session WHERE account_id = $1 AND token_hash = $2', [account, tokenHash]);
      if (!session) return false;
      await tx.query('DELETE FROM push_subscription WHERE endpoint_hash = $1', [hash]);
      await tx.query(`
        DELETE FROM push_subscription WHERE id IN (
          SELECT id FROM push_subscription WHERE account_id = $1 ORDER BY created_at DESC, id OFFSET $2::int)
      `, [account, maxPushDevices - 1]);
      await tx.query(`
        INSERT INTO push_subscription (account_id, session_family, endpoint_hash, sealed, label) VALUES ($1, $2, $3, $4, $5)
      `, [account, session.family, hash, box.seal(endpoint, 'push:' + account), label.slice(0, 80) || 'Aparelho']);
      return true;
    }).catch(denyConflict(false));
  }

  async list(account: string) {
    const { rows } = await this.db.query<{ id: string; label: string; created_at: Date }>(
      'SELECT id, label, created_at FROM push_subscription WHERE account_id = $1 ORDER BY created_at DESC, id', [account]);
    return rows;
  }

  // Por id (lista nas configurações) ou pelo endereço (o próprio navegador ao desativar).
  async remove(account: string, tokenHash: string, target: { id?: string; endpoint?: string }) {
    const hash = target.endpoint ? createHash('sha256').update(target.endpoint).digest('hex') : '';
    return this.db.transaction(async tx => {
      if (!await lockSession(tx, account, tokenHash)) return false;
      const result = await tx.query('DELETE FROM push_subscription WHERE account_id = $1 AND (id::text = $2 OR endpoint_hash = $3)',
        [account, target.id ?? '', hash]);
      return Boolean(result.affectedRows);
    }).catch(denyConflict(false));
  }

  // Melhor esforço, sem fila: a sala é a fonte do aviso. No máximo um envio por aparelho por minuto.
  async dispatch(account: string, device?: string) {
    const box = this.db.secrets;
    if (!this.enabled || !box || box.degraded) return 0;
    const { rows } = await this.db.query<{ id: string; sealed: string }>(`
      UPDATE push_subscription p SET last_sent_at = clock_timestamp()
      WHERE p.account_id = $1 AND (p.last_sent_at IS NULL OR p.last_sent_at < clock_timestamp() - interval '60 seconds')
        AND EXISTS (SELECT 1 FROM session s WHERE s.account_id = p.account_id AND s.family = p.session_family
          AND s.expires_at > clock_timestamp())
        AND ($2::uuid IS NULL OR talkbyte_phone_sees(p.session_family, $2::uuid))
      RETURNING p.id, p.sealed
    `, [account, device ?? null]);
    let sent = 0;
    await Promise.all(rows.map(async row => {
      let gone = false;
      let ok = false;
      try {
        const endpoint = box.open(row.sealed, 'push:' + account);
        if (!allowedEndpoint(endpoint)) gone = true;
        else {
          const response = await this.send(endpoint, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { TTL: '86400', Urgency: 'normal', Topic: 'limits', Authorization: await this.authorization(endpoint) }
          });
          ok = response.ok;
          gone = response.status === 404 || response.status === 410;
          await response.body?.cancel();
        }
      } catch { /* Falha de rede ou de chave: conta abaixo, sem registrar endereço nem erro do provedor. */ }
      if (ok) sent++;
      if (gone) await this.db.query('DELETE FROM push_subscription WHERE id = $1', [row.id]);
      else await this.db.query('UPDATE push_subscription SET failures = CASE WHEN $2::boolean THEN 0 ELSE failures + 1 END WHERE id = $1', [row.id, ok]);
      await this.db.query('DELETE FROM push_subscription WHERE id = $1 AND failures >= $2::int', [row.id, maxFailures]);
    }));
    return sent;
  }
}
