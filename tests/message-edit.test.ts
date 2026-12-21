import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Editar e apagar a própria mensagem (migração 1036): canal, thread e conversa direta, com tempo real. Contas sintéticas, PGlite.
async function harness() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const abort = new AbortController();
  const post = (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: requestOrigin, Cookie: cookie }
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
      async until(pattern: RegExp, ms = 5000) {
        const end = Date.now() + ms;
        while (Date.now() < end) { if (pattern.test(text)) return true; await new Promise(done => setTimeout(done, 25)); }
        return false;
      }
    };
  }
  const close = async () => { abort.abort(); server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, get, register, reader, close };
}

async function room(h: Awaited<ReturnType<typeof harness>>) {
  const ana = await h.register('Ana');
  const beto = await h.register('Beto');
  const gui = await h.register('Gui');
  const fora = await h.register('Fora');
  const { rows: [{ id: workspace }] } = await h.db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
  await h.db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'guest')", [workspace, beto.id, gui.id]);
  assert.equal((await h.post('/workspaces/select', { workspace }, beto.cookie)).status, 303);
  assert.equal((await h.post('/workspaces/select', { workspace }, gui.cookie)).status, 303);
  const { rows: [{ id: channel }] } = await h.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
  const send = async (who: { cookie: string }, body: string) => {
    assert.equal((await h.post(`/messages?workspace=${workspace}`, { channel, body }, who.cookie)).status, 303);
    const { rows: [row] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM message WHERE channel_id=$1', [channel]);
    return row.id;
  };
  const edit = (who: { cookie: string }, kind: string, id: string, body: string) =>
    h.post(`/messages/edit?workspace=${workspace}`, { kind, id, body }, who.cookie);
  const remove = (who: { cookie: string }, kind: string, id: string) =>
    h.post(`/messages/delete?workspace=${workspace}`, { kind, id }, who.cookie);
  const channelPage = async (who: { cookie: string }) => await (await h.get(`/?workspace=${workspace}&channel=${channel}`, who.cookie)).text();
  const events = async (who: { cookie: string }, page: string) => {
    const url = page.match(/data-events="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
    assert(url, 'página sem data-events');
    const response = await h.get(url, who.cookie, true);
    assert.equal(response.status, 200);
    return h.reader(response);
  };
  return { ana, beto, gui, fora, workspace, channel, send, edit, remove, channelPage, events };
}

test('canal: só o autor edita e apaga, o texto antigo some do banco e o outro lado vê ao vivo', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const { rows: [{ username }] } = await h.db.query<{ username: string }>('SELECT username FROM account WHERE id=$1', [r.beto.id]);
    const id = await r.send(r.ana, `primeira versão @${username}`);
    // Beto abre a tela e o fluxo ao vivo; Ana edita.
    const betoPage = await r.channelPage(r.beto);
    assert.doesNotMatch(betoPage, /class="msg-tools"/, 'quem não é autor não vê as opções');
    const stream = await r.events(r.beto, betoPage);
    const anaPage = await r.channelPage(r.ana);
    assert.match(anaPage, /<details class="msg-tools"><summary>Opções<\/summary>/);
    assert.match(anaPage, new RegExp(`name="id" value="${id}"`));
    // Menção gravada para Beto, depois da edição ela some (o texto não o cita mais).
    assert.equal((await h.db.query('SELECT 1 FROM mention WHERE message_id=$1', [id])).rows.length, 1);
    const edited = await r.edit(r.ana, 'channel', id, 'segunda versão <script>alert(1)</script>');
    assert.equal(edited.status, 303);
    assert(await stream.until(/event: updated\ndata: \{"id":"\d+","body":"segunda versão <script>alert\(1\)<\/script>","edited":true,"deleted":false,"reactions":\[\],"pinned":false\}/), stream.text);
    assert.equal((await h.db.query('SELECT 1 FROM mention WHERE message_id=$1', [id])).rows.length, 0);
    const page = await r.channelPage(r.beto);
    assert.match(page, /segunda versão &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(page, /<small class="edited">\(editado\)<\/small>/);
    assert.doesNotMatch(page, /primeira versão/);
    // Quem não é o autor (membro, convidado, de fora) não altera nada e recebe a mesma resposta de "não existe".
    for (const who of [r.beto, r.gui, r.fora]) {
      assert.equal((await r.edit(who, 'channel', id, 'invadida')).status, who === r.gui ? 403 : 404);
      assert.equal((await r.remove(who, 'channel', id)).status, who === r.gui ? 403 : 404);
    }
    assert.equal((await r.edit(r.ana, 'channel', '999999', 'x')).status, 404);
    assert.equal((await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id, body: 'sem sessão' })).status, 401);
    assert.equal((await h.db.query<{ body: string }>('SELECT body FROM message WHERE id=$1', [id])).rows[0].body, 'segunda versão <script>alert(1)</script>');
    // Apagar: o texto sai do banco, a tela mostra o aviso e o fluxo recebe a exclusão sem corpo.
    const before = await h.db.query<{ n: number }>('SELECT count(*)::int AS n FROM message');
    assert.equal((await r.remove(r.ana, 'channel', id)).status, 303);
    assert(await stream.until(/event: updated\ndata: \{"id":"\d+","body":"","edited":true,"deleted":true,"reactions":\[\],"pinned":false\}/), stream.text);
    const { rows: [row] } = await h.db.query<{ body: string; deleted: boolean }>('SELECT body, deleted_at IS NOT NULL AS deleted FROM message WHERE id=$1', [id]);
    assert.deepEqual(row, { body: '.', deleted: true });
    assert.equal((await h.db.query<{ n: number }>('SELECT count(*)::int AS n FROM message')).rows[0].n, before.rows[0].n, 'a linha fica (threads e cursores dependem dela)');
    const after = await r.channelPage(r.beto);
    assert.match(after, /<p class="deleted">Mensagem apagada\.<\/p>/);
    assert.doesNotMatch(after, /segunda versão|alert\(1\)/);
    assert.doesNotMatch(await r.channelPage(r.ana), /class="msg-tools"/);
    assert.equal((await r.edit(r.ana, 'channel', id, 'ressuscitada')).status, 404);
    assert.equal((await r.remove(r.ana, 'channel', id)).status, 404);
    // A exportação da conta não traz a mensagem apagada.
    const exported = await h.post('/settings/export', { password: 'test-only-passphrase' }, r.ana.cookie);
    assert.doesNotMatch(await exported.text(), /segunda versão/);
  } finally { await h.close(); }
});

