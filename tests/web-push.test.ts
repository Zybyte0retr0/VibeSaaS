import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, createPublicKey, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createSession } from '../apps/web/src/auth.ts';
import { AgentNotices } from '../apps/web/src/agent-notices.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import {
  allowedEndpoint, deliverDue, internalAddress, loadPushConfig, parseSubscription, subscribe, unsubscribe,
  type PushResult
} from '../apps/web/src/web-push.ts';

// Synthetic keys, endpoints and notices only. A3 marker must never reach a push request.
const marker = 'A3-MARCADOR-FICTICIO';

async function keys(folder: string) {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
  const path = join(folder, 'push-keys.json');
  await writeFile(path, JSON.stringify({ publicKey: publicKey.toString('base64url'), privateKey: jwk,
    storageKey: randomBytes(32).toString('base64url'), subject: 'mailto:ops@example.test' }), { mode: 0o600 });
  return { path, jwk };
}

async function fixture(db: Database) {
  const { rows: [row] } = await db.query<{ owner: string; device: string; connection: string }>(`
    WITH person AS (INSERT INTO account(name,email,password) VALUES ('Push',$1,'fixture') RETURNING id),
    space AS (INSERT INTO workspace(owner_id,name) SELECT id,'Push' FROM person RETURNING owner_id,id),
    machine AS (INSERT INTO device(name,token_hash,workspace_id) SELECT 'PC',$2,id FROM space RETURNING id)
    INSERT INTO agent_connection(owner_id,device_id,adapter_id,instance_label,model,version,contract_version,capabilities,auth_state,enabled)
    SELECT space.owner_id,machine.id,'codex','test','small','fixture',3,'["limit.read"]','ok',true FROM machine,space
    RETURNING owner_id AS owner, device_id AS device, id AS connection`, [randomUUID() + '@example.test', randomUUID()]);
  return { ...row, token: await createSession(db, row.owner) };
}

const sub = (endpoint = 'https://fcm.googleapis.com/fcm/send/' + randomUUID(), installation = randomUUID()) => ({
  installation, endpoint, p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22)
});

// A confirmed notice is created when a limited cycle reports available again.
async function notice(inbox: AgentNotices, device: string, connection: string, cycle: number, at: number) {
  const send = (state: string, time: number) => inbox.report(device, new URLSearchParams({ connection, state, cycle: String(cycle),
    observedAt: String(time), sequence: String(time) }), time);
  return await send('limited', at) && await send('available', at + 1);
}

test('A4 7/8: chaves, destinos permitidos e endereços internos', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-push-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  assert.equal(await loadPushConfig(undefined), undefined);
  assert.equal(await loadPushConfig(join(folder, 'missing.json')), undefined);
  await writeFile(join(folder, 'bad.json'), '{"publicKey":"x"}');
  assert.equal(await loadPushConfig(join(folder, 'bad.json')), undefined);
  assert.ok(await loadPushConfig((await keys(folder)).path));

  for (const endpoint of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://web.push.apple.com/QX', 'https://db5p.notify.windows.com/w/?token=1']) assert.ok(allowedEndpoint(endpoint), endpoint);
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://user:pw@fcm.googleapis.com/x',
    'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.test/x', 'https://metadata.google.internal/x', 'https://evil.test/x',
    'https://[::1]/x']) assert.ok(!allowedEndpoint(endpoint), endpoint);
  for (const address of ['127.0.0.1', '10.0.0.8', '172.20.1.1', '192.168.0.2', '169.254.169.254', '100.64.0.1', '::1',
    'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0']) assert.ok(internalAddress(address), address);
  for (const address of ['142.250.1.1', '2607:f8b0::1']) assert.ok(!internalAddress(address), address);
  assert.equal(parseSubscription(new URLSearchParams({ ...sub(), endpoint: 'https://evil.test/x' })), undefined);
  assert.ok(parseSubscription(new URLSearchParams(sub())));
});

