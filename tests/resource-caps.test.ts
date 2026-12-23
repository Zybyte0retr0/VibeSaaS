import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { AgentSessions } from '../apps/web/src/agent-sessions.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Tetos de recursos por conta (HANDOFF item 8 e N5; docs/SECURITY_AUDIT.md). Contas e dispositivos sintéticos, PGlite.
async function harness() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie }
  });
  const api = (path: string, fields: Record<string, string>, bearer = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), headers: bearer ? { Authorization: 'Bearer ' + bearer } : {}
  });
  const register = async (name: string) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const home = await (await fetch(origin + '/', { headers: { Cookie: cookie }, redirect: 'manual' })).text();
    return { cookie, scope: '?workspace=' + home.match(/\/devices\?workspace=([\w-]+)/)![1] };
  };
  const pair = async (owner: { cookie: string; scope: string }) => {
    const page = await post('/devices/pair' + owner.scope, { password: 'test-only-passphrase' }, owner.cookie);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    return await (await api('/api/bridge/v1/pair', { code, name: 'A' })).json() as { id: string; token: string };
  };
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, api, register, pair, close };
}

test('convites ativos por workspace têm teto de 25 (429) e revogar libera vaga', { timeout: 120000 }, async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const statuses: number[] = [];
    let message = '';
    for (let index = 0; index < 30; index++) {
      const response = await h.post('/access/invites', { role: 'member' }, owner.cookie);
      statuses.push(response.status);
      if (response.status === 429) message = await response.text();
    }
    assert.equal(statuses.filter(status => status === 201).length, 25);
    assert.equal(statuses.filter(status => status === 429).length, 5);
    assert.match(message, /25 convites ativos/);
    await h.db.query("UPDATE invitation SET revoked_at=now() WHERE id=(SELECT id FROM invitation LIMIT 1)");
    assert.equal((await h.post('/access/invites', { role: 'member' }, owner.cookie)).status, 201);
    await h.db.query("UPDATE invitation SET expires_at=now() - interval '1 minute'");
    assert.equal((await h.post('/access/invites', { role: 'member' }, owner.cookie)).status, 201);
  } finally { await h.close(); }
});

test('canais por workspace têm teto de 100 (429 com mensagem na própria tela)', { timeout: 120000 }, async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    let created = 0;
    let last = { status: 0, body: '' };
    for (let index = 0; index < 103; index++) {
      const response = await h.post('/channels', { name: `canal${index}` }, owner.cookie);
      if (response.status === 303) created++;
      else last = { status: response.status, body: await response.text() };
    }
    // O canal "geral" do cadastro conta: 99 novos somam 100.
    assert.equal(created, 99);
    assert.equal(last.status, 429);
    assert.match(last.body, /Limite de 100 canais/);
  } finally { await h.close(); }
});

const rss = (index: number) => `<rss version="2.0"><channel><item><title>t${index}</title><link>https://example.test/${index}</link></item></channel></rss>`;

test('Feed: 30 importações por hora e 50 fontes por conta (429)', { timeout: 120000 }, async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const statuses: number[] = [];
    for (let index = 0; index < 33; index++) statuses.push((await h.post('/feed', { rss: rss(index) }, owner.cookie)).status);
    assert.equal(statuses.filter(status => status === 200).length, 30);
    assert.equal(statuses.filter(status => status === 429).length, 3);
    const refused = await h.post('/feed', { rss: rss(99) }, owner.cookie);
    assert.match(await refused.text(), /30 importações por hora/);
    await h.db.query("UPDATE feed_import SET imported_at = imported_at - interval '2 hours'");
    assert.equal((await h.post('/feed', { rss: rss(100) }, owner.cookie)).status, 200);

    const sources: number[] = [];
    for (let index = 0; index < 53; index++) sources.push((await h.post('/feed/sources', { name: `fonte${index}`, category: 'x' }, owner.cookie)).status);
    assert.equal(sources.filter(status => status === 303).length, 50);
    assert.equal(sources.filter(status => status === 429).length, 3);
  } finally { await h.close(); }
});