test('validação: texto vazio, longo, controles e bidi; mesmo texto não vira alteração; origem e método', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.ana, 'original');
    assert.equal((await r.edit(r.ana, 'channel', id, '   ')).status, 400);
    assert.equal((await r.edit(r.ana, 'channel', id, 'a'.repeat(2001))).status, 400);
    assert.equal((await r.edit(r.ana, 'channel', id, 'com nulo\0')).status, 400);
    assert.equal((await r.edit(r.ana, 'banana', id, 'x')).status, 404);
    assert.equal((await r.edit(r.ana, 'channel', 'abc', 'x')).status, 404);
    assert.equal((await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id, body: 'x' }, r.ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await h.get(`/messages/edit?workspace=${r.workspace}`, r.ana.cookie)).status, 404);
    assert.equal((await r.edit(r.ana, 'channel', id, 'original')).status, 303);
    assert.equal((await h.db.query('SELECT changed_at FROM message WHERE id=$1', [id])).rows[0].changed_at, null, 'texto igual não conta como edição');
    assert.equal((await r.edit(r.ana, 'channel', id, 'invertido ‮abc\u0007')).status, 303);
    assert.equal((await h.db.query<{ body: string }>('SELECT body FROM message WHERE id=$1', [id])).rows[0].body, 'invertido abc');
  } finally { await h.close(); }
});

test('thread e conversa direta: resposta, mensagem raiz e DM, com tempo real e fora de participantes', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const root = await r.send(r.ana, 'raiz');
    assert.equal((await h.post(`/threads/reply?workspace=${r.workspace}&channel=${r.channel}&message=${root}`, { body: 'resposta do Beto' }, r.beto.cookie)).status, 303);
    const { rows: [{ id: reply }] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM channel_reply');
    const threadUrl = `/threads?workspace=${r.workspace}&channel=${r.channel}&message=${root}`;
    const anaThread = await r.events(r.ana, await (await h.get(threadUrl, r.ana.cookie)).text());
    assert.equal((await r.edit(r.ana, 'thread', reply, 'x')).status, 404, 'Ana não é a autora da resposta');
    assert.equal((await r.edit(r.beto, 'thread', reply, 'resposta editada')).status, 303);
    assert(await anaThread.until(/event: updated\ndata: \{"id":"\d+","body":"resposta editada","edited":true,"deleted":false,"reactions":\[\]\}/), anaThread.text);
    // A mensagem raiz editada aparece ao vivo na thread (marcada como raiz).
    assert.equal((await r.edit(r.ana, 'channel', root, 'raiz editada')).status, 303);
    assert(await anaThread.until(/"body":"raiz editada","edited":true,"deleted":false,"root":true/), anaThread.text);
    assert.match(await (await h.get(threadUrl, r.beto.cookie)).text(), /data-root[^>]*>[\s\S]*?raiz editada/);
    // Apagar a raiz mantém a thread e as respostas.
    assert.equal((await r.remove(r.ana, 'channel', root)).status, 303);
    const page = await (await h.get(threadUrl, r.beto.cookie)).text();
    assert.match(page, /Mensagem apagada\./);
    assert.match(page, /resposta editada/);
    assert.equal((await r.remove(r.beto, 'thread', reply)).status, 303);
    assert.match(await (await h.get(threadUrl, r.ana.cookie)).text(), /\(1\)/, 'a contagem de respostas não muda');

    // Conversa direta.
    assert.equal((await h.post(`/direct/start?workspace=${r.workspace}`, { peer: r.beto.id }, r.ana.cookie)).status, 303);
    const { rows: [{ id: conversation }] } = await h.db.query<{ id: string }>('SELECT id FROM direct_conversation');
    assert.equal((await h.post(`/direct/send?workspace=${r.workspace}`, { conversation, body: 'segredo da Ana' }, r.ana.cookie)).status, 303);
    const { rows: [{ id: direct }] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM direct_message');
    const dmUrl = `/direct?workspace=${r.workspace}&conversation=${conversation}`;
    const betoDm = await r.events(r.beto, await (await h.get(dmUrl, r.beto.cookie)).text());
    assert.equal((await r.edit(r.beto, 'direct', direct, 'trocada pelo Beto')).status, 404);
    assert.equal((await r.remove(r.fora, 'direct', direct)).status, 404);
    assert.equal((await r.edit(r.ana, 'direct', direct, 'segredo editado')).status, 303);
    assert(await betoDm.until(/"body":"segredo editado","edited":true,"deleted":false/), betoDm.text);
    assert.equal((await r.remove(r.ana, 'direct', direct)).status, 303);
    assert(await betoDm.until(/"body":"","edited":true,"deleted":true/), betoDm.text);
    assert.deepEqual((await h.db.query<{ body: string }>('SELECT body FROM direct_message WHERE id=$1', [direct])).rows[0], { body: '.' });
    assert.match(await (await h.get(dmUrl, r.beto.cookie)).text(), /Mensagem apagada\./);
  } finally { await h.close(); }
});

