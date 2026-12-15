import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Client } from 'pg';
import { cancelDeletion, eraseDueAccount, exportChunks, requestDeletion } from '../apps/web/src/account-data.ts';
import { hashPassword, hashToken } from '../apps/web/src/auth.ts';
import { CommunityError, sendCommunityMessage } from '../apps/web/src/communities.ts';
import type { Database } from '../apps/web/src/database.ts';
import { sendDirect } from '../apps/web/src/direct.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { sendChannelReply } from '../apps/web/src/threads.ts';
import { changePassword, checkPassword, newSecret, totpCode } from '../apps/web/src/two-factor.ts';

// Corrida exclusão de conta x escrita da própria conta, no pool de PRODUÇÃO, em PostgreSQL descartável (opt-in):
//   TALKBYTE_TEST_SOCKET=/tmp/talkbyte-pg.XXXXXXXX [TALKBYTE_AUDIT_USER=postgres] [TALKBYTE_ACCOUNT_ROUNDS=25]
// Invariantes por rodada: 1. nenhuma resposta fora do contrato (erro SQL, deadlock); 2. a exclusão sempre conclui;
// 3. escrita aceita deixa a mensagem sob "Conta removida" (ou, em conversa direta, a conversa some junto); escrita negada não deixa efeito;
// 4. depois da exclusão a mesma escrita é sempre negada; 5. nenhum dado pessoal permanece na linha da conta.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const user = process.env.TALKBYTE_AUDIT_USER ?? 'postgres';
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';
const rounds = Number(process.env.TALKBYTE_ACCOUNT_ROUNDS ?? 25);
const databaseName = 'acct_' + randomUUID().replaceAll('-', '').slice(0, 12);
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
let db: Database;
// Agenda com vencimento no passado e executa a exclusão, como a varredura faz quando o prazo acaba.
async function eraseNow(account: string) {
  await db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [account]);
  return eraseDueAccount(db, account);
}

async function admin<T>(operation: (client: Client) => Promise<T>) {
  const client = new Client({ host: socket, port: 5432, user, database: 'postgres', ssl: false });
  await client.connect();
  try { return await operation(client); } finally { await client.end(); }
}

async function fixture() {
  const suffix = randomUUID().slice(0, 8);
  const make = async (name: string) => (await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1,$2,'fixture') RETURNING id", [`${name}-${suffix}@acct.test`, `${name}-${suffix}`])).rows[0].id;
  const [owner, actor, peer] = [await make('owner'), await make('actor'), await make('peer')];
  const token = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(token), actor]);
  const { rows: [ws] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1,'Fixture') RETURNING id", [owner]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [ws.id]);
  const { rows: [channel] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1,'geral') RETURNING id", [ws.id]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'member')", [ws.id, actor, peer]);
  const { rows: [parent] } = await db.query<{ id: string }>("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'raiz') RETURNING id::text", [channel.id, owner]);
  const { rows: [conv] } = await db.query<{ id: string }>(`INSERT INTO direct_conversation (workspace_id, first_id, second_id)
    VALUES ($1, LEAST($2::uuid,$3::uuid), GREATEST($2::uuid,$3::uuid)) RETURNING id`, [ws.id, actor, peer]);
  const { rows: [community] } = await db.query<{ id: string }>(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
    VALUES ($1,'Fixture','','t','l','p','public',$2) RETURNING id`, ['acct-' + suffix, owner]);
  const { rows: [room] } = await db.query<{ id: string }>("INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id", [community.id]);
  await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [community.id, owner, actor]);
  const { rows: [row] } = await db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [actor]);
  return { owner, actor, peer, token, ws: ws.id, channel: channel.id, parent: parent.id, conv: conv.id, community: community.id, room: room.id, username: row.username };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const writes: { name: string; run: (f: Fixture) => Promise<unknown>; count: (f: Fixture) => [string, unknown[]] }[] = [
  { name: 'mensagem de canal', run: f => sendChannelMessage(db, f.ws, f.actor, f.token, f.channel, 'corrida'),
    count: f => ['SELECT count(*)::int AS total FROM message WHERE channel_id=$1 AND author_id=$2', [f.channel, f.actor]] },
  { name: 'resposta de thread', run: f => sendChannelReply(db, f.ws, f.actor, f.token, f.channel, f.parent, 'corrida'),
    count: f => ['SELECT count(*)::int AS total FROM channel_reply WHERE parent_id=$1::bigint AND author_id=$2', [f.parent, f.actor]] },
  { name: 'conversa direta', run: f => sendDirect(db, f.ws, f.actor, f.token, f.conv, 'corrida'),
    count: f => ['SELECT count(*)::int AS total FROM direct_message WHERE conversation_id=$1 AND author_id=$2', [f.conv, f.actor]] },
  { name: 'mensagem de comunidade', run: f => sendCommunityMessage(db, f.actor, f.token, f.community, f.room, 'corrida').catch(error => {
      if (error instanceof CommunityError && error.status === 403) return false; // negação de domínio
      throw error;
    }),
    count: f => ['SELECT count(*)::int AS total FROM community_message WHERE community_id=$1 AND author_id=$2', [f.community, f.actor]] }
];

before(async () => {
  if (skip) return;
  await admin(client => client.query(`CREATE DATABASE ${databaseName}`));
  db = await openPostgres(socket!, databaseName, user);
});
after(async () => {
  if (skip) return;
  await db?.close().catch(() => undefined);
  await admin(client => client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`));
});

