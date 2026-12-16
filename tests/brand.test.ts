import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

async function run(brand: URL, check: (get: (path: string, cookie?: string) => Promise<Response>, cookie: string) => Promise<void>) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, undefined, undefined, brand);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const registered = await fetch(origin + '/register', {
      method: 'POST', redirect: 'manual', headers: { Origin: origin },
      body: new URLSearchParams({ name: 'Ana', email: 'brand@example.test', age: '1', password: 'test-only-passphrase' })
    });
    const cookie = (registered.headers.getSetCookie()[0] ?? '').split(';')[0];
    await check((path, cookies = '') => fetch(origin + path, { headers: { Cookie: cookies }, redirect: 'manual' }), cookie);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await db.close();
  }
}

test('logo Cezbyte ausente: rota 404 e só o texto no rodapé', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-brand-'));
  try {
    await run(pathToFileURL(dir + '/'), async (get, cookie) => {
      assert.equal((await get('/brand/cezbyte.png', cookie)).status, 404);
      const html = await (await get('/settings', cookie)).text();
      assert.match(html, /<footer class="signature">Feito por <span>Cezbyte<\/span><\/footer>/);
      assert.doesNotMatch(html, /<img/);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('logo Cezbyte presente: PNG com nosniff e img com tamanho fixo e alt escapado', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-brand-'));
  try {
    const png = Buffer.from('89504e470d0a1a0a', 'hex'); // só a assinatura PNG sintética
    await writeFile(join(dir, 'cezbyte.png'), png);
    await run(pathToFileURL(dir + '/'), async (get, cookie) => {
      const logo = await get('/brand/cezbyte.png');
      assert.equal(logo.status, 200);
      assert.equal(logo.headers.get('content-type'), 'image/png');
      assert.equal(logo.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png);
      const html = await (await get('/settings', cookie)).text();
      assert.match(html, /<span class="seal"><img src="\/brand\/cezbyte\.png" alt="Cezbyte" width="96" height="32"><\/span>/);
      assert.equal((await get('/brand/../server.ts', cookie)).status, 404);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