test('janela de alterações: quem abre depois de uma edição a recebe, e uma sessão revogada deixa de alterar', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.beto, 'antes');
    const page = await r.channelPage(r.ana);
    // A edição acontece entre montar a página e abrir o fluxo: o fluxo repete a alteração (cursor de montagem).
    assert.equal((await r.edit(r.beto, 'channel', id, 'depois')).status, 303);
    const stream = await r.events(r.ana, page);
    assert(await stream.until(/event: updated\ndata: \{"id":"\d+","body":"depois","edited":true/), stream.text);
    // Valor de since forjado ou antigo demais cai na janela padrão e nunca falha.
    for (const since of ['x', '2000-01-01T00:00:00.000000Z', '9999-01-01T00:00:00.000000Z']) {
      const url = page.match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&').replace(/since=[^&]+/, 'since=' + encodeURIComponent(since));
      assert.equal((await h.get(url, r.ana.cookie, true)).status, 200);
    }
    // Perdeu o acesso: não altera mais (a mensagem fica como estava).
    await h.db.query('DELETE FROM membership WHERE account_id=$1', [r.beto.id]);
    assert.equal((await r.edit(r.beto, 'channel', id, 'invasor')).status, 404);
    assert.equal((await r.remove(r.beto, 'channel', id)).status, 404);
    assert.equal((await h.db.query<{ body: string }>('SELECT body FROM message WHERE id=$1', [id])).rows[0].body, 'depois');
  } finally { await h.close(); }
});

test('teto de 120 edições ou exclusões por hora e por conta (429)', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.ana, 'm0');
    const { rows: [{ id: other }] } = await h.db.query<{ id: string }>("SELECT id FROM account WHERE email='beto@example.test'");
    await h.db.query(`INSERT INTO message (channel_id, author_id, body, edited_at, changed_at) SELECT $1, $2, 'x', now(), now() FROM generate_series(1, 120)`, [r.channel, other]);
    assert.equal((await r.edit(r.ana, 'channel', id, 'ainda cabe')).status, 303, 'o teto é por conta');
    await h.db.query(`INSERT INTO message (channel_id, author_id, body, edited_at, changed_at) SELECT $1, $2, 'x', now(), now() FROM generate_series(1, 119)`, [r.channel, r.ana.id]);
    const full = await r.edit(r.ana, 'channel', id, 'passou');
    assert.equal(full.status, 429);
    assert.match(await full.text(), /Limite de 120 edições ou exclusões por hora/);
    assert.equal(full.headers.get('retry-after'), '3600');
    await h.db.query("UPDATE message SET edited_at = now() - interval '2 hours', changed_at = now() - interval '2 hours' WHERE author_id=$1 AND id <> $2", [r.ana.id, id]);
    assert.equal((await r.edit(r.ana, 'channel', id, 'liberou')).status, 303);
  } finally { await h.close(); }
});

test('migração 1036: colunas anuláveis, índices parciais e nenhuma linha alterada', async () => {
  const db: Database = await openDatabase();
  try {
    for (const table of ['message', 'channel_reply', 'direct_message']) {
      const { rows } = await db.query<{ column_name: string; is_nullable: string }>(
        "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name=$1 AND column_name IN ('edited_at','deleted_at','changed_at') ORDER BY 1", [table]);
      assert.deepEqual(rows.map(row => row.column_name), ['changed_at', 'deleted_at', 'edited_at']);
      assert(rows.every(row => row.is_nullable === 'YES'));
      const { rows: indexes } = await db.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE tablename=$1 AND indexname LIKE '%changed%'", [table]);
      assert.equal(indexes.length, 2);
      assert(indexes.every(index => /WHERE \(?changed_at IS NOT NULL\)?/.test(index.indexdef)));
    }
    assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1036')).rows.length, 1);
  } finally { await db.close(); }
});