for (const write of writes) {
  test(`PostgreSQL: exclusão de conta em paralelo com ${write.name} (${rounds} rodadas)`, { skip, timeout: 300000 }, async () => {
    const tally = { sentFirst: 0, deletedFirst: 0 };
    for (let round = 0; round < rounds; round++) {
      const f = await fixture();
      const delay = (round % 3) * 2;
      const [result, written] = await Promise.all([
        (async () => { await sleep(delay * (round % 2)); return eraseNow(f.actor); })(),
        (async () => { await sleep(delay * ((round + 1) % 2)); return write.run(f); })()
      ]);
      assert.deepEqual(result, { ok: true }, `${write.name} rodada ${round}`);
      const [sql, args] = write.count(f);
      const total = Number((await db.query<{ total: number }>(sql, args)).rows[0].total);
      assert.equal(total, written ? 1 : 0, `${write.name} rodada ${round}: escrita ${written ? 'aceita' : 'negada'} com ${total} linha(s)`);
      if (written) tally.sentFirst++; else tally.deletedFirst++;
      // Depois da exclusão a mesma escrita é sempre negada e a conta está esvaziada.
      assert.equal(await write.run(f), false);
      const [account] = (await db.query<{ name: string; username: string; email: string }>('SELECT name, username, email FROM account WHERE id=$1', [f.actor])).rows;
      assert.equal(account.name, 'Conta removida');
      assert.notEqual(account.username, f.username);
      assert.match(account.email, /@talkbyte\.invalid$/);
      assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1', [f.actor])).rows.length, 0);
      assert.equal((await db.query('SELECT 1 FROM membership WHERE account_id=$1', [f.actor])).rows.length, 0);
    }
    console.log(`  ${write.name}: ${tally.sentFirst} escritas antes, ${tally.deletedFirst} negadas depois (${rounds} rodadas)`);
  });
}

test('PostgreSQL: duas exclusões simultâneas da mesma conta e exportação paginada no pool', { skip, timeout: 120000 }, async () => {
  const f = await fixture();
  await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1,$2,'lote' FROM generate_series(1,1100)", [f.channel, f.actor]);
  let size = 0;
  for await (const chunk of exportChunks(db, f.actor)) size += chunk.length;
  assert(size > 10_000);
  await db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [f.actor]);
  const both = await Promise.all([eraseDueAccount(db, f.actor), eraseDueAccount(db, f.actor)]);
  assert.deepEqual(both.map(item => item.ok).sort(), [false, true]);
  assert.equal((await db.query('SELECT count(*)::int AS total FROM message WHERE author_id=$1', [f.actor])).rows[0].total, 1100);
});

