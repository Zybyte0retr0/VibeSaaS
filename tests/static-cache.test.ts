import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { get, type IncomingHttpHeaders } from 'node:http';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Arquivos públicos: ETag por hash do conteúdo, revalidação (no-cache) e gzip; páginas e manifesto continuam no-store.
test('estáticos com ETag, 304 e gzip; HTML e manifesto sem cache', async t => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  t.after(async () => { server.close(); server.closeAllConnections(); await db.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const css = readFileSync(new URL('../apps/web/public/style.css', import.meta.url));
  const raw = (path: string, headers: Record<string, string> = {}) => fetch(origin + path, { headers: { 'Accept-Encoding': 'identity', ...headers } });

  const plain = await raw('/style.css');
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('cache-control'), 'no-cache');
  assert.equal(plain.headers.get('vary'), 'Accept-Encoding');
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(plain.headers.get('content-type'), 'text/css; charset=utf-8');
  const etag = plain.headers.get('etag')!;
  assert.match(etag, /^"[\w-]{27}"$/);
  assert.deepEqual(Buffer.from(await plain.arrayBuffer()), css);

  // Revalidação: mesmo conteúdo responde 304 sem corpo; outro valor responde 200.
  const same = await raw('/style.css', { 'If-None-Match': etag });
  assert.equal(same.status, 304);
  assert.equal(same.headers.get('etag'), etag);
  assert.equal((await same.arrayBuffer()).byteLength, 0);
  assert.equal((await raw('/style.css', { 'If-None-Match': `W/${etag}` })).status, 304);
  assert.equal((await raw('/style.css', { 'If-None-Match': '"outro"' })).status, 200);

  // gzip só quando pedido, com o mesmo ETag e o mesmo conteúdo. O fetch descompacta sozinho, então a leitura é crua.
  const packed = await new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    get(origin + '/style.css', { headers: { 'Accept-Encoding': 'gzip' } }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
  assert.equal(packed.status, 200);
  assert.equal(packed.headers['content-encoding'], 'gzip');
  assert.equal(packed.headers.etag, etag);
  assert.equal(packed.headers['content-length'], String(packed.body.length));
  assert(packed.body.length < css.length / 2, 'o CSS compactado deve ser bem menor');
  assert.deepEqual(gunzipSync(packed.body), css);
  assert.equal((await raw('/style.css', { 'Accept-Encoding': 'gzip;q=0' })).headers.get('content-encoding'), null);

  // Imagem: sem gzip, mas com ETag.
  const icon = await raw('/pwa/icon-192.png', { 'Accept-Encoding': 'gzip' });
  assert.equal(icon.headers.get('content-encoding'), null);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert(icon.headers.get('etag'));

  // Páginas com sessão ou formulário e o manifesto (depende do tema) não ganham cache.
  for (const path of ['/login', '/register', '/manifest.webmanifest?theme=light', '/health']) {
    const response = await raw(path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
    assert.equal(response.headers.get('etag'), null, path);
    await response.arrayBuffer();
  }
  assert.equal((await raw('/')).headers.get('cache-control'), 'no-store');
  // Caminho que não é arquivo público continua 404 e sem ETag.
  const missing = await raw('/style.css/../app.js');
  assert.notEqual(missing.status, 200);
  await missing.arrayBuffer();
});
