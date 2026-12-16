import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { once } from 'node:events';
import { Client } from 'pg';
import { requestDeletion } from '../apps/web/src/account-data.ts';
import { changePassword } from '../apps/web/src/two-factor.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { keyFileName, loadSecretBox, missingKeyNotice, oldKeyFileName, SecretBox, SecretKeyError, SecretUnavailable } from '../apps/web/src/secret-box.ts';
import { sealStoredSecrets } from '../apps/web/src/secrets-migration.ts';
import { base32Encode, confirmTwoFactor, disableTwoFactor, startTwoFactor, totpCode } from '../apps/web/src/two-factor.ts';

// Cofre de segredos (secret-box.ts): tudo com chaves e diretórios temporários sintéticos, nunca dentro do repositório.
const b64 = (key: Buffer) => key.toString('base64');
const scratch = () => mkdtemp(join(tmpdir(), 'talkbyte-secret-'));

test('cifra e decifra no formato v1:<keyId>:<nonce>:<ct>:<tag>, com nonce novo a cada vez', () => {
  const box = SecretBox.ephemeral();
  const plain = base32Encode(randomBytes(20));
  const first = box.seal(plain, 'totp:a');
  const second = box.seal(plain, 'totp:a');
  assert.match(first, /^v1:[0-9a-f]{8}:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]{22}$/);
  assert.equal(first.split(':')[1], box.keyId);
  assert.notEqual(first, second);
  assert(!first.includes(plain));
  assert.equal(box.open(first, 'totp:a'), plain);
  assert.equal(box.open(second, 'totp:a'), plain);
  assert.equal(SecretBox.isSealed(first), true);
  assert.equal(SecretBox.isSealed(plain), false);
});

test('contexto (AAD) errado, valor adulterado e formato inválido falham sem vazar conteúdo', () => {
  const box = SecretBox.ephemeral();
  const plain = base32Encode(randomBytes(20));
  const sealed = box.seal(plain, 'totp:conta-a');
  for (const bad of [() => box.open(sealed, 'totp:conta-b'), () => box.open(sealed, ''),
    () => { const [v, id, nonce, data, tag] = sealed.split(':'); return box.open([v, id, nonce, data, (tag[0] === 'A' ? 'B' : 'A') + tag.slice(1)].join(':'), 'totp:conta-a'); },
    () => box.open(plain, 'totp:conta-a'), () => box.open('v1:xx', 'totp:conta-a')]) {
    assert.throws(bad, (error: unknown) => error instanceof SecretKeyError && !error.message.includes(plain) && !error.message.includes(sealed));
  }
});

test('chave errada falha fechada com mensagem clara e sem segredo', () => {
  const sealed = SecretBox.ephemeral().seal('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', 'totp:a');
  const other = SecretBox.ephemeral();
  assert.throws(() => other.open(sealed, 'totp:a'), (error: unknown) => {
    assert(error instanceof SecretKeyError);
    assert.match(error.message, /não confere/);
    assert(error.message.includes(other.keyId) && error.message.includes(sealed.split(':')[1]));
    assert(!error.message.includes('JBSWY3DP') && !error.message.includes(sealed));
    return true;
  });
  assert.throws(() => new SecretBox(randomBytes(31)), SecretKeyError);
});