// Exclusão agendada: pedir, cancelar e a varredura correndo juntos, no pool de produção.
const lapse = (account: string) => db.query(
  "UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [account]);
const state = async (account: string) => (await db.query<{ removed: boolean; due: Date | null; requested: Date | null }>(
  'SELECT removed_at IS NOT NULL AS removed, deletion_due_at AS due, deletion_requested_at AS requested FROM account WHERE id=$1', [account])).rows[0];

test(`PostgreSQL: cancelar x varredura na conta vencida: ou cancela e fica intacta, ou é excluída (${rounds} rodadas)`, { skip, timeout: 300000 }, async () => {
  const tally = { cancelled: 0, erased: 0 };
  for (let round = 0; round < rounds; round++) {
    const f = await fixture();
    await db.query('DELETE FROM community_member WHERE account_id=$1', [f.owner]);
    await db.query('DELETE FROM community WHERE owner_id=$1', [f.owner]);
    await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id<>$2', [f.ws, f.owner]);
    await db.query('DELETE FROM community_member WHERE account_id=$1', [f.actor]);
    await db.query('DELETE FROM direct_conversation WHERE id=$1', [f.conv]);
    await lapse(f.actor);
    const delay = (round % 3) * 2;
    const [cancelled, erased] = await Promise.all([
      (async () => { await sleep(delay * (round % 2)); return cancelDeletion(db, f.actor, f.token); })(),
      (async () => { await sleep(delay * ((round + 1) % 2)); return eraseDueAccount(db, f.actor, true); })()
    ]);
    const now = await state(f.actor);
    if (cancelled) {
      assert.equal(now.removed, false, `rodada ${round}: cancelou mas a conta foi removida`);
      assert.deepEqual([now.due, now.requested], [null, null]);
      assert(!erased.ok, `rodada ${round}: excluiu após cancelar`);
      tally.cancelled++;
    } else {
      assert.equal(now.removed, true, `rodada ${round}: cancelamento negado mas a conta continua`);
      assert.deepEqual(erased, { ok: true });
      tally.erased++;
    }
  }
  console.log(`  cancelar x varredura: ${tally.cancelled} canceladas, ${tally.erased} excluídas (${rounds} rodadas)`);
});

test(`PostgreSQL: pedir x cancelar x varredura: estado final sempre coerente (${rounds} rodadas)`, { skip, timeout: 300000 }, async () => {
  for (let round = 0; round < rounds; round++) {
    const f = await fixture();
    const results = await Promise.all([
      requestDeletion(db, f.actor, f.token, f.username, ''), cancelDeletion(db, f.actor, f.token), eraseDueAccount(db, f.actor, true),
      requestDeletion(db, f.actor, f.token, f.username, '')
    ]);
    const now = await state(f.actor);
    assert.equal(now.removed, false, `rodada ${round}: carência de 7 dias não pode excluir`);
    assert.equal(now.due === null, now.requested === null, `rodada ${round}: due/requested incoerentes`);
    if (now.due) assert(now.due.getTime() > Date.now() + 6 * 86_400_000, `rodada ${round}: prazo menor que a carência`);
    assert(results[0].ok && results[3].ok && results[1] === true, `rodada ${round}: ${JSON.stringify(results)}`);
    assert.deepEqual(results[2], { ok: false, reason: 'skip' });
  }
});

test('PostgreSQL: limite de 5 códigos errados é atômico sob 12 tentativas simultâneas e o replay do TOTP é recusado', { skip, timeout: 120000 }, async () => {
  const f = await fixture();
  const secret = newSecret();
  await db.query("INSERT INTO account_totp (account_id, secret, enabled_at) VALUES ($1,$2,clock_timestamp() - interval '8 days')", [f.actor, db.secrets!.seal(secret, `totp:${f.actor}`)]);
  const attempts = await Promise.all(Array.from({ length: 12 }, (_, index) =>
    requestDeletion(db, f.actor, f.token, f.username, String(index).padStart(6, '0'))));
  const bad = attempts.filter(item => !item.ok && item.reason === 'code').length;
  const limited = attempts.filter(item => !item.ok && item.reason === 'limited').length;
  assert.equal(bad, 5);
  assert.equal(limited, 7);
  assert.equal(Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM account_code_miss WHERE account_id=$1', [f.actor])).rows[0].n), 5);
  // Correto, mas bloqueado; depois de 16 min passa; o mesmo código de novo (replay) é recusado.
  const good = totpCode(secret);
  assert.deepEqual(await requestDeletion(db, f.actor, f.token, f.username, good), { ok: false, reason: 'limited' });
  await db.query("UPDATE account_code_miss SET at = at - interval '16 minutes' WHERE account_id=$1", [f.actor]);
  assert.equal((await requestDeletion(db, f.actor, f.token, f.username, good)).ok, true);
  assert.equal(await cancelDeletion(db, f.actor, f.token), true);
  assert.deepEqual(await requestDeletion(db, f.actor, f.token, f.username, good), { ok: false, reason: 'code' });
  // Dois pedidos simultâneos com o MESMO código: o primeiro grava o pedido e consome o passo; o segundo vê o pedido e é idempotente.
  await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [f.actor]);
  await db.query('DELETE FROM account_code_miss WHERE account_id=$1', [f.actor]);
  const twin = await Promise.all([requestDeletion(db, f.actor, f.token, f.username, good), requestDeletion(db, f.actor, f.token, f.username, good)]);
  assert.deepEqual(twin.map(item => item.ok).sort(), [true, true], 'idempotente: o segundo vê o pedido já gravado');
  assert.equal(Number((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM account_code_miss WHERE account_id=$1', [f.actor])).rows[0].n), 0);
});

test('PostgreSQL: limite de 5 senhas erradas é atômico sob 12 tentativas simultâneas e a certa zera o contador', { skip, timeout: 120000 }, async () => {
  const f = await fixture();
  await db.query('UPDATE account SET password=$2 WHERE id=$1', [f.actor, await hashPassword('senha-correta-123')]);
  const tries = await Promise.all(Array.from({ length: 12 }, (_, index) => checkPassword(db, f.actor, 'errada-' + index)));
  assert.equal(tries.filter(item => item === 'bad').length, 5);
  assert.equal(tries.filter(item => item === 'limited').length, 7);
  assert.equal(await checkPassword(db, f.actor, 'senha-correta-123'), 'limited');
  await db.query("UPDATE account_code_miss SET at = at - interval '16 minutes' WHERE account_id=$1", [f.actor]);
  assert.equal(await checkPassword(db, f.actor, 'senha-correta-123'), 'ok');
  assert.equal(Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM account_code_miss WHERE account_id=$1 AND kind='password'", [f.actor])).rows[0].n), 0);
});

test(`PostgreSQL: trocar a senha x exclusão vencida: sem erro, e depois só vale um desfecho coerente (${rounds} rodadas)`, { skip, timeout: 300000 }, async () => {
  for (let round = 0; round < rounds; round++) {
    const f = await fixture();
    await db.query('DELETE FROM community_member WHERE account_id=$1', [f.owner]);
    await db.query('DELETE FROM community WHERE owner_id=$1', [f.owner]);
    await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id<>$2', [f.ws, f.owner]);
    await db.query('DELETE FROM direct_conversation WHERE id=$1', [f.conv]);
    const other = randomBytes(32).toString('base64url');
    await db.query('INSERT INTO session (token_hash, account_id) VALUES ($1,$2)', [hashToken(other), f.actor]);
    await lapse(f.actor);
    const [changed, erased] = await Promise.all([changePassword(db, f.actor, f.token, 'nova-senha-bem-longa', ''), eraseDueAccount(db, f.actor, true)]);
    const now = await state(f.actor);
    if (changed.ok) {
      assert.equal((await db.query('SELECT 1 FROM session WHERE account_id=$1 AND token_hash=$2', [f.actor, hashToken(other)])).rows.length, 0, `rodada ${round}`);
      assert.equal(now.removed, erased.ok);
    } else {
      assert.deepEqual(changed, { ok: false, reason: 'session' });
      assert.equal(now.removed, true);
    }
  }
});
