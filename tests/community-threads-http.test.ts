import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Fios de sala de comunidade pela tela: respostas, escape de HTML, edição, remoção e fluxo ao vivo. Contas sintéticas.
async function frames(response: Response, until: (text: string) => boolean, timeout = 8000) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([reader.read(), new Promise<{ done: true }>(resolve => setTimeout(() => resolve({ done: true }), deadline - Date.now()))]);
    if ('value' in chunk && chunk.value) text += decoder.decode(chunk.value, { stream: true });
    if (until(text) || chunk.done) break;
  }
  await reader.cancel().catch(() => {});
  return text;
}

test('fio da sala pela tela: responder, escapar, editar, remover e ouvir ao vivo', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    return response.headers.get('set-cookie')!.split(';')[0];
  }
  try {
    const owner = await register('Dona');
    const member = await register('Membro');
    const stranger = await register('Fora');
    const created = await post('/communities', { name: 'Dev com SI', topic: 'SI', language: 'geral', locale: 'português', description: '', visibility: 'public' }, owner);
    const base = created.headers.get('location')!;
    assert.equal((await post(base + '/join', {}, member)).status, 303);
    const roomHtml = await (await get(base, owner)).text();
    const room = roomHtml.match(/data-community-events="([^"?]+)\/events/)![1];
    assert.equal((await post(room + '/messages', { body: 'Raiz do fio' }, owner)).status, 303);
    const list = await (await get(room, owner)).text();
    const message = list.match(/<article id="m-(\d+)" data-id/)![1];
    assert.match(list, new RegExp(`href="${room}/threads/${message}"[^>]*>Responder<`));
    const thread = `${room}/threads/${message}`;
    // Fora da comunidade: indistinguível de ausência.
    assert.equal((await get(thread, stranger)).status, 404);
    assert.equal((await post(thread + '/replies', { body: 'oi' }, stranger)).status, 404);
    // O membro abre o fio ao vivo, o dono responde e a resposta chega com o texto escapado.
    const stream = await get(thread + '/events?after=0', member);
    assert.equal(stream.status, 200);
    const typingFrames = frames(await get(thread + '/events?after=0', member), text => text.includes('event: typing'));
    const ownerStream = await get(thread + '/events?after=0', owner);
    assert.equal(ownerStream.status, 200);
    await new Promise(done => setTimeout(done, 1500));
    assert.equal((await post(thread + '/typing', {}, owner)).status, 204);
    assert.match(await typingFrames, /event: typing\ndata: \{"name":"Dona"\}/);
    assert.equal((await post(thread + '/typing', {}, stranger)).status, 404);
    const listening = frames(stream, text => text.includes('<img src=x onerror=alert(1)>'));
    assert.equal((await post(thread + '/replies', { body: '<img src=x onerror=alert(1)>' }, owner)).status, 303);
    assert.match(await listening, /event: message[\s\S]*<img src=x onerror=alert\(1\)>/);
    const page = await (await get(thread, member)).text();
    assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(page, /<img src=x/);
    const reply = page.match(/data-id="(\d+)" data-author-id/)![1];
    // Só o autor edita; a edição aparece como editada. Só quem tem hierarquia remove a dos outros.
    assert.equal((await post(`${base}/replies/${reply}/edit`, { body: 'troca' }, member)).status, 404);
    assert.equal((await post(`${base}/replies/${reply}/remove`, {}, member)).status, 403);
    assert.equal((await post(`${base}/replies/${reply}/edit`, { body: 'Texto corrigido' }, owner)).status, 303);
    const edited = await (await get(thread, member)).text();
    assert.match(edited, /Texto corrigido/);
    assert.match(edited, /\(editada\)/);
    assert.match(await (await get(room, member)).text(), />1 resposta</);
    assert.equal((await post(`${base}/replies/${reply}/remove`, {}, owner)).status, 303);
    const after = await (await get(thread, member)).text();
    assert.match(after, /Resposta removida/);
    assert.doesNotMatch(after, /Texto corrigido/);
    // Resposta vazia e longa demais voltam com erro na própria página.
    assert.equal((await post(thread + '/replies', { body: '  ' }, owner)).status, 400);
    assert.equal((await post(thread + '/replies', { body: 'x'.repeat(2001) }, owner)).status, 400);
  } finally {
    server.closeAllConnections();
    server.close();
    await db.close();
  }
});