test('arquivo server-secret.key: criado 0600 na primeira abertura, reutilizado e nunca sobrescrito', async () => {
  const dir = join(await scratch(), 'dados');
  try {
    const first = await loadSecretBox(dir, {});
    const path = join(dir, keyFileName);
    const content = await readFile(path, 'utf8');
    if (process.platform !== 'win32') {
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      assert.equal((await stat(dir)).mode & 0o777, 0o700);
    }
    assert.equal(Buffer.from(content.trim(), 'base64').length, 32);
    const second = await loadSecretBox(dir, {});
    assert.equal(second.keyId, first.keyId);
    assert.equal(await readFile(path, 'utf8'), content);
    assert.deepEqual((await readdir(dir)).sort(), [keyFileName]);
    // Aberturas simultâneas sem arquivo: todas acabam com a mesma chave e nenhum temporário sobra.
    const fresh = join(dir, 'outra');
    const boxes = await Promise.all(Array.from({ length: 8 }, () => loadSecretBox(fresh, {})));
    assert.equal(new Set(boxes.map(item => item.keyId)).size, 1);
    assert.deepEqual(await readdir(fresh), [keyFileName]);
    // Arquivo existente com chave inválida não é trocado por outro.
    await writeFile(path, 'lixo\n', { mode: 0o600 });
    await assert.rejects(loadSecretBox(dir, {}), SecretKeyError);
    assert.equal(await readFile(path, 'utf8'), 'lixo\n');
  } finally { await rm(join(dir, '..'), { recursive: true, force: true }); }
});

