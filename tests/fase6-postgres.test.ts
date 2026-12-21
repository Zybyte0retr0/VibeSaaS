import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { recordAudit } from '../apps/web/src/audit.ts';
import { verifyChain } from '../apps/web/src/audit-chain.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { type Database } from '../apps/web/src/database.ts';
import { emergencyRevoke, expectedPhrase } from '../apps/web/src/emergency.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';
import { b64u, VirtualAuthenticator } from './support/virtual-authenticator.ts';

// Fase 6 em PostgreSQL descartável (opt-in, TALKBYTE_TEST_SOCKET): cadeia da trilha sob escrita concorrente de várias conexões, passkeys
// de ponta a ponta (CHECKs, UNIQUE, DELETE ... RETURNING) e revogação emergencial (casts uuid, ANY(uuid[]), travas). Banco próprio, apagado no fim.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';
const passphrase = 'test-only-passphrase';
const publicOrigin = 'https://talkbyte.example.test';
const rpId = 'talkbyte.example.test';

async function fresh() {
  const name = 'fase6_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, done: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

test('PostgreSQL: a cadeia da trilha aguenta escritas concorrentes de várias conexões', { skip, timeout: 120_000 }, async () => {
  const { db, done } = await fresh();
  try {
    // 8 escritores ao mesmo tempo (o pool tem 4 conexões e fila de 16), 60 eventos no total.
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (; next < 60;) await recordAudit(db, { action: 'login.success', actor: '22222222-2222-4222-8222-222222222222', targetKind: 'account', targetRef: String(next++) });
    }));
    const { rows: [stats] } = await db.query<{ n: number; distinct_seq: number; max_seq: string }>('SELECT count(*)::int AS n, count(DISTINCT chain_seq)::int AS distinct_seq, max(chain_seq)::text AS max_seq FROM audit_event');
    assert.deepEqual(stats, { n: 60, distinct_seq: 60, max_seq: '60' });
    const report = await verifyChain(db);
    assert(report.ok && report.checked === 60);
    await db.query("ALTER TABLE audit_event DISABLE TRIGGER audit_event_immutable");
    await db.query("UPDATE audit_event SET result = 'failed' WHERE chain_seq = 31");
    await db.query("ALTER TABLE audit_event ENABLE TRIGGER audit_event_immutable");
    const broken = await verifyChain(db);
    assert(!broken.ok && broken.broken.seq === 31 && broken.broken.reason === 'content' && broken.checked === 30);
  } finally { await done(); }
});

test('PostgreSQL: passkeys de ponta a ponta (registro, login, clonagem) e revogação emergencial', { skip, timeout: 180_000 }, async () => {
  const { db, done } = await fresh();
  const server = createTalkByteServer(db, publicOrigin, undefined, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  let sequence = 0;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: publicOrigin, Cookie: cookie, 'X-Forwarded-For': `203.0.113.${++sequence % 250}`, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  try {
    const registered = await send('POST', '/register', { name: 'Ana', email: 'ana@example.test', age: '1', password: passphrase, username: 'ana-dev' });
    const cookie = jar(registered);
    const { rows: [ana] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email = 'ana@example.test'");
    const device = new VirtualAuthenticator(rpId);
    const asked = await (await send('POST', '/settings/passkeys/options', { password: passphrase }, cookie)).json() as { challenge: string; user: { id: string } };
    device.handle = Buffer.from(asked.user.id, 'base64url');
    const made = device.create(asked.challenge, publicOrigin);
    const saved = await send('POST', '/settings/passkeys/register', { payload: JSON.stringify({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject, label: 'PG' }) }, cookie);
    assert.equal(saved.status, 200);
    const login = async (extra: Parameters<VirtualAuthenticator['get']>[2] = {}) => {
      const options = await (await send('POST', '/login/passkey/options')).json() as { challenge: string };
      return send('POST', '/login/passkey/verify', { payload: JSON.stringify(device.get(options.challenge, publicOrigin, { user: true, ...extra })) });
    };
    const entered = await login();
    assert.equal(entered.status, 200);
    assert.equal((await send('GET', '/settings', {}, jar(entered))).status, 200);
    const counter = device.counter;
    assert.equal((await login({ count: counter })).status, 401, 'clonagem');
    // Revogação emergencial com várias contas, dispositivos e passkeys.
    const dan = (await db.query<{ id: string }>("INSERT INTO account (email, name, password, username) VALUES ('dan@example.test','Dan','x','dan-dev') RETURNING id")).rows[0].id;
    await enableFactor(db, dan);
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan;
    const danToken = await createSession(db, dan, 'totp');
    const { rows: [ws] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id = $1', [ana.id]);
    await db.query("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, 'PC', $2)", [ws.id, hashToken('dev')]);
    await db.query("INSERT INTO device_pairing (token_hash, workspace_id) VALUES ($1, $2)", [hashToken('par'), ws.id]);
    await db.query("INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($1, $2, 'x', clock_timestamp() + interval '1 day')", [ana.id, hashToken('trust')]);
    const counts = await emergencyRevoke(db, dan, danToken, { account: ana.id, passkeys: true, phrase: expectedPhrase(ana.id) });
    assert.deepEqual(counts, { sessions: 2, trusted: 1, challenges: 0, devices: 1, pairings: 1, passkeys: 1 });
    assert.equal((await send('GET', '/settings', {}, cookie)).status, 401);
    const all = await emergencyRevoke(db, dan, danToken, { phrase: 'REVOGAR TODAS' });
    assert.equal(all.sessions, 0);
    assert.equal((await db.query('SELECT 1 FROM session WHERE token_hash = $1', [hashToken(danToken)])).rows.length, 1);
    assert((await verifyChain(db)).ok);
  } finally { delete process.env.TALKBYTE_PRIVACY_OFFICERS; server.closeAllConnections(); server.close(); await done(); }
  void b64u; void (undefined as unknown as Database);
});
