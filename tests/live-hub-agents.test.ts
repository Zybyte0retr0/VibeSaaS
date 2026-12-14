import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { test } from 'node:test';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { LiveHub, type AgentConn, type RemoteConn } from '../apps/web/src/live-hub.ts';

// Sessões de agente e remotas no agendador central: consultas constantes por tick, revalidação individual,
// entrega sem duplicar nem perder e falha fechada. Banco temporário e dados sintéticos; ticks chamados à mão.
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
  ids() { return Array.from(this.frames.matchAll(/^id: (\d+)$/gm), match => Number(match[1])); }
  get response() { return this as unknown as ServerResponse; }
}

type Env = { account: string; workspace: string; device: string; token: string; agent: string; remote: string };

async function environments(db: Database, count: number): Promise<Env[]> {
  const out: Env[] = [];
  for (let n = 1; n <= count; n++) {
    const { rows: [{ id: account }] } = await db.query<{ id: string }>(
      "INSERT INTO account (email, name, password) VALUES ($1, $2, 'x') RETURNING id", [`ag${n}@hub.test`, `Dono ${n}`]);
    const { rows: [{ id: workspace }] } = await db.query<{ id: string }>(
      "INSERT INTO workspace (owner_id, name) VALUES ($1, 'Agentes') RETURNING id", [account]);
    await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace]);
    const { rows: [{ id: device }] } = await db.query<{ id: string }>(
      'INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3) RETURNING id', [workspace, 'Bridge', hashToken(`dispositivo-${n}`)]);
    const { rows: [{ id: agent }] } = await db.query<{ id: string }>(
      "INSERT INTO agent_job (owner_id, workspace_id, device_id, model, state, sequence) VALUES ($1, $2, $3, 'm', 'running', 2) RETURNING id", [account, workspace, device]);
    await db.query("INSERT INTO agent_job_event (session_id, sequence, state, kind) VALUES ($1, 1, 'pending', 'state'), ($1, 2, 'running', 'state')", [agent]);
    const { rows: [{ id: remote }] } = await db.query<{ id: string }>(
      "INSERT INTO remote_session (device_id, operation, state, sequence) VALUES ($1, 'bridge.probe', 'running', 2) RETURNING id", [device]);
    await db.query("INSERT INTO remote_session_event (session_id, sequence, state) VALUES ($1, 1, 'pending'), ($1, 2, 'running')", [remote]);
    out.push({ account, workspace, device, token: await createSession(db, account), agent, remote });
  }
  return out;
}

const texts = new Map<string, string>([['3', 'olá']]);
function agentConn(env: Env, cursor = 0) {
  const res = new FakeResponse();
  const conn: AgentConn = {
    kind: 'agent', res: res.response, tokenHash: hashToken(env.token), account: env.account, workspace: env.workspace,
    job: env.agent, cursor, validatedAt: Date.now(), text: (_state, sequence) => texts.get(String(sequence))
  };
  return { res, conn };
}
function remoteConn(env: Env, cursor = 0) {
  const res = new FakeResponse();
  const conn: RemoteConn = {
    kind: 'remote', res: res.response, tokenHash: hashToken(env.token), workspace: env.workspace, job: env.remote,
    cursor, validatedAt: Date.now()
  };
  return { res, conn };
}

test('agente: consultas por tick não crescem com as conexões, entrega sem duplicar e texto só da memória', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const envs = await environments(db, 6);
    const clients = envs.flatMap(env => [0, 1, 2, 3].map(() => { const c = agentConn(env, 0); hub.add(c.conn); return c; }));
    await hub.runAgents();
    assert.equal(hub.stats.queries, 1, 'uma consulta para as 24 conexões');
    for (const { res } of clients) assert.deepEqual(res.ids(), [1, 2]);
    // Nova rodada com evento de texto e uma conexão adiantada: cada uma recebe só o que falta, uma vez.
    for (const env of envs) await db.query("INSERT INTO agent_job_event (session_id, sequence, state, kind) VALUES ($1, 3, 'running', 'text')", [env.agent]);
    const before = hub.stats.queries;
    await hub.runAgents();
    assert.equal(hub.stats.queries - before, 1);
    for (const { res } of clients) {
      assert.deepEqual(res.ids(), [1, 2, 3]);
      assert.match(res.frames, /"kind":"text","reason":null,"text":"olá"/);
    }
    await hub.runAgents();
    for (const { res } of clients) assert.deepEqual(res.ids(), [1, 2, 3]);
    const late = agentConn(envs[0], 2);
    hub.add(late.conn);
    await hub.runAgents();
    assert.deepEqual(late.res.ids(), [3]);
    for (const { res } of [...clients, late]) res.end();
  } finally { await db.close(); }
});

test('agente: estado final entrega os eventos e fecha; perda de sessão ou papel fecha só a conexão afetada', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const envs = await environments(db, 3);
    const [a, b, c] = envs.map(env => agentConn(env));
    for (const client of [a, b, c]) hub.add(client.conn);
    await db.query('DELETE FROM session WHERE token_hash = $1', [hashToken(envs[0].token)]);
    // Perda do papel de dono: a propriedade do workspace passa a outra conta.
    await db.query('UPDATE workspace SET owner_id = $1 WHERE id = $2', [envs[2].account, envs[1].workspace]);
    await db.query("DELETE FROM agent_job_event WHERE session_id = $1 AND sequence = 2", [envs[2].agent]);
    await db.query("UPDATE agent_job SET state = 'completed', finished_at = now() WHERE id = $1", [envs[2].agent]);
    await hub.runAgents();
    assert(a.res.writableEnded && /event: closed/.test(a.res.frames) && a.res.ids().length === 0, 'sessão removida');
    assert(b.res.writableEnded && /event: closed/.test(b.res.frames) && b.res.ids().length === 0, 'dono sem o papel manage');
    assert(c.res.writableEnded, 'estado final fecha');
    assert.deepEqual(c.res.ids(), [1]);
    assert.match(c.res.frames, /event: closed/);
  } finally { await db.close(); }
});

