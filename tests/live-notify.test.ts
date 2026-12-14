import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { Client } from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { createChannel, sendChannelMessage } from '../apps/web/src/messages.ts';
import { sendChannelReply } from '../apps/web/src/threads.ts';
import { sendDirect, startDirect } from '../apps/web/src/direct.ts';
import { createCommunity, readable, removeMessage, sendCommunityMessage } from '../apps/web/src/communities.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { LiveHub, type WorkspaceConn } from '../apps/web/src/live-hub.ts';

// Despertador LISTEN/NOTIFY do LiveHub: antecipa o tick, nunca entrega o payload. Dados sintéticos; PGlite sempre,
// PostgreSQL quando TALKBYTE_TEST_SOCKET estiver definido. Os testes usam relógio real (tick de 1 s).
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { name: string; db: Database; close: () => Promise<void> };
const backends: { name: string; open: () => Promise<Opened>; skip?: string }[] = [
  { name: 'PGlite', open: async () => { const db = await openDatabase(); return { name: 'PGlite', db, close: () => db.close() }; } },
  { name: 'PostgreSQL', skip: socket ? undefined : 'defina TALKBYTE_TEST_SOCKET', open: async () => {
    const name = 'notify_' + randomBytes(6).toString('hex');
    const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const db = await openPostgres(socket!, name, 'postgres');
    return { name, db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
  } }
];

class FakeResponse extends EventEmitter {
  destroyed = false; writableEnded = false; frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk?: string) { if (chunk) this.frames += chunk; this.writableEnded = true; this.emit('close'); }
  get response() { return this as unknown as ServerResponse; }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(5);
  return check();
}

async function fixture(db: Database) {
  const ids: string[] = [];
  const tokens: string[] = [];
  for (const n of [1, 2]) {
    const { rows: [row] } = await db.query<{ id: string }>(
      "INSERT INTO account (email, name, password) VALUES ($1, $2, 'x') RETURNING id", [`n${n}@notify.test`, `Conta ${n}`]);
    ids.push(row.id);
    tokens.push(await createSession(db, row.id));
  }
  const { rows: [{ id: workspace }] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'Notify') RETURNING id", [ids[0]]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace]);
  await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1, $2, 'member')", [workspace, ids[1]]);
  await db.query('UPDATE session SET active_workspace = $1', [workspace]);
  await createChannel(db, workspace, ids[0], tokens[0], 'geral');
  const { rows: [{ id: channel }] } = await db.query<{ id: string }>('SELECT id FROM channel');
  return { ids, tokens, workspace, channel };
}

function connect(hub: LiveHub, f: Awaited<ReturnType<typeof fixture>>, token: string, after = '0') {
  const res = new FakeResponse();
  const conn: WorkspaceConn = { kind: 'channel', res: res.response, tokenHash: hashToken(token), workspace: f.workspace, target: f.channel,
    parent: null, after, scope: null, version: null, peer: null, validatedAt: Date.now() };
  hub.add(conn);
  return res;
}
const delivered = (res: FakeResponse, text: string) => res.frames.includes(text);

