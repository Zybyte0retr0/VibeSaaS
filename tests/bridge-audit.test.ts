import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Regressões da auditoria do Bridge (docs/SECURITY_AUDIT.md, "Bridge · 14/12/2026"). Contas e dispositivos sintéticos.
const bridgeModules = pathToFileURL(resolve('apps/bridge') + '/');
const { describeJob, executeRemoteAgent } = await import(new URL('adapters/remote-agent.mjs', bridgeModules).href);
const { trustedOrigin } = await import(new URL('private-device.mjs', bridgeModules).href);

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
  const code = async (owner: { cookie: string; scope: string }) => {
    const page = await post('/devices/pair' + owner.scope, { password: 'test-only-passphrase' }, owner.cookie);
    return { status: page.status, code: (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1] };
  };
  const pair = async (owner: { cookie: string; scope: string }, name: string) => {
    const issued = await code(owner);
    assert(issued.code);
    const response = await api('/api/bridge/v1/pair', { code: issued.code, name });
    return { response, code: issued.code, ...(response.status === 201 ? await response.json() as { id: string; token: string } : { id: '', token: '' }) };
  };
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, api, register, code, pair, close };
}

const model = 'fixture-local';
const agent = (h: Awaited<ReturnType<typeof harness>>, endpoint: string, fields: Record<string, string>, token: string) =>
  h.api('/api/bridge/v1/agent/' + endpoint, fields, token);

async function queue(h: Awaited<ReturnType<typeof harness>>, owner: { cookie: string; scope: string }, device: { id: string; token: string }) {
  await agent(h, 'next', { model }, device.token);
  const started = await h.post('/agent/start' + owner.scope, { selection: device.id + '|' + model, prompt: 'texto sintético' }, owner.cookie);
  assert.equal(started.status, 303);
  return await (await agent(h, 'next', { model }, device.token)).json() as { id: string };
}

test('concessão: outro dispositivo, outra conta, repetição e escopo trocado são recusados', async () => {
  const h = await harness();
  try {
    const alice = await h.register('Alice');
    const bruno = await h.register('Bruno');
    const a = await h.pair(alice, 'A');
    const b = await h.pair(bruno, 'B');
    const job = await queue(h, alice, a);
    const scope = { id: job.id, operation: 'agent.text.generate', model };
    // Dispositivo de outra conta não vê, não concede, não despacha nem escreve na sessão alheia.
    for (const endpoint of ['state', 'grant', 'dispatch', 'event']) {
      const response = await agent(h, endpoint, { ...scope, token: 'x'.repeat(43), action: 'deny', sequence: '3', text: 'x' }, b.token);
      assert.equal(response.status, 404, endpoint);
    }
    assert.equal((await agent(h, 'grant', { ...scope, operation: 'agent.shell' }, a.token)).status, 400);
    assert.equal((await agent(h, 'grant', { ...scope, model: 'outro-modelo' }, a.token)).status, 409);
    const grant = await (await agent(h, 'grant', scope, a.token)).json() as { token: string };
    assert.equal((await agent(h, 'grant', scope, a.token)).status, 409);
    // Concessão de outro job e token adulterado não despacham; o token certo vale uma vez.
    assert.equal((await agent(h, 'dispatch', { ...scope, token: 'A'.repeat(43) }, a.token)).status, 409);
    assert.equal((await agent(h, 'dispatch', { ...scope, model: 'outro-modelo', token: grant.token }, a.token)).status, 409);
    assert.equal((await agent(h, 'dispatch', { ...scope, token: grant.token }, a.token)).status, 204);
    assert.equal((await agent(h, 'dispatch', { ...scope, token: grant.token }, a.token)).status, 409);
    // Texto antes do despacho ou fora de ordem é recusado; texto por dispositivo revogado também.
    assert.equal((await agent(h, 'event', { id: job.id, action: 'text', sequence: '9', text: 'x' }, a.token)).status, 409);
    assert.equal((await agent(h, 'event', { id: job.id, action: 'text', sequence: '3', text: 'ok' }, a.token)).status, 204);
    assert.equal((await h.post('/devices/revoke' + bruno.scope, { id: a.id }, bruno.cookie)).status, 404);
    assert.equal((await h.post('/devices/revoke' + alice.scope, { id: a.id }, alice.cookie)).status, 303);
    for (const endpoint of ['state', 'event', 'next']) {
      assert.equal((await agent(h, endpoint, { id: job.id, model, action: 'text', sequence: '4', text: 'y' }, a.token)).status, 401);
    }
    assert.equal((await h.api('/api/bridge/v1/heartbeat', {}, a.token)).status, 401);
  } finally { await h.close(); }
});

