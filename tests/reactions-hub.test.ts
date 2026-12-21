import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { Client } from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { LiveHub, type WorkspaceConn } from '../apps/web/src/live-hub.ts';
import { toggleReaction } from '../apps/web/src/reactions.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

// Reações no LiveHub e sob concorrência. PGlite sempre; PostgreSQL real (pool de produção) com TALKBYTE_TEST_SOCKET.
// Invariantes: contagens entregues ao vivo batem com o banco depois de reações simultâneas de várias contas, e a revogação
// concorrente nunca deixa uma reação passar depois dela.
class FakeResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk?: string) { if (chunk) this.frames += chunk; this.writableEnded = true; this.emit('close'); }
  get response() { return this as unknown as ServerResponse; }
  updates() { return Array.from(this.frames.matchAll(/^event: updated\ndata: (.*)$/gm), match => JSON.parse(match[1]) as { id: string; body: string; edited: boolean; deleted: boolean; root?: boolean; reactions: { code: string; count: number }[] }); }
}

const socket = process.env.TALKBYTE_TEST_SOCKET;
const user = process.env.TALKBYTE_AUDIT_USER ?? 'postgres';
const databaseName = 'react_' + randomUUID().replaceAll('-', '').slice(0, 12);
async function admin<T>(operation: (client: Client) => Promise<T>) {
  const client = new Client({ host: socket, port: 5432, user, database: 'postgres', ssl: false });
  await client.connect();
  try { return await operation(client); } finally { await client.end(); }
}

async function fixture(db: Database) {
  const suffix = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  for (const name of ['dona', 'ana', 'beto', 'gui']) {
    const { rows: [row] } = await db.query<{ id: string }>("INSERT INTO account (email, name, password) VALUES ($1, $2, 'x') RETURNING id", [`${name}-${suffix}@hub.test`, name]);
    accounts.push(row.id);
  }
  const { rows: [workspace] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'Hub') RETURNING id", [accounts[0]]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace.id]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) SELECT $1, id, 'member' FROM account WHERE id = ANY($2::uuid[])", [workspace.id, accounts.slice(1)]);
  const { rows: [channel] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1, 'geral') RETURNING id", [workspace.id]);
  const tokens: string[] = [];
  for (const account of accounts) tokens.push(await createSession(db, account));
  await db.query('UPDATE session SET active_workspace = $1', [workspace.id]);
  const send = async (index: number, body: string) => {
    assert(await sendChannelMessage(db, workspace.id, accounts[index], tokens[index], channel.id, body));
    return (await db.query<{ id: string }>('SELECT max(id)::text AS id FROM message WHERE channel_id=$1', [channel.id])).rows[0].id;
  };
  return { accounts, tokens, workspace: workspace.id, channel: channel.id, send };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function watch(hub: LiveHub, f: Fixture, index: number, after: string, since: string) {
  const res = new FakeResponse();
  const conn: WorkspaceConn = {
    kind: 'channel', res: res.response, tokenHash: hashToken(f.tokens[index]), workspace: f.workspace, target: f.channel, parent: null,
    after, scope: null, version: null, peer: null, validatedAt: Date.now(), since, sinceId: '0'
  };
  hub.add(conn);
  return { res, conn };
}
const longAgo = '2020-01-01T00:00:00.000000Z';
// Em PostgreSQL o NOTIFY também acorda o hub, e `run()` chamado durante um tick em andamento volta na hora. Para afirmar sobre o
// estado depois das escritas, espera dois ticks que COMEÇARAM depois delas (`ticks` conta no início do tick).
async function settle(hub: LiveHub) {
  const target = hub.stats.ticks + 2;
  for (let attempt = 0; hub.stats.ticks < target && attempt < 500; attempt++) { await hub.run(); await new Promise(done => setTimeout(done, 10)); }
  assert(hub.stats.ticks >= target, 'o hub não completou os ticks de assentamento');
}
// O pool de produção tem 4 conexões e fila de 16: acima disso a resposta correta é "indisponível". O teste mede travas, não esse limite.
async function limited<T>(jobs: (() => Promise<T>)[], width = 8) {
  const out: PromiseSettledResult<T>[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < jobs.length) {
      const index = next++;
      out[index] = await jobs[index]().then(value => ({ status: 'fulfilled' as const, value }), reason => ({ status: 'rejected' as const, reason }));
    }
  }));
  return out;
}

