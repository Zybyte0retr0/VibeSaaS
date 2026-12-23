import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect } from 'node:net';
import { test, type TestContext } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { readiness } from '../apps/web/src/health.ts';
import { httpLimits } from '../apps/web/src/http-limits.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

async function start(t: TestContext) {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); server.closeAllConnections(); await db.close(); });
  const address = server.address();
  assert(address && typeof address !== 'string');
  return { db, server, port: address.port, origin: `http://127.0.0.1:${address.port}` };
}

test('prontidão: chamadas simultâneas viram uma consulta, sucesso vale por pouco tempo e falha não fica guardada', async () => {
  let calls = 0;
  let fail = false;
  let clock = 0;
  const ready = readiness(async () => { calls++; if (fail) throw new Error('fora'); }, 1000, () => clock);
  await Promise.all([ready(), ready(), ready()]);
  clock = 999; await ready();
  assert.equal(calls, 1);
  clock = 1000; fail = true;
  await assert.rejects(ready());
  await assert.rejects(ready());
  assert.equal(calls, 3);
  fail = false; await ready();
  assert.equal(calls, 4);
});

test('processo vivo não toca o banco; pronto reflete o banco sem contar detalhes', async t => {
  const { db, origin } = await start(t);
  t.mock.method(db, 'query', async () => { throw new Error('segredo-do-banco'); });
  const live = await fetch(origin + '/health/live');
  assert.deepEqual([live.status, await live.json()], [200, { status: 'ok' }]);
  const ready = await fetch(origin + '/health/ready');
  assert.deepEqual([ready.status, await ready.json()], [503, { status: 'unavailable' }]);
  const health = await fetch(origin + '/health');
  assert.equal(health.status, 500);
  assert.equal(await health.text(), 'Erro interno.');
  t.mock.restoreAll();
  assert.deepEqual(await (await fetch(origin + '/health')).json(), { status: 'ok' });
});

test('404 e 401 de navegação em português; visitante não distingue rota protegida de inexistente', async t => {
  const { origin } = await start(t);
  const browser = { Accept: 'text/html,application/xhtml+xml' };
  const bodies = await Promise.all(['/settings', '/nao-existe'].map(async path => {
    const response = await fetch(origin + path, { headers: browser });
    assert.equal(response.status, 401, path);
    assert.match(response.headers.get('content-type')!, /text\/html/);
    return response.text();
  }));
  assert.equal(bodies[0], bodies[1]);
  assert.match(bodies[0], /<h1>Entre para continuar\.<\/h1>/);
  assert.match(bodies[0], /href="\/login"/);
  const register = await fetch(origin + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin },
    body: new URLSearchParams({ name: 'Ana', email: 'ana@example.test', age: '1', password: 'test-only-passphrase' }) });
  const Cookie = register.headers.get('set-cookie')!.split(';')[0];
  const missing = await fetch(origin + '/nao-existe', { headers: { ...browser, Cookie } });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<h1>Página não encontrada<\/h1>/);
  // Quem não navega (API, fetch) continua recebendo texto.
  const plain = await fetch(origin + '/nao-existe', { headers: { Cookie } });
  assert.deepEqual([plain.status, await plain.text()], [404, 'Página não encontrada.']);
});

test('prazos e tetos: cabeçalho grande é recusado, pedido lento é cortado e o SSE aberto continua', { timeout: 60000 }, async t => {
  const { server, port, origin, db } = await start(t);
  for (const [name, value] of Object.entries(httpLimits)) {
    if (name in server) assert.equal((server as unknown as Record<string, unknown>)[name], value, name);
  }
  assert(httpLimits.requestTimeout >= 300_000, 'envio de imagem em rede lenta');
  const big = await fetch(origin + '/health/live', { headers: { 'X-Big': 'x'.repeat(httpLimits.maxHeaderSize) } });
  assert.equal(big.status, 431);

  const register = await fetch(origin + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin },
    body: new URLSearchParams({ name: 'Ana', email: 'ana@example.test', age: '1', password: 'test-only-passphrase' }) });
  const Cookie = register.headers.get('set-cookie')!.split(';')[0];
  const page = await (await fetch(origin + '/', { headers: { Cookie } })).text();
  const events = page.match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
  // Prazos curtos só para o ensaio; o intervalo de conferência segue o da produção (5 s).
  server.headersTimeout = 500;
  server.requestTimeout = 1000;
  const abort = new AbortController();
  t.after(() => abort.abort());
  const stream = await fetch(origin + events, { headers: { Cookie }, signal: abort.signal });
  assert.equal(stream.status, 200);
  let ended = false;
  const reader = stream.body!.getReader();
  void (async () => { while (!(await reader.read()).done); ended = true; })().catch(() => undefined);
  // Corpo anunciado e nunca completado: o servidor encerra a conexão.
  const slow = connect(port, '127.0.0.1');
  let answer = '';
  slow.on('data', chunk => { answer += chunk; });
  await once(slow, 'connect');
  slow.write(`POST /login HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 100\r\n\r\nemail=`);
  await once(slow, 'close');
  assert.match(answer, /^HTTP\/1\.1 408/);
  assert.equal(ended, false, 'o SSE não tem prazo');
  assert.equal((await db.query('SELECT 1')).rows.length, 1);
});