test('arquivo legível por outros usuários é corrigido para 0600', { skip: process.platform === 'win32' }, async () => {
  const dir = await scratch();
  try {
    await loadSecretBox(dir, {});
    await chmod(join(dir, keyFileName), 0o644);
    await loadSecretBox(dir, {});
    assert.equal((await stat(join(dir, keyFileName))).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('TALKBYTE_SECRET_KEY tem precedência, não cria arquivo e não vaza o valor ao recusar', async () => {
  const dir = await scratch();
  try {
    const key = randomBytes(32);
    const box = await loadSecretBox(dir, { TALKBYTE_SECRET_KEY: b64(key) });
    assert.equal(box.keyId, new SecretBox(key).keyId);
    assert.deepEqual(await readdir(dir), []);
    await assert.rejects(loadSecretBox(dir, { TALKBYTE_SECRET_KEY: 'segredo-curto-demais' }),
      (error: unknown) => error instanceof SecretKeyError && !error.message.includes('segredo-curto'));
    await assert.rejects(loadSecretBox(undefined, {}), SecretKeyError);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

async function totpRows(db: Database, count: number) {
  await db.query(`INSERT INTO account (id, email, name, password)
    SELECT gen_random_uuid(), 'u' || n || '-' || $1 || '@seal.test', 'u' || n, 'fixture' FROM generate_series(1, $2::int) n`, [randomUUID().slice(0, 8), count]);
  await db.query(`INSERT INTO account_totp (account_id, secret) SELECT id, 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' FROM account WHERE email LIKE '%@seal.test'`);
}
const raw = async (db: Database) => (await db.query<{ account_id: string; secret: string }>('SELECT account_id, secret FROM account_totp ORDER BY account_id')).rows;

test('migração em claro para cifrado: lotes, idempotente, e rotação de chave antiga para nova', { timeout: 60000 }, async () => {
  const old = SecretBox.ephemeral();
  const db = await openDatabase('memory://', { secrets: old });
  try {
    await totpRows(db, 230); // mais de dois lotes de 100
    assert.equal(await sealStoredSecrets(db, old), 230);
    const sealed = await raw(db);
    assert(sealed.every(row => row.secret.startsWith(`v1:${old.keyId}:`) && !row.secret.includes('JBSWY3DP')));
    assert.equal(old.open(sealed[0].secret, `totp:${sealed[0].account_id}`), 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
    assert.equal(await sealStoredSecrets(db, old), 0);
    assert.deepEqual(await raw(db), sealed, 'segunda passada não muda nada');
  } finally { await db.close(); }
});

test('rotação por TALKBYTE_SECRET_KEY_OLD e por server-secret.old.key', { timeout: 60000 }, async () => {
  const dir = await scratch();
  const oldKey = randomBytes(32), newKey = randomBytes(32);
  try {
    const old = await loadSecretBox(undefined, { TALKBYTE_SECRET_KEY: b64(oldKey) });
    const db = await openDatabase('memory://', { secrets: old });
    try {
      await totpRows(db, 3);
      await sealStoredSecrets(db, old);
      const before = await raw(db);
      // Só a nova: falha fechada, nada muda.
      const lonely = await loadSecretBox(undefined, { TALKBYTE_SECRET_KEY: b64(newKey) });
      await assert.rejects(sealStoredSecrets(db, lonely), (error: unknown) => error instanceof SecretKeyError && /não confere/.test(error.message));
      assert.deepEqual(await raw(db), before);
      // Nova + antiga por ambiente.
      const viaEnv = await loadSecretBox(undefined, { TALKBYTE_SECRET_KEY: b64(newKey), TALKBYTE_SECRET_KEY_OLD: b64(oldKey) });
      assert.equal(await sealStoredSecrets(db, viaEnv), 3);
      const after = await raw(db);
      assert(after.every(row => row.secret.startsWith(`v1:${viaEnv.keyId}:`)));
      assert.equal(viaEnv.open(after[0].secret, `totp:${after[0].account_id}`), 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
      assert.throws(() => old.open(after[0].secret, `totp:${after[0].account_id}`), SecretKeyError);
      assert.equal(await sealStoredSecrets(db, viaEnv), 0);
      // Arquivo antigo: volta de nova para a chave original lida de server-secret.old.key.
      await writeFile(join(dir, oldKeyFileName), `${b64(newKey)}\n`);
      const viaFile = await loadSecretBox(dir, { TALKBYTE_SECRET_KEY: b64(oldKey) });
      assert.equal(await sealStoredSecrets(db, viaFile), 3);
    } finally { await db.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

async function enableFlow(db: Database, other: Database = db) {
  const { rows: [account] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1,'Seal','fixture') RETURNING id", [`flow-${randomUUID()}@seal.test`]);
  const token = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(token), account.id]);
  const started = await startTwoFactor(db, account.id, token, 'seal');
  assert(started.ok);
  const [{ secret }] = (await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account.id])).rows;
  assert(secret.startsWith('v1:') && !secret.includes(started.secret), 'o banco guarda só o cifrado');
  const confirmed = await confirmTwoFactor(other, account.id, token, totpCode(started.secret));
  assert(confirmed.ok && confirmed.codes.length === 8);
  return { account: account.id, token, secret: started.secret };
}

test('2FA de ponta a ponta com o cofre: ativar, código, desativar (PGlite)', async () => {
  const db = await openDatabase();
  try {
    const { account, token, secret } = await enableFlow(db);
    await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [account]);
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days' WHERE account_id=$1", [account]);
    assert.deepEqual(await disableTwoFactor(db, account, token, '000000'), { ok: false, reason: 'code' });
    assert.deepEqual(await disableTwoFactor(db, account, token, totpCode(secret)), { ok: true });
    // Valor cifrado trocado entre contas não decifra (AAD).
    const a = await enableFlow(db), b = await enableFlow(db);
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days', last_step = 0");
    await db.query('UPDATE account_totp SET secret = (SELECT secret FROM account_totp WHERE account_id=$1) WHERE account_id=$2', [a.account, b.account]);
    await assert.rejects(disableTwoFactor(db, b.account, b.token, totpCode(b.secret)), SecretKeyError);
  } finally { await db.close(); }
});

test('banco em disco: a chave persiste na reabertura e chave diferente impede abrir (falha fechada)', { timeout: 60000 }, async () => {
  const dir = await scratch();
  try {
    const path = join(dir, 'postgres');
    let db = await openDatabase(path, { keyDir: dir });
    const flow = await enableFlow(db);
    await db.close();
    db = await openDatabase(path, { keyDir: dir });
    try {
      await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days', last_step = 0 WHERE account_id=$1", [flow.account]);
      assert.deepEqual(await disableTwoFactor(db, flow.account, flow.token, totpCode(flow.secret)), { ok: true });
      await startTwoFactor(db, flow.account, flow.token, 'seal');
    } finally { await db.close(); }
    // Chave errada: o app abre degradado, sem tocar em nenhuma linha; com a chave certa volta ao normal.
    const before = await rawFile(path, dir);
    const wrong = await openDatabase(path, { secrets: SecretBox.ephemeral() });
    try {
      assert.equal(wrong.secrets!.degraded, true);
      await assert.rejects(confirmTwoFactor(wrong, flow.account, flow.token, '000000'), SecretUnavailable);
    } finally { await wrong.close(); }
    assert.deepEqual(await rawFile(path, dir), before);
    await (await openDatabase(path, { keyDir: dir })).close();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

const socket = process.env.TALKBYTE_TEST_SOCKET;
test('PostgreSQL: dois Database com a mesma TALKBYTE_SECRET_KEY interoperam; chave diferente é recusada', { skip: socket ? false : 'defina TALKBYTE_TEST_SOCKET', timeout: 120000 }, async () => {
  const name = 'seal_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const env = { TALKBYTE_SECRET_KEY: b64(randomBytes(32)) };
  const opened: Database[] = [];
  try {
    const first = await openPostgres(socket!, name, 'postgres', { secrets: await loadSecretBox(undefined, env) });
    opened.push(first);
    // Segredo legado em claro, antes de qualquer cifra: o próximo processo o cifra ao abrir.
    const flow = await enableFlow(first);
    await first.query("UPDATE account_totp SET secret = $2 WHERE account_id = $1", [flow.account, flow.secret]);
    const second = await openPostgres(socket!, name, 'postgres', { secrets: await loadSecretBox(undefined, env) });
    opened.push(second);
    assert((await raw(second)).every(row => row.secret.startsWith(`v1:${second.secrets!.keyId}:`)));
    assert.equal(first.secrets!.keyId, second.secrets!.keyId);
    // Ativado por um processo e confirmado por outro; o código vale nos dois.
    const other = await enableFlow(first, second);
    await first.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days', last_step = 0 WHERE account_id=$1", [other.account]);
    assert.deepEqual(await disableTwoFactor(second, other.account, other.token, totpCode(other.secret)), { ok: true });
    const degraded = await openPostgres(socket!, name, 'postgres', { secrets: SecretBox.ephemeral() });
    opened.push(degraded);
    assert.equal(degraded.secrets!.degraded, true);
    // Aberturas simultâneas sobre um banco com legado em claro: cifra uma vez, sem corrida.
    await first.query("UPDATE account_totp SET secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' WHERE account_id = $1", [flow.account]);
    const trio = await Promise.all([1, 2, 3].map(async () => openPostgres(socket!, name, 'postgres', { secrets: await loadSecretBox(undefined, env) })));
    opened.push(...trio);
    assert.equal(first.secrets!.open((await raw(first)).find(row => row.account_id === flow.account)!.secret, `totp:${flow.account}`), 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');
  } finally {
    for (const db of opened) await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
});

async function rawFile(path: string, dir: string) {
  const db = await openDatabase(path, { secrets: await loadSecretBox(dir, {}) });
  try { return await raw(db); } finally { await db.close(); }
}

const passphrase = 'test-only-passphrase';
test('chave ausente com segredos cifrados: app abre degradado, não cria chave, 2FA falha fechada e restaurar volta ao normal', { timeout: 90000 }, async () => {
  const dir = await scratch();
  const path = join(dir, 'postgres');
  const warnings: string[] = [];
  const warn = console.warn;
  try {
    // 1) Banco com uma conta com 2FA ativa há mais de 7 dias e uma sem 2FA.
    let db = await openDatabase(path, { keyDir: dir });
    const start = (name: string) => `${name.toLowerCase()}@seal.test`;
    let server = createTalkByteServer(db);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    let origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = (p: string, fields: Record<string, string>, cookie: string) => fetch(origin + p, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
    const register = async (name: string) => {
      const response = await post('/register', { name, email: start(name), age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' }, '');
      const cookie = response.headers.get('set-cookie')!.split(';')[0];
      const { rows: [row] } = await db.query<{ id: string; username: string }>('SELECT id, username FROM account WHERE email=$1', [start(name)]);
      return { cookie, token: cookie.split('=')[1], ...row };
    };
    const ana = await register('Ana'), bia = await register('Bia');
    const started = await startTwoFactor(db, ana.id, ana.token, ana.username);
    assert(started.ok, JSON.stringify(started));
    assert((await confirmTwoFactor(db, ana.id, ana.token, totpCode(started.secret))).ok);
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '8 days', last_step = 0");
    const before = await raw(db);
    assert.equal(before.length, 1);
    server.closeAllConnections(); server.close(); await db.close();
    // 2) Perde o arquivo da chave.
    const original = await readFile(join(dir, keyFileName), 'utf8');
    await rm(join(dir, keyFileName));
    console.warn = (message: string) => { warnings.push(String(message)); };
    db = await openDatabase(path, { keyDir: dir });
    console.warn = warn;
    assert.equal(db.secrets!.degraded, true);
    assert.equal(warnings.length, 1);
    assert(/AVISO ao administrador/.test(warnings[0]) && !warnings[0].includes(started.secret) && warnings[0].includes(before[0].secret.split(':')[1]));
    assert.deepEqual(await readdir(dir), ['postgres'], 'nenhuma chave nova criada');
    assert.deepEqual(await raw(db), before, 'nada reescrito');
    server = createTalkByteServer(db);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    // 3) Com 2FA: pedir exclusão e exportar ficam bloqueados com mensagem clara; trocar senha com 2FA madura também.
    for (const [route, extra] of [['/settings/deletion/request', { username: ana.username }], ['/settings/export', {}]] as const) {
      const response = await post(route, { password: passphrase, ...extra }, ana.cookie);
      assert.equal(response.status, 503, route);
      assert.equal(await response.text(), missingKeyNotice);
    }
    await assert.rejects(changePassword(db, ana.id, ana.token, 'outra-senha-bem-longa', ''), SecretUnavailable);
    await assert.rejects(requestDeletion(db, ana.id, ana.token, ana.username, '123456'), SecretUnavailable);
    assert.equal((await db.query('SELECT 1 FROM account WHERE id=$1 AND deletion_due_at IS NOT NULL', [ana.id])).rows.length, 0);
    // Cancelar continua só com senha.
    assert.equal((await post('/settings/deletion/cancel', { password: passphrase }, ana.cookie)).status, 303);
    // Conta sem 2FA não é afetada.
    assert.equal((await post('/settings/export', { password: passphrase }, bia.cookie)).status, 200);
    assert.equal((await post('/settings/deletion/request', { password: passphrase, username: bia.username }, bia.cookie)).status, 303);
    assert.equal((await post('/settings/deletion/cancel', { password: passphrase }, bia.cookie)).status, 303);
    assert.equal((await changePassword(db, bia.id, bia.token, 'outra-senha-bem-longa', '')).ok, true);
    assert.deepEqual(await raw(db), before);
    server.closeAllConnections(); server.close(); await db.close();
    // 4) Restaurar o arquivo volta ao normal.
    await writeFile(join(dir, keyFileName), original, { mode: 0o600 });
    db = await openDatabase(path, { keyDir: dir });
    try {
      assert.equal(db.secrets!.degraded, false);
      assert.deepEqual(await disableTwoFactor(db, ana.id, ana.token, totpCode(started.secret)), { ok: true });
    } finally { await db.close(); }
  } finally { console.warn = warn; await rm(dir, { recursive: true, force: true }); }
});

test('sem chave e sem segredos cifrados: a chave é criada normalmente na primeira abertura', async () => {
  const dir = await scratch();
  try {
    const db = await openDatabase(join(dir, 'postgres'), { keyDir: dir });
    try { assert.equal(db.secrets!.degraded, false); } finally { await db.close(); }
    assert((await readdir(dir)).includes(keyFileName));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
