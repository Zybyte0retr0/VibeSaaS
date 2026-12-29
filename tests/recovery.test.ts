import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { lockAccountSessions } from '../apps/web/src/access-lock.ts';
import { createPasswordSession, hashToken } from '../apps/web/src/auth.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { insertAccount } from '../apps/web/src/identity.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { exportLedger, reapplyDeletions } from '../apps/web/src/lifecycle.ts';
import { requireActiveFactor } from '../apps/web/src/privileged.ts';
import { cancelRecovery, isKeyShape, issueOperatorCode, normalizeKey, recoverAccount } from '../apps/web/src/recovery.ts';
import { revokeCredentials } from '../apps/web/src/revocation.ts';
import { notMe } from '../apps/web/src/security-alerts.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { changePassword, confirmTwoFactor, startTwoFactor, totpCode } from '../apps/web/src/two-factor.ts';

// Recuperação de conta sem e-mail (migração 1079). Só contas sintéticas.
const passphrase = 'test-only-passphrase';
const fresh = 'outra-frase-de-teste';
const refusal = /Não foi possível recuperar com esses dados/;
const keyIn = (html: string) => /<code id="recovery-key"[^>]*>([0-9A-Z-]+)<\/code>/.exec(html)?.[1];

// Com TALKBYTE_TEST_SOCKET o mesmo arquivo roda em PostgreSQL descartável, um banco por teste.
const socket = process.env.TALKBYTE_TEST_SOCKET;
async function openTestDatabase() {
  if (!socket) return { db: await openDatabase(), drop: async () => {} };
  const name = 'recovery_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket, name, 'postgres');
  return { db, drop: async () => { await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

async function setup() {
  const { db, drop } = await openTestDatabase();
  const server = createTalkByteServer(db, undefined, undefined, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  let client = 0;
  // Cada pedido usa um endereço de cliente diferente (proxy declarado), salvo quando o teste fixa um.
  const post = async (path: string, fields: Record<string, string>, cookie = '', ip = `198.51.${(++client >> 8) & 255}.${client & 255}`) => {
    const response = await fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
      headers: { Origin: origin, Cookie: cookie, Accept: 'text/html', 'X-Forwarded-For': ip, 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    return { status: response.status, text: await response.text(), location: response.headers.get('location'),
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '', headers: response.headers };
  };
  const get = async (path: string, cookie: string) => {
    const response = await fetch(origin + path, { headers: { Cookie: cookie, Accept: 'text/html' }, redirect: 'manual' });
    return { status: response.status, text: await response.text() };
  };
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`, username = `${name.toLowerCase()}-dev`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username, visible: '1' });
    assert.equal(response.status, 200);
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie: response.cookie, token: response.cookie.split('=')[1], email, username, key: keyIn(response.text)!, page: response.text, ...row };
  }
  const login = async (email: string, password = passphrase) => (await post('/login', { email, password })).cookie;
  const recover = (identifier: string, key: string, password = fresh, ip?: string) =>
    post('/recover', { identifier, key, password, confirm: password }, '', ip);
  const count = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows.length;
  return { db, post, get, register, login, recover, count, close: async () => { server.close(); server.closeAllConnections(); await db.close(); await drop(); } };
}

async function enableTwoFactor(db: Database, id: string, token: string) {
  const started = await startTwoFactor(db, id, token, 'x');
  assert(started.ok);
  assert((await confirmTwoFactor(db, id, token, totpCode(started.secret))).ok);
  return async () => { await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id = $1', [id]); return totpCode(started.secret); };
}

test('cadastro: chave mostrada uma vez, só o hash no banco, confirmação e download', async () => {
  const app = await setup();
  try {
    const ana = await app.register('Ana');
    assert.match(ana.key, /^(?:[0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.ok(isKeyShape(ana.key));
    assert.equal(normalizeKey(' o0il-1 '), '00111');
    const { rows: [row] } = await app.db.query<Record<string, unknown>>('SELECT * FROM account_recovery_key');
    assert.ok(!JSON.stringify(row).includes(normalizeKey(ana.key)) && !JSON.stringify(row).includes(ana.key));
    assert.equal(row.confirmed_at, null);
    assert.ok(!(await app.get('/settings', ana.cookie)).text.includes(ana.key), 'a chave não volta a aparecer');
    assert.match((await app.get('/settings', ana.cookie)).text, /Chave não confirmada/);

    const file = await app.post('/settings/recovery/download', { key: ana.key }, ana.cookie);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-disposition')!, /attachment/);
    assert.ok(file.text.includes(ana.key));
    assert.equal((await app.post('/settings/recovery/download', { key: '<script>' }, ana.cookie)).status, 400);

    const id = /name="id" value="([0-9a-f-]{36})"/.exec(ana.page)![1];
    assert.equal((await app.post('/settings/recovery/confirm', { id, next: 'home' }, ana.cookie)).status, 400, 'sem marcar "guardei"');
    const done = await app.post('/settings/recovery/confirm', { id, saved: 'on', next: 'home' }, ana.cookie);
    assert.deepEqual([done.status, done.location], [303, '/']);
    assert.match((await app.get('/settings', ana.cookie)).text, /Chave ativa/);
    assert.match((await app.get('/login', '')).text, /href="\/recover"/);
  } finally { await app.close(); }
});

test('recuperação: senha nova, 2FA e passkeys fora, tudo encerrado, chave usada não volta; privilégios bloqueados', async () => {
  const app = await setup();
  try {
    const { db } = app;
    const ana = await app.register('Ana');
    await enableTwoFactor(db, ana.id, ana.token);
    const other = 'tb_session=' + randomBytes(32).toString('base64url');
    await db.query("INSERT INTO session (token_hash, account_id, auth_method) VALUES ($1,$2,'totp')", [hashToken(other.split('=')[1]), ana.id]);
    await db.query(`INSERT INTO account_passkey (account_id, credential_id, public_key, alg, label) VALUES ($1,$2,$3,-7,'PK')`, [ana.id, 'c'.repeat(30), 'p'.repeat(60)]);
    await db.query("INSERT INTO device (workspace_id, name, token_hash) VALUES ($1,'PC',$2)", [ana.ws, hashToken('fixture')]);
    await db.query("INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($1,$2,'x', now() + interval '1 day')", [ana.id, hashToken('t')]);
    await db.query("INSERT INTO invitation (workspace_id, creator_id, role, token_hash) VALUES ($1,$2,'administrator',$3)", [ana.ws, ana.id, hashToken('inv')]);
    await requireActiveFactor(db, ana.id, 'officer', other.split('=')[1]);
    const backup = (await db.query<Record<string, unknown>>('SELECT * FROM account_recovery_key')).rows[0];

    const done = await app.recover(ana.username, ana.key.toLowerCase().replaceAll('-', ' '));
    assert.equal(done.status, 200, done.text);
    const next = keyIn(done.text)!;
    assert.ok(next && next !== ana.key);
    for (const table of ['account_totp', 'account_recovery_code', 'account_passkey', 'account_trusted_device', 'account_recovery_pending']) {
      assert.equal(await app.count(`SELECT 1 FROM ${table} WHERE account_id = $1`, [ana.id]), 0, table);
    }
    assert.equal(await app.count('SELECT 1 FROM device WHERE revoked_at IS NULL'), 0);
    assert.equal(await app.count('SELECT 1 FROM invitation WHERE revoked_at IS NULL'), 0);
    assert.equal(await app.count('SELECT 1 FROM session WHERE account_id = $1', [ana.id]), 1, 'só a sessão nova');
    assert.equal((await app.get('/settings', ana.cookie)).status, 401);
    assert.equal((await app.get('/settings', other)).status, 401);
    assert.equal(await app.count("SELECT 1 FROM security_alert WHERE account_id = $1 AND kind = 'recovery_used'", [ana.id]), 1);
    const audit = JSON.stringify((await db.query("SELECT * FROM audit_event WHERE action = 'recovery.used'")).rows);
    assert.ok(audit.includes(ana.id) && !audit.includes(normalizeKey(next)));
    assert.equal(await app.login(ana.email), '', 'a senha antiga não vale');
    assert.ok(await app.login(ana.email, fresh));
    // A sessão nova não tem fator forte: responsável/moderador seguem bloqueados até um segundo fator novo.
    await assert.rejects(requireActiveFactor(db, ana.id, 'officer', done.cookie.split('=')[1]), /verificação em duas etapas/);
    await assert.rejects(requireActiveFactor(db, ana.id, 'moderator', done.cookie.split('=')[1]));
    assert.match((await app.recover(ana.email, ana.key)).text, refusal);
    await enableTwoFactor(db, ana.id, done.cookie.split('=')[1]);

    // Backup antigo restaurado com a chave já usada: reaplicar o registro de exclusões a apaga de novo.
    assert.match((await exportLedger(db)).text, new RegExp(`"recovery_key","ref":"${backup.id as string}"`));
    await db.query('DELETE FROM account_recovery_key WHERE account_id = $1', [ana.id]);
    await db.query('INSERT INTO account_recovery_key (id, account_id, salt, key_hash) VALUES ($1,$2,$3,$4)', [backup.id, ana.id, backup.salt, backup.key_hash]);
    await reapplyDeletions(db, { all: true });
    assert.match((await app.recover(ana.email, ana.key, 'mais-uma-frase-de-teste')).text, refusal);
    assert.equal(await app.count('SELECT 1 FROM account_recovery_key WHERE account_id = $1', [ana.id]), 0);
  } finally { await app.close(); }
});

test('recusa igual para conta inexistente, sem chave e chave errada; regras de senha e limites de taxa', async () => {
  const app = await setup();
  try {
    const ana = await app.register('Ana');
    const bia = await app.register('Bia');
    await app.db.query('DELETE FROM account_recovery_key WHERE account_id = $1', [bia.id]);
    const wrong = '0'.repeat(28);
    const answers = [await app.recover('ninguem@example.test', ana.key), await app.recover(bia.email, wrong), await app.recover(ana.email, wrong), await app.recover(ana.email, 'curta')];
    // A tela repete só o que a pessoa digitou no campo de identificação.
    const bare = (text: string) => text.replace(/name="identifier"[^>]*>/, '');
    for (const answer of answers) assert.deepEqual([answer.status, bare(answer.text)], [answers[0].status, bare(answers[0].text)]);
    assert.equal(answers[0].status, 400);
    assert.match(answers[0].text, refusal);
    assert.match((await app.recover(ana.email, ana.key, 'curta')).text, /de 12 a 128/);
    assert.match((await app.post('/recover', { identifier: ana.email, key: ana.key, password: fresh, confirm: passphrase }, '')).text, /não confere/);

    // Um terceiro, de outro endereço, gasta o limite dele; o dono entra normalmente do próprio endereço.
    for (let i = 0; i < 5; i++) assert.equal((await app.recover(ana.email, wrong, fresh, '203.0.113.9')).status, 400);
    assert.equal((await app.recover(ana.email, wrong, fresh, '203.0.113.9')).status, 429);
    for (let i = 0; i < 10; i++) await app.recover(`conta${i}@example.test`, wrong, fresh, '203.0.113.77');
    assert.equal((await app.recover('outra@example.test', wrong, fresh, '203.0.113.77')).status, 429, 'limite por endereço');
    assert.equal((await app.recover(ana.email, ana.key, 'frase-nova-do-dono', '192.0.2.1')).status, 200);
  } finally { await app.close(); }
});

test('criar e trocar: chave antiga na hora; sem ela, 7 dias com aviso e cancelamento; 2FA e celular', async () => {
  const app = await setup();
  try {
    const { db } = app;
    const ana = await app.register('Ana');
    // A própria sessão do cadastro troca a chave não confirmada na hora.
    const redo = await app.post('/settings/recovery', { password: passphrase }, ana.cookie);
    assert.ok(keyIn(redo.text) && !redo.text.includes('só passa a valer em'));
    const second = await app.login(ana.email);
    // Outra sessão (quem só tem a senha): pedido em espera; a chave atual continua valendo.
    assert.equal((await app.post('/settings/recovery', { password: 'senha-errada-123' }, second)).status, 403);
    assert.equal((await app.post('/settings/recovery', { password: passphrase, old: '0'.repeat(28) }, second)).status, 403);
    const asked = await app.post('/settings/recovery', { password: passphrase }, second);
    assert.match(asked.text, /só passa a valer em/);
    const pending = keyIn(asked.text)!;
    assert.equal((await app.post('/settings/recovery', { password: passphrase }, second)).status, 409);
    assert.match((await app.get('/settings', ana.cookie)).text, /Foi pedida uma nova chave[\s\S]*Não fui eu/);
    assert.match((await app.recover(ana.email, pending)).text, refusal, 'ainda em espera');
    // "Não fui eu" cancela e encerra quem pediu.
    const no = await app.post('/settings/recovery/cancel', { notme: '1' }, ana.cookie);
    assert.equal(no.status, 303);
    assert.equal(await app.count('SELECT 1 FROM account_recovery_pending'), 0);
    assert.equal((await app.get('/settings', second)).status, 401);

    // Com a chave atual a troca vale na hora, de qualquer sessão.
    const third = await app.login(ana.email);
    const swapped = await app.post('/settings/recovery', { password: passphrase, old: keyIn(redo.text)! }, third);
    const current = keyIn(swapped.text)!;
    assert.ok(current && !swapped.text.includes('só passa a valer em'));

    // Conta sem chave: mesma espera. Depois dela a chave nova vale e a sessão antiga não a cancela mais.
    await db.query('DELETE FROM account_recovery_key WHERE account_id = $1', [ana.id]);
    const late = keyIn((await app.post('/settings/recovery', { password: passphrase }, third)).text)!;
    await db.query("UPDATE account_recovery_pending SET ready_at = clock_timestamp() - interval '1 second'");
    assert.doesNotMatch((await app.get('/settings', third)).text, /Recuperação de conta em espera/);
    assert.match((await app.get('/settings', third)).text, /Chave ativa/);
    assert.equal((await app.recover(ana.email, late)).status, 200);

    // Troca de senha derruba o pedido em espera.
    const bia = await app.register('Bia');
    const stranger = await app.login(bia.email);
    await app.post('/settings/recovery', { password: passphrase }, stranger);
    assert.equal((await app.post('/settings/password', { current: passphrase, password: fresh, confirm: fresh }, bia.cookie)).status, 200);
    assert.equal(await app.count('SELECT 1 FROM account_recovery_pending WHERE account_id = $1', [bia.id]), 0);

    // 2FA: exige o código.
    const caio = await app.register('Caio');
    const code = await enableTwoFactor(db, caio.id, caio.token);
    assert.equal((await app.post('/settings/recovery', { password: passphrase, old: caio.key }, caio.cookie)).status, 403);
    assert.equal((await app.post('/settings/recovery', { password: passphrase, old: caio.key, code: '000000' }, caio.cookie)).status, 403);
    assert.equal((await app.post('/settings/recovery', { password: passphrase, old: caio.key, code: await code() }, caio.cookie)).status, 200);

    // Celular ligado nunca cria nem troca.
    const { rows: [phone] } = await db.query<{ id: string }>("INSERT INTO device_phone (owner_id, phone_hash, label) VALUES ($1,$2,'cel') RETURNING id", [bia.id, hashToken('p')]);
    await db.query('INSERT INTO device_phone_session (family, phone_id) SELECT family, $2::uuid FROM session WHERE token_hash = $1', [hashToken(bia.token), phone.id]);
    const before = JSON.stringify((await db.query('SELECT * FROM account_recovery_key WHERE account_id = $1', [bia.id])).rows);
    const refused = await app.post('/settings/recovery', { password: fresh }, bia.cookie);
    assert.ok([401, 403].includes(refused.status), String(refused.status));
    assert.equal(JSON.stringify((await db.query('SELECT * FROM account_recovery_key WHERE account_id = $1', [bia.id])).rows), before);
  } finally { await app.close(); }
});

test('código do responsável: só conta sem chave, espera, aviso, cancelamento, validade e uso único', async () => {
  const app = await setup();
  try {
    const { db } = app;
    const ana = await app.register('Ana');
    await db.query('UPDATE account_recovery_key SET confirmed_at = now()');
    await assert.rejects(issueOperatorCode(db, { account: ana.id, reason: 'senha-esquecida' }), /tem chave/);
    await db.query('DELETE FROM account_recovery_key');
    await assert.rejects(issueOperatorCode(db, { account: ana.id, reason: 'porque sim' }), /Motivo/);
    await assert.rejects(issueOperatorCode(db, { account: ana.id, reason: 'outro', waitHours: 0 }), /espera/);
    const first = await issueOperatorCode(db, { account: ana.id, reason: '2fa-de-terceiro' });
    const hours = (first.ready.getTime() - Date.now()) / 3_600_000;
    assert.ok(hours > 71.9 && hours <= 72.1);
    assert.match((await app.recover(ana.email, first.code)).text, refusal, 'antes da espera');
    assert.match((await app.get('/settings', ana.cookie)).text, /emitiu um código de recuperação[\s\S]*Não fui eu/);
    assert.equal(await app.count("SELECT 1 FROM audit_event WHERE action = 'recovery_operator.unknown_twofactor' AND target_ref = $1", [ana.id]), 1);
    assert.equal((await app.post('/settings/recovery/cancel', { notme: '1' }, ana.cookie)).status, 303);
    const ready = () => db.query("UPDATE account_recovery_pending SET ready_at = clock_timestamp() - interval '1 second' WHERE kind = 'operator'");
    await ready();
    assert.match((await app.recover(ana.email, first.code)).text, refusal, 'cancelado');

    const expired = await issueOperatorCode(db, { account: ana.id, reason: 'outro' });
    await db.query("UPDATE account_recovery_pending SET ready_at = now() - interval '2 days', expires_at = now() - interval '1 second'");
    assert.match((await app.recover(ana.email, expired.code)).text, refusal, 'vencido');

    const good = await issueOperatorCode(db, { account: ana.id, reason: 'aparelho-perdido' });
    await ready();
    const done = await app.recover(ana.email, good.code);
    assert.equal(done.status, 200);
    assert.ok(keyIn(done.text));
    assert.equal(await app.count('SELECT 1 FROM account_recovery_pending'), 0);
    assert.equal(await app.count("SELECT 1 FROM audit_event WHERE action = 'recovery.operator_used'"), 1);
    assert.match((await app.recover(ana.email, good.code, passphrase)).text, refusal, 'uso único');
  } finally { await app.close(); }
});

test('exportação sem segredo e exclusão da conta', async () => {
  const app = await setup();
  try {
    const ana = await app.register('Ana');
    let out = '';
    for await (const chunk of exportChunks(app.db, ana.id, { only: ['recovery'] })) out += chunk;
    const [row] = (JSON.parse(out) as { recovery: Record<string, unknown>[] }).recovery;
    assert.equal(row.kind, 'key');
    assert.ok(!('key_hash' in row) && !('salt' in row));
    await app.db.query("UPDATE account SET deletion_requested_at = now() - interval '8 days', deletion_due_at = now() - interval '1 day' WHERE id = $1", [ana.id]);
    await app.db.query('DELETE FROM workspace WHERE owner_id <> $1', [ana.id]);
    assert.ok((await eraseDueAccount(app.db, ana.id)).ok);
    assert.equal(await app.count('SELECT 1 FROM account_recovery_key'), 0);
    assert.match((await app.recover(ana.email, ana.key)).text, refusal);
  } finally { await app.close(); }
});

test('corridas: dois usos da mesma chave, troca de senha e login junto com a recuperação', async () => {
  const app = await setup();
  try {
    const { db } = app;
    const ana = await app.register('Ana');
    let key = ana.key;
    const twice = await Promise.all([recoverAccount(db, ana.email, key, fresh), recoverAccount(db, ana.email, key, 'terceira-frase-de-teste')]);
    assert.equal(twice.filter(item => item.ok).length, 1);
    assert.equal(await app.count('SELECT 1 FROM session WHERE account_id = $1', [ana.id]), 1);

    for (let round = 0; round < 3; round++) {
      const winner = twice.find(item => item.ok)!;
      assert(winner.ok);
      const bia = await app.register(`Bia${round}`);
      key = bia.key;
      const { rows: [{ password: stored }] } = await db.query<{ password: string }>('SELECT password FROM account WHERE id = $1', [bia.id]);
      const [recovered, changed, entered] = await Promise.all([
        recoverAccount(db, bia.email, key, fresh),
        changePassword(db, bia.id, bia.token, 'senha-do-invasor-teste', ''),
        createPasswordSession(db, bia.id, 'password', stored).catch(() => undefined)
      ]);
      assert(recovered.ok, 'quem tem a chave vence em qualquer ordem');
      assert.ok(changed.ok || changed.reason === 'session');
      assert.equal(await app.count('SELECT 1 FROM session WHERE account_id = $1', [bia.id]), 1, `rodada ${round}: ${Boolean(entered)}`);
      assert.equal(await createPasswordSession(db, bia.id, 'password', stored), undefined);
      assert.ok(await app.login(bia.email, fresh));
    }
    // Duas sessões cancelando ao mesmo tempo com "Não fui eu": sem impasse; a que perde a corrida já foi encerrada.
    const { rows: [{ id }] } = await db.query<{ id: string }>("SELECT id::text FROM account WHERE username = 'bia0-dev'");
    const tokens = await Promise.all([1, 2].map(async () => (await app.login('bia0@example.test', fresh)).split('=')[1]));
    const both = await Promise.all(tokens.map(token => cancelRecovery(db, id, token, true)));
    assert.ok(both.some(Boolean));
    assert.ok(await app.count('SELECT 1 FROM session WHERE account_id = $1', [id]) <= 1);
  } finally { await app.close(); }
});

// Quem encerra sessões trava as da conta e, mais tarde, confere de novo (revocation.ts). Um login no meio cria uma sessão que o outro lado
// trava primeiro: sem a trava por conta, um esperava pelo outro e o PostgreSQL cancelava um dos dois.
test('sem impasse: login entre as duas travas da troca de senha, junto com a recuperação', { skip: !socket }, async () => {
  const app = await setup();
  try {
    const { db } = app;
    const ana = await app.register('Ana');
    let recovering: ReturnType<typeof recoverAccount> | undefined;
    await db.transaction(async tx => {
      assert.ok(await lockAccountSessions(tx, ana.id, hashToken(ana.token)));
      // Primeira na ordem das travas (token_hash).
      await db.query(`INSERT INTO session (token_hash, account_id, expires_at) VALUES ($1, $2, clock_timestamp() + interval '1 hour')`, ['0'.repeat(64), ana.id]);
      recovering = recoverAccount(db, ana.email, ana.key, fresh);
      recovering.catch(() => {});
      for (let waiting = 0, tries = 0; !waiting; tries++) {
        assert.ok(tries < 200, 'a recuperação deveria estar esperando');
        await new Promise(done => setTimeout(done, 25));
        waiting = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n;
      }
      await revokeCredentials(tx, { account: ana.id, keep: hashToken(ana.token), passkeys: false });
    });
    assert.ok((await recovering!).ok);
    assert.equal(await app.count('SELECT 1 FROM session WHERE account_id = $1', [ana.id]), 1);
  } finally { await app.close(); }
});

test('sem impasse: "Não fui eu" em duas sessões ao mesmo tempo', { skip: !socket }, async () => {
  const app = await setup();
  try {
    const { db } = app;
    const ana = await app.register('Ana');
    for (let round = 0; round < 5; round++) {
      const tokens = await Promise.all([1, 2].map(async () => (await app.login(ana.email, passphrase)).split('=')[1]));
      const both = await Promise.all(tokens.map(token => notMe(db, ana.id, token, 'all')));
      assert.equal(both.filter(Boolean).length, 1, 'a que perde a corrida já foi encerrada');
      assert.equal(await app.count('SELECT 1 FROM session WHERE account_id = $1', [ana.id]), 1);
    }
  } finally { await app.close(); }
});

test('script do responsável: mostra a frase, exige confirmação e grava só o hash', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'recovery-'));
  try {
    const data = join(dir, 'postgres');
    const db = await openDatabase(data, { keyDir: dir });
    const id = await db.transaction(async tx => {
      const account = await insertAccount(tx, 'op@example.test', 'Op', 'x', 'op-dev', false);
      await insertWorkspace(tx, account, 'W');
      return account;
    });
    await db.close();
    const script = fileURLToPath(new URL('../scripts/recovery-code.mjs', import.meta.url));
    const run = (...args: string[]) => promisify(execFile)(process.execPath, [script, ...args], { env: { ...process.env, TALKBYTE_DATA: data, TALKBYTE_PG_SOCKET: undefined } });
    await assert.rejects(promisify(execFile)(process.execPath, [script, '--account', id, '--reason', 'outro'], { env: { ...process.env, TALKBYTE_DATA: join(dir, 'errado'), TALKBYTE_PG_SOCKET: undefined } }),
      error => (error as { stderr: string }).stderr.includes('Não há banco'));
    await assert.rejects(run('--user', 'op-dev', '--reason', 'outro'), error => (error as { stderr: string }).stderr.includes(`RECUPERAR ${id.slice(0, 8)}`));
    const { stdout } = await run('--account', id, '--reason', 'outro', '--confirm', `RECUPERAR ${id.slice(0, 8)}`);
    const code = /só agora\): (\S+)/.exec(stdout)![1];
    assert.ok(isKeyShape(code));
    const after = await openDatabase(data, { keyDir: dir });
    const { rows } = await after.query('SELECT * FROM account_recovery_pending');
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(normalizeKey(code)));
    await after.close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
