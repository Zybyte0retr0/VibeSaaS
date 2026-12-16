import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Contas sintéticas. Perfil público de dev pelas rotas /posts/profile e /posts/u/<usuário>.
test('Perfil de dev: edição, escape, privacidade, origem, seguir e voltar ao perfil', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: URLSearchParams | Record<string, string>, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string; username: string }>('SELECT id, username FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, ...row };
  }
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    assert.equal((await get(`/posts/u/${ana.username}`)).status, 401);
    assert.equal((await get('/posts/profile')).status, 401);

    // Edição: origem, escape e validação.
    const form = new URLSearchParams([['headline', '<b>Dev</b>'], ['bio', '"aspas" <script>alert(1)</script>'], ['language', 'rust'], ['language', 'sql']]);
    assert.equal((await post('/posts/profile', form, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/posts/profile', form, ana.cookie)).status, 303);
    const edit = await (await get('/posts/profile?saved=1', ana.cookie)).text();
    assert.match(edit, /Perfil salvo/);
    assert.doesNotMatch(edit, /<script>alert|<b>Dev/);
    assert.match(edit, /value="rust" checked/);
    const bad = await post('/posts/profile', new URLSearchParams({ headline: 'x', bio: 'veja https://exemplo.test' }), ana.cookie);
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /Sem links/);
    assert.equal((await post('/posts/profile', new URLSearchParams({ bio: 'x', language: 'cobol' }), ana.cookie)).status, 400);

    // Privacidade: sem consentimento, 404 para os outros; com consentimento aparece, tudo escapado.
    assert.equal((await get(`/posts/u/${ana.username}`, beto.cookie)).status, 404);
    const own = await (await get(`/posts/u/${ana.username}`, ana.cookie)).text();
    assert.match(own, /Só você vê este perfil/);
    await db.query('UPDATE account SET discoverable=true WHERE id=$1', [ana.id]);
    const seen = await get(`/posts/u/${ana.username}`, beto.cookie);
    assert.equal(seen.status, 200);
    const html = await seen.text();
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /<strong>0<\/strong> seguidores/);
    assert.doesNotMatch(html, /1 seguidores/);
    assert.equal((await get('/posts/u/nao-existe', beto.cookie)).status, 404);
    assert.equal((await get('/posts/u/A%27%20OR%201=1', beto.cookie)).status, 404);

    // Seguir pelo perfil volta para o perfil; deixar de seguir também.
    assert.equal((await post('/posts/profile', form, beto.cookie)).status, 303);
    const follow = await fetch(origin + '/posts/follow', { method: 'POST', redirect: 'manual',
      body: new URLSearchParams({ account: ana.id, action: 'follow', back: `/posts/u/${ana.username}` }),
      headers: { Origin: origin, Cookie: beto.cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.equal(follow.headers.get('location'), `/posts/u/${ana.username}`);
    assert.match(await (await get(`/posts/u/${ana.username}`, beto.cookie)).text(), /<strong>1<\/strong> seguidor[^e][\s\S]*Deixar de seguir/);

    const caio = await register('Caio');
    await post('/posts/profile', form, caio.cookie);
    await fetch(origin + '/posts/follow', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ account: ana.id, action: 'follow' }),
      headers: { Origin: origin, Cookie: caio.cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.match(await (await get(`/posts/u/${ana.username}`, beto.cookie)).text(), /<strong>2<\/strong> seguidores/);

    // Publicação aparece no perfil e o nome do autor leva ao perfil (só se for público).
    assert.equal((await post('/posts', { topic: 'ia', body: 'ola do perfil', language: '', code: '' }, ana.cookie)).status, 303);
    const withPost = await (await get(`/posts/u/${ana.username}`, beto.cookie)).text();
    assert.match(withPost, /ola do perfil/);
    assert.match(await (await get('/posts', beto.cookie)).text(), new RegExp(`<a href="/posts/u/${ana.username}">Ana</a>`));
    await db.query('UPDATE account SET discoverable=false WHERE id=$1', [ana.id]);
    assert.doesNotMatch(await (await get('/posts', beto.cookie)).text(), /\/posts\/u\//);
    assert.equal((await get(`/posts/u/${ana.username}`, beto.cookie)).status, 404);
  } finally {
    server.close();
    await db.close();
  }
});