test('N5: sessões do agente, diagnósticos remotos e pedidos de status têm teto de 120 por hora e conta', { timeout: 120000 }, async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const device = await h.pair(owner);
    await h.api('/api/bridge/v1/agent/next', { model: 'fixture-local' }, device.token);
    const { rows: [account] } = await h.db.query<{ owner_id: string; workspace_id: string }>(
      'SELECT w.owner_id, w.id AS workspace_id FROM workspace w JOIN device d ON d.workspace_id=w.id WHERE d.id=$1', [device.id]);
    // Abaixo do teto tudo passa; com 119 linhas na última hora cabe exatamente mais uma de cada tipo.
    const fill = async () => {
      await h.db.query(`INSERT INTO agent_job (owner_id, workspace_id, device_id, model, state, finished_at)
        SELECT $1,$2,$3,'fixture-local','completed',now() FROM generate_series(1,119)`, [account.owner_id, account.workspace_id, device.id]);
      await h.db.query("INSERT INTO remote_session (device_id, operation, state) SELECT $1,'bridge.probe','completed' FROM generate_series(1,119)", [device.id]);
      await h.db.query("INSERT INTO bridge_request (device_id, operation, state) SELECT $1,'bridge.status','cancelled' FROM generate_series(1,119)", [device.id]);
    };
    await fill();
    const start = () => h.post('/agent/start' + owner.scope, { selection: device.id + '|fixture-local', prompt: 'texto sintético' }, owner.cookie);
    const first = await start();
    assert.equal(first.status, 303);
    assert.equal((await h.post('/agent/cancel' + owner.scope, { id: new URL(first.headers.get('location')!, 'http://x').searchParams.get('session')! }, owner.cookie)).status, 303);
    await h.api('/api/bridge/v1/agent/next', { model: 'fixture-local' }, device.token);
    const second = await start();
    assert.equal(second.status, 429);
    assert.match(await second.text(), /120 sessões do agente por hora/);

    assert.equal((await h.post('/remote/start' + owner.scope, { id: device.id }, owner.cookie)).status, 303);
    await h.db.query("UPDATE remote_session SET state='completed'");
    const remote = await h.post('/remote/start' + owner.scope, { id: device.id }, owner.cookie);
    assert.equal(remote.status, 429);
    assert.match(await remote.text(), /120 diagnósticos por hora/);

    assert.equal((await h.post('/devices/status' + owner.scope, { id: device.id }, owner.cookie)).status, 303);
    await h.db.query("UPDATE bridge_request SET state='cancelled'");
    const status = await h.post('/devices/status' + owner.scope, { id: device.id }, owner.cookie);
    assert.equal(status.status, 429);
    assert.match(await status.text(), /120 pedidos de status por hora/);

    // Linhas com mais de uma hora não contam.
    await h.db.query("UPDATE bridge_request SET created_at = created_at - interval '2 hours'");
    assert.equal((await h.post('/devices/status' + owner.scope, { id: device.id }, owner.cookie)).status, 303);
  } finally { await h.close(); }
});

test('N3: um dono não ocupa mais de 16 dos 64 anunciantes em memória', async () => {
  const db = await openDatabase();
  try {
    const agents = new AgentSessions(db);
    for (let index = 0; index < 16; index++) assert.equal(agents.advertise(`a${index}`, 'm', 'dono-a'), true);
    assert.equal(agents.advertise('a16', 'm', 'dono-a'), false);
    // Quem já anuncia renova sem gastar vaga; outro dono segue com o resto do teto global.
    assert.equal(agents.advertise('a0', 'm2', 'dono-a'), true);
    for (let index = 0; index < 48; index++) assert.equal(agents.advertise(`b${index}`, 'm', `dono-${index % 3 + 1}`), true, String(index));
    assert.equal(agents.advertise('c0', 'm', 'dono-z'), false);
  } finally { await db.close(); }
});
