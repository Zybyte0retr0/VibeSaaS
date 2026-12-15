import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Client } from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { CommunityError, sendCommunityMessage } from '../apps/web/src/communities.ts';
import type { Database } from '../apps/web/src/database.ts';
import { sendDirect } from '../apps/web/src/direct.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { sendChannelReply } from '../apps/web/src/threads.ts';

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