for (const backend of backends) {
  test(`${backend.name}: mensagem commitada chega em menos de 300 ms com tick de 1 s`, { skip: backend.skip, timeout: 60000 }, async () => {
    const { db, close } = await backend.open();
    const hub = new LiveHub(db);
    try {
      const f = await fixture(db);
      const res = connect(hub, f, f.tokens[1]);
      await hub.run();
      await sleep(250);
      const wakes = hub.stats.wakes;
      for (let round = 1; round <= 5; round++) {
        const started = performance.now();
        assert(await sendChannelMessage(db, f.workspace, f.ids[0], f.tokens[0], f.channel, `ola ${round}`));
        assert(await until(() => delivered(res, `ola ${round}`), 1500), `rodada ${round} sem entrega`);
        const ms = performance.now() - started;
        assert(ms < 300, `rodada ${round}: ${ms.toFixed(0)} ms`);
        await sleep(150);
      }
      assert(hub.stats.wakes > wakes, 'o despertador deve ter sido usado');
      res.end();
    } finally { await close(); }
  });

  test(`${backend.name}: payload tem só tipo e id do alvo, nunca corpo nem dados pessoais`, { skip: backend.skip, timeout: 60000 }, async () => {
    const { db, close } = await backend.open();
    try {
      const f = await fixture(db);
      const payloads: string[] = [];
      await db.watchLive!(payload => { if (payload) payloads.push(payload); }); // '' é o aviso de reconexão
      await sleep(100);
      const secret = 'SEGREDO-corpo-' + randomBytes(4).toString('hex');
      await sendChannelMessage(db, f.workspace, f.ids[0], f.tokens[0], f.channel, secret);
      const { rows: [{ id: parent }] } = await db.query<{ id: string }>('SELECT id::text FROM message');
      await sendChannelReply(db, f.workspace, f.ids[1], f.tokens[1], f.channel, parent, secret);
      const conversation = (await startDirect(db, f.workspace, f.ids[0], f.tokens[0], f.ids[1]))!;
      await sendDirect(db, f.workspace, f.ids[0], f.tokens[0], conversation, secret);
      const community = await createCommunity(db, f.ids[0], f.tokens[0], {
        name: 'Dev com SI', description: 'Superinteligência, AGI e programação', topic: 'SI e AGI', language: 'geral', locale: 'português', visibility: 'public' });
      const room = (await readable(db, f.ids[0], community))!;
      const message = await sendCommunityMessage(db, f.ids[0], f.tokens[0], community, room, secret);
      await removeMessage(db, f.ids[0], f.tokens[0], community, String(message));
      await until(() => payloads.length >= 5);
      const kinds = payloads.map(payload => payload.split(':')[0]);
      for (const kind of ['channel', 'thread', 'direct', 'community']) assert(kinds.includes(kind), `faltou ${kind}: ${payloads.join(',')}`);
      assert.equal(kinds.filter(kind => kind === 'community').length, 2, 'envio e remoção');
      for (const payload of payloads) {
        assert.match(payload, /^(channel|thread|direct|community):[0-9a-f-]{36}$|^(thread):\d+$/);
        assert(!payload.includes(secret) && !payload.includes('notify.test') && !payload.includes('Conta'));
      }
      // Transação revertida não emite nada.
      const count = payloads.length;
      await db.transaction(async tx => { await tx.query("SELECT pg_notify('talkbyte_live', 'channel:x')"); throw new Error('reverter'); }).catch(() => {});
      await sleep(150);
      assert.equal(payloads.length, count);
    } finally { await close(); }
  });

  test(`${backend.name}: rajada de 100 NOTIFYs gera poucos ticks extras e consultas constantes por tick`, { skip: backend.skip, timeout: 60000 }, async () => {
    const { db, close } = await backend.open();
    const hub = new LiveHub(db);
    try {
      const f = await fixture(db);
      const clients = Array.from({ length: 40 }, () => connect(hub, f, f.tokens[1]));
      await hub.run();
      await sleep(250);
      const ticks = hub.stats.ticks;
      const queries = hub.stats.queries;
      const wakes = hub.stats.wakes;
      for (let index = 0; index < 100; index++) await db.query("SELECT pg_notify('talkbyte_live', $1)", [`channel:${f.channel}`]);
      await sleep(900);
      const extra = hub.stats.ticks - ticks;
      assert(hub.stats.wakes - wakes >= 1, 'despertador recebido');
      assert(extra >= 1 && extra <= 10, `ticks extras em 0,9 s: ${extra}`);
      assert.equal(hub.stats.queries - queries, 2 * extra, 'duas consultas por tick, qualquer que seja o número de conexões');
      for (const res of clients) res.end();
    } finally { await close(); }
  });

  test(`${backend.name}: sem despertador o tick de 1 s entrega tudo, sem perder mensagens`, { skip: backend.skip, timeout: 60000 }, async () => {
    const { db, close } = await backend.open();
    const silent: Database = Object.create(db, { watchLive: { value: () => Promise.reject(new Error('sem LISTEN')) } });
    const hub = new LiveHub(silent);
    try {
      const f = await fixture(db);
      const res = connect(hub, f, f.tokens[1]);
      await hub.run();
      for (let index = 1; index <= 5; index++) await sendChannelMessage(db, f.workspace, f.ids[0], f.tokens[0], f.channel, `poll ${index}`);
      assert(await until(() => delivered(res, 'poll 5'), 2500));
      for (let index = 1; index <= 5; index++) assert(delivered(res, `poll ${index}`));
      assert.equal(hub.stats.wakes, 0);
      res.end();
    } finally { await close(); }
  });
}

test('PostgreSQL: queda da conexão LISTEN cai para o polling, reconecta e volta a entregar em menos de 300 ms', { skip: socket ? undefined : 'defina TALKBYTE_TEST_SOCKET', timeout: 60000 }, async () => {
  const { name, db, close } = await backends[1].open();
  const hub = new LiveHub(db);
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  try {
    const f = await fixture(db);
    const res = connect(hub, f, f.tokens[1]);
    await hub.run();
    await sleep(500);
    const stats = (db as unknown as { stats(): { peak: number } }).stats();
    const listeners = () => admin.query("SELECT pid FROM pg_stat_activity WHERE datname=$1 AND application_name='talkbyte-access'", [name]);
    assert.equal((await listeners()).rowCount, 1, 'uma conexão LISTEN dedicada, fora do pool de consultas');
    assert(stats.peak <= 4);
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND application_name='talkbyte-access'", [name]);
    await sleep(100);
    await sendChannelMessage(db, f.workspace, f.ids[0], f.tokens[0], f.channel, 'durante a queda');
    assert(await until(() => delivered(res, 'durante a queda'), 2500), 'o polling deve entregar durante a queda');
    // Reconexão com backoff (1 s) e volta ao despertador.
    assert(await until(() => hub.stats.wakes >= 1, 4000), 'reconectou e acordou o hub');
    await sleep(300);
    const started = performance.now();
    await sendChannelMessage(db, f.workspace, f.ids[0], f.tokens[0], f.channel, 'depois da queda');
    assert(await until(() => delivered(res, 'depois da queda'), 1500));
    assert(performance.now() - started < 300, `${(performance.now() - started).toFixed(0)} ms`);
    res.end();
  } finally { await admin.end(); await close(); }
});
