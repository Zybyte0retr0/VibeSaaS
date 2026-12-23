import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { Client } from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { LiveHub, type WorkspaceConn } from '../apps/web/src/live-hub.ts';
import { changeMessage } from '../apps/web/src/message-edit.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

// Edições e exclusões no LiveHub e sob concorrência. PGlite sempre; PostgreSQL real (pool de produção) com TALKBYTE_TEST_SOCKET.
// Invariantes: nenhuma alteração confirmada é perdida pelo cursor (changed_at, id), a ordem entregue é a da trava da sala,
// o teto por hora vale sob corrida, e a revogação concorrente nunca deixa uma escrita passar depois dela.
class FakeResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk?: string) { if (chunk) this.frames += chunk; this.writableEnded = true; this.emit('close'); }
  get response() { return this as unknown as ServerResponse; }
  updates() { return Array.from(this.frames.matchAll(/^event: updated\ndata: (.*)$/gm), match => JSON.parse(match[1]) as { id: string; body: string; edited: boolean; deleted: boolean; root?: boolean }); }
}

const socket = process.env.TALKBYTE_TEST_SOCKET;
const user = process.env.TALKBYTE_AUDIT_USER ?? 'postgres';
const databaseName = 'medit_' + randomUUID().replaceAll('-', '').slice(0, 12);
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
  await test(`${label}: o hub entrega cada alteração uma vez, em ordem, só das mensagens que a conexão já recebeu`, { timeout: 60000 }, async () => {
    const f = await fixture(db);
    // O hub também acorda sozinho (NOTIFY e tick de 1 s) e, no meio das escritas, entregaria a primeira edição antes da exclusão. Enquanto
    // `held`, ele vê o pool sem vaga e pula o tick, como em produção; assim as três alterações chegam juntas.
    let held = false;
    const hub = new LiveHub({ ...db, pressure: () => held ? { busy: 1, waiting: 1, capacity: 1 } : db.pressure?.() ?? { busy: 0, waiting: 0, capacity: 4 } });
    const one = await f.send(1, 'um');
    const two = await f.send(1, 'dois');
    const three = await f.send(2, 'três');
    const a = watch(hub, f, 2, three, longAgo);
    const early = watch(hub, f, 3, one, longAgo); // só tinha a mensagem 1: a 2 e a 3 chegam como mensagens novas no primeiro tick
    await settle(hub);
    assert.deepEqual(a.res.updates(), []);
    held = true;
    while (hub['running']) await new Promise(done => setTimeout(done, 5)); // um tick iniciado antes ainda pode estar lendo
    assert.equal((await changeMessage(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', one, 'um editado'))?.channel, f.channel);
    assert((await changeMessage(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', two, null)));
    assert((await changeMessage(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', one, 'um editado de novo')));
    held = false;
    await settle(hub);
    assert.deepEqual(a.res.updates().map(item => [item.id, item.body, item.edited, item.deleted]),
      [[two, '', false, true], [one, 'um editado de novo', true, false]], 'ordem de alteração, estado final de cada mensagem');
    assert.deepEqual(early.res.updates().map(item => item.id), [two, one], 'a 2 já tinha chegado como mensagem; a exclusão chega depois');
    assert.match(early.res.frames, new RegExp(`id: ${two}\\nevent: message\\ndata: .*"body":"dois"`), 'a 2 chegou como mensagem nova antes de ser apagada');
    await settle(hub);
    assert.equal(a.res.updates().length, 2, 'cada alteração é entregue uma vez');
    // Perdeu o acesso: a conexão é revogada e nada mais é entregue.
    await db.query('DELETE FROM membership WHERE account_id=$1', [f.accounts[2]]);
    assert((await changeMessage(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', one, 'depois da revogação')));
    await settle(hub);
    assert.match(a.res.frames, /event: revoked/);
    assert.doesNotMatch(a.res.frames, /depois da revogação/);
    assert.equal(a.res.updates().length, 2);
  });

  await test(`${label}: alterações simultâneas de várias contas chegam todas ao hub, com o estado final`, { timeout: 120000 }, async () => {
    const f = await fixture(db);
    const hub = new LiveHub(db);
    const ids = new Map<string, number>();
    for (let round = 0; round < 8; round++) for (const index of [1, 2, 3]) ids.set(await f.send(index, `m${round}-${index}`), index);
    const last = [...ids.keys()].at(-1)!;
    const watcher = watch(hub, f, 0, last, longAgo);
    const stop = { done: false };
    const ticking = (async () => { while (!stop.done) { await hub.run(); await new Promise(done => setTimeout(done, 5)); } })();
    // Cada conta edita (duas vezes) e apaga uma parte das próprias mensagens, ao mesmo tempo, enquanto outras mensagens são enviadas.
    let results: PromiseSettledResult<unknown>[];
    try {
      results = await limited<unknown>([
        ...[...ids].flatMap(([id, index]) => [
          () => changeMessage(db, f.workspace, f.accounts[index], f.tokens[index], 'channel', id, `final-${id}`),
          async () => { await changeMessage(db, f.workspace, f.accounts[index], f.tokens[index], 'channel', id, `meio-${id}`); return Number(id) % 3 === 0
            ? changeMessage(db, f.workspace, f.accounts[index], f.tokens[index], 'channel', id, null) : undefined; }
        ]),
        ...[1, 2, 3].map(index => () => f.send(index, 'nova durante as edições'))
      ]);
    } finally { stop.done = true; await ticking; }
    assert.deepEqual(results.filter(item => item.status === 'rejected'), [], 'nenhum erro (deadlock, 40001, SQL)');
    await settle(hub);
    const final = await db.query<{ id: string; body: string; deleted: boolean }>(
      'SELECT id::text AS id, CASE WHEN deleted_at IS NULL THEN body ELSE \'\' END AS body, deleted_at IS NOT NULL AS deleted FROM message WHERE channel_id=$1 AND id <= $2::bigint', [f.channel, last]);
    const seen = new Map<string, { body: string; deleted: boolean }>();
    for (const item of watcher.res.updates()) seen.set(item.id, { body: item.body, deleted: item.deleted });
    for (const row of final.rows) {
      const got = seen.get(row.id);
      assert(got, `alteração da mensagem ${row.id} perdida`);
      const detail = (await db.query('SELECT id, to_char(changed_at AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.US\') AS at FROM message WHERE channel_id=$1 AND changed_at IS NOT NULL ORDER BY changed_at, id', [f.channel])).rows;
      assert.deepEqual(got, { body: row.body, deleted: row.deleted }, `estado final da mensagem ${row.id}; cursor ${watcher.conn.since}/${watcher.conn.sinceId}; banco ${JSON.stringify(detail)}; frames ${JSON.stringify(watcher.res.updates())}`);
    }
    // Ordem: o estado entregue por último nunca é mais antigo que o gravado (a mesma mensagem não volta atrás).
    for (const [id, state] of seen) {
      const own = watcher.res.updates().filter(item => item.id === id);
      assert.deepEqual({ body: own.at(-1)!.body, deleted: own.at(-1)!.deleted }, state);
    }
  });

  await test(`${label}: o teto de 120 por hora vale sob corrida e a revogação concorrente nunca perde para uma escrita tardia`, { timeout: 120000 }, async () => {
    const f = await fixture(db);
    const ids: string[] = [];
    for (let index = 0; index < 20; index++) ids.push(await f.send(1, `x${index}`));
    await db.query(`INSERT INTO message (channel_id, author_id, body, edited_at, changed_at) SELECT $1, $2, 'y', now(), now() FROM generate_series(1, 105)`, [f.channel, f.accounts[1]]);
    const outcomes = await limited(ids.map(id => () => changeMessage(db, f.workspace, f.accounts[1], f.tokens[1], 'channel', id, `novo-${id}`)));
    const accepted = outcomes.filter(item => item.status === 'fulfilled' && item.value).length;
    const blocked = outcomes.filter(item => item.status === 'rejected').length;
    assert.equal(accepted, 15, 'só 15 vagas restavam (105 já usadas)');
    assert.equal(blocked, 5);
    assert(outcomes.filter(item => item.status === 'rejected').every(item => /Limite de 120/.test(String((item as PromiseRejectedResult).reason?.message))));
    // Revogação em corrida: depois do commit da revogação toda alteração é negada; antes dela, só valem as que terminaram.
    const g = await fixture(db);
    const mine: string[] = [];
    for (let index = 0; index < 12; index++) mine.push(await g.send(2, `r${index}`));
    const revoke = (async () => { await new Promise(done => setTimeout(done, 5)); await db.query('DELETE FROM membership WHERE account_id=$1 AND workspace_id=$2', [g.accounts[2], g.workspace]); })();
    const racing = await limited(mine.map(id => () => changeMessage(db, g.workspace, g.accounts[2], g.tokens[2], 'channel', id, `corrida-${id}`)));
    await revoke;
    assert.deepEqual(racing.filter(item => item.status === 'rejected'), [], 'negar é retorno, não erro');
    const before = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM message WHERE changed_at IS NOT NULL AND author_id=$1', [g.accounts[2]])).rows[0].n;
    assert.equal(racing.filter(item => item.status === 'fulfilled' && item.value).length, before, 'cada alteração aceita deixou rastro, e só ela');
    for (const id of mine) assert.equal(await changeMessage(db, g.workspace, g.accounts[2], g.tokens[2], 'channel', id, 'tarde demais'), undefined);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM message WHERE changed_at IS NOT NULL AND author_id=$1', [g.accounts[2]])).rows[0].n, before);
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
  test('PostgreSQL: edição e exclusão sob corrida (pule sem TALKBYTE_TEST_SOCKET)', { skip: 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável' }, () => {});
}
