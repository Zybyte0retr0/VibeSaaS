import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, randomBytes, sign, type JsonWebKey, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request } from 'node:https';
import { hashToken } from './auth.ts';
import { denyConflict, lockSession } from './access-lock.ts';
import type { Database, Queryable } from './database.ts';

// A4 7–8/8 · Web Push without payload. The service worker shows a fixed text, so no conversation,
// model, device or account data ever leaves the server. Keys live outside Git (private/push-keys.json).

export type PushConfig = { publicKey: string; signing: KeyObject; storage: Buffer; subject: string };
type KeyFile = { publicKey: string; privateKey: JsonWebKey; storageKey: string; subject: string };

export async function loadPushConfig(path = process.env.TALKBYTE_PUSH_KEYS): Promise<PushConfig | undefined> {
  if (!path) return;
  try {
    const file = JSON.parse(await readFile(path, 'utf8')) as KeyFile;
    const storage = Buffer.from(file.storageKey, 'base64url');
    const publicKey = Buffer.from(file.publicKey, 'base64url');
    if (storage.length !== 32 || publicKey.length !== 65 || publicKey[0] !== 4 ||
        !/^(mailto:|https:\/\/)/.test(file.subject)) return;
    const signing = createPrivateKey({ key: file.privateKey, format: 'jwk' });
    if (signing.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return;
    return { publicKey: file.publicKey, signing, storage, subject: file.subject };
  } catch {
    return;
  }
}

// Known push services only. No custom ports, credentials, IP literals or other hosts.
const services = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/];
export function allowedEndpoint(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  return value.length <= 2048 && url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    !isIP(url.hostname) && services.some(host => host.test(url.hostname));
}

// IPv6 forms that embed an IPv4 address (mapped, compatible, NAT64, 6to4) are judged by the embedded address.
function groups(address: string) {
  const [head, tail = ''] = address.split('::');
  const part = (text: string) => text ? text.split(':') : [];
  const expand = (items: string[]) => items.flatMap(item => item.includes('.')
    ? (([a, b, c, d]) => [(a << 8) | b, (c << 8) | d])(item.split('.').map(Number)) : [parseInt(item, 16)]);
  const first = expand(part(head));
  const last = expand(part(tail));
  if (!address.includes('::')) return first.length === 8 ? first : undefined;
  const gap = 8 - first.length - last.length;
  return gap >= 1 ? [...first, ...Array<number>(gap).fill(0), ...last] : undefined;
}

export function internalAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (isIP(address) !== 6) return true;
  const g = groups(address.split('%')[0]);
  if (!g || g.some(item => !Number.isInteger(item) || item < 0 || item > 0xffff)) return true;
  const v4 = (high: number, low: number) => internalAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  const zero = (count: number) => g.slice(0, count).every(item => item === 0);
  if (zero(5) && g[5] === 0xffff) return v4(g[6], g[7]);
  if (zero(6)) return g[6] === 0 && g[7] <= 1 ? true : v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(item => item === 0)) return v4(g[6], g[7]);
  if (g[0] === 0x2002) return v4(g[1], g[2]);
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00;
}

