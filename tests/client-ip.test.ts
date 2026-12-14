import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { clientAddress, normalizeIp, parseTrustedProxies } from '../apps/web/src/client-ip.ts';

// Só faixas de documentação: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 e 2001:db8::/32.
test('sem configuração o cabeçalho é ignorado', () => {
  assert.equal(parseTrustedProxies(undefined), undefined);
  assert.equal(parseTrustedProxies('  , '), undefined);
  assert.equal(clientAddress('192.0.2.10', '203.0.113.9', undefined), '192.0.2.10');
  assert.equal(clientAddress('::ffff:192.0.2.10', undefined, undefined), '192.0.2.10');
  assert.equal(clientAddress(undefined, undefined, undefined), 'unknown');
});

test('proxy confiável: usa o cliente real; cabeçalho de par não confiável é ignorado', () => {
  const proxies = parseTrustedProxies('192.0.2.0/24, 2001:db8::1');
  assert.equal(clientAddress('192.0.2.1', '203.0.113.9', proxies), '203.0.113.9');
  assert.equal(clientAddress('::ffff:192.0.2.1', '203.0.113.9', proxies), '203.0.113.9');
  assert.equal(clientAddress('2001:db8::1', '2001:db8:1::5', proxies), '2001:db8:1::5');
  // Par não confiável falsifica o cabeçalho: vale o endereço do socket.
  assert.equal(clientAddress('198.51.100.7', '203.0.113.9', proxies), '198.51.100.7');
  // Sem cabeçalho: socket.
  assert.equal(clientAddress('192.0.2.1', undefined, proxies), '192.0.2.1');
});

test('cadeia com vários proxies: o mais à direita que não é proxy; esquerda falsificada não vale', () => {
  const proxies = parseTrustedProxies('192.0.2.0/24,198.51.100.0/24');
  assert.equal(clientAddress('192.0.2.1', '203.0.113.50, 203.0.113.9, 198.51.100.4', proxies), '203.0.113.9');
  assert.equal(clientAddress('192.0.2.1', ['203.0.113.9', '198.51.100.4, 192.0.2.2'], proxies), '203.0.113.9');
  // Tudo proxy: volta ao socket.
  assert.equal(clientAddress('192.0.2.1', '198.51.100.4, 192.0.2.2', proxies), '192.0.2.1');
  // Entrada malformada: não confia no cabeçalho.
  assert.equal(clientAddress('192.0.2.1', '203.0.113.9, lixo, 198.51.100.4', proxies), '192.0.2.1');
  assert.equal(clientAddress('192.0.2.1', '', proxies), '192.0.2.1');
});

test('valores inválidos são recusados e ::ffff: é normalizado', () => {
  for (const bad of ['abc', '192.0.2.0/33', '2001:db8::/129', '192.0.2.1/', '192.0.2.1/8/8', '999.0.0.1', '192.0.2.0/-1', '192.0.2.0/x']) {
    assert.throws(() => parseTrustedProxies(bad), /TALKBYTE_TRUSTED_PROXIES/, bad);
  }
  assert.equal(normalizeIp('::FFFF:192.0.2.1'), '192.0.2.1');
  assert.equal(normalizeIp('::ffff:c000:201'), '192.0.2.1');
  assert.equal(normalizeIp('2001:DB8::1'), '2001:db8::1');
  assert.equal(normalizeIp('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeIp('nope'), undefined);
});

async function loginAttempts(trusted: string | undefined, forwardedFor: (index: number) => string) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, undefined, undefined, undefined, parseTrustedProxies(trusted));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const statuses: number[] = [];
  try {
    for (let index = 0; index < 17; index++) {
      const response = await fetch(origin + '/login', {
        method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'x@example.test', password: 'errada-sintetica' }),
        headers: { Origin: origin, 'X-Forwarded-For': forwardedFor(index) }
      });
      statuses.push(response.status);
    }
    // Um cliente diferente, depois do bloqueio.
    const other = await fetch(origin + '/login', {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: 'x@example.test', password: 'errada-sintetica' }),
      headers: { Origin: origin, 'X-Forwarded-For': '203.0.113.200' }
    });
    return { statuses, other: other.status };
  } finally {
    server.close();
    server.closeAllConnections();
    await db.close();
  }
}

test('limite de login: sem config, falsificar o cabeçalho não escapa do bloqueio', { timeout: 60000 }, async () => {
  const { statuses } = await loginAttempts(undefined, index => `203.0.113.${index + 1}`);
  assert.equal(statuses.filter(status => status === 429).length, 2);
});

test('limite de login: com proxy confiável, o bloqueio é por cliente real', { timeout: 60000 }, async () => {
  const { statuses, other } = await loginAttempts('127.0.0.1, ::1', () => '203.0.113.9');
  assert.equal(statuses.filter(status => status === 429).length, 2);
  assert.notEqual(other, 429, 'outro cliente atrás do mesmo proxy não é bloqueado');
});

test('N2: credencial de dispositivo inválida tem limite por IP; o cliente real atrás do proxy é o que conta', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db, undefined, undefined, undefined, parseTrustedProxies('127.0.0.1,::1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const call = (path: string, client: string) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams({}), headers: {
      Authorization: 'Bearer ' + 'A'.repeat(43), 'X-Forwarded-For': client }
  }).then(response => response.status);
  try {
    const paths = ['/api/bridge/v1/heartbeat', '/api/bridge/v1/requests/next', '/api/bridge/v1/agent/next'];
    const seen: number[] = [];
    for (let index = 0; index < 17; index++) seen.push(await call(paths[index % 3], '203.0.113.9'));
    assert.deepEqual(seen.slice(0, 15), Array(15).fill(401));
    assert.deepEqual(seen.slice(15), [429, 429]);
    assert.equal(await call(paths[0], '203.0.113.77'), 401, 'outro cliente atrás do mesmo proxy segue só com 401');
  } finally {
    server.close();
    server.closeAllConnections();
    await db.close();
  }
});
