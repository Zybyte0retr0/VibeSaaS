import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Contas sintéticas. Fluxo completo pelas rotas /posts, sem tocar no leitor RSS (/feed).
test('Feed próprio pelas rotas: escape, origem, abas, denúncia, moderação, limite e separação do RSS', { timeout: 60000 }, async () => {
  const previous = { mod: process.env.TALKBYTE_FEED_MODERATORS, limit: process.env.TALKBYTE_FEED_POSTS_PER_HOUR };
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin, referer = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, ...(referer ? { Referer: referer } : {}), 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id };
  }
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const mod = await register('Moderadora');
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    await enableFactor(db, mod.id);
    process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '6';

    // Sem sessão, nada; origem inválida, 403; formulário pelo caminho certo.
    assert.equal((await fetch(origin + '/posts', { redirect: 'manual' })).status, 401);
    const fields = { topic: 'programacao', body: '<script>alert(1)</script> "aspas" <img src=x onerror=1>', language: 'html',
      code: 'const a = "</code></pre><script>alert(2)</script>";' };
    assert.equal((await post('/posts', fields, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/posts', fields, ana.cookie)).status, 303);
    assert.equal((await post('/posts', { ...fields, topic: 'futebol' }, ana.cookie)).status, 400);
    const bad = await post('/posts', { ...fields, topic: 'futebol' }, ana.cookie);
    assert.match(await bad.text(), /Escolha um tópico/);

    const feed = await (await get('/posts', beto.cookie)).text();
    assert.doesNotMatch(feed, /<script>alert|<img src=x/);
    assert.match(feed, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(feed, /<pre[^>]*><code>const a = &quot;&lt;\/code&gt;&lt;\/pre&gt;&lt;script&gt;alert\(2\)&lt;\/script&gt;&quot;;<\/code><\/pre>/);
    const id = feed.match(/data-post="(\d+)"/)![1];
    assert.match(feed, /<a href="\/feed">Fontes<\/a>/);

    // Abas e tópicos.
    assert.match(await (await get('/posts?tab=seguindo', beto.cookie)).text(), /Você ainda não segue ninguém/);
    assert.match(await (await get('/posts?tab=topicos&topic=programacao', beto.cookie)).text(), /data-post=/);
    assert.doesNotMatch(await (await get('/posts?tab=topicos&topic=ia', beto.cookie)).text(), /data-post=/);
    assert.doesNotMatch(await (await get('/posts?before=lixo', beto.cookie)).text(), /data-post=/);

    // Seguir, curtir duas vezes, salvar (privado), comentar.
    const anaId = ana.id;
    const back = await post('/posts/follow', { account: anaId, action: 'follow', back: 'https://evil.test/' }, beto.cookie, origin, origin + '/posts?tab=recentes');
    assert.equal(back.status, 303);
    assert.equal(back.headers.get('location'), '/posts?tab=recentes');
    assert.match(await (await get('/posts?tab=seguindo', beto.cookie)).text(), /data-post=/);
    assert.equal((await post('/posts/follow', { account: beto.id, action: 'follow' }, beto.cookie)).status, 400);
    assert.equal((await post(`/posts/${id}/like`, {}, beto.cookie, 'http://evil.test')).status, 403);
    for (let index = 0; index < 2; index++) assert.equal((await post(`/posts/${id}/like`, {}, beto.cookie)).status, 303);
    assert.match(await (await get(`/posts/${id}`, beto.cookie)).text(), /Descurtir \(<span data-count="likes">1<\/span>\)/);
    assert.equal((await post(`/posts/${id}/save`, {}, beto.cookie)).status, 303);
    assert.match(await (await get('/posts/saved', beto.cookie)).text(), /data-post=/);
    assert.doesNotMatch(await (await get('/posts/saved', ana.cookie)).text(), /data-post=/);
    assert.equal((await post(`/posts/${id}/comments`, { body: '<b>oi</b>' }, beto.cookie)).status, 303);
    assert.equal((await post(`/posts/${id}/comments`, { body: '' }, beto.cookie)).status, 400);
    const thread = await (await get(`/posts/${id}`, ana.cookie)).text();
    assert.match(thread, /&lt;b&gt;oi&lt;\/b&gt;/);
    assert.equal((await get('/posts/99999', ana.cookie)).status, 404);
    assert.equal((await get('/posts/abc', ana.cookie)).status, 404);

    // Denúncia sigilosa e fila só para a moderação configurada.
    assert.equal((await post(`/posts/${id}/report`, { reason: 'spam' }, beto.cookie)).status, 303);
    assert.equal((await get('/posts/moderation', beto.cookie)).status, 404);
    assert.equal((await post('/posts/moderation/00000000-0000-4000-8000-000000000000', { decision: 'dismiss' }, beto.cookie)).status, 403);
    const queue = await (await get('/posts/moderation', mod.cookie)).text();
    assert.match(queue, /Denúncias abertas/);
    assert.doesNotMatch(queue, /Beto/);
    const reportId = queue.match(/action="\/posts\/moderation\/([0-9a-f-]{36})"/)![1];
    assert.equal((await post(`/posts/moderation/${reportId}`, { decision: 'suspend', hours: '12' }, mod.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post(`/posts/moderation/${reportId}`, { decision: 'suspend', hours: '12' }, mod.cookie)).status, 303);
    assert.equal((await post(`/posts/moderation/${reportId}`, { decision: 'dismiss' }, mod.cookie)).status, 409);
    assert.equal((await get(`/posts/${id}`, beto.cookie)).status, 404);
    assert.doesNotMatch(await (await get('/posts', beto.cookie)).text(), /data-post=/);
    // Conta suspensa lê, mas não publica, e vê o aviso.
    const suspended = await get('/posts', ana.cookie);
    assert.match(await suspended.text(), /suspensa do Feed/);
    assert.equal((await post('/posts', { topic: 'ia', body: 'ainda posto?' }, ana.cookie)).status, 403);

    // Limite por hora: 429 com Retry-After.
    const limited = await Promise.all(Array.from({ length: 9 }, (_, index) => post('/posts', { topic: 'ia', body: `rajada ${index}` }, beto.cookie)));
    assert.equal(limited.filter(response => response.status === 303).length, 6);
    const refused = limited.find(response => response.status === 429)!;
    assert(Number(refused.headers.get('retry-after')) >= 1);

    // Separação do RSS: rotas, páginas e tabelas distintas.
    const rss = await (await get('/feed', beto.cookie)).text();
    assert.doesNotMatch(rss, /rajada|data-post=/);
    assert.equal((await post('/feed/favorite', { url: 'https://example.test/x', favorite: '1' }, beto.cookie)).status, 404);
    assert.equal((await db.query('SELECT 1 FROM feed_entry')).rows.length, 0);
    const home = await (await get('/', beto.cookie)).text();
    assert.match(home, /<nav class="top-nav" aria-label="Atalhos principais">[\s\S]*href="\/posts"[^>]*>(?:<svg[\s\S]*?<\/svg>)?<span class="label">Feed<\/span>/);
    assert.match(home, /<a href="\/feed">(?:<svg[\s\S]*?<\/svg>)?Fontes \(RSS\)/);
  } finally {
    for (const [name, value] of [['TALKBYTE_FEED_MODERATORS', previous.mod], ['TALKBYTE_FEED_POSTS_PER_HOUR', previous.limit]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    server.closeAllConnections();
    server.close();
    await db.close();
  }
});
