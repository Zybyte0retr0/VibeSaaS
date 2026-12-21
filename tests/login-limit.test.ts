import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { clearMisses, loginGate, loginKey, loginMissLimit, recordMiss, waitFor } from '../apps/web/src/login-limit.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';

// Limite de senhas erradas por conta, no banco (migração 1060; LGPD-050/051). Contas sintéticas.
const passphrase = 'test-only-passphrase';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

async function setup(existing?: Database) {
  const db = existing ?? await openDatabase();
  const server = createTalkByteServer(db, undefined, undefined, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  // Cada requisição vem de um IP diferente (proxy confiável): o limite por IP em memória não interfere no que se mede aqui.
  const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(base + path, {
    method: 'POST', redirect: 'manual', body: new URLSearchParams(fields),
    headers: { Origin: base, 'X-Forwarded-For': `198.51.${(++sequence >> 8) & 255}.${sequence & 255}`, Cookie: cookie, 'User-Agent': chrome, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie: jar(response), email, id: row.id };
  }
  const login = (email: string, password = passphrase, cookie = '') => post('/login', { email, password }, cookie);
  const misses = async (email: string) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM login_miss WHERE key_hash=$1', [loginKey(email)])).rows[0].n;
  const close = async () => { server.closeAllConnections(); server.close(); if (!existing) await db.close(); };
  return { db, post, register, login, misses, jar, close };
}

test('espera crescente: nada até o limite, 30 s no limite, dobra e para em 15 min', () => {
  assert.equal(waitFor(0), 0);
  assert.equal(waitFor(loginMissLimit - 1), 0);
  assert.equal(waitFor(loginMissLimit), 30);
  assert.equal(waitFor(loginMissLimit + 1), 60);
  assert.equal(waitFor(loginMissLimit + 3), 240);
  assert.equal(waitFor(loginMissLimit + 40), 900);
  assert.equal(loginKey(' ANA@Example.test '), loginKey('ana@example.test'), 'a chave normaliza o e-mail');
});

test('nome inexistente e existente recebem a mesma resposta e o mesmo contador, sem enumerar contas', { timeout: 120000 }, async () => {
  const { db, login, register, misses, close } = await setup();
  try {
    const ana = await register('Ana');
    const bodies = { real: new Set<string>(), ghost: new Set<string>() };
    const statuses = { real: new Set<number>(), ghost: new Set<number>() };
    for (let i = 0; i < loginMissLimit + 2; i++) {
      for (const [kind, email] of [['real', ana.email], ['ghost', 'fantasma@example.test']] as const) {
        const response = await login(email, 'senha-errada-1234');
        statuses[kind].add(response.status);
        bodies[kind].add(await response.text());
        assert.equal(response.headers.get('retry-after'), null, 'sem Retry-After: o tempo de espera não é revelado');
      }
    }
    assert.deepEqual([...statuses.real], [401]);
    assert.deepEqual([...statuses.ghost], [401]);
    assert.deepEqual([...bodies.real], [...bodies.ghost], 'o corpo é idêntico para a conta existente e a inexistente');
    // 10 erros contados; os 2 seguintes caíram na espera e não prolongam o bloqueio.
    assert.equal(await misses(ana.email), loginMissLimit);
    assert.equal(await misses('fantasma@example.test'), loginMissLimit);
    assert.equal((await loginGate(db, loginKey(ana.email))).blocked, true);
    assert.equal((await loginGate(db, loginKey('fantasma@example.test'))).blocked, true);
    // Conta inexistente nunca gera alerta (não há a quem avisar); a existente, um só.
    const alerts = await db.query<{ kind: string }>('SELECT kind FROM security_alert');
    assert.deepEqual(alerts.rows.map(row => row.kind), ['login_limit']);
    const audit = await db.query<{ action: string }>("SELECT action FROM audit_event WHERE action = 'login.limit'");
    assert.equal(audit.rows.length, 1);
  } finally { await close(); }
});

test('durante a espera nem a senha certa entra por aparelho desconhecido; passada a espera, entra e o contador zera', { timeout: 120000 }, async () => {
  const { db, login, register, misses, close } = await setup();
  try {
    const ana = await register('Ana');
    for (let i = 0; i < loginMissLimit; i++) assert.equal((await login(ana.email, 'senha-errada-1234')).status, 401);
    const before = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM session WHERE account_id = $1', [ana.id])).rows[0].n;
    const blocked = await login(ana.email);
    assert.equal(blocked.status, 401, 'senha certa, mas dentro da espera');
    assert.equal(blocked.headers.getSetCookie().length, 0, 'nenhuma sessão nem cookie');
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM session WHERE account_id = $1', [ana.id])).rows[0].n, before);
    assert.equal(await misses(ana.email), loginMissLimit, 'tentativa na espera não conta');
    // Só o dono da conta de outra pessoa não é afetado: outra conta entra normalmente.
    const beto = await register('Beto');
    assert.equal((await login(beto.email)).status, 303);
    // A espera passa (a última falha fica 2 minutos para trás): a senha certa entra e zera o contador.
    await db.query("UPDATE login_miss SET at = at - interval '2 minutes'");
    const ok = await login(ana.email);
    assert.equal(ok.status, 303);
    assert.equal(await misses(ana.email), 0);
    // Erros antigos saem da janela deslizante: 15 minutos depois ninguém espera.
    for (let i = 0; i < loginMissLimit; i++) await login(ana.email, 'senha-errada-1234');
    await db.query("UPDATE login_miss SET at = at - interval '16 minutes'");
    assert.equal((await login(ana.email)).status, 303);
  } finally { await close(); }
});

test('dispositivo lembrado (tb_td_) segue entrando durante a espera; sem o cookie, não', { timeout: 120000 }, async () => {
  const { db, post, login, register, jar, misses, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, ana.cookie)).status, 200);
    const secret = await db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [ana.id])).rows[0].secret, `totp:${ana.id}`);
    assert.equal((await post('/settings/2fa/confirm', { code: totpCode(secret) }, ana.cookie)).status, 200);
    // Primeiro login com código e "lembrar este dispositivo" gera o cookie.
    const first = await login(ana.email);
    assert.equal(first.headers.get('location'), '/login/code');
    await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id=$1', [ana.id]);
    const done = await post('/login/code', { code: totpCode(secret), remember: '1' }, jar(first));
    assert.equal(done.status, 303);
    const trusted = jar(done).split('; ').filter(item => item.includes('tb_td_')).join('; ');
    assert.match(trusted, /tb_td_/);
    for (let i = 0; i < loginMissLimit; i++) await login(ana.email, 'senha-errada-1234');
    assert.equal((await loginGate(db, loginKey(ana.email))).blocked, true);
    // Sem o cookie: resposta genérica, mesmo com a senha certa.
    assert.equal((await login(ana.email)).status, 401);
    // Com o cookie do dispositivo lembrado: entra (a senha segue obrigatória).
    const entered = await login(ana.email, passphrase, trusted);
    assert.equal(entered.status, 303);
    assert.match(jar(entered), /tb_session=/);
    assert.equal((await login(ana.email, 'senha-errada-1234', trusted)).status, 401, 'o dispositivo lembrado também precisa da senha certa');
    // A entrada do dispositivo lembrado não zera o contador de quem ataca.
    assert.equal(await misses(ana.email) >= loginMissLimit, true);
    // Cookie inventado (ou de outra conta: o nome deriva da conta) não vale.
    const forged = trusted.replace(/=[\w-]{43}/, '=' + 'A'.repeat(43));
    assert.equal((await login(ana.email, passphrase, forged)).status, 401);
  } finally { await close(); }
});