test('pareamento: código vence, é de uso único e o Bridge não aceita credencial sem 43 caracteres', async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const a = await h.pair(owner, 'A');
    assert.equal((await h.api('/api/bridge/v1/pair', { code: a.code, name: 'B' })).status, 404);
    assert.equal((await h.api('/api/bridge/v1/pair', { code: 'curto', name: 'B' })).status, 400);
    assert.equal((await h.api('/api/bridge/v1/heartbeat', {}, 'curto')).status, 401);
    // O 16º pareamento por minuto do mesmo IP é limitado.
    const statuses = new Set<number>();
    for (let index = 0; index < 18; index++) statuses.add((await h.api('/api/bridge/v1/pair', { code: 'A'.repeat(43), name: 'x' })).status);
    assert(statuses.has(429));
  } finally { await h.close(); }
});

test('achado 1: códigos de pareamento em aberto têm teto e os vencidos são descartados', async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const statuses: number[] = [];
    for (let index = 0; index < 8; index++) statuses.push((await h.code(owner)).status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429, 429]);
    await h.db.query("UPDATE device_pairing SET expires_at = now() - interval '1 minute'");
    assert.equal((await h.code(owner)).status, 201);
    const { rows: [{ count }] } = await h.db.query<{ count: number }>('SELECT count(*)::int AS count FROM device_pairing');
    assert.equal(count, 1);
  } finally { await h.close(); }
});

test('achado 2: o workspace aceita no máximo 10 dispositivos ativos; revogar libera vaga e o código não é gasto', async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const devices: { id: string }[] = [];
    for (let index = 0; index < 10; index++) {
      const paired = await h.pair(owner, 'D' + index);
      assert.equal(paired.response.status, 201);
      devices.push(paired);
    }
    const refused = await h.pair(owner, 'D10');
    assert.equal(refused.response.status, 429);
    assert.equal((await h.post('/devices/revoke' + owner.scope, { id: devices[0].id }, owner.cookie)).status, 303);
    // O mesmo código, que a recusa não consumiu, serve depois da vaga.
    assert.equal((await h.api('/api/bridge/v1/pair', { code: refused.code, name: 'D10' })).status, 201);
  } finally { await h.close(); }
});

test('achado 3: solicitações de status pendentes por dispositivo têm teto', async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const device = await h.pair(owner, 'A');
    const statuses: number[] = [];
    for (let index = 0; index < 8; index++) statuses.push((await h.post('/devices/status' + owner.scope, { id: device.id }, owner.cookie)).status);
    assert.deepEqual(statuses, [303, 303, 303, 303, 303, 404, 404, 404]);
  } finally { await h.close(); }
});

test('achado 4: o texto do pedido remoto vai ao terminal sem controles C0/C1, bidi nem escape de terminal', () => {
  const job = {
    id: '11111111-1111-4111-8111-111111111111', device: '22222222-2222-4222-8222-222222222222',
    prompt: 'oi\u009b2J\u001b[31m\u202eatacar\u2066\u200b\u0085 fim\nlinha', expiresAt: Date.now() + 60_000
  };
  const label = describeJob(job, model);
  assert.doesNotMatch(label.replaceAll('\n', ' '), /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u);
  assert.match(label, /\\u009b/);
  assert.match(label, /\\u202e/);
  assert.match(label, /oi/);
});

test('achado 5: o Bridge recusa job com validade distante, dispositivo estranho ou modelo diferente sem pedir aprovação', async () => {
  const base = { version: 2, operation: 'agent.text.generate', model, id: '11111111-1111-4111-8111-111111111111',
    device: '22222222-2222-4222-8222-222222222222', prompt: 'x' };
  for (const job of [
    { ...base, expiresAt: Date.now() + 1e13 }, { ...base, expiresAt: Date.now() + 3_600_000 },
    { ...base, device: 'x\u009b[2J', expiresAt: Date.now() + 60_000 }, { ...base, model: 'outro', expiresAt: Date.now() + 60_000 }
  ]) {
    let approvals = 0;
    await assert.rejects(executeRemoteAgent({
      request: async () => Response.json(job), adapter: {}, model, approve: async () => { approvals++; return true; }
    }), /inválida/);
    assert.equal(approvals, 0);
  }
});

test('achado 6: o Bridge não confia em HTTPS com a verificação de certificado desligada', () => {
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    assert.throws(() => trustedOrigin('https://talkbyte.example'), /certificado/);
    assert.equal(trustedOrigin('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    assert.equal(trustedOrigin('https://talkbyte.example'), 'https://talkbyte.example');
    assert.throws(() => trustedOrigin('http://talkbyte.example'), /HTTPS/);
    assert.throws(() => trustedOrigin('https://user:pw@talkbyte.example'), /HTTPS/);
  } finally {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
  }
});
