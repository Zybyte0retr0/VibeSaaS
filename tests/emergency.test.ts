import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hashToken } from '../apps/web/src/auth.ts';
import { newPairing, pairDevice, heartbeat } from '../apps/web/src/bridge.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { verifyChain } from '../apps/web/src/audit-chain.ts';
import { expectedPhrase } from '../apps/web/src/emergency.ts';
import { getIncident, openIncident, closeIncident } from '../apps/web/src/incidents.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';

// Revogação emergencial (migração 1049; emergency.ts): sessões, dispositivos lembrados, logins pendentes, dispositivos do Bridge e passkeys.
const passphrase = 'test-only-passphrase';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  const sign = async (name: string) => {
    const r = await send('POST', '/register', { name, email: `${name}@example.test`, age: '1', password: passphrase, username: `${name}-dev` });
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id = a.id WHERE a.email=$1', [`${name}@example.test`]);
    const cookie = jar(r);
    return { cookie, id: row.id, ws: row.ws, token: cookie.split('=')[1] };
  };
  const fresh = async (account: string) => {
    await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id = $1', [account]);
    return totpCode(db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account])).rows[0].secret, `totp:${account}`));
  };
  const enable = async (user: { id: string; cookie: string }) => {
    await send('POST', '/settings/2fa/start', { password: passphrase }, user.cookie);
    await send('POST', '/settings/2fa/confirm', { code: await fresh(user.id) }, user.cookie);
    // Equivale a entrar de novo com o código: a sessão passa a valer como aberta com fator forte (privileged.ts).
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [user.id]);
  };
  const count = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) q`, params)).rows[0].n;
  const close = async () => { delete process.env.TALKBYTE_PRIVACY_OFFICERS; server.closeAllConnections(); server.close(); await db.close(); };
  return { db, send, sign, fresh, enable, count, jar, close };
}

async function victim(db: Database, user: { id: string; ws: string; token: string }, tag: string) {
  await db.query("INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($1, $2, 'Chrome em Windows', clock_timestamp() + interval '10 days')", [user.id, hashToken('t' + tag)]);
  await db.query("INSERT INTO account_login_challenge (token_hash, account_id, expires_at) VALUES ($1, $2, clock_timestamp() + interval '4 minutes')", [hashToken('c' + tag), user.id]);
  await db.query("INSERT INTO account_passkey (account_id, credential_id, public_key, alg, label) VALUES ($1, $2, $3, -7, 'Chave')", [user.id, 'c'.repeat(43) + tag, 'p'.repeat(91)]);
  const pairing = await newPairing(db, user.ws, user.id, user.token, { password: passphrase });
  assert(pairing && pairing !== 'limit');
  const paired = await pairDevice(db, pairing.code, 'PC ' + tag);
  assert(paired && paired !== 'limit');
  assert(await newPairing(db, user.ws, user.id, user.token, { password: passphrase }), 'pareamento em aberto');
  return paired.token;
}

const form = (account: string, extra: Record<string, string> = {}) => ({ account, phrase: expectedPhrase(account || undefined), password: passphrase, ...extra });

test('uma conta: encerra sessões, apaga lembrados e logins pendentes, revoga o Bridge, mantém passkeys e as demais contas; trilha e incidente', { timeout: 120000 }, async () => {
  const { db, send, sign, fresh, enable, count, jar, close } = await setup();
  try {
    const dan = await sign('dan');
    const ana = await sign('ana');
    const beto = await sign('beto');
    await enable(dan);
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    const second = jar(await send('POST', '/login', { email: 'ana@example.test', password: passphrase }));
    const deviceToken = await victim(db, ana, '1');
    const betoDevice = await victim(db, beto, '2');
    const code = await openIncident(db, dan.id, dan.token, { title: 'Credencial exposta', summary: 'Credencial sintética exposta em teste.', category: 'credential_compromise', severity: 'high' });
    assert.equal((await send('GET', '/settings', {}, ana.cookie)).status, 200);
    assert.equal((await send('GET', '/settings/privacy/emergency', {}, ana.cookie)).status, 404, 'não responsável');
    assert.equal((await send('POST', '/settings/privacy/emergency', form(ana.id, { code: '000000' }), ana.cookie)).status, 404);
    const sessions = () => count('SELECT 1 FROM session WHERE account_id = $1', [ana.id]);
    assert.equal(await sessions(), 2);
    // Recusas: nada muda.
    const refused = async (fields: Record<string, string>, status: number, text?: RegExp) => {
      const response = await send('POST', '/settings/privacy/emergency', fields, dan.cookie);
      assert.equal(response.status, status);
      if (text) assert.match(await response.text(), text);
      assert.equal(await sessions(), 2);
      assert.equal(await count('SELECT 1 FROM account_trusted_device WHERE account_id = $1', [ana.id]), 1);
    };
    await refused(form(ana.id, { phrase: 'revogar' , code: await fresh(dan.id) }), 400, /frase de confirmação/);
    await refused(form(ana.id, { phrase: 'REVOGAR TODAS', code: await fresh(dan.id) }), 400, /frase de confirmação/);
    await refused(form(ana.id, { password: 'errada-errada', code: await fresh(dan.id) }), 403, /Senha incorreta/);
    await refused(form(ana.id, { code: '000000' }), 403, /Código inválido/);
    await refused(form('nao-e-uuid', { phrase: 'REVOGAR nao-e-uu', code: await fresh(dan.id) }), 400, /Identificador de conta inválido/);
    await refused(form('00000000-0000-4000-8000-000000000000', { code: await fresh(dan.id) }), 404, /Conta não encontrada/);
    await refused(form(ana.id, { passkeys: '1', incident: 'INC-2026-ZZZZZZZZ', code: await fresh(dan.id) }), 404, /Incidente em aberto/);
    assert.equal(await count('SELECT 1 FROM account_passkey WHERE account_id = $1', [ana.id]), 1, 'a recusa desfez tudo');
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action = 'emergency.revoke'"), 0);
    assert(await count("SELECT 1 FROM audit_event WHERE action = 'emergency.revoke_failure'") >= 6);
    // Execução.
    const done = await send('POST', '/settings/privacy/emergency', form(ana.id, { incident: code.toLowerCase(), code: await fresh(dan.id) }), dan.cookie);
    assert.equal(done.status, 200);
    const text = await done.text();
    assert.match(text, /Revogação concluída/);
    assert.match(text, /2 sessões encerradas, 1 dispositivos lembrados apagados, 1 logins pendentes cancelados, 1 dispositivos do Bridge revogados, 1 pareamentos em aberto apagados, 0 passkeys removidas/);
    assert.equal(await sessions(), 0);
    assert.equal((await send('GET', '/settings', {}, ana.cookie)).status, 401);
    assert.equal((await send('GET', '/settings', {}, second)).status, 401);
    assert.equal(await count('SELECT 1 FROM account_trusted_device WHERE account_id = $1', [ana.id]), 0);
    assert.equal(await count('SELECT 1 FROM account_login_challenge WHERE account_id = $1', [ana.id]), 0);
    assert.equal(await count('SELECT 1 FROM account_passkey WHERE account_id = $1', [ana.id]), 1, 'passkeys ficam sem a opção');
    assert.equal(await heartbeat(db, deviceToken), false, 'credencial do Bridge revogada');
    assert.equal(await count('SELECT 1 FROM device_pairing WHERE workspace_id = $1', [ana.ws]), 0);
    // Alerta persistente só para a conta atingida; quem entra de novo vê o aviso (LGPD seção 3, fase 7).
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id = $1 AND kind = 'emergency_revoke' AND seen_at IS NULL", [ana.id]), 1);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE kind = 'emergency_revoke' AND account_id <> $1", [ana.id]), 0, 'outras contas não recebem o alerta de uma conta');
    const reentered = jar(await send("POST", "/login", { email: "ana@example.test", password: passphrase }));
    assert.match(await (await send("GET", "/settings", {}, reentered)).text(), /revogação emergencial encerrou todas as sessões/);
    // O que é do Beto e do responsável não mudou.
    assert.equal((await send('GET', '/settings', {}, beto.cookie)).status, 200);
    assert.equal((await send('GET', '/settings', {}, dan.cookie)).status, 200, 'a sessão do responsável é mantida');
    assert.equal(await heartbeat(db, betoDevice), true);
    assert.equal(await count('SELECT 1 FROM account_trusted_device WHERE account_id = $1', [beto.id]), 1);
    // Trilha e linha do tempo do incidente.
    const { rows: [event] } = await db.query<{ actor_id: string; target_kind: string; target_ref: string; result: string; ip_prefix: string | null }>(
      "SELECT actor_id::text, target_kind, target_ref, result, ip_prefix FROM audit_event WHERE action = 'emergency.revoke'");
    assert.deepEqual({ ...event, ip_prefix: undefined }, { actor_id: dan.id, target_kind: 'account', target_ref: ana.id, result: 'ok', ip_prefix: undefined });
    const found = await getIncident(db, dan.id, dan.cookie.split('=')[1], code);
    const timeline = found?.events.find(item => item.action === 'revocation');
    assert.equal(timeline?.value, 'account');
    assert.match(timeline?.detail ?? '', /2 sessões, 1 dispositivos lembrados, 1 dispositivos do Bridge, 0 passkeys/);
    assert.doesNotMatch(JSON.stringify(found), /ana@example/);
    // Com a opção de passkeys, só desta conta.
    const again = await send('POST', '/settings/privacy/emergency', form(ana.id, { passkeys: '1', code: await fresh(dan.id) }), dan.cookie);
    assert.match(await again.text(), /1 passkeys removidas/);
    assert.equal(await count('SELECT 1 FROM account_passkey WHERE account_id = $1', [ana.id]), 0);
    // Incidente encerrado não recebe revogação e a revogação não acontece.
    await closeIncidentQuick(db, dan, code);
    const sessionB = jar(await send('POST', '/login', { email: 'beto@example.test', password: passphrase }));
    void sessionB;
    const before = await count('SELECT 1 FROM session WHERE account_id = $1', [beto.id]);
    const closed = await send('POST', '/settings/privacy/emergency', form(beto.id, { incident: code, code: await fresh(dan.id) }), dan.cookie);
    assert.equal(closed.status, 404);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id = $1', [beto.id]), before);
    // A cadeia da trilha segue íntegra.
    assert((await verifyChain(db)).ok);
  } finally { await close(); }
});

async function closeIncidentQuick(db: Database, dan: { id: string; token: string }, code: string) {
  const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM incident WHERE code = $1', [code]);
  await db.query("UPDATE incident SET containment = 'contained', risk_relevant = false, risk_assessed_at = now(), risk_assessed_by = $2, anpd_decision = 'dont_notify', anpd_reason = 'Sem risco relevante, teste.', anpd_decided_at = now(), holders_decision = 'dont_notify', holders_reason = 'Sem risco relevante, teste.', holders_decided_at = now() WHERE id = $1", [row.id, dan.id]);
  await closeIncident(db, dan.id, dan.token, code, { lessons: 'Lição sintética de teste do fechamento.' });
}

test('todas as contas: sessões, lembrados e Bridge de todos saem; só a sessão do responsável fica; passkeys não entram', { timeout: 120000 }, async () => {
  const { db, send, sign, fresh, enable, count, close } = await setup();
  try {
    const dan = await sign('dan');
    const ana = await sign('ana');
    const beto = await sign('beto');
    await enable(dan);
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    const a = await victim(db, ana, '1');
    const b = await victim(db, beto, '2');
    const wrong = await send('POST', '/settings/privacy/emergency', form('', { phrase: 'REVOGAR', code: await fresh(dan.id) }), dan.cookie);
    assert.equal(wrong.status, 400);
    const passkeys = await send('POST', '/settings/privacy/emergency', form('', { passkeys: '1', code: await fresh(dan.id) }), dan.cookie);
    assert.equal(passkeys.status, 400);
    assert.match(await passkeys.text(), /uma conta de cada vez/);
    assert.equal((await send('GET', '/settings', {}, ana.cookie)).status, 200);
    const done = await send('POST', '/settings/privacy/emergency', form('', { code: await fresh(dan.id) }), dan.cookie);
    assert.equal(done.status, 200);
    assert.match(await done.text(), /3 sessões encerradas|2 sessões encerradas/);
    assert.equal((await send('GET', '/settings', {}, ana.cookie)).status, 401);
    assert.equal((await send('GET', '/settings', {}, beto.cookie)).status, 401);
    assert.equal((await send('GET', '/settings', {}, dan.cookie)).status, 200);
    assert.equal(await count('SELECT 1 FROM account_trusted_device'), 0);
    assert.equal(await count('SELECT 1 FROM device WHERE revoked_at IS NULL'), 0);
    assert.equal(await count('SELECT 1 FROM device_pairing'), 0);
    assert.equal(await count('SELECT 1 FROM account_passkey'), 2);
    assert(a && b);
    const { rows: [event] } = await db.query<{ target_kind: string; target_ref: string | null }>("SELECT target_kind, target_ref FROM audit_event WHERE action = 'emergency.revoke'");
    assert.deepEqual(event, { target_kind: 'platform', target_ref: null });
  } finally { await close(); }
});

test('responsável sem 2FA ativa é barrado (403) e nada é revogado', { timeout: 60000 }, async () => {
  const { db, send, sign, count, close } = await setup();
  try {
    const dan = await sign('dan');
    const ana = await sign('ana');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    assert.equal((await send('GET', '/settings/privacy/emergency', {}, dan.cookie)).status, 403);
    assert.equal((await send('POST', '/settings/privacy/emergency', form(ana.id, { code: '000000' }), dan.cookie)).status, 403);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id = $1', [ana.id]), 1);
    void db;
  } finally { await close(); }
});

test('script de linha de comando: exige confirmação, revoga com a mesma lógica, registra na trilha e no incidente', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-emergency-'));
  const data = join(dir, 'db');
  try {
    const db = await openDatabase(data, { keyDir: dir });
    const a = (await db.query<{ id: string }>("INSERT INTO account (email, name, password, username) VALUES ('a@example.test','A','x','a-dev') RETURNING id")).rows[0].id;
    const b = (await db.query<{ id: string }>("INSERT INTO account (email, name, password, username) VALUES ('b@example.test','B','x','b-dev') RETURNING id")).rows[0].id;
    for (const id of [a, b]) {
      await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1, $2)', [hashToken('s' + id), id]);
      await db.query("INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($1, $2, 'x', clock_timestamp() + interval '1 day')", [id, hashToken('t' + id)]);
    }
    await db.query("INSERT INTO incident (code, title, summary, category, severity, detected_at, opened_by, anpd_due_at, holders_due_at) VALUES ('INC-2026-ABCD1234','Teste','Resumo sintético do teste.','other','low', now(), $1, now(), now())", [a]);
    await db.close();
    const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/emergency-revoke.mjs', ...args], { encoding: 'utf8', env: { ...process.env, TALKBYTE_DATA: data } });
    assert.equal(run('--account', a).status, 2, 'sem confirmação');
    assert.equal(run('--account', a, '--confirm', 'REVOGAR').status, 2);
    assert.equal(run('--all', '--account', a, '--confirm', 'REVOGAR TODAS').status, 2);
    assert.equal(run('--all', '--passkeys', '--confirm', 'REVOGAR TODAS').status, 2);
    assert.equal(run('--account', 'xx', '--confirm', 'REVOGAR xx').status, 2);
    const single = run('--account', a, '--confirm', expectedPhrase(a), '--incident', 'INC-2026-ABCD1234');
    assert.equal(single.status, 0, single.stderr);
    assert.match(single.stdout, /Revogação concluída: 1 sessões, 1 dispositivos lembrados, 0 dispositivos do Bridge, 0 passkeys/);
    const missing = run('--account', b, '--confirm', expectedPhrase(b), '--incident', 'INC-2026-ZZZZZZZZ');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Incidente em aberto/);
    const all = run('--all', '--confirm', 'REVOGAR TODAS');
    assert.equal(all.status, 0, all.stderr);
    const after = await openDatabase(data, { keyDir: dir });
    assert.equal((await after.query('SELECT 1 FROM session')).rows.length, 0);
    assert.equal((await after.query('SELECT 1 FROM account_trusted_device')).rows.length, 0);
    const { rows } = await after.query<{ target_kind: string; actor_id: string | null }>("SELECT target_kind, actor_id::text FROM audit_event WHERE action = 'emergency.revoke' ORDER BY id");
    assert.deepEqual(rows, [{ target_kind: 'account', actor_id: null }, { target_kind: 'platform', actor_id: null }]);
    assert.equal((await after.query("SELECT 1 FROM incident_event WHERE action = 'revocation' AND actor_id = '00000000-0000-0000-0000-000000000000'")).rows.length, 1);
    assert((await verifyChain(after)).ok);
    await after.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