test('retenção apaga os contadores vencidos e mantém os recentes; a exclusão da conta apaga o contador do e-mail', { timeout: 120000 }, async () => {
  const { db, login, register, close } = await setup();
  try {
    const ana = await register('Ana');
    await login(ana.email, 'senha-errada-1234');
    await login('outra@example.test', 'senha-errada-1234');
    await db.query("UPDATE login_miss SET at = at - interval '3 days' WHERE key_hash = $1", [loginKey('outra@example.test')]);
    const report = await runRetention(db, {});
    assert.equal(report.login_miss, 1);
    assert.equal((await db.query('SELECT 1 FROM login_miss')).rows.length, 1);
    await db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 day' WHERE id = $1", [ana.id]);
    assert.equal((await eraseDueAccount(db, ana.id, false, true)).ok, true);
    assert.equal((await db.query('SELECT 1 FROM login_miss WHERE key_hash = $1', [loginKey(ana.email)])).rows.length, 0, 'o contador do e-mail some com a conta');
    await clearMisses(db, loginKey('outra@example.test'));
  } finally { await close(); }
});

test('concorrência no mesmo banco: erros simultâneos geram um único alerta e contam todos até o teto', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  try {
    const { rows: [account] } = await db.query<{ id: string }>("INSERT INTO account (email, name, password) VALUES ('c@example.test', 'C', 'x') RETURNING id");
    const key = loginKey('c@example.test');
    await Promise.all(Array.from({ length: 16 }, () => recordMiss(db, key, account.id, null)));
    assert.equal((await loginGate(db, key)).misses, 16);
    assert.equal((await db.query("SELECT 1 FROM security_alert WHERE kind = 'login_limit'")).rows.length, 1);
  } finally { await db.close(); }
});

const socket = process.env.TALKBYTE_TEST_SOCKET;
const user = process.env.TALKBYTE_AUDIT_USER ?? 'postgres';
const databaseName = 'lglim_' + randomUUID().replaceAll('-', '').slice(0, 12);
test('PostgreSQL: o contador é compartilhado entre processos (dois servidores no mesmo banco)', { skip: socket ? false : 'defina TALKBYTE_TEST_SOCKET', timeout: 120000 }, async () => {
  const admin = async (sql: string) => { const client = new Client({ host: socket, port: 5432, user, database: 'postgres', ssl: false }); await client.connect(); try { await client.query(sql); } finally { await client.end(); } };
  await admin(`CREATE DATABASE ${databaseName}`);
  const first = await openPostgres(socket!, databaseName, user);
  const second = await openPostgres(socket!, databaseName, user);
  try {
    const a = await setup(first);
    const b = await setup(second);
    try {
      const ana = await a.register('Ana');
      // Metade dos erros por um servidor, metade pelo outro.
      for (let i = 0; i < loginMissLimit; i++) assert.equal((await (i % 2 ? a : b).login(ana.email, 'senha-errada-1234')).status, 401);
      assert.equal((await loginGate(second, loginKey(ana.email))).blocked, true, 'o outro processo enxerga o mesmo contador');
      assert.equal((await a.login(ana.email)).status, 401);
      assert.equal((await b.login(ana.email)).status, 401);
      assert.equal((await first.query("SELECT 1 FROM security_alert WHERE kind = 'login_limit'")).rows.length, 1);
    } finally { await a.close(); await b.close(); }
  } finally {
    await first.close(); await second.close();
    await admin(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  }
});
