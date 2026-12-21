import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Reações e denúncia de respostas de comunidade pela tela. Contas sintéticas; nada vai à rede.
test('reações nas salas e nos fios, denúncia de resposta e moderação pela tela', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', accept = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded', ...(accept ? { Accept: accept } : {}) }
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
    const base = (await post('/communities', { name: 'Dev com SI', topic: 'SI', language: 'geral', locale: 'português', description: '', visibility: 'public' }, owner)).headers.get('location')!;
    assert.equal((await post(base + '/join', {}, member)).status, 303);
    const room = (await (await get(base, owner)).text()).match(/data-community-events="([^"?]+)\/events/)![1];
    assert.equal((await post(room + '/messages', { body: 'Raiz <b>do</b> fio' }, owner)).status, 303);
    const message = (await (await get(room, owner)).text()).match(/<article id="m-(\d+)" data-id/)![1];
    const thread = `${room}/threads/${message}`;
    assert.equal((await post(thread + '/replies', { body: 'Resposta do membro' }, member)).status, 303);
    const reply = (await (await get(thread, owner)).text()).match(/data-id="(\d+)" data-author-id/)![1];

    // A página traz o script de reações, a barra com "+" e nenhum nome de quem reagiu.
    let page = await (await get(room, owner)).text();
    assert.match(page, /src="\/community-reactions\.js"/);
    assert.match(page, /data-react="1"/);
    assert.match(page, /class="react-add"/);
    assert.equal((await get('/community-reactions.js', owner)).status, 200);

    // Reagir: JSON com as contagens e a marca de quem reagiu; sem JSON volta à mensagem.
    const toggled = await post(base + '/reactions', { kind: 'message', id: message, code: 'heart' }, member, 'application/json');
    assert.equal(toggled.status, 200);
    assert.deepEqual(await toggled.json(), { reactions: [{ code: 'heart', count: 1, mine: true }] });
    const plain = await post(base + '/reactions', { kind: 'message', id: message, code: 'up' }, owner);
    assert.equal(plain.status, 303);
    assert.match(plain.headers.get('location')!, new RegExp(`${room}#m-${message}$`));
    page = await (await get(room, owner)).text();
    assert.match(page, /aria-label="Curtir, 1 pessoa" aria-pressed="true"/);
    assert.match(page, /aria-label="Amei, 1 pessoa" aria-pressed="false"/);
    assert.doesNotMatch(page, /Membro<\/button>/);
    // Reação em resposta de fio.
    const onReply = await post(base + '/reactions', { kind: 'reply', id: reply, code: 'done' }, owner, 'application/json');
    assert.deepEqual(await onReply.json(), { reactions: [{ code: 'done', count: 1, mine: true }] });
    const threadPage = await (await get(thread, member)).text();
    assert.match(threadPage, /aria-label="Feito, 1 pessoa" aria-pressed="false"/);
    assert.match(threadPage, /data-react="1"/);
    // Entradas inválidas e fora da comunidade: sempre 404 (a mesma resposta de ausência).
    assert.equal((await post(base + '/reactions', { kind: 'message', id: message, code: 'nao-existe' }, owner)).status, 404);
    assert.equal((await post(base + '/reactions', { kind: 'canal', id: message, code: 'up' }, owner)).status, 404);
    assert.equal((await post(base + '/reactions', { kind: 'message', id: 'abc', code: 'up' }, owner)).status, 404);
    assert.equal((await post(base + '/reactions', { kind: 'message', id: message, code: 'up' }, stranger)).status, 404);
    // Silenciado: lê as contagens, sem botões, e o servidor recusa.
    const memberId = (await db.query<{ id: string }>("SELECT id FROM account WHERE name='Membro'")).rows[0].id;
    assert.equal((await post(base + '/moderation', { target: memberId, action: 'mute', minutes: '30' }, owner)).status, 303);
    const quiet = await (await get(room, member)).text();
    assert.doesNotMatch(quiet, /data-react="1"/);
    assert.doesNotMatch(quiet, /class="react-add"/);
    assert.match(quiet, /role="img" aria-label="Curtir, 1"/);
    assert.equal((await post(base + '/reactions', { kind: 'message', id: message, code: 'eyes' }, member, 'application/json')).status, 403);
    assert.equal((await post(base + '/moderation', { target: memberId, action: 'unmute' }, owner)).status, 303);

    // Denunciar a resposta: aparece na moderação, que apaga a resposta; a decisão de membro comum é recusada.
    assert.equal((await post(base + '/reports', { reply, message, reason: 'spam' }, owner)).status, 400);
    assert.equal((await post(base + '/reports', { reply: 'zzz', reason: 'spam' }, owner)).status, 404);
    assert.equal((await post(base + '/reports', { reply, reason: 'abuse' }, owner)).status, 303);
    assert.match(await (await get(thread, owner)).text(), new RegExp(`name="reply" value="${reply}"`));
    assert.equal((await post(base + '/reports', { reply, reason: 'spam' }, stranger)).status, 404);
    const queue = await (await get(base + '/moderation', owner)).text();
    assert.match(queue, /Resposta em fio/);
    assert.match(queue, /Resposta do membro/);
    assert.match(queue, /Apagar a resposta/);
    const reports = queue.match(/id="reports"[\s\S]*?<\/section>/)![0];
    assert.doesNotMatch(reports, /Dona/, 'quem denunciou não é exibido');
    const reportId = queue.match(/reports\/([0-9a-f-]{36})\/decision/)![1];
    assert.equal((await post(`${base}/reports/${reportId}/decision`, { decision: 'delete-message' }, member)).status, 403);
    assert.equal((await post(`${base}/reports/${reportId}/decision`, { decision: 'delete-message' }, owner)).status, 303);
    assert.match(await (await get(thread, owner)).text(), /Resposta removida/);
    assert.match(await (await get(base + '/moderation', owner)).text(), /apagou resposta de/);
    assert.equal((await post(base + '/reactions', { kind: 'reply', id: reply, code: 'up' }, owner)).status, 404);
  } finally {
    server.close();
    await db.close();
  }
});
