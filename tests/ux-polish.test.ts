import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

const rss = (title: string) => `<?xml version="1.0"?><rss version="2.0"><channel><item><title>${title}</title><link>https://example.test/${title}</link></item></channel></rss>`;

test('acabamento: links no HTML, painel sem ponto, revogação e Remote vazios, importação de arquivo .xml', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const registered = await fetch(origin + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin },
      body: new URLSearchParams({ name: 'Acabamento', email: 'ux@example.test', age: '1', password: 'test-only-passphrase' }) });
    assert.equal(registered.status, 303);
    const headers = { Origin: origin, Cookie: registered.headers.get('set-cookie')!.split(';')[0] };
    const get = async (path: string) => (await fetch(origin + path, { headers })).text();

    const home = await get('/');
    const workspace = home.match(/workspace=([0-9a-f-]{36})/)![1];
    const channel = home.match(/name="channel" value="([0-9a-f-]{36})"/)![1];
    const action = home.match(/id="composer" method="post" action="([^"]+)"/)![1].replaceAll('&amp;', '&');
    await fetch(origin + action, { method: 'POST', redirect: 'manual', headers,
      body: new URLSearchParams({ channel, body: 'guia https://example.test/guia. javascript:alert(1)' }) });
    const timeline = await get('/');
    assert.match(timeline, /<a href="https:\/\/example\.test\/guia" target="_blank" rel="noopener noreferrer nofollow">https:\/\/example\.test\/guia<\/a>\. javascript:alert\(1\)<\/p>/);
    assert.match(timeline, /class="msg-actions" id="actions-channel-\d+" popover role="group" aria-label="Ações de Acabamento"/);

    assert.doesNotMatch(await get('/dashboard'), /has-news/);
    const devices = `/devices?workspace=${workspace}`;
    assert.match(await get(devices), /value="workspace" disabled aria-describedby="revoke-all-help"/);
    assert.match(await get(`/remote?workspace=${workspace}`), /Nenhum computador ligado ainda\./);
    await fetch(`${origin}/devices/pair?workspace=${workspace}`, { method: 'POST', headers, body: new URLSearchParams({ password: 'test-only-passphrase' }) });
    assert.doesNotMatch(await get(devices), /revoke-all-help/, 'código em aberto ainda pode ser revogado');

    const send = (file: Blob | undefined, pasted = '') => {
      const body = new FormData();
      body.set('source', '');
      body.set('format', 'rss');
      body.set('rss', pasted);
      body.set('file', file ?? new Blob([]), file ? 'fonte.xml' : '');
      return fetch(origin + '/feed', { method: 'POST', headers, body });
    };
    const cases: [Response, number, RegExp][] = [
      [await send(new Blob([rss('arquivo')])), 200, /1 novas publicações importadas/],
      [await send(undefined, rss('colado')), 200, /1 novas publicações importadas/],
      [await send(new Blob([new Uint8Array([0xff, 0xfe, 0x3c])])), 400, /precisa estar em UTF-8/],
      [await send(new Blob(['<!DOCTYPE rss><rss/>'])), 400, /DOCTYPE/],
      [await send(new Blob(['x'.repeat(33_000)])), 413, /até 32 KB/],
      [await send(new Blob(['x'.repeat(200_000)])), 413, /até 32 KB/],
      [await send(undefined), 400, /Escolha um arquivo \.xml ou cole o XML/]
    ];
    for (const [response, status, message] of cases) {
      assert.equal(response.status, status, message.source);
      assert.match(await response.text(), message);
    }
  } finally {
    server.close();
    await db.close?.();
  }
});
