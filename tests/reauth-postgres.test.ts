import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Client } from 'pg';
import { createSession, hashPassword, hashToken } from '../apps/web/src/auth.ts';
import { newPairing, pairDevice } from '../apps/web/src/bridge.ts';
import { changeMember, createInvite } from '../apps/web/src/collaboration.ts';
import type { Database } from '../apps/web/src/database.ts';
import { registrationOptions, removePasskey } from '../apps/web/src/passkeys.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { ReauthError } from '../apps/web/src/reauth.ts';
import { changePassword, confirmTwoFactor, disableTwoFactor, startTwoFactor, totpCode } from '../apps/web/src/two-factor.ts';

// Escritas novas da reautenticação e da revogação em corrida, no pool de PRODUÇÃO, em PostgreSQL descartável (banco criado e apagado aqui).
// Opt-in: TALKBYTE_TEST_SOCKET=<diretório do socket> [TALKBYTE_AUDIT_USER=postgres] [TALKBYTE_PERM_ROUNDS=30]
const socket = process.env.TALKBYTE_TEST_SOCKET;
const user = process.env.TALKBYTE_AUDIT_USER ?? 'postgres';
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';
const rounds = Number(process.env.TALKBYTE_PERM_ROUNDS ?? 30);
const databaseName = 'reauth_' + randomUUID().replaceAll('-', '').slice(0, 12);
const password = 'test-only-passphrase';
const proof = { password };
let db: Database;
let hash: string;

async function admin(sql: string) {
  const client = new Client({ host: socket, port: 5432, user, database: 'postgres', ssl: false });
  await client.connect();
  try { await client.query(sql); } finally { await client.end(); }
}

before(async () => {
  if (skip) return;
  await admin(`CREATE DATABASE ${databaseName}`);
  db = await openPostgres(socket!, databaseName, user);
  hash = await hashPassword(password);
});
after(async () => {
  if (skip) return;
  await db.close();
  await admin(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
});

async function fixture() {
  const id = randomUUID().slice(0, 12);
  const account = async (name: string) => (await db.query<{ id: string }>(
    'INSERT INTO account (email, name, password) VALUES ($1, $2, $3) RETURNING id', [`${name}-${id}@reauth.test`, name, hash])).rows[0].id;
  const owner = await account('owner');
  const member = await account('member');
  const { rows: [workspace] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'Fixture') RETURNING id", [owner]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace.id]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1, $2, 'member')", [workspace.id, member]);
  // Duas sessões do mesmo dono: a que troca a senha (own) e a que precisa cair (other).
  return { owner, member, ws: workspace.id, own: await createSession(db, owner), other: await createSession(db, owner) };
}

