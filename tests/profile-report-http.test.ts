import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Contas sintéticas. Denúncia de perfil pelas rotas HTTP e fila de moderação.
test('Denúncia de perfil: origem, escape, fila só da moderação e decisão', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  const previous = process.env.TALKBYTE_FEED_MODERATORS;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string> | URLSearchParams, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string; username: string }>('SELECT id, username FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, ...row };
  }
  try {
    const mod = await register('Moda');
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    const alvo = await register('Alvo');
    const ana = await register('Ana');
    await post('/posts/profile', new URLSearchParams([['headline', 'Titulo'], ['bio', '<script>alert(1)</script> bio'], ['language', 'go']]), alvo.cookie);
    await db.query('UPDATE account SET discoverable=true WHERE id=$1', [alvo.id]);

    const page = await (await get(`/posts/u/${alvo.username}`, ana.cookie)).text();
    assert.match(page, new RegExp(`action="/posts/u/${alvo.username}/report"`));
    assert.doesNotMatch(await (await get(`/posts/u/${alvo.username}`, alvo.cookie)).text(), /Denunciar perfil/);

    const path = `/posts/u/${alvo.username}/report`;
    assert.equal((await post(path, { reason: 'spam' })).status, 401);
    assert.equal((await post(path, { reason: 'spam' }, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post(path, { reason: 'nenhum' }, ana.cookie)).status, 400);
    assert.equal((await post(`/posts/u/${ana.username}/report`, { reason: 'spam' }, ana.cookie)).status, 400);
    assert.equal((await post('/posts/u/nao-existe/report', { reason: 'spam' }, ana.cookie)).status, 404);
    const sent = await post(path, { reason: 'abuse' }, ana.cookie);
    assert.equal(sent.status, 303);
    assert.equal(sent.headers.get('location'), `/posts/u/${alvo.username}?reported=1`);
    assert.match(await (await get(`/posts/u/${alvo.username}?reported=1`, ana.cookie)).text(), /Denúncia enviada/);

    // Fila: 404 para quem não modera; moderação vê o texto escapado e nunca quem denunciou.
    assert.equal((await get('/posts/moderation', ana.cookie)).status, 404);
    const queue = await (await get('/posts/moderation', mod.cookie)).text();
    assert.match(queue, /Perfis denunciados/);
    assert.match(queue, /&lt;script&gt;alert\(1\)&lt;\/script&gt; bio/);
    assert.doesNotMatch(queue, /<script>alert|Ana/);
    const id = queue.match(/\/posts\/moderation\/profile\/([0-9a-f-]{36})/)![1];
    assert.equal((await post(`/posts/moderation/profile/${id}`, { decision: 'clear' }, ana.cookie)).status, 403);
    assert.equal((await post(`/posts/moderation/profile/${id}`, { decision: 'banir' }, mod.cookie)).status, 400);
    assert.equal((await post(`/posts/moderation/profile/${id}`, { decision: 'suspend', hours: '0' }, mod.cookie)).status, 400);
    assert.equal((await post(`/posts/moderation/profile/${id}`, { decision: 'clear' }, mod.cookie, 'http://evil.test')).status, 403);
    const decided = await post(`/posts/moderation/profile/${id}`, { decision: 'clear' }, mod.cookie);
    assert.equal(decided.status, 303);
    assert.equal((await post(`/posts/moderation/profile/${id}`, { decision: 'clear' }, mod.cookie)).status, 409);
    const after = await (await get(`/posts/u/${alvo.username}`, ana.cookie)).text();
    assert.doesNotMatch(after, /Titulo|alert/);
    const history = await (await get('/posts/moderation?decided=1', mod.cookie)).text();
    assert.match(history, /limpou o perfil de Alvo/);
    assert.match(history, /Nenhum perfil denunciado/);
  } finally {
    if (previous === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = previous;
    server.close();
    await db.close();
  }
});