async function scenarios(db: Database, label: string) {
  await test(`${label}: reações simultâneas de várias contas chegam ao hub com as contagens finais e sem erro`, { timeout: 120000 }, async () => {
    const f = await fixture(db);
    const hub = new LiveHub(db);
    const ids: string[] = [];
    for (let round = 0; round < 6; round++) ids.push(await f.send(1, `m${round}`));
    const watcher = watch(hub, f, 0, ids.at(-1)!, longAgo);
    const stop = { done: false };
    const ticking = (async () => { while (!stop.done) { await hub.run(); await new Promise(done => setTimeout(done, 5)); } })();
    let results: PromiseSettledResult<unknown>[];
    try {
      // Três contas reagem com dois códigos cada em todas as mensagens, ao mesmo tempo; uma delas desfaz um.
      results = await limited<unknown>([
        ...ids.flatMap(id => [1, 2, 3].flatMap(index => (['up', 'party'] as const).map(code => () => toggleReaction(db, f.workspace, f.accounts[index], f.tokens[index], 'channel', id, code)))),
        ...ids.map(id => async () => { await toggleReaction(db, f.workspace, f.accounts[3], f.tokens[3], 'channel', id, 'eyes'); return toggleReaction(db, f.workspace, f.accounts[3], f.tokens[3], 'channel', id, 'eyes'); })
      ]);
    } finally { stop.done = true; await ticking; }
    assert.deepEqual(results.filter(item => item.status === 'rejected'), [], 'nenhum erro (deadlock, 40001, SQL)');
    assert(results.every(item => item.status === 'fulfilled' && item.value), 'toda reação de quem tem acesso é aceita');
    await settle(hub);
    for (const id of ids) {
      const last = watcher.res.updates().filter(item => item.id === id).at(-1);
      assert(last, `alteração da mensagem ${id} perdida`);
      assert.deepEqual(last.reactions, [{ code: 'party', count: 3 }, { code: 'up', count: 3 }], `contagens finais de ${id}`);
    }
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM channel_reaction WHERE message_id = ANY($1::bigint[])', [ids])).rows[0].n, ids.length * 6);
  });

  await test(`${label}: a revogação concorrente nunca perde para uma reação tardia, e apagar a mensagem leva as reações`, { timeout: 120000 }, async () => {
    const f = await fixture(db);
    const ids: string[] = [];
    for (let index = 0; index < 12; index++) ids.push(await f.send(1, `r${index}`));
    const revoke = (async () => { await new Promise(done => setTimeout(done, 5)); await db.query('DELETE FROM membership WHERE account_id=$1 AND workspace_id=$2', [f.accounts[2], f.workspace]); })();
    const racing = await limited(ids.map(id => () => toggleReaction(db, f.workspace, f.accounts[2], f.tokens[2], 'channel', id, 'up')));
    await revoke;
    assert.deepEqual(racing.filter(item => item.status === 'rejected'), [], 'negar é retorno, não erro');
    const rows = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM channel_reaction WHERE account_id=$1', [f.accounts[2]])).rows[0].n;
    assert.equal(racing.filter(item => item.status === 'fulfilled' && item.value).length, rows, 'cada reação aceita deixou rastro, e só ela');
    for (const id of ids) assert.equal(await toggleReaction(db, f.workspace, f.accounts[2], f.tokens[2], 'channel', id, 'up'), undefined);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM channel_reaction WHERE account_id=$1', [f.accounts[2]])).rows[0].n, rows);
    // Sessão revogada durante a escrita: nada é gravado.
    await db.query('DELETE FROM session WHERE account_id=$1', [f.accounts[3]]);
    assert.equal(await toggleReaction(db, f.workspace, f.accounts[3], f.tokens[3], 'channel', ids[0], 'up'), undefined);
    // Apagar a mensagem (como a retenção faz, em lote) apaga as reações pelo gatilho.
    assert(await toggleReaction(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', ids[0], 'heart'));
    await db.query("UPDATE message SET body = '.', deleted_at = clock_timestamp(), changed_at = clock_timestamp() WHERE id = ANY($1::bigint[])", [ids]);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM channel_reaction WHERE message_id = ANY($1::bigint[])', [ids])).rows[0].n, 0);
    assert.equal(await toggleReaction(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', ids[0], 'heart'), undefined);
  });
}

const memory = await openDatabase();
await scenarios(memory, 'PGlite');
await test('PGlite: encerra', async () => { await memory.close(); });
if (socket) {
  await admin(client => client.query(`CREATE DATABASE ${databaseName}`));
  const pg = await openPostgres(socket, databaseName, user);
  await scenarios(pg, 'PostgreSQL');
  await test('PostgreSQL: encerra e apaga o banco temporário', async () => {
    await pg.close().catch(() => undefined);
    await admin(client => client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`));
  });
} else {
  test('PostgreSQL: reações sob corrida (pule sem TALKBYTE_TEST_SOCKET)', { skip: 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável' }, () => {});
}
