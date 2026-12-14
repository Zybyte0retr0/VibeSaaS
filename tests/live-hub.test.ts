import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { createGate, LiveHub, type CommunityConn, type WorkspaceConn } from '../apps/web/src/live-hub.ts';

// Agendador central do SSE: agrupamento por alvo, cursores diferentes, revogação individual e tick pulado.
// Banco temporário e dados sintéticos; os ticks são chamados à mão (run) para o teste não depender de relógio.
class FakeResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk?: string) {
    if (chunk) this.frames += chunk;
    this.writableEnded = true;
    this.emit('close');
  }
  ids() { return Array.from(this.frames.matchAll(/^id: (\d+)$/gm), match => match[1]); }
  get response() { return this as unknown as ServerResponse; }
}

async function fixture(db: Database) {
  await db.query(`INSERT INTO account (email, name, password)
    SELECT 'hub' || n || '@hub.test', 'Conta ' || n, 'x' FROM generate_series(1, 4) n`);
  const { rows: accounts } = await db.query<{ id: string }>('SELECT id FROM account ORDER BY email');
  await db.query("INSERT INTO workspace (owner_id, name) SELECT id, 'Hub' FROM account WHERE email = 'hub1@hub.test'");
  await db.query('INSERT INTO organization (workspace_id) SELECT id FROM workspace');
  // A conta 4 fica fora do workspace.
  await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, a.id, 'member' FROM workspace w, account a WHERE a.email IN ('hub2@hub.test', 'hub3@hub.test')`);
  const { rows: [{ id: workspace }] } = await db.query<{ id: string }>('SELECT id FROM workspace');
  await db.query("INSERT INTO channel (workspace_id, name) VALUES ($1, 'geral'), ($1, 'outro')", [workspace]);
  const { rows: channels } = await db.query<{ id: string }>('SELECT id FROM channel ORDER BY name');
  const [channel, other] = [channels[0].id, channels[1].id];
  const post = async (target: string, count: number, prefix: string) => {
    for (let index = 1; index <= count; index++) {
      await db.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, $3)',
        [target, accounts[0].id, `${prefix} ${index}`]);
    }
  };
  const tokens: string[] = [];
  for (const account of accounts) tokens.push(await createSession(db, account.id));
  await db.query('UPDATE session SET active_workspace = $1', [workspace]);
  return { accounts: accounts.map(row => row.id), workspace, channel, other, post, tokens };
}

function connect(hub: LiveHub, f: Awaited<ReturnType<typeof fixture>>, token: string, target: string, after: string) {
  const res = new FakeResponse();
  const conn: WorkspaceConn = {
    kind: 'channel', res: res.response, tokenHash: hashToken(token), workspace: f.workspace, target, parent: null,
    after, scope: null, version: null, peer: null, validatedAt: Date.now()
  };
  hub.add(conn);
  return { res, conn };
}

const ids = async (db: Database, channel: string) =>
  (await db.query<{ id: string }>('SELECT id::text FROM message WHERE channel_id = $1 ORDER BY message.id', [channel])).rows.map(row => row.id);

test('agendador: uma consulta de novidades e uma de revalidação por tick, qualquer que seja o número de conexões', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const f = await fixture(db);
    await f.post(f.channel, 3, 'a');
    const all = await ids(db, f.channel);
    const clients = Array.from({ length: 40 }, (_, index) => connect(hub, f, f.tokens[1 + index % 2], f.channel, '0'));
    await hub.run();
    assert.equal(hub.stats.queries, 2, 'uma de novidades e uma de revalidação');
    for (const { res } of clients) assert.deepEqual(res.ids(), all);
    const before = hub.stats.queries;
    await hub.run();
    assert.equal(hub.stats.queries - before, 2);
    for (const { res } of clients) res.end();
  } finally { await db.close(); }
});

test('agendador: cursores diferentes no mesmo alvo recebem só o que vem depois do cursor de cada um', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const f = await fixture(db);
    await f.post(f.channel, 6, 'a');
    await f.post(f.other, 2, 'b');
    const all = await ids(db, f.channel);
    const [other] = await ids(db, f.other);
    const early = connect(hub, f, f.tokens[1], f.channel, '0');
    const middle = connect(hub, f, f.tokens[2], f.channel, all[2]);
    const late = connect(hub, f, f.tokens[1], f.channel, all[5]);
    const elsewhere = connect(hub, f, f.tokens[2], f.other, '0');
    await hub.run();
    assert.deepEqual(early.res.ids(), all);
    assert.deepEqual(middle.res.ids(), all.slice(3));
    assert.deepEqual(late.res.ids(), []);
    assert.match(late.res.frames, /heartbeat/);
    assert.equal(elsewhere.res.ids().length, 2);
    assert(!elsewhere.res.ids().includes(all[0]));
    assert(elsewhere.res.ids().includes(other));
    // Novidade seguinte: cada uma continua do próprio cursor, sem repetir.
    await f.post(f.channel, 1, 'c');
    const next = (await ids(db, f.channel)).at(-1)!;
    await hub.run();
    for (const client of [early, middle, late]) assert.equal(client.res.ids().at(-1), next);
    assert.equal(early.res.ids().filter(id => id === next).length, 1);
    for (const client of [early, middle, late, elsewhere]) client.res.end();
  } finally { await db.close(); }
});

test('agendador: lote cheio não deixa uma conexão adiantada sem receber (rodadas extras)', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const f = await fixture(db);
    await db.query(`INSERT INTO message (channel_id, author_id, body)
      SELECT $1, $2, 'm' || g FROM generate_series(1, 130) g`, [f.channel, f.accounts[0]]);
    const all = await ids(db, f.channel);
    const slow = connect(hub, f, f.tokens[1], f.channel, '0');
    const fast = connect(hub, f, f.tokens[2], f.channel, all[119]);
    await hub.run();
    assert.equal(slow.res.ids().length, 100);
    assert.deepEqual(fast.res.ids(), all.slice(120));
    slow.res.end();
    fast.res.end();
  } finally { await db.close(); }
});

test('agendador: quem não tem acesso ao alvo ou perdeu a sessão não recebe, e a revogação fecha só a conexão afetada', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const f = await fixture(db);
    await f.post(f.channel, 2, 'a');
    const allowed = connect(hub, f, f.tokens[1], f.channel, '0');
    const revoked = connect(hub, f, f.tokens[2], f.channel, '0');
    const stranger = connect(hub, f, f.tokens[3], f.channel, '0');
    await hub.run();
    assert.equal(allowed.res.ids().length, 2);
    assert.equal(revoked.res.ids().length, 2);
    assert.deepEqual(stranger.res.ids(), []);
    assert.match(stranger.res.frames, /event: revoked/);
    assert(stranger.res.writableEnded);

    await db.query('DELETE FROM session WHERE token_hash = $1', [hashToken(f.tokens[2])]);
    await f.post(f.channel, 1, 'b');
    await hub.run();
    assert.match(revoked.res.frames, /event: revoked/);
    assert(revoked.res.writableEnded);
    assert.equal(revoked.res.ids().length, 2, 'a mensagem nova não chega a quem perdeu a sessão');
    assert(!allowed.res.writableEnded);
    assert.equal(allowed.res.ids().length, 3);

    // Saída do workspace: remove a associação e só a conexão dessa conta fecha.
    await db.query('DELETE FROM membership WHERE account_id = $1', [f.accounts[1]]);
    await hub.run();
    assert(allowed.res.writableEnded);
    assert.match(allowed.res.frames, /event: revoked/);
  } finally { await db.close(); }
});

test('agendador: pool cheio pula o tick, mantém as conexões abertas e conta a métrica', async () => {
  const db = await openDatabase();
  let busy = 3;
  const pressured: Database = Object.create(db, {
    pressure: { value: () => ({ busy, waiting: 0, capacity: 4 }) }
  });
  const hub = new LiveHub(pressured);
  try {
    const f = await fixture(db);
    await f.post(f.channel, 1, 'a');
    const client = connect(hub, f, f.tokens[1], f.channel, '0');
    await hub.run();
    assert.equal(hub.stats.skipped, 1);
    assert.equal(hub.stats.queries, 0);
    assert(!client.res.writableEnded);
    assert.deepEqual(client.res.ids(), []);
    busy = 1;
    await hub.run();
    assert.equal(hub.stats.ticks, 1);
    assert.equal(client.res.ids().length, 1);
    client.res.end();
  } finally { await db.close(); }
});

test('agendador: sem revalidação por muito tempo a conexão é encerrada (falha fechada)', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const f = await fixture(db);
    const client = connect(hub, f, f.tokens[1], f.channel, '0');
    client.conn.validatedAt = Date.now() - 60_000;
    // Banco indisponível no tick: a conexão não é revalidada e sai pela varredura.
    const broken: Database = Object.create(db, { query: { value: async () => { throw new Error('indisponível'); } } });
    const failing = new LiveHub(broken);
    const second = connect(failing, f, f.tokens[1], f.channel, '0');
    second.conn.validatedAt = Date.now() - 60_000;
    await failing.run();
    assert.equal(failing.stats.failed, 1);
    assert.equal(failing.stats.closedStale, 1);
    assert(second.res.writableEnded);
    client.res.end();
  } finally { await db.close(); }
});

test('porta de aberturas: limita a concorrência, enfileira e recusa quando a fila enche', async () => {
  const acquire = createGate(2, 2, 200);
  const first = await acquire();
  const second = await acquire();
  assert(first && second);
  const got: { third?: () => void } = {};
  const waiting = acquire().then(release => { got.third = release; });
  const fourth = acquire();
  assert.equal(await acquire(), undefined, 'fila cheia');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(got.third, undefined, 'ainda espera a vaga');
  first();
  await waiting;
  (got as { third?: () => void }).third?.();
  (await fourth)?.();
  second();
  const slow = createGate(1, 1, 30);
  const held = await slow();
  assert.equal(await slow(), undefined, 'tempo de espera esgotado');
  held?.();
});

test('sala de comunidade: remoções com o mesmo removed_at (e no mesmo milissegundo) chegam todas, cada uma uma vez', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    await db.query("INSERT INTO account (email, name, password) VALUES ('c1@hub.test', 'Dona', 'x')");
    const { rows: [{ id: owner }] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email = 'c1@hub.test'");
    await db.query(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
      VALUES ('sala-rm', 'Sala', 'Sintética', 'ia', 'pt', 'BR', 'public', $1)`, [owner]);
    const { rows: [{ id: community }] } = await db.query<{ id: string }>("SELECT id FROM community WHERE slug = 'sala-rm'");
    await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1, $2, 'active')", [community, owner]);
    await db.query("INSERT INTO community_room (community_id, name, position) VALUES ($1, 'geral', 1)", [community]);
    const { rows: [{ id: room }] } = await db.query<{ id: string }>('SELECT id FROM community_room WHERE community_id = $1', [community]);
    for (const body of ['a', 'b', 'c', 'd']) {
      await db.query('INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1, $2, $3, $4)', [community, room, owner, body]);
    }
    const { rows: msgs } = await db.query<{ id: string }>('SELECT id::text FROM community_message ORDER BY id');
    const token = await createSession(db, owner);
    const { rows: [{ version }] } = await db.query<{ version: string }>('SELECT access_version::text AS version FROM community_member WHERE community_id = $1', [community]);
    const res = new FakeResponse();
    const conn: CommunityConn = {
      kind: 'community', res: res.response, tokenHash: hashToken(token), account: owner, community, room, version,
      after: msgs[3].id, cursor: msgs[3].id, since: '2029-12-31T23:59:59.999000Z', sinceId: '0', validatedAt: Date.now()
    };
    hub.add(conn);
    // Três remoções com o mesmo removed_at e uma quarta no mesmo milissegundo, microssegundos depois.
    await db.query("UPDATE community_message SET body = NULL, removed_at = '2030-01-01T00:00:00.123456Z' WHERE id = ANY($1::bigint[])", [[msgs[0].id, msgs[1].id, msgs[2].id]]);
    await db.query("UPDATE community_message SET body = NULL, removed_at = '2030-01-01T00:00:00.123789Z' WHERE id = $1", [msgs[3].id]);
    for (let tick = 0; tick < 4; tick++) await hub.run();
    const removed = Array.from(res.frames.matchAll(/event: removed\ndata: (\{.*\})/g), match => JSON.parse(match[1]).id);
    assert.deepEqual(removed, msgs.map(row => row.id));
    res.end();
  } finally { await db.close(); }
});
