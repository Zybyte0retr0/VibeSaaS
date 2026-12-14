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
import { parseFolders } from '../apps/web/src/agent-folders.ts';
import { parseVerifiedRelays } from '../apps/web/src/verified-relays.ts';

// Synthetic accounts, labels and ids only. No real paths are used anywhere.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}

async function postgres(): Promise<Opened> {
  const name = 'folders_' + randomBytes(6).toString('hex');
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
  const one = randomUUID(), two = randomUUID();

  test(`${label}: sincronização insere, valida, recusa id alheio, revoga ausentes e não ressuscita`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const b = await h.person();
    const pc = await h.machine(a.workspace);
    const other = await h.machine(b.workspace);
    assert.equal((await h.sync('x'.repeat(43), [])).status, 401);
    assert.equal((await h.sync(pc.bearer, [{ id: one, label: 'Projeto A' }, { id: two, label: 'Projeto B' }])).status, 204);
    assert.deepEqual((await db.query('SELECT id,label,revoked_at FROM agent_folder ORDER BY label')).rows,
      [{ id: one, label: 'Projeto A', revoked_at: null }, { id: two, label: 'Projeto B', revoked_at: null }]);
    for (const bad of ['não json', '{}', JSON.stringify([{ id: 'abc', label: 'x' }]), JSON.stringify([{ id: randomUUID(), label: '' }]),
      JSON.stringify([{ id: randomUUID(), label: 'x'.repeat(61) }]), JSON.stringify([{ id: randomUUID(), label: 'a\nb' }]),
      JSON.stringify([{ id: randomUUID(), label: 'ok', path: '/tmp/x' }]), JSON.stringify([{ id: one, label: 'a' }, { id: one, label: 'b' }]),
      JSON.stringify(Array.from({ length: 33 }, () => ({ id: randomUUID(), label: 'x' })))]) {
      assert.equal((await h.sync(pc.bearer, bad)).status, 400, bad);
    }
    assert.equal((await db.query('SELECT 1 FROM agent_folder WHERE revoked_at IS NOT NULL')).rows.length, 0);
    // An id registered for another device is refused and nothing else changes.
    assert.equal((await h.sync(other.bearer, [{ id: one, label: 'Roubada' }])).status, 409);
    assert.equal((await h.sync(other.bearer, [{ id: randomUUID(), label: 'Nova' }, { id: two, label: 'Roubada' }])).status, 409);
    assert.equal((await db.query("SELECT 1 FROM agent_folder WHERE label IN ('Nova','Roubada')")).rows.length, 0);
    // Missing ids are revoked, and a revoked id stays revoked when the Bridge sends it again.
    assert.equal((await h.sync(pc.bearer, [{ id: one, label: 'Projeto A' }])).status, 204);
    assert.equal((await db.query('SELECT revoked_at FROM agent_folder WHERE id=$1', [two])).rows[0].revoked_at !== null, true);
    assert.equal((await h.sync(pc.bearer, [{ id: one, label: 'Projeto A' }, { id: two, label: 'Projeto B' }])).status, 204);
    assert.equal((await db.query('SELECT revoked_at FROM agent_folder WHERE id=$1', [two])).rows[0].revoked_at !== null, true);
    assert.equal((await h.sync(pc.bearer, [])).status, 204);
    assert.equal((await db.query('SELECT 1 FROM agent_folder WHERE revoked_at IS NULL')).rows.length, 0);
  }));

  test(`${label}: criação da tentativa exige pasta ativa, do mesmo dispositivo e dono, e conexão com approval.relay`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const b = await h.person();
    const pc = await h.machine(a.workspace);
    const pc2 = await h.machine(a.workspace);
    const foreign = await h.machine(b.workspace);
    const mine = randomUUID(), sibling = randomUUID(), theirs = randomUUID(), gone = randomUUID();
    assert.equal((await h.sync(pc.bearer, [{ id: mine, label: 'Minha' }, { id: gone, label: 'Antiga' }])).status, 204);
    assert.equal((await h.sync(pc2.bearer, [{ id: sibling, label: 'Outro PC' }])).status, 204);
    assert.equal((await h.sync(foreign.bearer, [{ id: theirs, label: 'Alheia' }])).status, 204);
    assert.equal((await h.sync(pc.bearer, [{ id: mine, label: 'Minha' }])).status, 204);
    const withRelay = await h.connect(a, pc.id, 'relay');
    const plain = await h.connect(a, pc2.id, 'plain', false);
    for (const folder of [sibling, theirs, gone, randomUUID(), 'não-uuid']) {
      const response = await h.start(a, pc.id, withRelay, { folder });
      assert([400, 409].includes(response.status), folder + ' ' + response.status);
    }
    assert.equal(await h.jobCount(), 0);
    // A connection without approval.relay refuses even its own device's folder.
    const own = randomUUID();
    assert.equal((await h.sync(pc2.bearer, [{ id: own, label: 'Sem relay' }])).status, 204);
    assert([400, 409].includes((await h.start(a, pc2.id, plain, { folder: own })).status));
    assert.equal(await h.jobCount(), 0);
    // Cross-owner: another account cannot use my folder either.
    const bConnection = await h.connect(b, foreign.id, 'relay');
    assert([400, 409].includes((await h.start(b, foreign.id, bConnection, { folder: mine })).status));
    assert.equal(await h.jobCount(), 0);
    // Without a folder nothing changes, and the page offers the folder only where it is allowed.
    const page = await (await h.web('GET', `/agent?workspace=${a.workspace}&room=${encodeURIComponent([pc.id, 'small', withRelay].join('|'))}`, a.desktop.token)).text();
    assert.match(page, /Pasta autorizada/);
    assert.match(page, /Sem pasta \(só texto\)/);
    assert.match(page, /Minha/);
    assert.doesNotMatch(page, /Antiga|Outro PC|Alheia/);
    const plainPage = await (await h.web('GET', `/agent?workspace=${a.workspace}&room=${encodeURIComponent([pc2.id, 'small', plain].join('|'))}`, a.desktop.token)).text();
    assert.doesNotMatch(plainPage, /Pasta autorizada/);
    const created = await h.start(a, pc.id, withRelay, { folder: mine });
    assert.equal(created.status, 303);
    const next = await h.bridge('next', pc.bearer, { model: 'small', connection: withRelay });
    assert.equal(next.status, 200);
    assert.equal((await next.json() as { folder: string }).folder, mine);
    assert.equal((await db.query('SELECT folder_id FROM agent_job')).rows[0].folder_id, mine);
    // No folder: the attempt keeps the old behavior and the Bridge sees an empty value.
    await h.web('POST', `/agent/cancel?workspace=${a.workspace}`, a.desktop.token, { id: (await db.query<{ id: string }>('SELECT id FROM agent_job')).rows[0].id });
    await db.query("UPDATE agent_job SET state='cancelled',finished_at=now()");
    assert.equal((await h.start(a, pc.id, withRelay)).status, 303);
    const plainNext = await h.bridge('next', pc.bearer, { model: 'small', connection: withRelay });
    assert.equal((await plainNext.json() as { folder: string }).folder, '');
  }));

  test(`${label}: revogar durante a execução encerra a tentativa e invalida aprovações`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const b = await h.person();
    const pc = await h.machine(a.workspace);
    const folder = randomUUID();
    assert.equal((await h.sync(pc.bearer, [{ id: folder, label: 'Projeto' }])).status, 204);
    const connection = await h.connect(a, pc.id, 'relay');
    assert.equal((await h.start(a, pc.id, connection, { folder })).status, 303);
    const job = await h.running(pc, connection);
    const approval = await h.ask(pc, connection, job.id);
    assert.equal(await h.state(pc, connection, job.id), 'running');
    // The page lists the folder; only the owner may revoke, and only with confirmation.
    assert.match(await (await h.web('GET', `/integrations?workspace=${a.workspace}`, a.desktop.token)).text(), /Projeto[\s\S]*Ativa/);
    const revoke = (p: typeof a, fields: Record<string, string>) =>
      h.web('POST', `/integrations?workspace=${p.workspace}`, p.desktop.token, { id: folder, action: 'revoke-folder', ...fields });
    assert.equal((await revoke(a, {})).status, 400);
    assert.equal((await revoke(b, { confirm: 'yes' })).status, 404);
    assert.equal(await h.state(pc, connection, job.id), 'running');
    assert.equal((await revoke(a, { confirm: 'yes' })).status, 303);
    assert.equal(await h.state(pc, connection, job.id), 'revoked');
    assert.equal((await db.query('SELECT decision FROM approval_request WHERE id=$1', [approval])).rows[0].decision, 'invalidated');
    assert.equal((await db.query('SELECT end_reason FROM agent_job WHERE id=$1', [job.id])).rows[0].end_reason, 'folder_revoked');
    assert.equal((await h.bridge('decision', pc.bearer, { id: job.id, connection, approval })).status, 409);
    assert.deepEqual(await (await h.web('GET', `/agent/approvals?workspace=${a.workspace}`, a.desktop.token)).json(), []);
    assert.match(await (await h.web('GET', `/integrations?workspace=${a.workspace}`, a.desktop.token)).text(), /Revogada/);
    assert.equal((await revoke(a, { confirm: 'yes' })).status, 404);
    // The next attempt cannot use it.
    assert.notEqual((await h.start(a, pc.id, connection, { folder })).status, 303);
  }));

  test(`${label}: aprovação de uma tentativa não vale para outra; decisão dupla, prazo e outra conta`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const b = await h.person();
    const pc = await h.machine(a.workspace);
    const pcB = await h.machine(a.workspace);
    const connectionA = await h.connect(a, pc.id, 'relay');
    const connectionB = await h.connect(a, pcB.id, 'relay');
    assert.equal((await h.start(a, pc.id, connectionA)).status, 303);
    assert.equal((await h.start(a, pcB.id, connectionB)).status, 303);
    const jobA = await h.running(pc, connectionA);
    const jobB = await h.running(pcB, connectionB);
    const requestA = await h.ask(pc, connectionA, jobA.id);
    const requestB = await h.ask(pcB, connectionB, jobB.id);
    const decide = (p: typeof a, fields: Record<string, string>) =>
      h.web('POST', `/agent/decide?workspace=${p.workspace}`, p.desktop.token, fields);
    // Cross-attempt: A's card id under B's attempt, and B's Bridge asking for A's answer.
    assert.equal((await decide(a, { id: requestA, attempt: jobB.id, choice: 'allow' })).status, 409);
    assert.equal((await db.query('SELECT decision FROM approval_request WHERE id=$1', [requestA])).rows[0].decision, null);
    assert.equal((await decide(b, { id: requestA, attempt: jobA.id, choice: 'allow' })).status, 404);
    assert.equal((await decide(a, { id: requestA, attempt: jobA.id, choice: 'talvez' })).status, 400);
    const cards = await (await h.web('GET', `/agent/approvals?workspace=${a.workspace}`, a.desktop.token)).json() as { id: string }[];
    assert.deepEqual(cards.map(card => card.id).sort(), [requestA, requestB].sort());
    assert.deepEqual(await (await h.web('GET', `/agent/approvals?workspace=${b.workspace}`, b.desktop.token)).json(), []);
    const first = await decide(a, { id: requestA, attempt: jobA.id, choice: 'allow' });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { accepted: true, decision: 'allow' });
    assert.equal((await db.query('SELECT decided_by_account FROM approval_request WHERE id=$1', [requestA])).rows[0].decided_by_account, a.owner);
    const again = await decide(a, { id: requestA, attempt: jobA.id, choice: 'deny' });
    assert.equal(again.status, 409);
    assert.deepEqual(await again.json(), { accepted: false, decision: 'allow' });
    // Delivery: A's Bridge gets its answer once; B's Bridge never gets A's answer.
    assert.equal((await h.bridge('decision', pcB.bearer, { id: jobB.id, connection: connectionB, approval: requestA })).status, 409);
    assert.equal((await h.bridge('decision', pcB.bearer, { id: jobA.id, connection: connectionA, approval: requestA })).status, 404);
    const delivered = await h.bridge('decision', pc.bearer, { id: jobA.id, connection: connectionA, approval: requestA });
    assert.deepEqual(await delivered.json(), { decision: 'allow' });
    // Deadline: nobody can decide after it, and the Bridge is refused.
    await db.query("UPDATE approval_request SET expires_at=now()-interval '1 second' WHERE id=$1", [requestB]);
    assert.equal((await decide(a, { id: requestB, attempt: jobB.id, choice: 'allow' })).status, 409);
    assert.equal((await h.bridge('decision', pcB.bearer, { id: jobB.id, connection: connectionB, approval: requestB })).status, 409);
    assert.equal((await db.query('SELECT decision FROM approval_request WHERE id=$1', [requestB])).rows[0].decision, null);
  }));

  test(`${label}: o mesmo cartão aparece no celular e no desktop e a decisão única vale para os dois`, { skip }, () => scenario(async (h, db) => {
    const a = await h.person();
    const pc = await h.machine(a.workspace);
    const connection = await h.connect(a, pc.id, 'relay');
    const phone = await a.session();
    const code = await issueLink(db, a.desktop, pc.id);
    assert(code);
    const link = await redeemLink(db, phone, code.code, 'Celular');
    assert(link && await confirmLink(db, pc.id, link, true));
    const started = await h.web('POST', `/mobile/start?workspace=${a.workspace}`, phone.token, { id: link, prompt: 'texto fictício', connection });
    assert.equal(started.status, 303);
    const job = await h.running(pc, connection);
    const request = await h.ask(pc, connection, job.id);
    const desktopCards = await (await h.web('GET', `/agent/approvals?workspace=${a.workspace}`, a.desktop.token)).json();
    const phoneCards = await (await h.web('GET', `/mobile/approvals?workspace=${a.workspace}`, phone.token)).json();
    assert.equal((desktopCards as unknown[]).length, 1);
    assert.deepEqual(desktopCards, phoneCards);
    // The phone cannot use the desktop route.
    assert.equal((await h.web('GET', `/agent/approvals?workspace=${a.workspace}`, phone.token)).status, 403);
    const byPhone = await h.web('POST', `/mobile/decide?workspace=${a.workspace}`, phone.token, { id: request, attempt: job.id, choice: 'deny' });
    assert.equal(byPhone.status, 200);
    const byDesktop = await h.web('POST', `/agent/decide?workspace=${a.workspace}`, a.desktop.token, { id: request, attempt: job.id, choice: 'allow' });
    assert.equal(byDesktop.status, 409);
    assert.deepEqual(await byDesktop.json(), { accepted: false, decision: 'deny' });
    assert.equal((await db.query('SELECT decided_by_account FROM approval_request WHERE id=$1', [request])).rows[0].decided_by_account, null);
  }));
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('lista de pastas e relays verificados são estritos', () => {
  assert.equal(parseFolders('[]')?.length, 0);
  assert.equal(parseFolders(null), undefined);
  assert.deepEqual([...parseVerifiedRelays(' codex@1.0 , claude-code@2.1.3 ')], ['codex@1.0', 'claude-code@2.1.3']);
  assert.equal(parseVerifiedRelays(undefined).size, 0);
  for (const bad of ['codex', 'x@1', 'codex@', 'codex@1;2', Array.from({ length: 17 }, (_, i) => `codex@${i}`).join(',')]) {
    assert.throws(() => parseVerifiedRelays(bad), /inválido/, bad);
  }
});
