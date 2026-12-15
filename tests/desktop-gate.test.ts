import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { desktopGate } from '../apps/web/src/desktop-gate.ts';

const key = 'ab'.repeat(32);

async function serve(cookieMode: boolean) {
  const gate = desktopGate(key, cookieMode);
  const server = createServer((req, res) => { if (!gate(req, res)) res.writeHead(200).end('ok'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { headers, redirect: 'manual' });
  return { server, get };
}

test('modo padrão (Electron): só o cabeçalho vale; cookie e rota de troca são recusados', async t => {
  const { server, get } = await serve(false);
  t.after(() => { server.close(); });
  assert.equal((await get('/')).status, 403);
  assert.equal((await get('/', { 'X-TalkByte-Desktop': key })).status, 200);
  assert.equal((await get('/', { 'X-TalkByte-Desktop': key.replace('a', 'c') })).status, 403);
  assert.equal((await get('/', { Cookie: `tb_desktop=${key}` })).status, 403);
  assert.equal((await get(`/__desktop/enter?k=${key}`)).status, 403);
});

test('modo cookie (Tauri): a rota de troca grava cookie HttpOnly e o cookie libera as demais rotas', async t => {
  const { server, get } = await serve(true);
  t.after(() => { server.close(); });
  assert.equal((await get('/')).status, 403);
  assert.equal((await get('/__desktop/enter')).status, 403);
  assert.equal((await get('/__desktop/enter?k=errada')).status, 403);
  const entered = await get(`/__desktop/enter?k=${key}`);
  assert.equal(entered.status, 200);
  const cookie = entered.headers.get('set-cookie')!;
  assert.match(cookie, /^tb_desktop=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict$/);
  const pair = cookie.split(';')[0]!;
  assert.equal((await get('/x', { Cookie: `outro=1; ${pair}` })).status, 200);
  assert.equal((await get('/x', { Cookie: 'tb_desktop=' + 'c'.repeat(64) })).status, 403);
  assert.equal((await get('/x', { Cookie: 'tb_desktop=curto' })).status, 403);
  assert.equal((await get('/x', { 'X-TalkByte-Desktop': key })).status, 200);
});

test('Host diferente de 127.0.0.1:porta é recusado mesmo com a chave', async t => {
  const { server, get } = await serve(true);
  t.after(() => { server.close(); });
  const port = (server.address() as { port: number }).port;
  const { request } = await import('node:http');
  const status = await new Promise<number>(resolve => {
    request({ host: '127.0.0.1', port, path: `/__desktop/enter?k=${key}`, headers: { Host: 'evil.test' } }, r => { r.resume(); resolve(r.statusCode!); }).end();
  });
  assert.equal(status, 403);
  assert.equal((await get('/', { 'X-TalkByte-Desktop': key })).status, 200);
});