function seal(config: PushConfig, plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.storage, iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(config: PushConfig, sealed: Buffer) {
  const decipher = createDecipheriv('aes-256-gcm', config.storage, sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8');
}

const endpointHash = (config: PushConfig, endpoint: string) => createHmac('sha256', config.storage).update(endpoint).digest();

export type Subscription = { installation: string; endpoint: string; p256dh: string; auth: string };
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function parseSubscription(fields: URLSearchParams): Subscription | undefined {
  const value = { installation: fields.get('installation') ?? '', endpoint: fields.get('endpoint') ?? '',
    p256dh: fields.get('p256dh') ?? '', auth: fields.get('auth') ?? '' };
  if (!uuid.test(value.installation) || !allowedEndpoint(value.endpoint) ||
      !/^[\w-]{80,100}$/.test(value.p256dh) || !/^[\w-]{16,32}$/.test(value.auth)) return;
  return value;
}

// One active subscription per installation and per endpoint. A new owner replaces the old one.
export async function subscribe(db: Database, config: PushConfig, account: string, token: string, value: Subscription) {
  const hash = hashToken(token);
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hash)) return false;
    const { rows: [session] } = await tx.query<{ family_id: string }>(
      'SELECT family_id FROM session WHERE token_hash=$1 AND account_id=$2 AND expires_at>clock_timestamp()', [hash, account]);
    if (!session) return false;
    const digest = endpointHash(config, value.endpoint);
    await revokeWhere(tx, 'replace', [value.installation, digest]);
    await tx.query(`INSERT INTO push_subscription(account_id,installation_id,session_family,endpoint_hash,encrypted_subscription)
      VALUES ($1,$2,$3,$4,$5)`, [account, value.installation, session.family_id, digest,
      seal(config, JSON.stringify({ endpoint: value.endpoint, p256dh: value.p256dh, auth: value.auth }))]);
    return true;
  }).catch(denyConflict(false));
}

export async function unsubscribe(db: Database, account: string, token: string, installation: string) {
  if (!uuid.test(installation)) return false;
  return db.transaction(async tx => {
    if (!await lockSession(tx, account, hashToken(token))) return false;
    await revokeWhere(tx, 'owner', [installation, account]);
    return true;
  }).catch(denyConflict(false));
}

// Fixed statements only: no text is ever interpolated into SQL.
const revokeSql = (condition: 'replace' | 'owner' | 'id') => ({
  replace: `UPDATE push_subscription SET revoked_at=clock_timestamp(), encrypted_subscription=NULL
    WHERE revoked_at IS NULL AND (installation_id=$1 OR endpoint_hash=$2) RETURNING id`,
  owner: `UPDATE push_subscription SET revoked_at=clock_timestamp(), encrypted_subscription=NULL
    WHERE revoked_at IS NULL AND installation_id=$1 AND account_id=$2 RETURNING id`,
  id: `UPDATE push_subscription SET revoked_at=clock_timestamp(), encrypted_subscription=NULL
    WHERE revoked_at IS NULL AND id=$1 RETURNING id`
})[condition];

async function revokeWhere(tx: Queryable, condition: 'replace' | 'owner' | 'id', params: unknown[]) {
  const { rows } = await tx.query<{ id: string }>(revokeSql(condition), params);
  if (rows.length) {
    await tx.query(`UPDATE notification_delivery SET state='cancelled', lease_until=NULL
      WHERE subscription_id = ANY($1::uuid[]) AND state IN ('pending','sending')`, [rows.map(row => row.id)]);
  }
}

