import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { announce, manageConnection } from '../apps/web/src/agent-connections.ts';
import { confirmLink, issueLink, redeemLink } from '../apps/web/src/device-link.ts';

// Synthetic accounts, labels and ids only. No real paths are used anywhere.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}

async function postgres(): Promise<Opened> {
  const name = 'audit_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

async function harness(db: Database) {
  const relays = new Set(['codex@1.0']);
  const server = createTalkByteServer(db, undefined, undefined, relays);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const form = (fields: Record<string, string>) => new URLSearchParams(fields);
  const web = (method: string, path: string, cookie: string, fields?: Record<string, string>) => fetch(origin + path, {
    method, body: fields && form(fields), redirect: 'manual', headers: { Origin: origin, Cookie: 'tb_session=' + cookie }
  });
  const bridge = (path: string, bearer: string, fields: Record<string, string>) => fetch(origin + '/api/bridge/v1/agent/' + path, {
    method: 'POST', body: form(fields), headers: { Authorization: 'Bearer ' + bearer }
  });

  async function person() {
    const { rows: [{ id: owner }] } = await db.query<{ id: string }>(
      "INSERT INTO account(name,email,password) VALUES ('Demo',$1,'fixture') RETURNING id", [randomUUID() + '@example.test']);
    const workspace = await db.transaction(tx => insertWorkspace(tx, owner, 'Demo'));
    const session = async () => { const token = await createSession(db, owner); return { owner, workspace, token, hash: hashToken(token) }; };
    return { owner, workspace, session, desktop: await session() };
  }
  async function machine(workspace: string) {
    const bearer = randomBytes(32).toString('base64url');
    const { rows: [{ id }] } = await db.query<{ id: string }>(
      "INSERT INTO device(name,token_hash,workspace_id) VALUES ('PC',$1,$2) RETURNING id", [hashToken(bearer), workspace]);
    return { id, bearer };
  }
  async function connect(p: Awaited<ReturnType<typeof person>>, device: string, instance: string, relay = true) {
    const connection = await announce(db, device, form({ adapter: 'codex', version: '1.0', model: 'small', instance,
      contractVersion: '3', auth: 'ok', capabilities: 'detect,auth.status,chat.text' + (relay ? ',approval.relay' : '') }), relays);
    assert(connection);
    assert(await manageConnection(db, p.owner, p.workspace, connection, 'connect', p.desktop.hash));
    return connection;
  }
  const sync = (bearer: string, list: unknown) => bridge('folders', bearer, { folders: typeof list === 'string' ? list : JSON.stringify(list) });
  const start = (p: Awaited<ReturnType<typeof person>>, device: string, connection: string, extra: Record<string, string> = {}) =>
    web('POST', `/agent/start?workspace=${p.workspace}`, p.desktop.token,
      { selection: `${device}|small|${connection}`, prompt: 'texto fictício', ...extra });
  const jobCount = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM agent_job')).rows[0].n;

  // Takes the pending attempt, grants and consumes the dispatch like the Bridge does.
  async function running(device: { id: string; bearer: string }, connection: string) {
    const next = await bridge('next', device.bearer, { model: 'small', connection });
    assert.equal(next.status, 200);
    const job = await next.json() as { id: string; folder: string };
    const scope = { id: job.id, connection, operation: 'agent.text.generate', model: 'small' };
    const grant = await bridge('grant', device.bearer, scope);
    assert.equal(grant.status, 200);
    const { token } = await grant.json() as { token: string };
    assert.equal((await bridge('dispatch', device.bearer, { ...scope, token })).status, 204);
    return job;
  }
  async function ask(device: { bearer: string }, connection: string, id: string, ref = 'one') {
    const response = await bridge('approval', device.bearer, { id, connection, ref, kind: 'read', scope: 'fixture' });
    assert.equal(response.status, 201);
    return (await response.json() as { approval: string }).approval;
  }
  const state = async (device: { bearer: string }, connection: string, id: string) =>
    (await (await bridge('state', device.bearer, { id, connection })).json() as { state: string }).state;

  return { origin, server, web, bridge, person, machine, connect, sync, start, jobCount, running, ask, state, form,
    close: () => { server.closeAllConnections(); server.close(); } };
}


function suite(label: string, open: () => Promise<Opened>, skip = false) {
  async function scenario(body: (h: Awaited<ReturnType<typeof harness>>, db: Database) => Promise<void>) {
    const { db, close } = await open();
    const h = await harness(db);
    try { await body(h, db); } finally { h.close(); await close(); }
  }

  test(`${label}: outro dispositivo, outra conta e dispositivo revogado não agem na tentativa alheia`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const b = await h.person();
    const pc = await h.machine(a.workspace);
    const sibling = await h.machine(a.workspace);
    const stranger = await h.machine(b.workspace);
    const connection = await h.connect(a, pc.id, 'um');
    const siblingConnection = await h.connect(a, sibling.id, 'dois');
    const strangerConnection = await h.connect(b, stranger.id, 'tres');
    assert.equal((await h.start(a, pc.id, connection)).status, 303);
    const job = await h.running(pc, connection);
    const approval = await h.ask(pc, connection, job.id);
    const scope = { id: job.id, operation: 'agent.text.generate', model: 'small' };
    for (const [who, own] of [[sibling, siblingConnection], [stranger, strangerConnection]] as const) {
      for (const used of [connection, own]) {
        const fields = { ...scope, connection: used };
        for (const path of ['state', 'grant', 'event', 'approval', 'decision', 'dispatch']) {
          const extra: Record<string, string> = path === 'event' ? { action: 'text', sequence: '1', text: 'x' }
            : path === 'approval' ? { ref: 'novo', kind: 'read', scope: 'x' }
            : path === 'decision' ? { approval } : path === 'dispatch' ? { token: 'A'.repeat(43) } : {};
          const response = await h.bridge(path, who.bearer, { ...fields, ...extra });
          assert.ok([404, 409].includes(response.status), `${path} ${response.status}`);
        }
      }
    }
    // Nada mudou e a aprovação continua pendente para o dono verdadeiro.
    assert.equal(await h.state(pc, connection, job.id), 'running');
    assert.equal((await db.query('SELECT 1 FROM approval_request WHERE id=$1 AND delivered_at IS NULL AND decision IS NULL', [approval])).rows.length, 1);
    // Revogado: toda rota do Bridge recusa a credencial.
    assert.equal((await h.web('POST', `/devices/revoke?workspace=${a.workspace}`, a.desktop.token, { id: pc.id })).status, 303);
    for (const path of ['next', 'state', 'grant', 'dispatch', 'event', 'approval', 'decision', 'announce', 'folders', 'limit']) {
      assert.equal((await h.bridge(path, pc.bearer, { ...scope, connection, model: 'small' })).status, 401, path);
    }
    for (const path of ['heartbeat', 'requests/next', 'sessions/next', 'link/next']) {
      assert.equal((await fetch(`${h.origin}/api/bridge/v1/${path}`, { method: 'POST', headers: { Authorization: 'Bearer ' + pc.bearer } })).status, 401, path);
    }
    assert.equal((await db.query("SELECT state FROM agent_job WHERE id=$1", [job.id])).rows[0].state, 'revoked');
  }));

  test(`${label}: credencial do Bridge só vale no formato exato e nunca por cookie, query ou outro cabeçalho`, { skip }, () => scenario(async (h) => {
    const a = await h.person();
    const pc = await h.machine(a.workspace);
    const target = `${h.origin}/api/bridge/v1/heartbeat`;
    assert.equal((await fetch(target, { method: 'POST', headers: { Authorization: 'Bearer ' + pc.bearer } })).status, 204);
    for (const header of [pc.bearer, 'bearer ' + pc.bearer, 'Bearer  ' + pc.bearer, 'Bearer ' + pc.bearer + 'x', 'Bearer ' + pc.bearer.slice(1),
      'Basic ' + pc.bearer, 'Bearer ' + pc.bearer + ', Bearer ' + pc.bearer, 'Bearer ' + pc.bearer.replace(/./, c => c === 'a' ? 'b' : 'a')]) {
      assert.equal((await fetch(target, { method: 'POST', headers: { Authorization: header } })).status, 401, header.slice(0, 14));
    }
    assert.equal((await fetch(target + '?token=' + pc.bearer, { method: 'POST' })).status, 401);
    assert.equal((await fetch(target, { method: 'POST', headers: { Cookie: 'tb_session=' + pc.bearer } })).status, 401);
    // Token de sessão do navegador não é credencial de dispositivo.
    assert.equal((await fetch(target, { method: 'POST', headers: { Authorization: 'Bearer ' + a.desktop.token } })).status, 401);
  }));

  test(`${label}: concessão de uso único, eventos fora de ordem e repetidos são recusados`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const pc = await h.machine(a.workspace);
    const connection = await h.connect(a, pc.id, 'um');
    assert.equal((await h.start(a, pc.id, connection)).status, 303);
    const next = await h.bridge('next', pc.bearer, { model: 'small', connection });
    const job = await next.json() as { id: string };
    const scope = { id: job.id, connection, operation: 'agent.text.generate', model: 'small' };
    const grant = await (await h.bridge('grant', pc.bearer, scope)).json() as { token: string };
    assert.equal((await h.bridge('grant', pc.bearer, scope)).status, 409);
    assert.equal((await h.bridge('dispatch', pc.bearer, { ...scope, token: 'B'.repeat(43) })).status, 409);
    assert.equal((await h.bridge('event', pc.bearer, { id: job.id, connection, action: 'text', sequence: '1', text: 'antes' })).status, 409);
    assert.equal((await h.bridge('dispatch', pc.bearer, { ...scope, token: grant.token })).status, 204);
    assert.equal((await h.bridge('dispatch', pc.bearer, { ...scope, token: grant.token })).status, 409);
    const event = (sequence: string, action = 'text') => h.bridge('event', pc.bearer, { id: job.id, connection, action, sequence, text: 'ok' });
    assert.equal((await event('2')).status, 409);
    assert.equal((await event('1')).status, 204);
    assert.equal((await event('1')).status, 409);
    assert.equal((await event('3')).status, 409);
    assert.equal((await event('0')).status, 409);
    assert.equal((await event('9999')).status, 409);
    assert.equal((await event('2')).status, 204);
    assert.equal((await event('3', 'completed')).status, 204);
    // Depois de concluir, nenhum evento ou nova decisão é aceito.
    assert.equal((await event('4')).status, 409);
    assert.equal((await event('4', 'failed')).status, 409);
    assert.equal((await db.query("SELECT state FROM agent_job WHERE id=$1", [job.id])).rows[0].state, 'completed');
  }));

  test(`${label}: rotas do celular e do agente exigem origem do formulário e o celular não alcança integrações`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const pc = await h.machine(a.workspace);
    const connection = await h.connect(a, pc.id, 'um');
    const code = await issueLink(db, a.desktop, pc.id);
    assert(code);
    const phone = await a.session();
    const link = await redeemLink(db, phone, code.code, 'Celular');
    assert(link);
    assert(await confirmLink(db, pc.id, link, true));
    const send = (method: string, path: string, token: string, origin: string | undefined, fields: Record<string, string> = {}) => fetch(h.origin + path, {
      method, body: h.form(fields), redirect: 'manual',
      headers: { Cookie: 'tb_session=' + token, ...(origin ? { Origin: origin } : {}) } });
    for (const [path, fields] of [['/mobile/decide', { id: randomUUID(), attempt: randomUUID(), choice: 'allow' }],
      ['/mobile/start', { id: link, connection, prompt: 'x' }], ['/mobile/cancel', { id: randomUUID() }], ['/mobile/revoke', { id: link }],
      ['/mobile/code', { id: pc.id }], ['/mobile/redeem', { code: '0', label: 'x' }],
      ['/agent/decide', { id: randomUUID(), attempt: randomUUID(), choice: 'allow' }], ['/agent/start', { selection: `${pc.id}|small|${connection}`, prompt: 'x' }],
      ['/agent/cancel', { id: randomUUID() }], ['/integrations', { id: connection, action: 'revoke', confirm: 'yes' }],
      ['/devices/revoke', { id: pc.id }], ['/remote/start', { id: pc.id }]] as const) {
      const token = path.startsWith('/mobile') ? phone.token : a.desktop.token;
      for (const origin of [undefined, 'null', 'https://evil.test', h.origin.replace('127.0.0.1', 'localhost')]) {
        const response = await send('POST', `${path}?workspace=${a.workspace}`, token, origin, fields);
        assert.equal(response.status, 403, `${path} ${origin}`);
      }
    }
    // Com a origem certa, o celular ainda não alcança integrações, dispositivos, controle remoto nem a página do agente.
    for (const path of ['/integrations', '/devices/revoke', '/devices/pair', '/remote/start', '/agent/start', '/agent/decide', '/agent/cancel']) {
      const response = await send('POST', `${path}?workspace=${a.workspace}`, phone.token, h.origin, { id: pc.id, selection: `${pc.id}|small|${connection}`, prompt: 'x' });
      assert.equal(response.status, 403, path);
    }
    assert.equal((await db.query('SELECT revoked_at FROM device WHERE id=$1', [pc.id])).rows[0].revoked_at, null);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM agent_job')).rows[0].n, 0);
  }));
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
