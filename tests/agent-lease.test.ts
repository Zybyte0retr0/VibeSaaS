import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';

// Lease de jobs de agente. Dados sintéticos; PGlite e, com TALKBYTE_TEST_SOCKET, PostgreSQL (banco próprio, duas instâncias).
const socket = process.env.TALKBYTE_TEST_SOCKET;
const skip = socket ? false : 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável';

async function fixture(db: Database) {
  const { rows: [{ id: owner }] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1, 'Conta', 'x') RETURNING id", [`l${randomBytes(4).toString('hex')}@lease.test`]);
  const { rows: [{ id: workspace }] } = await db.query<{ id: string }>("INSERT INTO workspace (owner_id, name) VALUES ($1, 'L') RETURNING id", [owner]);
  const { rows: [{ id: device }] } = await db.query<{ id: string }>(
    "INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, 'd', $2) RETURNING id", [workspace, randomBytes(8).toString('hex')]);
  return { owner, workspace, device };
}
async function start(agents: AgentSessions, f: Awaited<ReturnType<typeof fixture>>) {
  agents.advertise(f.device, 'm');
  const id = await agents.create(f.owner, f.workspace, f.device, 'm', 'oi');
  assert.ok(id);
  return id;
}
const stateOf = async (db: Database, id: string) =>
  (await db.query<{ state: string; end_reason: string | null }>('SELECT state, end_reason FROM agent_job WHERE id = $1', [id])).rows[0];

test('PGlite: sem instância, a abertura interrompe tudo e não há fencing', async () => {
  const db = await openDatabase();
  try {
    assert.equal(db.instance, undefined);
    const agents = new AgentSessions(db);
    const f = await fixture(db);
    const id = await start(agents, f);
    const token = await agents.issueDispatchGrant(id, f.device, 'agent.text.generate', 'm');
    assert.ok(token);
    assert.equal(await agents.consumeDispatchGrant(id, f.device, 'agent.text.generate', 'm', token.token), true);
    await db.query("UPDATE agent_job SET lease_until = now() - interval '1 hour' WHERE id = $1", [id]);
    assert.equal(await agents.apply(id, f.device, 'text', 3, 'a'), true);
    await agents.renewLeases();
    await agents.sweep();
    assert.equal((await stateOf(db, id)).state, 'running');
  } finally { await db.close(); }
});

async function pair() {
  const name = 'lease_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const a = await openPostgres(socket!, name, 'postgres');
  return { a, name, open: () => openPostgres(socket!, name, 'postgres'), done: async (...dbs: Database[]) => {
    for (const db of dbs) await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

test('PostgreSQL: abrir a instância B não interrompe job com lease válido de A', { skip }, async () => {
  const { a, open, done } = await pair();
  const b = await open();
  try {
    assert.notEqual(a.instance, b.instance);
    const agents = new AgentSessions(a);
    const id = await start(agents, await fixture(a));
    const c = await open();
    try { assert.equal((await stateOf(a, id)).state, 'pending'); } finally { await c.close(); }
    await new AgentSessions(b).sweep();
    assert.equal((await stateOf(a, id)).state, 'pending');
  } finally { await done(a, b); }
});

test('PostgreSQL: lease vencido é recuperado na abertura e na varredura; job legado sem dono também', { skip }, async () => {
  const { a, open, done } = await pair();
  const b = await open();
  try {
    const f = await fixture(a);
    const id = await start(new AgentSessions(a), f);
    await a.query("UPDATE agent_job SET lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    await new AgentSessions(b).sweep();
    assert.deepEqual(await stateOf(a, id), { state: 'interrupted', end_reason: 'lease_expired' });
    assert.equal((await a.query<{ epoch: number }>('SELECT epoch FROM agent_job WHERE id = $1', [id])).rows[0].epoch, 1);

    const f2 = await fixture(a);
    const id2 = await start(new AgentSessions(a), f2);
    await a.query("UPDATE agent_job SET lease_until = now() - interval '1 second' WHERE id = $1", [id2]);
    const c = await open();
    try { assert.deepEqual(await stateOf(a, id2), { state: 'interrupted', end_reason: 'backend_restarted' }); } finally { await c.close(); }

    const f3 = await fixture(a);
    const id3 = await start(new AgentSessions(a), f3);
    await a.query('UPDATE agent_job SET owner_instance = NULL, lease_until = NULL WHERE id = $1', [id3]);
    await new AgentSessions(b).sweep();
    assert.equal((await stateOf(a, id3)).state, 'interrupted');
  } finally { await done(a, b); }
});

test('PostgreSQL: renovação mantém o lease e não ressuscita lease perdido', { skip }, async () => {
  const { a, open, done } = await pair();
  const b = await open();
  try {
    const agentsA = new AgentSessions(a);
    const id = await start(agentsA, await fixture(a));
    await a.query("UPDATE agent_job SET lease_until = now() + interval '1 second' WHERE id = $1", [id]);
    await agentsA.renewLeases();
    const { rows: [{ ok }] } = await a.query<{ ok: boolean }>("SELECT lease_until > now() + interval '20 seconds' AS ok FROM agent_job WHERE id = $1", [id]);
    assert.equal(ok, true);
    await a.query("UPDATE agent_job SET lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    await agentsA.renewLeases();
    const { rows: [{ lost }] } = await a.query<{ lost: boolean }>('SELECT lease_until <= now() AS lost FROM agent_job WHERE id = $1', [id]);
    assert.equal(lost, true);
  } finally { await done(a, b); }
});

test('PostgreSQL: fencing, quem perdeu o lease ou não é o dono não grava resultado', { skip }, async () => {
  const { a, open, done } = await pair();
  const b = await open();
  try {
    const agentsA = new AgentSessions(a);
    const f = await fixture(a);
    const id = await start(agentsA, f);
    const grant = await agentsA.issueDispatchGrant(id, f.device, 'agent.text.generate', 'm');
    assert.ok(grant);
    // B não é dono: não consome a concessão nem escreve.
    const agentsB = new AgentSessions(b);
    assert.equal(await agentsB.consumeDispatchGrant(id, f.device, 'agent.text.generate', 'm', grant.token), false);
    assert.equal(await agentsA.consumeDispatchGrant(id, f.device, 'agent.text.generate', 'm', grant.token), true);
    assert.equal(await agentsB.apply(id, f.device, 'text', 3, 'x'), false);
    assert.equal(await agentsA.apply(id, f.device, 'text', 3, 'x'), true);
    // A perde o lease (renovação falhou): a escrita seguinte é recusada, sem repetição.
    await a.query("UPDATE agent_job SET lease_until = now() - interval '1 second' WHERE id = $1", [id]);
    assert.equal(await agentsA.apply(id, f.device, 'text', 4, 'y'), false);
    assert.equal(await agentsA.apply(id, f.device, 'completed', 0, ''), false);
    const { rows: [{ sequence, output_bytes }] } = await a.query<{ sequence: number; output_bytes: number }>('SELECT sequence, output_bytes FROM agent_job WHERE id = $1', [id]);
    assert.deepEqual({ sequence, output_bytes }, { sequence: 3, output_bytes: 1 });
    await agentsB.sweep();
    assert.equal((await stateOf(a, id)).state, 'interrupted');
    assert.equal(await agentsA.apply(id, f.device, 'completed', 0, ''), false);
  } finally { await done(a, b); }
});