function vapid(config: PushConfig, endpoint: string, now: number) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = encode({ typ: 'JWT', alg: 'ES256' }) + '.' +
    encode({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.subject });
  const signature = sign('sha256', Buffer.from(unsigned), { key: config.signing, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${config.publicKey}`;
}

export type PushResult = { status: number; retryAfter?: number };
export type Transport = (endpoint: string, headers: Record<string, string>) => Promise<PushResult>;

// Resolve once, refuse internal addresses, connect to the checked address, never follow redirects.
export const httpsTransport: Transport = async (endpoint, headers) => {
  const url = new URL(endpoint);
  const addresses = await lookup(url.hostname, { all: true });
  const target = addresses.find(item => !internalAddress(item.address));
  if (!target || addresses.some(item => internalAddress(item.address))) return { status: 0 };
  return new Promise(resolve => {
    const req = request({
      host: target.address, servername: url.hostname, port: 443, path: url.pathname + url.search, method: 'POST',
      headers: { ...headers, Host: url.hostname, 'Content-Length': '0' }, timeout: 10000
    }, res => {
      const retry = Number(res.headers['retry-after']);
      res.resume();
      resolve({ status: res.statusCode ?? 0, retryAfter: Number.isFinite(retry) ? retry : undefined });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0 }));
    req.end();
  });
};

type Claimed = { notice_id: string; subscription_id: string; attempts: number; sealed: Buffer | null; allowed: boolean };

// Claim due deliveries with a lease, revalidate consent and session, send, then settle the row.
export async function deliverDue(db: Database, config: PushConfig, transport: Transport = httpsTransport, now = Date.now) {
  await db.query(`UPDATE notification_delivery SET state='pending', lease_until=NULL
    WHERE state='sending' AND lease_until < clock_timestamp()`);
  const claimed = await db.transaction(async tx => (await tx.query<Claimed>(`
    WITH due AS (
      SELECT notice_id, subscription_id FROM notification_delivery
      WHERE state='pending' AND next_attempt_at <= clock_timestamp()
      ORDER BY next_attempt_at LIMIT 20 FOR UPDATE SKIP LOCKED
    ), taken AS (
      UPDATE notification_delivery d SET state='sending', attempts=d.attempts+1,
        lease_until=clock_timestamp() + interval '60 seconds'
      FROM due WHERE d.notice_id=due.notice_id AND d.subscription_id=due.subscription_id
      RETURNING d.notice_id, d.subscription_id, d.attempts, d.account_id
    )
    SELECT t.notice_id, t.subscription_id, t.attempts, p.encrypted_subscription AS sealed,
      (p.revoked_at IS NULL AND f.limit_notices AND EXISTS (SELECT FROM session s WHERE s.family_id=p.session_family
        AND s.account_id=p.account_id AND s.expires_at > clock_timestamp())) AS allowed
    FROM taken t JOIN push_subscription p ON p.id=t.subscription_id
    JOIN notification_pref f ON f.account_id=t.account_id
  `)).rows);
  let sent = 0;
  for (const item of claimed) {
    const key = [item.notice_id, item.subscription_id];
    if (!item.allowed || !item.sealed) {
      await db.query(`UPDATE notification_delivery SET state='cancelled', lease_until=NULL
        WHERE notice_id=$1 AND subscription_id=$2 AND state='sending'`, key);
      continue;
    }
    const { endpoint } = JSON.parse(open(config, Buffer.from(item.sealed))) as { endpoint: string };
    // Revocation may have committed while this row was waiting: check again right before sending.
    const { rows: [still] } = await db.query(`SELECT 1 FROM notification_delivery d JOIN push_subscription p ON p.id=d.subscription_id
      WHERE d.notice_id=$1 AND d.subscription_id=$2 AND d.state='sending' AND p.revoked_at IS NULL`, key);
    if (!still || !allowedEndpoint(endpoint)) continue;
    const result = await transport(endpoint, { Authorization: vapid(config, endpoint, now()), TTL: '3600', Urgency: 'normal' })
      .catch(() => ({ status: 0 }) as PushResult);
    if (result.status >= 200 && result.status < 300) {
      sent++;
      await db.query(`UPDATE notification_delivery SET state='sent', lease_until=NULL
        WHERE notice_id=$1 AND subscription_id=$2 AND state='sending'`, key);
    } else if (result.status === 404 || result.status === 410) {
      await db.transaction(async tx => {
        await revokeWhere(tx, 'id', [item.subscription_id]);
        await tx.query(`UPDATE notification_delivery SET state='failed', lease_until=NULL
          WHERE notice_id=$1 AND subscription_id=$2`, key);
      });
    } else {
      const wait = Math.min(3600, Math.max(30, result.retryAfter ?? 30 * 2 ** item.attempts));
      await db.query(`UPDATE notification_delivery SET state=CASE WHEN attempts >= 5 THEN 'failed' ELSE 'pending' END,
        lease_until=NULL, next_attempt_at=clock_timestamp() + make_interval(secs => $3::int)
        WHERE notice_id=$1 AND subscription_id=$2 AND state='sending'`, [...key, wait]);
    }
  }
  return { claimed: claimed.length, sent };
}
