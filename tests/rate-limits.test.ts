import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { createSession } from '../apps/web/src/auth.ts';
import { newPairing } from '../apps/web/src/bridge.ts';
import { createInvite } from '../apps/web/src/collaboration.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { rates, streamCaps } from '../apps/web/src/limits.ts';
import { ipKey, Limiter, Rate } from '../apps/web/src/rate-limit.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Limites de taxa e de conexões. Banco temporário e dados sintéticos; tudo parte de 127.0.0.1, como um escritório atrás do mesmo IP.
const passphrase = 'test-only-passphrase';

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
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const home = await (await fetch(origin + '/', { headers: { Cookie: cookie } })).text();
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)![1];
    const channel = home.match(/name="channel" value="([\w-]+)"/)![1];
    const { rows: [account] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie, workspace, channel, email, id: account.id, token: cookie.split('=')[1] };
  };
  // Abre um fluxo, devolve só o status e derruba a conexão.
  const streamStatus = (path: string, cookie = '') => new Promise<number>((resolve, reject) => {
    const req = request(origin + path, { headers: cookie ? { Cookie: cookie } : {}, agent: false }, res => { resolve(res.statusCode!); res.destroy(); });
    req.on('error', reject);
    req.end();
  });
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  return { db, origin, post, api, register, streamStatus, close };
}

test('janela deslizante: rajada, teto sustentado, devolução e memória limitada', () => {
  const rate = new Rate([[3, 1000], [5, 60_000]]);
  assert.deepEqual([0, 1, 2].map(at => rate.wait('a', at)), [0, 0, 0]);
  assert.equal(rate.wait('a', 500), 1, 'rajada esgotada');
  assert.equal(rate.wait('a', 1100), 0);
  assert.equal(rate.wait('a', 1200), 0);
  assert.equal(rate.wait('a', 5000), 55, 'teto sustentado');
  assert.equal(rate.wait('b', 5000), 0, 'outra chave não é afetada');
  assert.equal(rate.wait('a', 60_001), 0, 'a janela desliza');

  const bounded = new Limiter(2, 60_000, 100);
  for (let index = 0; index < 5000; index++) bounded.take('k' + index, index);
  assert.equal(bounded.size, 100);
  assert.equal(bounded.blocked('k4999', 5000), false);
  bounded.take('k4999', 5000);
  assert.equal(bounded.take('k4999', 5001), false);
  bounded.refund('k4999');
  assert.equal(bounded.take('k4999', 5002), true);

  assert.equal(ipKey('203.0.113.9'), '203.0.113.9');
  assert.equal(ipKey('2001:db8:1:2:aaaa::1'), ipKey('2001:db8:1:2::ffff'), 'mesmo /64');
  assert.notEqual(ipKey('2001:db8:1:2::1'), ipKey('2001:db8:1:3::1'));
});

