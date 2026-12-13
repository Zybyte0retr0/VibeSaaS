import { exerciseGateway } from './gateway-scenario.ts';
import { createSession } from '../apps/web/src/auth.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { DatabaseUnavailable } from '../apps/web/src/database.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

const socket = process.env.TALKBYTE_TEST_SOCKET;
test('PostgreSQL isolado: saturação, recuperação e carga em dois canais', {
  skip: !socket, timeout: 165000
}, async t => {
  assert.match(socket!, /^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  const control = new Client({ host: socket, port: 5432, user: 'postgres', database: 'pool_test',
    ssl: false, application_name: 'observer', query_timeout: 5000 });
  await control.connect();
  t.after(() => control.end());
  const { rows: [check] } = await control.query("SELECT current_setting('listen_addresses') AS tcp, to_regclass('account') AS existing");
  assert.equal(check.tcp, '');
  assert.equal(check.existing, null);
  const db = await openPostgres(socket!, 'pool_test', 'postgres');
  let closed = false;
  t.after(async () => { if (!closed) await db.close(); });
  await exerciseGateway(db);
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const health = () => fetch(`http://127.0.0.1:${address.port}/health`, { signal: AbortSignal.timeout(4000) });
  const gate = Promise.withResolvers<void>();
  const full = Promise.withResolvers<void>();
  let busy = 0;
  const holds = Array.from({ length: 4 }, () => db.transaction(async () => {
    if (++busy === 4) full.resolve();
    await gate.promise;
  }));
  try {
    await full.promise;
    const response = await health();
    assert.equal(response.status, 503);
    assert.match(await response.text(), /^Banco temporariamente indisponível/);
    gate.resolve();
    await Promise.all(holds);
    assert.equal((await health()).status, 200);
  } finally {
    gate.resolve();
    server.close();
  }
  await assert.rejects(db.query('SELECT pg_sleep(7)'), DatabaseUnavailable);
  const { rows: [user] } = await control.query("INSERT INTO account (email,name,password) VALUES ('load@pool.test','fixture','fixture') RETURNING id");
  const { rows: [space] } = await control.query("INSERT INTO workspace(owner_id,name) VALUES ($1,'fixture') RETURNING id", [user.id]);
  const { rows: channels } = await control.query("INSERT INTO channel(workspace_id,name) VALUES ($1,'a'), ($1,'b') RETURNING id", [space.id]);
  const token = await createSession(db, user.id);
  const expected = new Set<string>();
  async function write(body: string, index: number) {
    assert(await sendChannelMessage(db, space.id, user.id, token, channels[index % 2].id, body));
    expected.add(body);
  }
  const terminate = async (pid: number) => {
    const killed = await control.query(`SELECT pg_terminate_backend(pid, 1000) AS ok FROM pg_stat_activity
      WHERE pid=$1 AND datname=current_database() AND application_name='talkbyte'`, [pid]);
    assert.equal(killed.rows[0]?.ok, true);
  };
  const pidQuery = 'SELECT pg_backend_pid() AS pid';
  async function verifyCapacity(lostPid: number) {
    const results = await Promise.all(Array.from({ length: 4 }, () =>
      db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid, pg_sleep(0.05)')));
    const pids = new Set(results.map(r => r.rows[0].pid));
    assert.equal(pids.size, 4);
    assert(!pids.has(lostPid));
  }
  const idle = (await db.query<{pid: number}>(pidQuery)).rows[0].pid;
  await terminate(idle);
  await delay(100);
  await verifyCapacity(idle);
  await write('after-idle', 0);

  for (const workers of [4, 8]) {
    const times: number[] = [];
    const start = performance.now();
    const jobs = Array.from({ length: workers }, async (_, worker) => {
      for (let i = 0; performance.now() - start < 60000; i++) {
        const at = performance.now();
        if (i % 2) await write(`${workers}-${worker}-${i}`, worker);
        else await db.query('SELECT id FROM message WHERE channel_id=$1 ORDER BY id DESC LIMIT 5', [channels[worker % 2].id]);
        times.push(performance.now() - at);
        await delay(5);
      }
    });
    const failure = async () => {
      await delay(1000);
      let lost = 0;
      let lostPid = 0;
      await assert.rejects(db.transaction(async tx => {
        const { rows: [backend] } = await tx.query<{pid: number}>(pidQuery);
        await tx.query("INSERT INTO message(channel_id,author_id,body) VALUES ($1,$2,'rollback')", [channels[0].id, user.id]);
        lost = performance.now();
        lostPid = backend.pid;
        await terminate(lostPid);
        await tx.query('SELECT 1');
      }), DatabaseUnavailable);
      await write(`recovered-${workers}`, 1);
      const recoveryMs = performance.now() - lost;
      await verifyCapacity(lostPid);
      assert(performance.now() - lost < 1500);
      t.diagnostic(JSON.stringify({ workers, recoveryMs }));
    };
    await Promise.all([...jobs, failure()]);
    const seconds = (performance.now() - start) / 1000;
    times.sort((a,b) => a-b);
    t.diagnostic(JSON.stringify({ workers, ops: times.length, perSecond: times.length / seconds,
      p95ms: times[Math.floor(times.length * .95)], ...db.stats() }));
    assert.equal(db.stats().peak, 4);
    assert.equal(db.stats().waiting, 0);
  }
  const { rows } = await control.query('SELECT body FROM message');
  assert.equal(rows.length, expected.size);
  for (const row of rows) assert(expected.delete(row.body));
  assert.equal(expected.size, 0);
  await db.close();
  closed = true;
  // Pool.end() closes client sockets before all server processes leave pg_stat_activity.
  const end = performance.now();
  for (;;) {
    const remaining = await control.query("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND application_name='talkbyte'");
    assert(performance.now() - end < 1500, 'pool deixou sessões no servidor');
    if (!remaining.rowCount) break;
    await delay(20);
  }
  t.diagnostic(JSON.stringify({ drainMs: performance.now() - end, confirmed: rows.length }));
});

test('PostgreSQL: mudança de papel invalida o stream em outra instância após commit', { skip: !socket }, async t => {
  assert.match(socket!, /^\/tmp\/talkbyte-pg\.[a-zA-Z0-9]{8}$/);
  const { changeMember } = await import('../apps/web/src/collaboration.ts');
  const { insertWorkspace } = await import('../apps/web/src/workspaces.ts');
  const { getViewer } = await import('../apps/web/src/auth.ts');
  const { workspaceEvents } = await import('../apps/web/src/workspace-events.ts');
  const { ServerResponse, IncomingMessage } = await import('node:http');
  const { Socket } = await import('node:net');
  const first = await openPostgres(socket!, 'pool_test', 'postgres');
  t.after(() => first.close());
  const second = await openPostgres(socket!, 'pool_test', 'postgres');
  t.after(() => second.close());
  const { rows: [owner, member] } = await first.query<{id:string}>(`
    INSERT INTO account(name,email,password) VALUES ('O','o@example.test','fixture'),('M','m@example.test','fixture') RETURNING id`);
  const space = await first.transaction(tx => insertWorkspace(tx, owner.id, 'Equipe'));
  await first.query("INSERT INTO membership VALUES ($1,$2,'member')", [space,member.id]);
  await first.query('UPDATE account SET preferred_workspace=$1 WHERE id=$2', [space,member.id]);
  const token = await createSession(first, member.id);
  const ownerToken = await createSession(first, owner.id);
  const viewer = await getViewer(second, token);
  assert(viewer?.active);
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const bind = workspaceEvents(second);
  assert(await bind(response, viewer, viewer.active, token));
  response.writeHead(200);
  assert(await changeMember(first, space, owner.id, ownerToken, member.id, 'guest'));
  for (let i = 0; i < 100 && !response.writableEnded; i++) await delay(10);
  assert(response.writableEnded);
});
