import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { LiveHub } from '../apps/web/src/live-hub.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { cleanupSessions, startSessionCleanup } from '../apps/web/src/session-cleanup.ts';

// Limpeza de sessões vencidas. Dados sintéticos; PGlite e, com TALKBYTE_TEST_SOCKET, PostgreSQL (banco próprio).
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'sess_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

class FakeResponse extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk?: string) { if (chunk) this.frames += chunk; this.writableEnded = true; this.emit('close'); }
  get response() { return this as unknown as ServerResponse; }
}

async function account(db: Database) {
  const { rows: [{ id }] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1, 'Conta', 'x') RETURNING id", [`s${randomBytes(4).toString('hex')}@sess.test`]);
  return id;
}
// Sessões sintéticas com expiração relativa (em segundos; negativo = já vencida).
async function sessions(db: Database, owner: string, offsets: number[]) {
  const hashes: string[] = [];
  for (const offset of offsets) {
    const hash = hashToken(randomBytes(8).toString('hex'));
    await db.query("INSERT INTO session (token_hash, account_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3::int))", [hash, owner, offset]);
    hashes.push(hash);
  }
  return hashes;
}
const present = async (db: Database, hashes: string[]) =>
  (await db.query<{ token_hash: string }>('SELECT token_hash FROM session WHERE token_hash = ANY($1::text[])', [hashes])).rows.map(row => row.token_hash);

function suite(label: string, open: () => Promise<Opened>, skip: string | false = false) {
  test(`${label}: migração 1024 cria o índice de expiração e reabre sem erro`, { skip }, async () => {
    const { db, close } = await open();
    try {
      assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version = 1024')).rows.length, 1);
      assert.equal((await db.query("SELECT 1 FROM pg_indexes WHERE indexname = 'session_by_expiry'")).rows.length, 1);
    } finally { await close(); }
  });

  test(`${label}: apaga vencidas além da retenção, em lotes, e nunca as válidas ou recém-vencidas`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await account(db);
      const old = await sessions(db, owner, [-7200, -9000, -86_400, -100_000, -200_000]);
      const recent = await sessions(db, owner, [-60, -1800]);
      const valid = await sessions(db, owner, [60, 3600, 86_400]);
      const current = await createSession(db, owner);
      assert.equal(await cleanupSessions(db, 3600, 2), old.length, 'lotes de 2, 5 apagadas');
      assert.deepEqual(await present(db, old), []);
      assert.deepEqual((await present(db, recent)).sort(), [...recent].sort());
      assert.deepEqual((await present(db, valid)).sort(), [...valid].sort());
      assert.equal((await present(db, [hashToken(current)])).length, 1);
      assert.equal(await cleanupSessions(db), 0, 'segunda passada não encontra nada');
      // Mesmo com retenção zero, só o que já venceu sai.
      await cleanupSessions(db, 0);
      assert.deepEqual(await present(db, recent), []);
      assert.deepEqual((await present(db, valid)).sort(), [...valid].sort());
    } finally { await close(); }
  });

  test(`${label}: pool sob pressão adia a limpeza sem apagar nada`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await account(db);
      const old = await sessions(db, owner, [-86_400]);
      const pressured: Database = Object.create(db, { pressure: { value: () => ({ busy: 3, waiting: 0, capacity: 4 }) } });
      assert.equal(await cleanupSessions(pressured), -2);
      assert.equal((await present(db, old)).length, 1);
    } finally { await close(); }
  });

  test(`${label}: a limpeza na abertura não sobrepõe execuções e conexões ao vivo seguem coerentes`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const owner = await account(db);
      const { rows: [{ id: workspace }] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'W') RETURNING id", [owner]);
      await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace]);
      const { rows: [{ id: channel }] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1, 'geral') RETURNING id", [workspace]);
      await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, 'oi')", [channel, owner]);
      const [live] = await sessions(db, owner, [3600]);
      const [dead] = await sessions(db, owner, [-86_400]);
      const hub = new LiveHub(db);
      const connect = (hash: string) => {
        const res = new FakeResponse();
        hub.add({ kind: 'channel', res: res.response, tokenHash: hash, workspace, target: channel, parent: null, after: '0',
          scope: null, version: null, peer: null, validatedAt: Date.now() });
        return res;
      };
      const open1 = connect(live);
      const closed = connect(dead);
      await hub.run();
      assert(!open1.writableEnded && /event: message/.test(open1.frames));
      assert(closed.writableEnded && /event: revoked/.test(closed.frames), 'vencida já era recusada pela revalidação');
      // Duas limpezas simultâneas nunca rodam ao mesmo tempo (contagem de transações em voo).
      let inflight = 0, peak = 0;
      const watched: Database = Object.create(db, { transaction: { value: async <T>(operation: Parameters<Database['transaction']>[0]) => {
        inflight++; peak = Math.max(peak, inflight);
        try { return await db.transaction(operation) as T; } finally { inflight--; }
      } } });
      const stop = startSessionCleanup(watched, 5, 3600);
      await new Promise(resolve => setTimeout(resolve, 150));
      stop();
      assert.equal(peak, 1);
      assert.deepEqual(await present(db, [dead]), [], 'executou na abertura');
      assert.deepEqual(await present(db, [live]), [live]);
      await hub.run();
      assert(!open1.writableEnded, 'a conexão da sessão válida continua aberta');
      open1.end();
    } finally { await close(); }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, socket ? false : 'defina TALKBYTE_TEST_SOCKET');

test('PostgreSQL: com a trava consultiva ocupada por outra limpeza, esta não apaga nada', { skip: socket ? false : 'defina TALKBYTE_TEST_SOCKET' }, async () => {
  const { db, close } = await postgres();
  try {
    const owner = await account(db);
    const old = await sessions(db, owner, [-86_400]);
    await db.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('talkbyte.session.cleanup'), 1)");
      assert.equal(await cleanupSessions(db), -1);
    });
    assert.equal((await present(db, old)).length, 1);
    assert.equal(await cleanupSessions(db), 1);
  } finally { await close(); }
});
