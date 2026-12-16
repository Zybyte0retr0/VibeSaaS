import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Synthetic accounts only. Reads SSE frames until a predicate matches or the stream ends.
async function frames(response: Response, until: (text: string) => boolean, timeout = 8000) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([reader.read(), new Promise<{ done: true }>(resolve =>
      setTimeout(() => resolve({ done: true }), deadline - Date.now()))]);
    if ('value' in chunk && chunk.value) text += decoder.decode(chunk.value, { stream: true });
    if (until(text) || chunk.done) break;
  }
  await reader.cancel().catch(() => {});
  return text;
}

test('Dev com SI pela tela: entrada, SSE, remoção, bloqueio, expulsão e isolamento do workspace', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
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
    const colleague = await register('Colega');

    assert.equal((await post('/communities', { name: 'Dev com SI', topic: 'SI e AGI', language: 'geral', locale: 'português',
      description: 'Superinteligência, AGI e programação', visibility: 'public' }, owner, 'http://evil.test')).status, 403);
    const created = await post('/communities', { name: 'Dev com SI', topic: 'SI e AGI', language: 'geral', locale: 'português',
      description: 'Superinteligência, AGI e programação', visibility: 'public' }, owner);
    assert.equal(created.status, 303);
    const base = created.headers.get('location')!;
    assert.match(base, /^\/communities\/[0-9a-f-]{36}$/);
    const catalog = await (await get('/communities?topic=SI+e+AGI&language=geral&locale=portugu%C3%AAs', member)).text();
    assert.match(catalog, /Dev com SI/);
    assert.match(await (await get('/communities/dev-com-si', member)).text(), /Entrar na comunidade/);

    const ownerRoom = await (await get(base, owner)).text();
    const events = ownerRoom.match(/data-community-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
    const roomPath = events.replace(/\/events\?.*$/, '');
    // Not a member yet: no history, no stream, no posting.
    assert.equal((await get(roomPath, member)).status, 404);
    assert.equal((await get(events, member)).status, 404);
    assert.equal((await post(roomPath + '/messages', { body: 'oi' }, member)).status, 404);
    assert.equal((await post(base + '/join', {}, member)).status, 303);

    // Workspace colleague of nobody here, and community members get no workspace access.
    assert.equal((await get(events, colleague)).status, 404);

    const memberStream = await get(events, member);
    assert.equal(memberStream.status, 200);
    assert.equal((await post(roomPath + '/messages', { body: 'primeira mensagem sintética' }, owner)).status, 303);
    const seen = await frames(memberStream, text => text.includes('primeira mensagem'));
    assert.match(seen, /event: message/);
    const messageId = seen.match(/id: (\d+)/)![1];

    // Removal reaches open screens and history never returns the text again.
    const watch = await get(events.replace(/after=\d+/, 'after=' + messageId), member);
    assert.equal((await post(`${base}/messages/${messageId}/remove`, {}, owner)).status, 303);
    // Espera vários ticks: a remoção chega uma única vez (o `since` truncado em ms não a reenvia).
    const removedFrames = await frames(watch, text => text.split('event: removed').length > 2, 4500);
    assert.equal(removedFrames.split('event: removed').length - 1, 1);
    assert.doesNotMatch(await (await get(roomPath, member)).text(), /primeira mensagem/);

    // Report hides the reporter; the moderation page never lists who reported.
    await post(roomPath + '/messages', { body: 'segunda mensagem da dona' }, owner);
    const second = (await (await get(roomPath, member)).text()).split('<article').find(part => part.includes('segunda mensagem'))!
      .match(/data-id="(\d+)"/)![1];
    assert.equal((await post(base + '/reports', { message: second, reason: 'spam' }, member)).status, 303);
    assert.equal((await get(base + '/moderation', member)).status, 404);

    // Block: the blocker's open tabs are cut and history comes back filtered.
    const blockerTab = await get(events, member);
    const ownerId = (await (await get(base + '/members', member)).text()).match(/name="account" value="([0-9a-f-]{36})"/)![1];
    const blocked = await post("/community-blocks", { account: ownerId, action: "block" }, member);
    assert.equal(blocked.status, 303, ownerId + " " + await blocked.text());
    assert.match(await frames(blockerTab, text => text.includes('event: revoked')), /event: revoked/);
    assert.doesNotMatch(await (await get(roomPath, member)).text(), /segunda mensagem/);
    assert.match(await (await get('/community-blocks', member)).text(), /Dona/);
    await post('/community-blocks', { account: ownerId, action: 'unblock' }, member);
    assert.match(await (await get(roomPath, member)).text(), /segunda mensagem/);

    // Expulsion while reading: the stream ends at once and the old cursor cannot resume.
    const reading = await get(events, member);
    const memberId = (await (await get(base + '/moderation', owner)).text())
      .match(/name="target" value="([0-9a-f-]{36})"><input type="hidden" name="action" value="mute"/)![1];
    assert.equal((await post(base + '/moderation', { target: memberId, action: 'expel' }, owner)).status, 303);
    assert.match(await frames(reading, text => text.includes('event: revoked')), /event: revoked/);
    assert.equal((await get(events, member)).status, 404);
    assert.equal((await post(roomPath + '/messages', { body: 'depois' }, member)).status, 404);
    assert.match(await (await get(base, member)).text(), /expulso/);
    assert.equal((await post(base + '/join', {}, member)).status, 403);
  } finally {
    server.closeAllConnections();
    server.close();
    await db.close();
  }
});
