import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Contas e dados sintéticos. Presença e digitação em threads e salas de comunidade, com isolamento entre os dois mundos.
test('Presença em threads e salas de comunidade: autorização por tick, bloqueio, oculto, taxa e isolamento', { timeout: 90000 }, async t => {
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
  function reader(response: Response) {
    const decoder = new TextDecoder();
    const body = response.body!.getReader();
    let text = '';
    let ended = false;
    void (async () => { for (;;) { const { value, done } = await body.read(); if (done) { ended = true; return; } text += decoder.decode(value); } })().catch(() => { ended = true; });
    return {
      get text() { return text; },
      get ended() { return ended; },
      // Teto só contra travamento (o evento chega no próximo tick); relógio monotônico, pois o Date é congelado adiante.
      async until(pattern: RegExp, ms = 15_000) {
        const end = performance.now() + ms;
        while (performance.now() < end) { if (pattern.test(text)) return true; await new Promise(done => setTimeout(done, 25)); }
        return false;
      },
      close: () => body.cancel().catch(() => {})
    };
  }
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
  const abort = new AbortController();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const gui = await register('Gui');
    const fora = await register('Fora');

    // ---- Thread ----
    const { rows: [{ id: workspace }] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
    await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'guest')", [workspace, beto.id, gui.id]);
    assert.equal((await post('/workspaces/select', { workspace }, beto.cookie)).status, 303);
    const { rows: [{ id: channel }] } = await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
    const { rows: [{ id: parent }] } = await db.query<{ id: string }>("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'raiz') RETURNING id::text", [channel, ana.id]);
    const { rows: [{ id: otherParent }] } = await db.query<{ id: string }>("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'outra') RETURNING id::text", [channel, ana.id]);
    const typing = (cookie: string, fields: Record<string, string>) => post(`/typing?workspace=${workspace}`, fields, cookie);
    const threadEvents = async (cookie: string, message = parent) => {
      const page = await (await get(`/threads?workspace=${workspace}&channel=${channel}&message=${message}`, cookie)).text();
      assert.match(page, /data-presence/);
      assert.match(page, /class="presence-typing" role="status" aria-live="polite"/);
      const url = page.match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
      const response = await get(url, cookie, abort.signal);
      assert.equal(response.status, 200);
      return reader(response);
    };
    const ta = await threadEvents(ana.cookie);
    assert(await ta.until(/event: presence\ndata: \{"count":1,"names":\["Ana"\]\}/), 'Ana vê a si mesma na thread');
    const tb = await threadEvents(beto.cookie);
    assert(await ta.until(/"count":2,"names":\["Ana","Beto"\]/), 'Ana vê Beto na thread');
    const tother = await threadEvents(ana.cookie, otherParent);
    assert.equal((await typing(beto.cookie, { kind: 'thread', target: channel, parent })).status, 204);
    assert(await ta.until(/event: typing\ndata: \{"name":"Beto"\}/), 'Ana vê Beto digitando na thread');
    assert.doesNotMatch(tb.text, /event: typing/);
    await pause(300);
    assert.doesNotMatch(tother.text, /event: typing/, 'outra thread não recebe');
    // Recusas: sem parent, parent inexistente, convidado, sem sessão, sem acesso, origem.
    assert.equal((await typing(beto.cookie, { kind: 'thread', target: channel })).status, 400);
    assert.equal((await typing(beto.cookie, { kind: 'thread', target: channel, parent: 'x' })).status, 400);
    assert.equal((await typing(beto.cookie, { kind: 'thread', target: channel, parent: '999999' })).status, 404);
    assert.equal((await typing(gui.cookie, { kind: 'thread', target: channel, parent })).status, 404);
    assert.equal((await typing(fora.cookie, { kind: 'thread', target: channel, parent })).status, 404);
    assert.equal((await typing('', { kind: 'thread', target: channel, parent })).status, 401);
    assert.equal((await post(`/typing?workspace=${workspace}`, { kind: 'thread', target: channel, parent }, beto.cookie, 'http://evil.test')).status, 403);
    // Perder o acesso fecha o stream da thread no próximo tick.
    await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [workspace, beto.id]);
    assert(await tb.until(/event: revoked/, 5000), 'thread revoga quem saiu do workspace');
    await ta.close(); await tb.close(); await tother.close();

    // ---- Sala de comunidade ----
    await pause(2100); // a taxa por conta (2 s) vale entre salas
    const created = await post('/communities', { name: 'Sala Viva', topic: 'teste', language: 'geral', locale: 'português',
      description: 'Comunidade sintética', visibility: 'public' }, ana.cookie);
    assert.equal(created.status, 303);
    const base = created.headers.get('location')!;
    const community = base.split('/').at(-1)!;
    for (const person of [beto, gui]) assert.equal((await post(base + '/join', {}, person.cookie)).status, 303);
    const roomPage = await (await get(base, ana.cookie)).text();
    assert.match(roomPage, /data-presence/);
    assert.match(roomPage, /data-typing="[^"]+\/typing"/);
    const room = roomPage.match(/data-community-events="([^"]+)\/events/)![1].split('/').at(-1)!;
    const roomBase = `${base}/rooms/${room}`;
    const ctyping = (cookie: string, path = roomBase + '/typing', requestOrigin = origin) => post(path, {}, cookie, requestOrigin);
    const open = async (cookie: string) => {
      const page = await (await get(roomBase, cookie)).text();
      const url = page.match(/data-community-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
      const response = await get(url, cookie, abort.signal);
      assert.equal(response.status, 200);
      return reader(response);
    };
    let ca = await open(ana.cookie);
    assert(await ca.until(/event: presence\ndata: \{"count":1,"names":\["Ana"\]\}/), 'Ana vê a si mesma na sala');
    const cb = await open(beto.cookie);
    const cg = await open(gui.cookie);
    assert(await ca.until(/"count":3,"names":\["Ana","Beto","Gui"\]/), 'Ana vê os três online');
    // Os limites por tempo (2 s entre digitações) usam Date.now: congelado, o resultado não depende da velocidade da máquina.
    const freeze = () => { const at = Date.now(); return t.mock.method(Date, 'now', () => at); };
    const window = freeze();
    assert.equal((await ctyping(beto.cookie)).status, 204);
    assert(await ca.until(/event: typing\ndata: \{"name":"Beto"\}/), 'Ana vê Beto digitando na sala');
    assert(await cg.until(/event: typing\ndata: \{"name":"Beto"\}/), 'Gui também');
    assert.doesNotMatch(cb.text, /event: typing/);
    // Digitação sobra descartada em silêncio dentro da janela de 2 s.
    const count = (text: string) => text.split('event: typing').length;
    const before = count(ca.text);
    assert.equal((await ctyping(beto.cookie)).status, 204);
    await pause(300);
    assert.equal(count(ca.text), before);
    window.mock.restore();

    // Recusas: origem, sem sessão, fora da comunidade, sala de outra comunidade, formato.
    assert.equal((await ctyping(ana.cookie, undefined, 'http://evil.test')).status, 403);
    assert.equal((await ctyping('')).status, 401);
    assert.equal((await ctyping(fora.cookie)).status, 404);
    assert.equal((await ctyping(ana.cookie, `${base}/rooms/00000000-0000-4000-8000-000000000000/typing`)).status, 404);
    assert.equal((await ctyping(ana.cookie, `${base}/rooms/nao-e-uuid/typing`)).status, 404);

    // Bloqueio: Ana bloqueia Gui; nenhum vê o outro online nem digitando; Beto segue vendo os dois.
    assert.equal((await post('/community-blocks', { account: gui.id, action: 'block' }, ana.cookie)).status, 303);
    assert(await ca.until(/event: revoked/), 'bloquear recarrega a tela de quem bloqueou (contrato existente)');
    await ca.close();
    ca = await open(ana.cookie);
    assert(await ca.until(/"count":2,"names":\["Ana","Beto"\]/), 'Ana não vê Gui (bloqueio)');
    await cg.close();
    let cg2 = await open(gui.cookie);
    assert(await cg2.until(/event: presence\ndata: \{"count":2,"names":\["Beto","Gui"\]\}/), 'Gui não vê Ana (bloqueio)');
    await pause(2100);
    const seenAna = count(ca.text);
    assert.equal((await ctyping(gui.cookie)).status, 204);
    await pause(300);
    assert.equal(count(ca.text), seenAna, 'quem bloqueou não vê o bloqueado digitando');
    assert(await cb.until(/event: typing\ndata: \{"name":"Gui"\}/), 'Beto vê Gui digitando');
    await pause(2100);
    const seenGui = count(cg2.text);
    assert.equal((await ctyping(ana.cookie)).status, 204);
    await pause(300);
    assert.equal(count(cg2.text), seenGui, 'bloqueado não vê quem bloqueou digitando');
    assert.equal((await post('/community-blocks', { account: gui.id, action: 'unblock' }, ana.cookie)).status, 303);
    await ca.close();
    await cg2.close();
    ca = await open(ana.cookie);
    cg2 = await open(gui.cookie);
    assert(await ca.until(/"count":3,"names":\["Ana","Beto","Gui"\]/), 'desbloqueio volta a mostrar');

    // Oculto: não avisa e não recebe.
    assert.equal((await post('/settings/presence', { presence: 'hidden' }, beto.cookie)).status, 303);
    assert(await cb.until(/"hidden":true/), 'Beto é avisado de que está oculto');
    await pause(2100);
    const seenHidden = count(ca.text);
    assert.equal((await ctyping(beto.cookie)).status, 204);
    await pause(300);
    assert.equal(count(ca.text), seenHidden, 'oculto não avisa');
    assert.equal((await post('/settings/presence', { presence: 'visible' }, beto.cookie)).status, 303);

    // Silenciado não avisa digitação (não pode enviar).
    await db.query("UPDATE community_member SET muted_until=now() + interval '1 hour' WHERE community_id=$1 AND account_id=$2", [community, gui.id]);
    assert.equal((await ctyping(gui.cookie)).status, 404);
    await db.query('UPDATE community_member SET muted_until=NULL WHERE community_id=$1 AND account_id=$2', [community, gui.id]);

    // Orçamento por conta: o excesso recebe 429 antes de tocar o banco.
    let limited = 0;
    const budgetWindow = freeze();
    for (let index = 0; index < 40; index++) if ((await ctyping(fora.cookie)).status === 429) limited++;
    budgetWindow.mock.restore();
    assert(limited >= 9, 'excesso de pedidos recebe 429: ' + limited);

    // Expulsão: o stream fecha no próximo tick e o pedido de digitação passa a falhar.
    const { rows: [{ access_version: version }] } = await db.query<{ access_version: string }>(
      'SELECT access_version FROM community_member WHERE community_id=$1 AND account_id=$2', [community, beto.id]);
    assert(version);
    assert.equal((await post(base + '/moderation', { target: beto.id, action: 'expel', version }, ana.cookie)).status, 303);
    assert(await cb.until(/event: revoked/, 5000), 'sala revoga quem foi expulso');
    assert.equal((await ctyping(beto.cookie)).status, 404);
    // Último quadro de presença recebido (heartbeats e digitação podem vir depois dele).
    const lastPresence = () => ca.text.match(/event: presence\ndata: (\{[^\n]*\})/g)?.at(-1) ?? '';
    for (let tries = 0; tries < 120 && !lastPresence().includes('"count":2,"names":["Ana","Gui"]'); tries++) await pause(100);
    assert.match(lastPresence(), /"count":2,"names":\["Ana","Gui"\]/, 'Ana vê Beto sair da lista');

    // Isolamento: nada em communities.ts / community-live.ts lê tabelas de workspace.
    const { readFile, readdir } = await import('node:fs/promises');
    const dir = new URL('../apps/web/src/communities/', import.meta.url);
    const files = [new URL('../apps/web/src/communities.ts', import.meta.url), new URL('../apps/web/src/community-live.ts', import.meta.url),
      ...(await readdir(dir)).map(name => new URL(name, dir))];
    for (const file of files) {
      const source = await readFile(file, 'utf8');
      assert.doesNotMatch(source, /\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:workspace_access|membership|workspace|channel|channel_reply|message|direct_access|direct_message)\b/i, file.pathname);
    }
    await ca.close(); await cb.close(); await cg2.close();
  } finally {
    abort.abort();
    server.closeAllConnections();
    server.close();
    await db.close();
  }
});