const count = async (sql: string, params: unknown[]) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) q`, params)).rows[0].n;
const settle = <T>(promise: Promise<T>) => promise.catch(error => { if (error instanceof ReauthError) return 'denied' as const; throw error; });

test('PostgreSQL: gerar e usar código de pareamento x troca de senha: nenhum computador ou código sobrevive', { skip, timeout: 300000 }, async () => {
  for (let round = 0; round < rounds; round++) {
    const f = await fixture();
    const ready = await newPairing(db, f.ws, f.owner, f.other, proof);
    assert(ready && ready !== 'limit');
    // A senha da corrida é conferida antes: quem chega depois da troca é barrado pela sessão revogada ou pela senha antiga.
    const [, paired, changed] = await Promise.all([settle(newPairing(db, f.ws, f.owner, f.other, proof)), pairDevice(db, ready.code, 'PC'),
      changePassword(db, f.owner, f.own, 'nova-senha-bem-longa', '')]);
    assert.equal(changed.ok, true, `rodada ${round}`);
    assert.equal(await count('SELECT 1 FROM device WHERE workspace_id = $1 AND revoked_at IS NULL', [f.ws]), 0, `computador, rodada ${round} ${Boolean(paired)}`);
    assert.equal(await count('SELECT 1 FROM device_pairing WHERE workspace_id = $1', [f.ws]), 0, `código, rodada ${round}`);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id = $1 AND token_hash <> $2', [f.owner, hashToken(f.own)]), 0);
  }
});

test('PostgreSQL: convite e promoção a administrador x troca de senha: nada pendente sobra e nada é negado por erro', { skip, timeout: 300000 }, async () => {
  for (let round = 0; round < rounds; round++) {
    const f = await fixture();
    const [code, promoted, changed] = await Promise.all([
      settle(createInvite(db, f.ws, f.owner, f.other, 'administrator', null, proof)),
      settle(changeMember(db, f.ws, f.owner, f.other, f.member, 'administrator', null, proof)),
      changePassword(db, f.owner, f.own, 'nova-senha-bem-longa', '')]);
    assert.equal(changed.ok, true, `rodada ${round}`);
    assert.equal(await count("SELECT 1 FROM invitation WHERE creator_id = $1 AND role = 'administrator' AND revoked_at IS NULL", [f.owner]), 0, `rodada ${round} ${typeof code}`);
    assert.equal(await count("SELECT 1 FROM membership WHERE workspace_id = $1 AND role = 'administrator'", [f.ws]), promoted === true ? 1 : 0);
  }
});

test('PostgreSQL: o mesmo código do aplicativo em duas ações simultâneas vale uma vez só', { skip, timeout: 300000 }, async () => {
  for (let round = 0; round < Math.min(rounds, 10); round++) {
    const f = await fixture();
    const started = await startTwoFactor(db, f.owner, f.own, 'dona');
    assert(started.ok);
    // Passo anterior na ativação, para o atual continuar livre.
    assert((await confirmTwoFactor(db, f.owner, f.own, totpCode(started.secret, Date.now() - 30_000))).ok);
    const second = await createSession(db, f.owner);
    const withCode = { password, code: totpCode(started.secret) };
    const results = await Promise.all([settle(newPairing(db, f.ws, f.owner, f.own, withCode)),
      settle(createInvite(db, f.ws, f.owner, second, 'administrator', null, withCode))]);
    assert.equal(results.filter(item => item === 'denied').length, 1, `rodada ${round}`);
  }
});

test('PostgreSQL: ações que encerram as outras sessões, disparadas de duas sessões ao mesmo tempo, não travam', { skip, timeout: 300000 }, async () => {
  for (let round = 0; round < rounds; round++) {
    const f = await fixture();
    const [first, second] = await Promise.all([startTwoFactor(db, f.owner, f.own, 'dona'), registrationOptions(db, f.owner, f.other,
      { available: true, rpId: 'talkbyte.example.test', origin: 'https://talkbyte.example.test' }, { username: 'dona', name: 'Dona' })]);
    assert(first.ok && !('error' in second));
    const { rows: [key] } = await db.query<{ id: string }>(
      "INSERT INTO account_passkey (account_id, credential_id, public_key, alg, label) VALUES ($1, $2, $3, -7, 'Chave') RETURNING id", [f.owner, randomUUID().repeat(2), 'p'.repeat(91)]);
    const [confirmed, removed] = await Promise.all([confirmTwoFactor(db, f.owner, f.own, totpCode(first.secret)), removePasskey(db, f.owner, f.other, key.id)]);
    // Quem chega primeiro derruba a sessão do outro; o segundo recebe "sessão inválida".
    assert.equal([confirmed.ok, removed.ok].filter(Boolean).length, 1, `rodada ${round}`);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id = $1', [f.owner]), 1);
    if (confirmed.ok) {
      const third = await createSession(db, f.owner);
      const [off, changed] = await Promise.all([disableTwoFactor(db, f.owner, f.own, confirmed.codes[0]), changePassword(db, f.owner, third, 'nova-senha-bem-longa', confirmed.codes[1])]);
      assert.equal([off.ok, changed.ok].filter(Boolean).length, 1, `desativar x trocar, rodada ${round}`);
    }
  }
});
