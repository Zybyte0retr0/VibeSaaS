import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';

// Mensagens fixadas (migração 1056): canal (workspace) e sala de comunidade. Contas sintéticas, PGlite.
async function harness() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const abort = new AbortController();
  const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie }
  });
  const get = (path: string, cookie = '', stream = false) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual', signal: stream ? abort.signal : undefined });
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
    void (async () => { for (;;) { const { value, done } = await body.read(); if (done) return; text += decoder.decode(value); } })().catch(() => {});
    return {
      get text() { return text; },
      async until(pattern: RegExp, ms = 6000) {
        const end = Date.now() + ms;
        while (Date.now() < end) { if (pattern.test(text)) return true; await new Promise(done => setTimeout(done, 25)); }
        return false;
      }
    };
  }
  const close = async () => { abort.abort(); server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, get, register, reader, close };
}

test('canal: só dono e administrador fixam, teto de 5, ao vivo, trilha sem conteúdo e apagar desafixa', { timeout: 90000 }, async () => {
  const h = await harness();
  try {
    const ana = await h.register('Ana');
    const adm = await h.register('Adm');
    const beto = await h.register('Beto');
    const fora = await h.register('Fora');
    const { rows: [{ id: workspace }] } = await h.db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
    await h.db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'administrator'),($1,$3,'member')", [workspace, adm.id, beto.id]);
    for (const who of [adm, beto]) assert.equal((await h.post('/workspaces/select', { workspace }, who.cookie)).status, 303);
    const { rows: [{ id: channel }] } = await h.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
    const send = async (who: { cookie: string }, body: string) => {
      assert.equal((await h.post(`/messages?workspace=${workspace}`, { channel, body }, who.cookie)).status, 303);
      return (await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM message WHERE channel_id=$1', [channel])).rows[0].id;
    };
    const pin = (who: { cookie: string }, id: string, value = '1') => h.post(`/messages/pin?workspace=${workspace}`, { id, pin: value }, who.cookie);
    const page = async (who: { cookie: string }) => await (await h.get(`/?workspace=${workspace}&channel=${channel}`, who.cookie)).text();

    const first = await send(beto, 'Regras do canal: seja gentil <b>sempre</b>');
    // Quem só escreve não fixa; quem está fora e id inválido têm a mesma resposta de ausência.
    assert.equal((await pin(beto, first)).status, 403);
    assert.equal((await pin(fora, first)).status, 404);
    assert.equal((await pin(ana, 'abc')).status, 404);
    assert.equal((await pin(ana, '999999')).status, 404);
    assert.equal((await h.post(`/messages/pin?workspace=${workspace}`, { id: first, pin: 'x' }, ana.cookie)).status, 404);
    assert.equal((await h.post(`/messages/pin?workspace=${workspace}`, { id: first, pin: '1' }, ana.cookie.replace(/=.*/, '=x'))).status, 401); // sem sessão válida
    // O membro abre o canal ao vivo e vê a fixação chegar.
    const before = await page(beto);
    assert.doesNotMatch(before, /class="pin-form"/);
    const url = before.match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
    const stream = h.reader(await h.get(url, beto.cookie, true));
    assert.equal((await pin(adm, first)).status, 303);
    assert(await stream.until(/event: updated\ndata: \{"id":"\d+","body":"Regras do canal[^}]*"pinned":true,"author":"Beto"\}/), stream.text);
    const withPin = await page(beto);
    assert.match(withPin, /<section class="pins"[^>]*data-pins>/);
    assert.match(withPin, /Regras do canal: seja gentil &lt;b&gt;sempre&lt;\/b&gt;/);
    assert.doesNotMatch(withPin, /<b>sempre/);
    assert.match(await page(ana), /class="pin-form"/);
    // Repetir não duplica nem gera outro registro de auditoria; desafixar ao vivo.
    assert.equal((await pin(adm, first)).status, 303);
    assert.equal((await h.db.query("SELECT 1 FROM audit_event WHERE action='message.pin'")).rows.length, 1);
    assert.equal((await pin(ana, first, '0')).status, 303);
    assert(await stream.until(/"pinned":false\}/), stream.text);
    assert.match(await page(beto), /<section class="pins"[^>]*data-pins hidden>/);
    // Teto de 5: a sexta é recusada com aviso e a página continua no mesmo canal.
    const ids: string[] = [];
    for (let index = 0; index < 6; index++) ids.push(await send(beto, `Mensagem ${index}`));
    for (const id of ids.slice(0, 5)) assert.equal((await pin(ana, id)).status, 303);
    const sixth = await pin(ana, ids[5]);
    assert.equal(sixth.status, 409);
    assert.match(await sixth.text(), /já tem 5 mensagens fixadas/);
    // Apagar a própria mensagem fixada limpa a fixação.
    assert.equal((await h.post(`/messages/delete?workspace=${workspace}`, { kind: 'channel', id: ids[0] }, beto.cookie)).status, 303);
    assert.equal((await h.db.query('SELECT 1 FROM message WHERE id=$1 AND pinned_at IS NOT NULL', [ids[0]])).rows.length, 0);
    assert.equal((await pin(ana, ids[5])).status, 303);
    // Trilha de auditoria: ator, ação e alvo; nenhum texto das mensagens.
    const trail = await h.db.query<Record<string, unknown>>("SELECT * FROM audit_event WHERE action IN ('message.pin','message.unpin') ORDER BY id");
    assert(trail.rows.length >= 7);
    assert(trail.rows.every(row => row.actor_id === ana.id || row.actor_id === adm.id));
    assert.doesNotMatch(JSON.stringify(trail.rows), /Mensagem \d|Regras/);
    // Exclusão da conta de quem fixou: a fixação fica, sem o vínculo com a conta.
    assert.equal((await h.db.query('SELECT 1 FROM message WHERE pinned_by=$1', [adm.id])).rows.length, 0);
    await h.db.query("UPDATE account SET deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [ana.id]);
    assert.equal((await eraseDueAccount(h.db, adm.id, false, true)).ok, true);
  } finally { await h.close(); }
});

test('sala de comunidade: fixar é de dono e moderador, ao vivo, com teto, trilha e isolamento do workspace', { timeout: 90000 }, async () => {
  const h = await harness();
  try {
    const dona = await h.register('Dona');
    const moda = await h.register('Moda');
    const ana = await h.register('Ana');
    const fora = await h.register('Fora');
    const created = await h.post('/communities', { name: 'Dev com SI', topic: 'SI', language: 'geral', locale: 'português', description: '', visibility: 'public' }, dona.cookie);
    const base = created.headers.get('location')!;
    for (const who of [moda, ana]) assert.equal((await h.post(base + '/join', {}, who.cookie)).status, 303);
    const community = base.split('/').pop()!;
    await h.db.query("UPDATE community_member SET role='moderator' WHERE community_id=$1 AND account_id=$2", [community, moda.id]);
    const roomHtml = await (await h.get(base, dona.cookie)).text();
    const room = roomHtml.match(/data-community-events="([^"?]+)\/events/)![1];
    const send = async (who: { cookie: string }, body: string) => {
      assert.equal((await h.post(room + '/messages', { body }, who.cookie)).status, 303);
      return (await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM community_message')).rows[0].id;
    };
    const pin = (who: { cookie: string }, message: string, value = '1') => h.post(room + '/pins', { message, pin: value }, who.cookie);
    const first = await send(ana, 'Leia as regras <i>antes</i> de postar');
    assert.equal((await pin(ana, first)).status, 403);
    assert.equal((await pin(fora, first)).status, 404);
    assert.equal((await pin(dona, 'abc')).status, 404);
    assert.equal((await h.post(room + '/pins', { message: first, pin: 'q' }, dona.cookie)).status, 400);
    const watcherPage = await (await h.get(room, ana.cookie)).text();
    const events = watcherPage.match(/data-community-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
    const stream = h.reader(await h.get(events, ana.cookie, true));
    assert.equal((await pin(moda, first)).status, 303);
    assert(await stream.until(/event: pins\ndata: \{"pins":\[\{"id":"\d+","author":"Ana","body":"Leia as regras <i>antes<\/i> de postar"/), stream.text);
    const pageWithPin = await (await h.get(room, ana.cookie)).text();
    assert.match(pageWithPin, /Leia as regras &lt;i&gt;antes&lt;\/i&gt; de postar/);
    assert.doesNotMatch(pageWithPin, /<i>antes/);
    assert.equal((await h.db.query("SELECT 1 FROM community_action WHERE action='pin' AND actor_id=$1 AND detail=$2", [moda.id, first])).rows.length, 1);
    // Desafixar ao vivo (lista vazia), e remover a mensagem fixada limpa a fixação.
    assert.equal((await pin(dona, first, '0')).status, 303);
    assert(await stream.until(/event: pins\ndata: \{"pins":\[\]\}/), stream.text);
    // Teto de 5 e remoção.
    const ids: string[] = [];
    for (let index = 0; index < 6; index++) ids.push(await send(dona, `Aviso ${index}`));
    for (const id of ids.slice(0, 5)) assert.equal((await pin(dona, id)).status, 303);
    const sixth = await pin(dona, ids[5]);
    assert.equal(sixth.status, 409);
    assert.match(await sixth.text(), /já tem 5 mensagens fixadas/);
    assert.equal((await h.post(`${base}/messages/${ids[0]}/remove`, {}, dona.cookie)).status, 303);
    assert.equal((await h.db.query('SELECT 1 FROM community_message WHERE id=$1 AND pinned_at IS NOT NULL', [ids[0]])).rows.length, 0);
    assert.equal((await pin(dona, ids[5])).status, 303);
    // Silêncio não muda quem fixa; expulsar o moderador tira o poder de fixar.
    assert.equal((await h.post(base + '/moderation', { target: ana.id, action: 'mute', minutes: '30' }, dona.cookie)).status, 303);
    assert.equal((await h.post(base + '/moderation', { target: moda.id, action: 'expel' }, dona.cookie)).status, 303);
    assert.equal((await pin(moda, ids[1], '0')).status, 404);
    // Nenhuma tabela de workspace foi lida ou escrita (a fixação mora em community_message).
    assert.equal((await h.db.query('SELECT 1 FROM message WHERE pinned_at IS NOT NULL')).rows.length, 0);
  } finally { await h.close(); }
});
