import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Agent, request } from 'node:http';
import { test } from 'node:test';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Ensaio de carga do SSE (opt-in: TALKBYTE_PERF=1). Servidor real, conexões HTTP reais, dados sintéticos.
// Padrão: PGlite. Em PostgreSQL: TALKBYTE_PERF_SOCKET (diretório do socket) + TALKBYTE_PERF_DATABASE=sse_<número>
// (banco próprio, vazio e descartável; nunca os bancos fixos de teste). TALKBYTE_SSE_SIZES="200,500" muda as cargas.
// Meta: 0 recusas, consultas por segundo proporcionais aos alvos (canais) e não às conexões, entrega p95 < 1,5 s.
const skip = process.env.TALKBYTE_PERF !== '1' ? 'defina TALKBYTE_PERF=1' : false;
const sizes = (process.env.TALKBYTE_SSE_SIZES ?? '200,500').split(',').map(Number);
const channelsCount = 20;
const perAccount = 4;

async function open(): Promise<Database> {
  const socket = process.env.TALKBYTE_PERF_SOCKET;
  if (!socket) return openDatabase();
  const name = process.env.TALKBYTE_PERF_DATABASE ?? '';
  assert.match(name, /^sse_\d+$/, 'Use um banco descartável chamado sse_<número>.');
  return openPostgres(socket, name, process.env.TALKBYTE_PERF_USER ?? 'postgres');
}

function percentile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

test('SSE em escala: conexões simultâneas sem recusa, consultas por alvo e entrega abaixo de 1,5 s', { skip, timeout: 600000 }, async t => {
  const db = await open();
  let queries = 0;
  const counted: Database = Object.create(db, {
    query: { value: (sql: string, params?: unknown[]) => { queries++; return db.query(sql, params); } }
  });
  const server = createTalkByteServer(counted);
  const agent = new Agent({ keepAlive: true, maxSockets: Infinity });
  t.after(async () => { agent.destroy(); server.close(); server.closeAllConnections(); await db.close(); });

  const accountsNeeded = Math.ceil(Math.max(...sizes) / perAccount);
  await db.query(`INSERT INTO account (email, name, password)
    SELECT 'sse' || n || '@sse.test', 'Conta ' || n, 'x' FROM generate_series(1, $1::int) n`, [accountsNeeded]);
  await db.query(`INSERT INTO workspace (owner_id, name) SELECT id, 'Carga' FROM account WHERE email = 'sse1@sse.test'`);
  await db.query('INSERT INTO organization (workspace_id) SELECT id FROM workspace');
  await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, a.id, 'member' FROM workspace w, account a WHERE a.email <> 'sse1@sse.test'`);
  await db.query(`INSERT INTO channel (workspace_id, name) SELECT w.id, 'canal-' || n
    FROM workspace w, generate_series(1, $1::int) n`, [channelsCount]);
  const channels = (await db.query<{ id: string }>('SELECT id::text FROM channel ORDER BY name')).rows.map(row => row.id);
  const { rows: accounts } = await db.query<{ id: string }>('SELECT id FROM account ORDER BY email');
  const workspace = (await db.query<{ id: string }>('SELECT id::text FROM workspace')).rows[0].id;
  const cookies: string[] = [];
  for (const account of accounts) cookies.push('tb_session=' + await createSession(db, account.id));
  await db.query('UPDATE session SET active_workspace = $1', [workspace]);

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  const latencies = new Map<string, number>();

  for (const size of sizes) {
    const received: number[] = [];
    let refused = 0;
    let opened = 0;
    const sockets: { destroy(): void }[] = [];
    const sentAt = new Map<string, number>();
    const label = `carga ${size}`;
    const base = (await db.query<{ id: string }>("SELECT COALESCE(max(id), 0)::text AS id FROM message")).rows[0].id;
    const connect = (index: number) => new Promise<void>(resolve => {
      const channel = channels[index % channelsCount];
      const req = request({
        host: '127.0.0.1', port, agent, path: `/events?channel=${channel}&after=${base}`,
        headers: { Cookie: cookies[Math.floor(index / perAccount)] }
      }, res => {
        if (res.statusCode !== 200) { refused++; res.resume(); resolve(); return; }
        opened++;
        sockets.push(res);
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          const match = chunk.match(new RegExp(`${label} (?:tick|notify):([\\w-]+)`));
          if (match && sentAt.has(match[1])) received.push(performance.now() - sentAt.get(match[1])!);
        });
        resolve();
      });
      req.on('error', () => { refused++; resolve(); });
      req.end();
    });

    const before = process.hrtime.bigint();
    await Promise.all(Array.from({ length: size }, (_, index) => connect(index)));
    const connectMs = Number(process.hrtime.bigint() - before) / 1e6;
    assert.equal(refused, 0, `${label}: ${refused} conexões recusadas`);
    assert.equal(opened, size);

    // Janela parada: consultas por segundo com todas as conexões abertas e sem mensagens novas.
    await new Promise(resolve => setTimeout(resolve, 1500));
    const startQueries = queries;
    const window = 6000;
    await new Promise(resolve => setTimeout(resolve, window));
    const perSecond = (queries - startQueries) / (window / 1000);

    // Entrega: uma mensagem por canal; cada conexão do canal mede o tempo até recebê-la. Duas rodadas por carga:
    // só com o tick de 1 s e com o despertador NOTIFY (o que o app faz no commit de cada mensagem).
    for (const mode of ['tick', 'notify'] as const) {
      received.length = 0;
      const tag = `${label} ${mode}`;
      for (const channel of channels) {
        await db.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, $3)',
          [channel, accounts[0].id, `${tag}:${channel}`]);
        if (mode === 'notify') await db.query('SELECT pg_notify($1, $2)', ['talkbyte_live', `channel:${channel}`]);
        sentAt.set(channel, performance.now());
      }
      const deadline = Date.now() + 15000;
      while (received.length < size && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      const p50 = percentile(received, 0.5);
      const p95 = percentile(received, 0.95);
      latencies.set(tag, p95);
      const pool = (db as unknown as { stats?: () => { peak: number; maxWaitMs: number } }).stats?.();
      t.diagnostic(`${tag}: abertas ${opened}/${size} em ${connectMs.toFixed(0)} ms, recusadas ${refused}; ` +
        `${perSecond.toFixed(1)} consultas/s com ${channelsCount} alvos (${(perSecond / size).toFixed(2)} por conexão); ` +
        `entrega ${received.length}/${size} p50 ${p50.toFixed(0)} ms p95 ${p95.toFixed(0)} ms` +
        (pool ? `; pool: pico ${pool.peak}, espera máxima ${pool.maxWaitMs.toFixed(0)} ms` : ''));
      assert.equal(received.length, size, `${tag}: entregas faltando`);
      assert(p95 < 1500, `${tag}: p95 ${p95.toFixed(0)} ms`);
      // Proporcional aos alvos: no máximo 3 tipos de consulta por tick, nunca 2 por conexão.
      assert(perSecond < Math.max(12, channelsCount), `${tag}: ${perSecond.toFixed(1)} consultas/s`);
      sentAt.clear();
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => setTimeout(resolve, 300));
  }
});
