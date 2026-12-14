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
import { confirmLink, issueLink, revokeLink, redeemLink, type Principal } from '../apps/web/src/device-link.ts';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { askPermission, decidePermission, pendingCards, touchPhone } from '../apps/web/src/agent-approvals.ts';
import { approvalHistory, chargeRemote, localAddress, RemoteRateError, remoteOriginAllowed } from '../apps/web/src/remote-guard.ts';
import { approvalHistoryPage } from '../apps/web/src/views.ts';

// Synthetic accounts, labels and ids only. No real paths or network are used.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
const relays = new Set(['codex@1.0']);

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'guard_' + randomBytes(6).toString('hex');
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

function withEnv(values: Record<string, string>) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  return () => { for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } };
}

async function world(db: Database) {
  const { rows: [{ id: owner }] } = await db.query<{ id: string }>(
    "INSERT INTO account(name,email,password) VALUES ('Demo',$1,'fixture') RETURNING id", [randomUUID() + '@example.test']);
  const workspace = await db.transaction(tx => insertWorkspace(tx, owner, 'Demo'));
  const session = async (): Promise<Principal & { token: string }> => {
    const token = await createSession(db, owner);
    return { owner, workspace, token, hash: hashToken(token) };
  };
  const desktop = await session();
  const { rows: [{ id: device }] } = await db.query<{ id: string }>(
    "INSERT INTO device(name,token_hash,workspace_id) VALUES ('PC',$1,$2) RETURNING id", [randomUUID(), workspace]);
  const connection = await announce(db, device, new URLSearchParams({ adapter: 'codex', version: '1.0', model: 'small', instance: 'fixture',
    contractVersion: '3', auth: 'ok', capabilities: 'detect,auth.status,chat.text,approval.relay' }), relays);
  assert(connection);
  assert(await manageConnection(db, owner, workspace, connection, 'connect', desktop.hash));
  const jobs = new AgentSessions(db);
  async function phone(label = 'Phone') {
    const p = await session();
    const code = await issueLink(db, desktop, device);
    assert(code);
    const link = await redeemLink(db, p, code.code, label);
    assert(link);
    assert(await confirmLink(db, device, link, true));
    return { ...p, link };
  }
  const idle = (link: string, minutes: number) => db.query(
    'UPDATE device_link SET last_used_at=clock_timestamp()-make_interval(mins=>$2::int) WHERE id=$1', [link, minutes]);
  const start = (p: { hash: string; link: string }) => jobs.create(owner, workspace, device, 'small', 'texto', connection, p.hash, p.link);
  const finish = () => db.query("UPDATE agent_job SET state='completed',finished_at=now() WHERE state IN ('pending','running','cancelling')");
  // Dispatches like the Bridge, so approvals can be asked.
  async function run(id: string) {
    const op = 'agent.text.generate';
    const grant = await jobs.issueDispatchGrant(id, device, op, 'small', connection);
    assert(grant);
    assert(await jobs.consumeDispatchGrant(id, device, op, 'small', grant.token, connection));
  }
  return { db, owner, workspace, desktop, device, connection, jobs, session, phone, idle, start, finish, run };
}

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  async function scenario(body: (w: Awaited<ReturnType<typeof world>>, db: Database) => Promise<void>) {
    const { db, close } = await open();
    try { await body(await world(db), db); } finally { await close(); }
  }

  test(`${label}: vínculo parado por 30 dias continua válido; desvincular corta na hora`, { skip }, () => scenario(async (w, db) => {
    const phone = await w.phone();
    const id = await w.start(phone);
    assert(id);
    await w.run(id);
    const request = await askPermission(db, { attempt: id, device: w.device, connection: w.connection }, 'one', 'read', 'fixture');
    assert(request);
    await w.idle(phone.link, 30 * 24 * 60);
    // Long idle time never revokes: approvals, decision, cancel and start keep working.
    assert.equal((await pendingCards(db, phone)).length, 1);
    assert.deepEqual(await decidePermission(db, phone, request, id, 'allow'), { accepted: true, decision: 'allow' });
    assert.equal(await w.jobs.cancel(id, w.owner, w.workspace, phone.hash), true);
    await w.finish();
    await w.idle(phone.link, 30 * 24 * 60);
    const again = await w.start(phone);
    assert(again);
    const { rows: [link] } = await db.query<{ revoked: boolean }>('SELECT revoked_at IS NOT NULL AS revoked FROM device_link WHERE id=$1', [phone.link]);
    assert.equal(link.revoked, false);
    await w.run(again);
    const second = await askPermission(db, { attempt: again, device: w.device, connection: w.connection }, 'one', 'read', 'fixture2');
    assert(second);
    // Manual revocation cuts at once: attempt revoked, approval invalidated, no new start.
    assert(await revokeLink(db, w.desktop, phone.link));
    const { rows: [after] } = await db.query<{ decision: string; state: string; reason: string }>(`
      SELECT r.decision, j.state, j.end_reason AS reason
      FROM approval_request r JOIN agent_job j ON j.id=r.attempt_id WHERE r.id=$1`, [second]);
    assert.deepEqual(after, { decision: 'invalidated', state: 'revoked', reason: 'link_revoked' });
    assert.deepEqual(await pendingCards(db, phone), []);
    assert.equal(await decidePermission(db, phone, second, again, 'allow'), undefined);
    await w.finish();
    assert.equal(await w.start(phone), undefined);
  }));

  test(`${label}: ver aprovações registra uso e não revoga`, { skip }, () => scenario(async (w, db) => {
    const phone = await w.phone();
    await w.idle(phone.link, 30 * 24 * 60);
    await touchPhone(db, phone);
    const { rows: [row] } = await db.query<{ seconds: number; revoked: boolean }>(
      'SELECT extract(epoch FROM clock_timestamp()-last_used_at)::int AS seconds, revoked_at IS NOT NULL AS revoked FROM device_link WHERE id=$1', [phone.link]);
    assert(row.seconds < 5);
    assert.equal(row.revoked, false);
  }));

  test(`${label}: limite por celular e por conta, com concorrência`, { skip }, () => scenario(async (w, db) => {
    const restore = withEnv({ TALKBYTE_REMOTE_STARTS_PER_HOUR: '2' });
    try {
      const a = await w.phone('A');
      const b = await w.phone('B');
      const spend = (p: typeof a) => db.transaction(async tx => {
        await chargeRemote(tx, 'start', p);
        await tx.query(`INSERT INTO agent_job(owner_id,workspace_id,device_id,model,connection_id,device_link_id,adapter,state,finished_at)
          VALUES ($1,$2,$3,'small',$4,$5,'codex','completed',now())`, [w.owner, w.workspace, w.device, w.connection, p.link]);
      });
      const first = await Promise.allSettled([spend(a), spend(a), spend(a), spend(a)]);
      assert.equal(first.filter(r => r.status === 'fulfilled').length, 2);
      const refused = first.find(r => r.status === 'rejected');
      assert(refused?.status === 'rejected' && refused.reason instanceof RemoteRateError);
      assert(refused.reason.wait >= 1 && refused.reason.wait <= 3600);
      // The account limit is 3 with a phone limit of 2: B can use one more, then the account is full.
      await spend(b);
      await assert.rejects(spend(b), RemoteRateError);
      const other = await world(db);
      const outsider = await other.phone('Other');
      await spend(outsider).catch(() => undefined);
      await db.query('DELETE FROM agent_job WHERE device_link_id=$1', [a.link]);
      await spend(b);
      await assert.rejects(spend(b), RemoteRateError);
    } finally { restore(); }
  }));

  test(`${label}: decisões e cancelamentos somam por minuto e a decisão real recebe 429`, { skip }, () => scenario(async (w, db) => {
    const restore = withEnv({ TALKBYTE_REMOTE_DECISIONS_PER_MINUTE: '2' });
    try {
      const phone = await w.phone();
      const id = await w.start(phone);
      assert(id);
      await w.run(id);
      const target = { attempt: id, device: w.device, connection: w.connection };
      const ids: string[] = [];
      for (const ref of ['one', 'two', 'three']) {
        const request = await askPermission(db, target, ref, 'read', 'fixture');
        assert(request);
        ids.push(request);
        if (ref !== 'three') {
          assert((await decidePermission(db, phone, request, id, 'allow'))?.accepted);
          await db.query('UPDATE approval_request SET delivered_at=now() WHERE id=$1', [request]);
        }
      }
      await assert.rejects(decidePermission(db, phone, ids[2], id, 'allow'), (error: unknown) => error instanceof RemoteRateError && error.wait >= 1 && error.wait <= 60);
      await assert.rejects(w.jobs.cancel(id, w.owner, w.workspace, phone.hash), RemoteRateError);
      // The desktop owner is not limited, and the phone link is unchanged.
      assert((await decidePermission(db, w.desktop, ids[2], id, 'deny'))?.accepted);
      assert.equal(await w.jobs.cancel(id, w.owner, w.workspace, w.desktop.hash), true);
      assert.equal((await db.query('SELECT id FROM active_device_link')).rows.length, 1);
    } finally { restore(); }
  }));

  test(`${label}: histórico de aprovações só do dono, sem caminhos, paginado e escapado`, { skip }, () => scenario(async (w, db) => {
    const phone = await w.phone('Celular X');
    await db.query("UPDATE device_link SET label='Celular <b>X</b>' WHERE id=$1", [phone.link]);
    const id = await w.start(phone);
    assert(id);
    await w.run(id);
    const target = { attempt: id, device: w.device, connection: w.connection };
    const first = await askPermission(db, target, 'one', 'write', 'fixture');
    assert(first);
    assert((await decidePermission(db, phone, first, id, 'allow'))?.accepted);
    await db.query('UPDATE approval_request SET delivered_at=now() WHERE id=$1', [first]);
    const second = await askPermission(db, target, 'two', 'command', 'fixture');
    assert(second);
    await db.query("UPDATE approval_request SET expires_at=now()-interval '1 second' WHERE id=$1", [second]);
    const history = await approvalHistory(db, w.desktop, 0);
    assert.deepEqual(history.items.map(item => [item.summary, item.decision, item.expired, item.phone, item.by_desktop]),
      [['Execução', null, true, null, false], ['Alteração', 'allow', false, 'Celular <b>X</b>', false]]);
    assert.deepEqual(Object.keys(history.items[0]).sort(), ['adapter', 'attempt', 'by_desktop', 'computer', 'created_at', 'decided_at',
      'decision', 'expired', 'folder', 'id', 'instance', 'phone', 'summary']);
    const html = approvalHistoryPage(w.workspace, history, 0)('classic');
    assert(html.includes('Prazo vencido') && html.includes('Alteração') && html.includes('Celular &lt;b&gt;X&lt;/b&gt;'));
    assert(!html.includes('<b>X</b>'));
    // Another account, another workspace owner and the phone itself see nothing.
    const stranger = await world(db);
    assert.deepEqual((await approvalHistory(db, stranger.desktop, 0)).items, []);
    assert.deepEqual((await approvalHistory(db, { ...stranger.desktop, workspace: w.workspace }, 0)).items, []);
    assert.deepEqual((await approvalHistory(db, { ...w.desktop, owner: stranger.owner }, 0)).items, []);
    assert.deepEqual((await approvalHistory(db, phone, 0)).items, []);
    for (let i = 0; i < 27; i++) {
      await db.query(`INSERT INTO approval_request(attempt_id,provider_request,kind,summary,scope,expires_at,decision,decided_at,decided_by_account)
        VALUES ($1,$2,'read','Leitura','fixture',now(),'deny',now(),$3)`, [id, 'bulk' + i, w.owner]);
    }
    const page0 = await approvalHistory(db, w.desktop, 0), page1 = await approvalHistory(db, w.desktop, 1);
    assert.deepEqual([page0.items.length, page0.more, page1.items.length, page1.more], [25, true,4, false]);
    assert(approvalHistoryPage(w.workspace, page0, 1)('classic').includes('Desktop'));
  }));

  test(`${label}: origem fora da rede local é recusada com o modo entre redes desligado`, { skip }, () => scenario(async (w, db) => {
    const server = createTalkByteServer(db, undefined, undefined, relays);
    let remote = '127.0.0.1';
    // Only the address the server sees is faked. The request itself travels over loopback.
    server.prependListener('request', req => Object.defineProperty(req.socket, 'remoteAddress', { value: remote, configurable: true }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const get = (path: string, token: string, headers: Record<string, string> = {}) =>
      fetch(origin + path, { redirect: 'manual', headers: { Cookie: 'tb_session=' + token, ...headers } });
    const restore = withEnv({ TALKBYTE_REMOTE_CROSS_NETWORK: '0' });
    try {
      const phone = await w.phone();
      const path = `/mobile/approvals?workspace=${w.workspace}`;
      assert.equal((await get(path, phone.token)).status, 200);
      remote = '::ffff:192.168.1.20';
      assert.equal((await get(path, phone.token)).status, 200);
      remote = '203.0.113.9';
      // A forged forwarding header does not make the origin local.
      assert.equal((await get(path, phone.token, { 'X-Forwarded-For': '127.0.0.1' })).status, 403);
      const redeem = await fetch(`${origin}/mobile/redeem?workspace=${w.workspace}`, { method: 'POST', redirect: 'manual',
        body: new URLSearchParams({ code: '0', label: 'X' }), headers: { Origin: origin, Cookie: 'tb_session=' + w.desktop.token } });
      assert.equal(redeem.status, 403);
      // The owner at the desktop session is not a phone and is not blocked.
      assert.equal((await get(path, w.desktop.token)).status, 200);
      // Loopback with any forwarding header, whatever its value, is treated as not local.
      remote = '127.0.0.1';
      assert.equal((await get(path, phone.token)).status, 200);
      for (const name of ['Forwarded', 'X-Forwarded-For', 'X-Forwarded-Host', 'X-Real-IP', 'CF-Connecting-IP', 'True-Client-IP', 'Via']) {
        assert.equal((await get(path, phone.token, { [name]: '127.0.0.1' })).status, 403, name);
      }
      process.env.TALKBYTE_REMOTE_CROSS_NETWORK = '1';
      assert.equal((await get(path, phone.token)).status, 200);
      assert.equal((await get(path, phone.token, { 'X-Forwarded-For': '203.0.113.9' })).status, 200);
    } finally { restore(); server.closeAllConnections(); server.close(); }
  }));

  test(`${label}: o histórico do chat também respeita o modo entre redes desligado`, { skip }, () => scenario(async (w, db) => {
    const server = createTalkByteServer(db, undefined, undefined, relays);
    let remote = '127.0.0.1';
    server.prependListener('request', req => Object.defineProperty(req.socket, 'remoteAddress', { value: remote, configurable: true }));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const restore = withEnv({ TALKBYTE_REMOTE_CROSS_NETWORK: '0' });
    try {
      const phone = await w.phone();
      const { rows: [chat] } = await db.query<{ id: string }>('SELECT id FROM agent_chat WHERE connection_id=$1', [w.connection]);
      const path = `/agent/history?workspace=${w.workspace}&chat=${chat.id}`;
      const read = () => fetch(origin + path, { redirect: 'manual', headers: { Cookie: 'tb_session=' + phone.token } });
      assert.equal((await read()).status, 200);
      const change = () => fetch(origin + path, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ days: '7' }),
        headers: { Origin: origin, Cookie: 'tb_session=' + phone.token } });
      remote = '203.0.113.9';
      assert.equal((await read()).status, 403);
      assert.equal((await change()).status, 403);
      const { rows: [policy] } = await db.query<{ keep_history: boolean }>('SELECT keep_history FROM agent_chat WHERE id=$1', [chat.id]);
      assert.equal(policy.keep_history, false);
      // The desktop session of the owner is not a phone and keeps working.
      const owner = await fetch(origin + path, { redirect: 'manual', headers: { Cookie: 'tb_session=' + w.desktop.token } });
      assert.equal(owner.status, 200);
    } finally { restore(); server.closeAllConnections(); server.close(); }
  }));
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('endereços locais, padrões e limites das configurações', () => {
  for (const address of ['127.0.0.1', '::1', '10.1.2.3', '192.168.0.9', '172.16.0.1', '172.31.255.1', '169.254.1.1', 'fd12::1', 'fe80::1%eth0', '::ffff:10.0.0.4']) {
    assert.equal(localAddress(address), true, address);
  }
  for (const address of [undefined, '', '8.8.8.8', '172.32.0.1', '203.0.113.9', '2001:db8::1', 'localhost', '::ffff:8.8.8.8', '1.2.3']) {
    assert.equal(localAddress(address), false, String(address));
  }
  const restore = withEnv({ TALKBYTE_REMOTE_CROSS_NETWORK: '' });
  try {
    assert.equal(remoteOriginAllowed('203.0.113.9'), false);
    assert.equal(remoteOriginAllowed('127.0.0.1', {}), true);
    assert.equal(remoteOriginAllowed('127.0.0.1', { via: '' }), false);
    process.env.TALKBYTE_REMOTE_CROSS_NETWORK = 'true';
    assert.equal(remoteOriginAllowed('203.0.113.9'), false);
    process.env.TALKBYTE_REMOTE_CROSS_NETWORK = '1';
    assert.equal(remoteOriginAllowed('203.0.113.9'), true);
  } finally { restore(); }
});
