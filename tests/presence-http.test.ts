import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Contas sintéticas. Presença e digitação efêmeras por SSE, com ocultação nos dois sentidos.
test('Presença e digitação: autorização, privacidade, limite e escape', { timeout: 60000 }, async () => {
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
  const get = (path: string, cookie = '', signal?: AbortSignal) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual', signal });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id };
  }
  // Lê quadros SSE até casar o padrão (ou estourar o prazo). Cada leitor guarda tudo o que recebeu.
  function reader(response: Response) {
    const decoder = new TextDecoder();
    const body = response.body!.getReader();
    let text = '';
    void (async () => { for (;;) { const { value, done } = await body.read(); if (done) return; text += decoder.decode(value); } })().catch(() => {});
    return {
      get text() { return text; },
      async until(pattern: RegExp, ms = 4000) {
        const end = Date.now() + ms;
        while (Date.now() < end) { if (pattern.test(text)) return true; await new Promise(done => setTimeout(done, 25)); }
        return false;
      },
      close: () => body.cancel().catch(() => {})
    };
  }
  const abort = new AbortController();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const gui = await register('<b>Gui</b>');
    const fora = await register('Fora');
    const { rows: [{ id: workspace }] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'member')", [workspace, beto.id, gui.id]);
    for (const person of [beto, gui]) assert.equal((await post('/workspaces/select', { workspace }, person.cookie)).status, 303);
    const { rows: [{ id: channel }] } = await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
    const { rows: [{ id: other }] } = await db.query<{ id: string }>("INSERT INTO channel (workspace_id, name) VALUES ($1,'outro') RETURNING id", [workspace]);
    const events = async (cookie: string, id = channel) => {
      const page = await (await get(`/?workspace=${workspace}&channel=${id}`, cookie)).text();
      const url = page.match(/data-events="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
      assert(url, 'página sem data-events: ' + page.slice(0, 300).replace(/\s+/g, ' '));
      const response = await get(url, cookie, abort.signal);
      assert.equal(response.status, 200);
      return { url, ...reader(response) };
    };
    const typing = (cookie: string, fields: Record<string, string>) => post(`/typing?workspace=${workspace}`, fields, cookie);

    // A tela do canal traz a linha de presença e a configuração existe.
    assert.match(await (await get(`/?workspace=${workspace}&channel=${channel}`, ana.cookie)).text(), /data-presence/);
    assert.match(await (await get('/settings', ana.cookie)).text(), /name="presence" value="visible" required checked/);

    const a = await events(ana.cookie);
    assert(await a.until(/event: presence\ndata: \{"count":1,"names":\["Ana"\]\}/), 'Ana vê a si mesma online');
    const b = await events(beto.cookie);
    assert(await a.until(/"count":2,"names":\["Ana","Beto"\]/), 'Ana vê Beto online');
    assert(await b.until(/"count":2,"names":\["Ana","Beto"\]/), 'Beto recebe o retrato ao conectar');

    // Digitação: chega a quem está na mesma sala, não a quem digita, e o nome vai em JSON (sem HTML).
    assert.equal((await typing(beto.cookie, { kind: 'channel', target: channel })).status, 204);
    assert(await a.until(/event: typing\ndata: \{"name":"Beto"\}/), 'Ana vê Beto digitando');
    assert.doesNotMatch(b.text, /event: typing/);
    // Segunda digitação em menos de 2 s é descartada em silêncio (204, sem novo aviso).
    const before = a.text.split('event: typing').length;
    assert.equal((await typing(beto.cookie, { kind: 'channel', target: channel })).status, 204);
    await new Promise(done => setTimeout(done, 300));
    assert.equal(a.text.split('event: typing').length, before);

    // Outra sala não recebe; recusas: origem, formato, sala alheia, quem não é membro, sem sessão.
    const c = await events(gui.cookie, other);
    assert.equal((await typing(ana.cookie, { kind: 'channel', target: channel })).status, 204);
    await new Promise(done => setTimeout(done, 300));
    assert.doesNotMatch(c.text, /event: typing/);
    assert.equal((await post(`/typing?workspace=${workspace}`, { kind: 'channel', target: channel }, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await typing(ana.cookie, { kind: 'thread', target: channel })).status, 400);
    assert.equal((await typing(ana.cookie, { kind: 'channel', target: 'nao-e-uuid' })).status, 400);
    assert.equal((await typing(ana.cookie, { kind: 'channel', target: '00000000-0000-4000-8000-000000000000' })).status, 404);
    assert.equal((await typing(fora.cookie, { kind: 'channel', target: channel })).status, 404);
    assert.equal((await typing('', { kind: 'channel', target: channel })).status, 401);
    assert.equal((await typing(ana.cookie, { kind: 'direct', target: channel })).status, 404);

    // Convidado só lê: não avisa digitação.
    const { rows: [{ id: guestId }] } = await db.query<{ id: string }>("UPDATE membership SET role='guest' WHERE workspace_id=$1 AND account_id=$2 RETURNING account_id AS id", [workspace, gui.id]);
    assert.equal(guestId, gui.id);
    assert.equal((await typing(gui.cookie, { kind: 'channel', target: other })).status, 404);

    // Ocultar: sai da lista, não avisa digitação e não recebe os avisos dos outros (reciprocidade).
    assert.equal((await post('/settings/presence', { presence: 'talvez' }, beto.cookie)).status, 400);
    assert.equal((await post('/settings/presence', { presence: 'hidden' }, beto.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/settings/presence', { presence: 'hidden' }, beto.cookie)).status, 303);
    assert.match(await (await get('/settings', beto.cookie)).text(), /name="presence" value="hidden" required checked/);
    assert(await b.until(/"hidden":true/), 'Beto é avisado de que está oculto');
    assert(await a.until(/event: presence\ndata: \{"count":1,"names":\["Ana"\]\}\n\n$/), 'Ana deixa de ver Beto');
    await new Promise(done => setTimeout(done, 2100));
    assert.equal((await typing(beto.cookie, { kind: 'channel', target: channel })).status, 204);
    await new Promise(done => setTimeout(done, 300));
    assert.equal(a.text.split('event: typing').length, before, 'oculto não avisa');
    await new Promise(done => setTimeout(done, 2100));
    const seen = b.text.split('event: typing').length;
    assert.equal((await typing(ana.cookie, { kind: 'channel', target: channel })).status, 204);
    await new Promise(done => setTimeout(done, 300));
    assert.equal(b.text.split('event: typing').length, seen, 'oculto não recebe');
    // Nova conexão de quem está oculto nasce oculta (preferência vem do banco).
    const b2 = await events(beto.cookie);
    await new Promise(done => setTimeout(done, 1000));
    assert.doesNotMatch(b2.text, /event: presence/);
    const { rows: [{ presence_hidden: stored }] } = await db.query<{ presence_hidden: boolean }>('SELECT presence_hidden FROM account WHERE id=$1', [beto.id]);
    assert.equal(stored, true);

    // Voltar a aparecer.
    assert.equal((await post('/settings/presence', { presence: 'visible' }, beto.cookie)).status, 303);
    assert(await a.until(/"count":2,"names":\["Ana","Beto"\]\}\n\n$/), 'Beto reaparece');

    // Fechar a tela tira a pessoa da lista (sem polling: o fechamento da conexão dispara a difusão).
    await b.close();
    await b2.close();
    assert(await a.until(/event: presence\ndata: \{"count":1,"names":\["Ana"\]\}\n\n$/), 'Beto sai da lista');

    // Conversa direta: só os dois participantes.
    assert.equal((await post(`/direct/start?workspace=${workspace}`, { peer: beto.id }, ana.cookie)).status, 303);
    const { rows: [conversation] } = await db.query<{ id: string }>('SELECT id FROM direct_conversation WHERE workspace_id=$1', [workspace]);
    assert(conversation, 'conversa criada');
    const dmPage = await (await get(`/direct?workspace=${workspace}&conversation=${conversation.id}`, beto.cookie)).text();
    assert.match(dmPage, /data-presence/);
    const dmUrl = dmPage.match(/data-events="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
    assert(dmUrl);
    const dm = reader(await get(dmUrl, beto.cookie, abort.signal));
    assert(await dm.until(/event: presence/), 'DM recebe presença');
    assert.equal((await typing(gui.cookie, { kind: 'direct', target: conversation.id })).status, 404);
    assert.equal((await typing(ana.cookie, { kind: 'direct', target: conversation.id })).status, 204);
    assert(await dm.until(/event: typing\ndata: \{"name":"Ana"\}/), 'Beto vê Ana digitando na DM');
    await dm.close();
    await a.close();
  } finally {
    abort.abort();
    server.close();
    server.closeAllConnections();
    await db.close();
  }
});