test('envios: limite por conta em canal, resposta e direta, concorrente, sem perder o texto', { timeout: 300000 }, async () => {
  const h = await harness();
  try {
    const ana = await h.register('Ana');
    const bia = await h.register('Bia');
    const path = '/messages?workspace=' + ana.workspace;
    const statuses = await Promise.all(Array.from({ length: 30 }, (_, index) =>
      h.post(path, { channel: ana.channel, body: 'oi ' + index }, ana.cookie).then(response => response.status)));
    assert.equal(statuses.filter(status => status === 303).length, 20);
    assert.equal(statuses.filter(status => status === 429).length, 10);
    const refused = await h.post(path, { channel: ana.channel, body: 'meu <texto> longo' }, ana.cookie);
    assert.equal(refused.status, 429);
    assert(Number(refused.headers.get('retry-after')) >= 1);
    const page = await refused.text();
    assert.match(page, /Aguarde um pouco/);
    assert.match(page, />\nmeu &lt;texto&gt; longo<\/textarea>/);
    assert(page.includes(`name="channel" value="${ana.channel}"`));
    assert.equal((await h.db.query<{ n: number }>('SELECT count(*)::int AS n FROM message')).rows[0].n, 20);

    // A cota é uma só para canal, resposta e direta; outra conta no mesmo IP não sente.
    const { rows: [root] } = await h.db.query<{ id: string }>('SELECT min(id)::text AS id FROM message');
    const reply = await h.post(`/threads/reply?workspace=${ana.workspace}&channel=${ana.channel}&message=${root.id}`, { body: 'na thread' }, ana.cookie);
    assert.equal(reply.status, 429);
    assert.match(await reply.text(), /na thread/);
    const direct = await h.post('/direct/send?workspace=' + ana.workspace, { conversation: ana.id, body: 'em particular' }, ana.cookie);
    assert.equal(direct.status, 429);
    assert.match(await direct.text(), /em particular/);
    assert.equal((await h.post('/messages?workspace=' + bia.workspace, { channel: bia.channel, body: 'oi' }, bia.cookie)).status, 303);

    // Editar a MESMA mensagem repetidas vezes conta cada edição.
    const edits: number[] = [];
    for (let index = 0; index < 25; index++) {
      edits.push((await h.post('/messages/edit?workspace=' + ana.workspace, { kind: 'channel', id: root.id, body: 'versão ' + index }, ana.cookie)).status);
    }
    assert.equal(edits.filter(status => status === 303).length, 20);
    assert.equal(edits.filter(status => status === 429).length, 5);

    // Fixar, favoritar e seguir.
    const pins: number[] = [];
    for (let index = 0; index < 12; index++) {
      pins.push((await h.post('/messages/pin?workspace=' + ana.workspace, { id: root.id, pin: String(index % 2) }, ana.cookie)).status);
    }
    assert.deepEqual(pins.slice(10), [429, 429]);
    assert(pins.slice(0, 10).every(status => status === 303));
    const toggles: number[] = [];
    for (let index = 0; index < 32; index++) {
      toggles.push((await h.post('/feed/favorite', { url: 'https://example.test/x', favorite: '1' }, ana.cookie)).status);
    }
    assert.equal(toggles.filter(status => status === 404).length, 30);
    assert.equal(toggles.filter(status => status === 429).length, 2);
    for (const route of ['/posts/1/like', '/posts/1/save', '/posts/follow']) {
      assert.equal((await h.post(route, { action: 'follow', who: 'x' }, ana.cookie)).status, 429, route);
    }
  } finally { await h.close(); }
});

test('convites: só a recusa conta; membro que apresenta o código também o consome', { timeout: 300000 }, async () => {
  const h = await harness();
  try {
    const owner = await h.register('Dona');
    const member = await h.register('Membro');
    const other = await h.register('Outra');
    const invite = async () => (await createInvite(h.db, owner.workspace, owner.id, owner.token, 'member'))!;
    const accept = (who: { cookie: string }, code: string) => h.post('/invites/accept', { code }, who.cookie).then(response => response.status);
    assert.equal(await accept(member, await invite()), 303);
    const second = await invite();
    assert.equal(await accept(member, second), 303, 'quem já é membro entra no workspace');
    assert.equal(await accept(other, second), 404, 'o código foi consumido');
    const statuses: number[] = [];
    for (let index = 0; index < 12; index++) statuses.push(await accept(member, 'x'.repeat(43)));
    assert.equal(statuses.filter(status => status === 404).length, 10);
    assert.equal(statuses.filter(status => status === 429).length, 2);
    assert.equal(await accept(other, await invite()), 303, 'as falhas de uma conta não bloqueiam outra');
  } finally { await h.close(); }
});

test('login e credenciais: só a falha conta e quem acerta entra mesmo com falhas alheias no mesmo IP', { timeout: 300000 }, async () => {
  const h = await harness();
  try {
    const ana = await h.register('Ana');
    const login = (email: string, password: string) => h.post('/login', { email, password }).then(response => response.status);
    const misses: number[] = [];
    for (let index = 0; index < 20; index++) misses.push(await login(`ninguem${index}@example.test`, 'errada-sintetica'));
    assert.equal(misses.filter(status => status === 401).length, rates.loginFailure[0][0]);
    assert.equal(misses.filter(status => status === 429).length, 5);
    assert.equal(await login(ana.email, passphrase), 303);
    // Teto de custo do scrypt: 60 por minuto no endereço (20 + 1 já usados, mais o cadastro).
    const rest: number[] = [];
    for (let index = 0; index < 40; index++) rest.push(await login(ana.email, passphrase));
    assert.equal(rest.filter(status => status === 303).length, 60 - 22);
    assert.equal(rest.filter(status => status === 429).length, 2);

    // Dispositivo: inundação de credencial inválida não bloqueia a válida.
    const pairing = await newPairing(h.db, ana.workspace, ana.id, ana.token, { password: passphrase });
    assert(pairing && pairing !== 'limit');
    const bad = 'B'.repeat(43);
    const pairs: number[] = [];
    for (let index = 0; index < 17; index++) pairs.push((await h.api('/api/bridge/v1/pair', { code: bad, name: 'x' })).status);
    assert.equal(pairs.filter(status => status === 404).length, 15);
    assert.equal(pairs.filter(status => status === 429).length, 2);
    const paired = await h.api('/api/bridge/v1/pair', { code: pairing.code, name: 'PC' });
    assert.equal(paired.status, 201);
    const device = await paired.json() as { token: string };
    for (let index = 0; index < 20; index++) await h.api('/api/bridge/v1/heartbeat', {}, bad);
    assert.equal((await h.api('/api/bridge/v1/heartbeat', {}, bad)).status, 429);
    assert.equal((await h.api('/api/bridge/v1/heartbeat', {}, device.token)).status, 204);
  } finally { await h.close(); }
});