test('agente: banco indisponível fecha por falta de revalidação (falha fechada)', async () => {
  const db = await openDatabase();
  try {
    const [env] = await environments(db, 1);
    const broken: Database = Object.create(db, { query: { value: async () => { throw new Error('indisponível'); } } });
    const hub = new LiveHub(broken);
    const client = agentConn(env);
    hub.add(client.conn);
    client.conn.validatedAt = Date.now() - 60_000;
    await hub.runAgents();
    assert.equal(hub.stats.failed, 1);
    assert.equal(hub.stats.closedStale, 1);
    assert(client.res.writableEnded);
    assert.deepEqual(client.res.ids(), []);
  } finally { await db.close(); }
});

test('remoto: duas consultas por tick (expirar e ler) para qualquer número de conexões, sem duplicar', async () => {
  const db = await openDatabase();
  let total = 0;
  const counted: Database = Object.create(db, { query: { value: (sql: string, params?: unknown[]) => { total++; return db.query(sql, params); } } });
  const hub = new LiveHub(counted);
  try {
    const envs = await environments(db, 6);
    const clients = envs.flatMap(env => [0, 1, 2, 3].map(() => { const c = remoteConn(env, 0); hub.add(c.conn); return c; }));
    await hub.run();
    assert.equal(total, 2, 'expirar e ler, para as 24 conexões');
    await hub.run();
    assert.equal(total, 4);
    for (const { res } of clients) {
      assert.deepEqual(res.ids(), [1, 2]);
      assert.match(res.frames, /event: stage\ndata: \{"session_state":"running","sequence":1,"state":"pending","created_at":/);
    }
    await db.query("UPDATE remote_session SET state = 'completed', sequence = 3 WHERE id = $1", [envs[0].remote]);
    await db.query("INSERT INTO remote_session_event (session_id, sequence, state) VALUES ($1, 3, 'completed')", [envs[0].remote]);
    await hub.run();
    for (const [index, { res }] of clients.entries()) {
      if (index < 4) { assert.deepEqual(res.ids(), [1, 2, 3]); assert(res.writableEnded); assert.match(res.frames, /event: closed/); }
      else { assert.deepEqual(res.ids(), [1, 2]); assert(!res.writableEnded); }
    }
    for (const { res } of clients) res.end();
  } finally { await db.close(); }
});

test('remoto: expiração, dispositivo revogado e logout fecham só as conexões afetadas', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const envs = await environments(db, 4);
    const [expired, revoked, loggedOut, healthy] = envs.map(env => remoteConn(env, 2));
    for (const client of [expired, revoked, loggedOut, healthy]) hub.add(client.conn);
    await db.query("UPDATE remote_session SET expires_at = now() - interval '1 second' WHERE id = $1", [envs[0].remote]);
    await db.query('UPDATE device SET revoked_at = now() WHERE id = $1', [envs[1].device]);
    await db.query('DELETE FROM session WHERE token_hash = $1', [hashToken(envs[2].token)]);
    await hub.run();
    assert.deepEqual(expired.res.ids(), [3]);
    assert.match(expired.res.frames, /"session_state":"expired"/);
    assert(expired.res.writableEnded);
    assert.deepEqual(revoked.res.ids(), [3]);
    assert.match(revoked.res.frames, /"session_state":"revoked"/);
    assert(revoked.res.writableEnded);
    assert(loggedOut.res.writableEnded && loggedOut.res.ids().length === 0 && /event: closed/.test(loggedOut.res.frames));
    assert(!healthy.res.writableEnded);
    assert.deepEqual(healthy.res.ids(), []);
    healthy.res.end();
  } finally { await db.close(); }
});

test('remoto: banco indisponível fecha por falta de revalidação (falha fechada)', async () => {
  const db = await openDatabase();
  try {
    const [env] = await environments(db, 1);
    const broken: Database = Object.create(db, { query: { value: async () => { throw new Error('indisponível'); } } });
    const hub = new LiveHub(broken);
    const client = remoteConn(env);
    hub.add(client.conn);
    client.conn.validatedAt = Date.now() - 60_000;
    await hub.run();
    assert.equal(hub.stats.closedStale, 1);
    assert(client.res.writableEnded);
  } finally { await db.close(); }
});

test('agente: o texto chega em menos de 500 ms pelo tick próprio e o tick de 1 s não roda só por causa do agente', async () => {
  const db = await openDatabase();
  const hub = new LiveHub(db);
  try {
    const [env] = await environments(db, 1);
    const client = agentConn(env, 2);
    hub.add(client.conn);
    await new Promise(resolve => setTimeout(resolve, 20));
    await db.query("INSERT INTO agent_job_event (session_id, sequence, state, kind) VALUES ($1, 3, 'running', 'text')", [env.agent]);
    const started = performance.now();
    while (!client.res.ids().includes(3) && performance.now() - started < 2000) await new Promise(resolve => setTimeout(resolve, 10));
    assert(performance.now() - started < 500, 'texto entregue em menos de 500 ms');
    assert.match(client.res.frames, /"text":"olá"/);
    assert.equal(hub.stats.ticks > 0, true);
    const before = hub.stats.queries;
    await hub.run();
    assert.equal(hub.stats.queries, before, 'o tick de 1 s não consulta sem conexões de outros tipos');
    client.res.end();
  } finally { await db.close(); }
});