test('A4 7–8/8: inscrição, troca de dono, logout, entrega sem conteúdo, 410, 429, queda e revogação', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-push-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const { path, jwk } = await keys(folder);
  const config = (await loadPushConfig(path))!;
  const db = await openDatabase();
  t.after(() => db.close());
  const inbox = new AgentNotices(db, new Set(['codex@fixture']));
  const a = await fixture(db);
  const b = await fixture(db);
  const now = Date.now();
  const calls: { endpoint: string; headers: Record<string, string> }[] = [];
  let reply: PushResult = { status: 201 };
  const transport = async (endpoint: string, headers: Record<string, string>) => {
    calls.push({ endpoint, headers });
    return reply;
  };
  const count = async (state: string) => Number((await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM notification_delivery WHERE state=$1', [state])).rows[0].n);

  await db.query('UPDATE agent_connection SET instance_label=$1', [marker]);
  // Without subscriptions nothing is queued and the room still works.
  assert(await notice(inbox, a.device, a.connection, 1, now - 100));
  assert.equal(await count('pending'), 0);

  const first = sub();
  assert.equal(await subscribe(db, config, a.owner, 'x'.repeat(43), first), false);
  assert(await subscribe(db, config, a.owner, a.token, first));
  const stored = (await db.query<{ blob: Buffer }>('SELECT encrypted_subscription AS blob FROM push_subscription')).rows[0].blob;
  assert.ok(!Buffer.from(stored).toString('latin1').includes('fcm.googleapis.com'), 'endpoint cifrado');

  assert(await notice(inbox, a.device, a.connection, 2, now - 90));
  assert.equal(await count('pending'), 1);
  const delivered = await deliverDue(db, config, transport);
  assert.deepEqual(delivered, { claimed: 1, sent: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, first.endpoint);
  assert.ok(!JSON.stringify(calls).includes(marker) && !JSON.stringify(calls).includes('small'), 'sem conteúdo privado');
  // The VAPID token verifies with the published key and targets the push service origin.
  const [, jwt, k] = calls[0].headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/)!;
  assert.equal(k, config.publicKey);
  const [head, body, signature] = jwt.split('.');
  const publicKey = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(head + '.' + body), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(body, 'base64url').toString()).aud, 'https://fcm.googleapis.com');

  // 429 waits for Retry-After; a crash while sending is recovered after the lease and delivered again.
  reply = { status: 429, retryAfter: 120 };
  assert(await notice(inbox, a.device, a.connection, 3, now - 80));
  await deliverDue(db, config, transport);
  const { rows: [waiting] } = await db.query<{ state: string; wait: number }>(`
    SELECT state, extract(epoch FROM next_attempt_at - clock_timestamp())::int AS wait FROM notification_delivery WHERE state='pending'`);
  assert.equal(waiting.state, 'pending');
  assert.ok(waiting.wait > 100 && waiting.wait <= 120);
  await db.query(`UPDATE notification_delivery SET state='sending', lease_until=clock_timestamp() - interval '1 second',
    next_attempt_at=clock_timestamp() WHERE state='pending'`);
  reply = { status: 201 };
  assert.equal((await deliverDue(db, config, transport)).sent, 1);

  // 410 discards the subscription; nothing else is sent to it.
  reply = { status: 410 };
  assert(await notice(inbox, a.device, a.connection, 4, now - 70));
  await deliverDue(db, config, transport);
  assert.equal((await db.query('SELECT 1 FROM push_subscription WHERE revoked_at IS NULL')).rows.length, 0);
  assert(await notice(inbox, a.device, a.connection, 5, now - 60));
  const before = calls.length;
  await deliverDue(db, config, transport);
  assert.equal(calls.length, before);

  // Same installation re-subscribed by another account replaces the old owner.
  reply = { status: 201 };
  const shared = sub();
  assert(await subscribe(db, config, a.owner, a.token, shared));
  assert(await subscribe(db, config, b.owner, b.token, { ...shared, endpoint: 'https://fcm.googleapis.com/fcm/send/' + randomUUID() }));
  const active = (await db.query<{ account_id: string }>('SELECT account_id FROM push_subscription WHERE revoked_at IS NULL')).rows;
  assert.deepEqual(active.map(row => row.account_id), [b.owner]);
  assert(await notice(inbox, a.device, a.connection, 6, now - 50));
  assert.equal(await count('pending'), 0, 'a conta antiga não recebe no aparelho do novo dono');

  // Revocation while a delivery waits: it is cancelled and never sent.
  assert(await notice(inbox, b.device, b.connection, 1, now - 40));
  assert.equal(await count('pending'), 1);
  assert(await unsubscribe(db, b.owner, b.token, shared.installation));
  const sentBefore = calls.length;
  await deliverDue(db, config, transport);
  assert.equal(calls.length, sentBefore);
  assert.equal(await count('pending'), 0);

  // Turning the account preference off cancels pending deliveries at send time.
  const again = sub();
  assert(await subscribe(db, config, b.owner, b.token, again));
  assert(await notice(inbox, b.device, b.connection, 2, now - 30));
  await db.query('UPDATE notification_pref SET limit_notices=false WHERE account_id=$1', [b.owner]);
  await deliverDue(db, config, transport);
  assert.equal(calls.length, sentBefore);

  // Logout removes the session family and its subscription with it.
  await db.query('UPDATE notification_pref SET limit_notices=true WHERE account_id=$1', [b.owner]);
  await db.query('DELETE FROM session WHERE account_id=$1', [b.owner]);
  assert.equal((await db.query('SELECT 1 FROM push_subscription WHERE account_id=$1 AND revoked_at IS NULL', [b.owner])).rows.length, 0);
});

test('A4 7/8: rotas de push exigem configuração, sessão, origem e escopo', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-push-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const config = (await loadPushConfig((await keys(folder)).path))!;
  for (const push of [undefined, config]) {
    const db = await openDatabase();
    const server = createTalkByteServer(db, undefined, undefined, undefined, undefined, push, async () => ({ status: 201 }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    try {
      const register = await fetch(origin + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'Push', email: 'push@example.test',
        password: 'test-only-passphrase' }) });
      const cookie = register.headers.get('set-cookie')!.split(';')[0];
      const page = await (await fetch(origin + '/notices', { headers: { Cookie: cookie } })).text();
      const scope = page.match(/data-notice-scope="([^"]+)"/)![1];
      const config = await fetch(origin + '/api/push/config', { headers: { Cookie: cookie, 'X-Notification-Scope': scope } });
      if (!push) {
        assert.equal(config.status, 404);
        continue;
      }
      assert.deepEqual(await config.json(), { publicKey: push.publicKey });
      const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) => fetch(origin + path, {
        method: 'POST', body: new URLSearchParams(fields), headers: { Origin: origin, Cookie: cookie,
          'Content-Type': 'application/x-www-form-urlencoded', 'X-Notification-Scope': scope, ...headers } });
      assert.equal((await post('/api/push/subscribe', sub(), { Origin: 'https://evil.test' })).status, 403);
      assert.equal((await post('/api/push/subscribe', sub(), { 'X-Notification-Scope': 'outro' })).status, 403);
      assert.equal((await post('/api/push/subscribe', { ...sub(), endpoint: 'https://10.0.0.1/x' })).status, 400);
      const value = sub();
      assert.equal((await post('/api/push/subscribe', value)).status, 204);
      assert.equal((await post('/api/push/unsubscribe', { installation: value.installation })).status, 204);
      assert.equal((await fetch(origin + '/api/push/config')).status, 401);
    } finally {
      server.close();
      await db.close();
    }
  }
});