test('cadastro: conta criações e recusas por endereço', { timeout: 300000 }, async () => {
  const h = await harness();
  try {
    const signup = (name: string) => h.post('/register', { name, email: `${name}@example.test`, age: '1', password: passphrase }).then(response => response.status);
    assert.equal(await signup('primeira'), 303);
    const repeated: number[] = [];
    for (let index = 0; index < 18; index++) repeated.push(await signup('primeira'));
    assert.equal(repeated.filter(status => status === 409).length, 15);
    assert.equal(repeated.filter(status => status === 429).length, 3);
  } finally { await h.close(); }
  const office = await harness();
  try {
    const statuses: number[] = [];
    for (let index = 0; index < 32; index++) {
      statuses.push((await office.post('/register', { name: 'P' + index, email: `p${index}@example.test`, age: '1', password: passphrase })).status);
    }
    assert.equal(statuses.filter(status => status === 303).length, 30);
    assert.equal(statuses.filter(status => status === 429).length, 2);
  } finally { await office.close(); }
});

test('fluxos ao vivo: anônimo não ocupa a fila, sessão inválida não atrapalha a válida e há teto global', { timeout: 300000 }, async t => {
  const h = await harness();
  const caps = { ...streamCaps };
  t.after(() => Object.assign(streamCaps, caps));
  try {
    const ana = await h.register('Ana');
    const events = `/events?channel=${ana.channel}&workspace=${ana.workspace}&after=0`;
    const anonymous = await Promise.all(Array.from({ length: 140 }, () => h.streamStatus(events)));
    assert.equal(anonymous.filter(status => status === 401).length, 120);
    assert.equal(anonymous.filter(status => status === 429).length, 20);
    const stale = 'tb_session=' + 'z'.repeat(43);
    const invalid = await Promise.all(Array.from({ length: 140 }, () => h.streamStatus(events, stale)));
    assert.equal(invalid.filter(status => status === 401).length, 120);
    assert.equal(invalid.filter(status => status === 429).length, 20);
    const extra = 'tb_session=' + await createSession(h.db, ana.id);
    assert.equal(await h.streamStatus(events, extra), 200, 'sessão válida no mesmo IP segue abrindo');

    const hold = async (path: string) => {
      const controller = new AbortController();
      const response = await fetch(h.origin + path, { headers: { Cookie: ana.cookie }, signal: controller.signal });
      return { status: response.status, close: () => controller.abort() };
    };
    const settle = () => new Promise(resolve => setTimeout(resolve, 200));
    await settle();
    Object.assign(streamCaps, { physical: 2 });
    const one = await hold(events), two = await hold(events);
    assert.equal(await h.streamStatus(events, ana.cookie), 503);
    one.close();
    two.close();
    await settle();
    assert.equal(await h.streamStatus(events, ana.cookie), 200, 'fechar libera a vaga');

    await settle();
    Object.assign(streamCaps, { physical: caps.physical, channels: 2 });
    const mux = (count: number) => '/mux/events?' + Array.from({ length: count }, (_, index) =>
      `s=${index + 1}&u=${encodeURIComponent(events)}&c=`).join('&');
    const first = await hold(mux(2));
    assert.equal(first.status, 200);
    assert.equal(await h.streamStatus(mux(1), ana.cookie), 503);
    first.close();
    await settle();
    assert.equal(await h.streamStatus(mux(1), ana.cookie), 200);
  } finally { await h.close(); }
});
