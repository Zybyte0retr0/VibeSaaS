import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { reactionCodes } from '../apps/web/src/reaction-codes.ts';

// Reações (migração 1053): canal, resposta de thread e conversa direta, com tempo real. Contas sintéticas, PGlite.
async function harness() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const abort = new AbortController();
  const post = (path: string, fields: Record<string, string>, cookie = '', headers: Record<string, string> = {}) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie, ...headers }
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
  const react = (who: { cookie: string }, kind: string, id: string, code: string, json = false, extra: Record<string, string> = {}) =>
    h.post(`/messages/react?workspace=${workspace}`, { kind, id, code, ...extra }, who.cookie, json ? { Accept: 'application/json' } : {});
  const channelPage = async (who: { cookie: string }) => await (await h.get(`/?workspace=${workspace}&channel=${channel}`, who.cookie)).text();
  const events = async (who: { cookie: string }, page: string) => {
    const url = page.match(/data-events="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
    assert(url, 'página sem data-events');
    const response = await h.get(url, who.cookie, true);
    assert.equal(response.status, 200);
    return h.reader(response);
  };
  return { ana, beto, gui, fora, workspace, channel, send, react, channelPage, events };
}

const count = (db: Database, table: string) => db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`).then(result => result.rows[0].n);

test('canal: alterna a reação, devolve contagens e marca de cada conta, e o outro lado vê ao vivo', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.ana, 'vamos lançar');
    const betoPage = await r.channelPage(r.beto);
    assert.match(betoPage, /<details class="react-add"><summary aria-label="Adicionar reação"/);
    assert.match(betoPage, /<section[^>]*class="history"[^>]*data-react/);
    const stream = await r.events(r.beto, betoPage);
    const first = await r.react(r.ana, 'channel', id, 'party', true);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { reactions: [{ code: 'party', count: 1, mine: true }] });
    assert(await stream.until(/event: updated\ndata: \{[^\n]*"reactions":\[\{"code":"party","count":1\}\]/), stream.text);
    assert(!/"mine"/.test(stream.text.split('event: updated')[1] ?? ''), 'o evento ao vivo não diz quem reagiu');
    // Beto soma a mesma reação e uma segunda; a marca é de cada conta.
    assert.deepEqual(await (await r.react(r.beto, 'channel', id, 'party', true)).json(), { reactions: [{ code: 'party', count: 2, mine: true }] });
    assert.deepEqual((await (await r.react(r.beto, 'channel', id, 'up', true)).json() as { reactions: unknown[] }).reactions, [
      { code: 'up', count: 1, mine: true }, { code: 'party', count: 2, mine: true }]);
    const anaPage = await r.channelPage(r.ana);
    assert.match(anaPage, /data-code="party"[^>]*>[^]*?aria-pressed="true" aria-label="Comemorar, 2 pessoas"/);
    assert.match(anaPage, /aria-pressed="false" aria-label="Curtir, 1 pessoa"/);
    // Alternar de novo tira só a reação desta conta.
    assert.deepEqual((await (await r.react(r.ana, 'channel', id, 'party', true)).json() as { reactions: unknown[] }).reactions, [
      { code: 'up', count: 1, mine: false }, { code: 'party', count: 1, mine: false }]);
    // Sem Accept de JSON, volta para a mensagem (funciona sem script).
    const plain = await r.react(r.ana, 'channel', id, 'eyes');
    assert.equal(plain.status, 303);
    assert.equal(plain.headers.get('location'), `/?channel=${r.channel}&workspace=${r.workspace}#m-channel-${id}`);
    // Reagir não conta como edição e não marca "(editado)".
    const { rows: [row] } = await h.db.query<{ edited_at: Date | null; changed_at: Date | null }>('SELECT edited_at, changed_at FROM message WHERE id=$1', [id]);
    assert.equal(row.edited_at, null);
    assert(row.changed_at);
    assert.doesNotMatch(await r.channelPage(r.beto), /\(editado\)/);
    // Cascata: apagar o canal leva mensagens e reações.
    assert.equal(await count(h.db, 'channel_reaction'), 3);
    await h.db.query('DELETE FROM channel WHERE id=$1', [r.channel]);
    assert.equal(await count(h.db, 'channel_reaction'), 0);
  } finally { await h.close(); }
});

test('acesso: convidado, quem saiu, código inventado e mensagem apagada recebem a mesma negativa', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.ana, 'oi');
    assert.equal((await r.react(r.gui, 'channel', id, 'up')).status, 403, 'convidado só lê');
    assert.equal((await r.react(r.fora, 'channel', id, 'up')).status, 404, 'outra conta sem workspace');
    for (const code of ['invalido', '', '<script>', 'UP', 'up ']) assert.equal((await r.react(r.beto, 'channel', id, code)).status, 404, code);
    for (const [kind, other] of [['canal', id], ['channel', 'abc'], ['channel', '0'], ['channel', '99999999']] as const) {
      assert.equal((await r.react(r.beto, kind, other, 'up')).status, 404, `${kind} ${other}`);
    }
    // Id de um tipo usado como se fosse de outro nunca reage em mensagem alheia ao tipo.
    assert.equal((await r.react(r.beto, 'thread', id, 'up')).status, 404);
    assert.equal(await count(h.db, 'channel_reaction') + await count(h.db, 'thread_reaction') + await count(h.db, 'direct_reaction'), 0);
    // Mensagem apagada não recebe reação, e apagar leva as reações junto (e os contadores do tempo real).
    assert.equal((await r.react(r.beto, 'channel', id, 'up')).status, 303);
    assert.equal(await count(h.db, 'channel_reaction'), 1);
    assert.equal((await h.post(`/messages/delete?workspace=${r.workspace}`, { kind: 'channel', id }, r.ana.cookie)).status, 303);
    assert.equal(await count(h.db, 'channel_reaction'), 0, 'a exclusão apaga as reações');
    assert.equal((await r.react(r.beto, 'channel', id, 'up')).status, 404);
    assert.doesNotMatch(await r.channelPage(r.beto), /class="reactions"/);
    // Sem sessão ou com origem errada nada é gravado.
    const live = await r.send(r.ana, 'outra');
    assert.notEqual((await h.post(`/messages/react?workspace=${r.workspace}`, { kind: 'channel', id: live, code: 'up' }, '')).status, 303);
    assert.equal((await h.post(`/messages/react?workspace=${r.workspace}`, { kind: 'channel', id: live, code: 'up' }, r.beto.cookie, { Origin: 'http://evil.example' })).status, 403);
    // Perdeu o acesso: a mesma negativa.
    await h.db.query('DELETE FROM membership WHERE account_id=$1', [r.beto.id]);
    assert.equal((await r.react(r.beto, 'channel', live, 'up')).status, 404);
    assert.equal(await count(h.db, 'channel_reaction'), 0);
  } finally { await h.close(); }
});

test('thread e conversa direta: resposta, mensagem raiz e DM só para participantes', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const root = await r.send(r.ana, 'raiz');
    const threadUrl = `/threads?workspace=${r.workspace}&channel=${r.channel}&message=${root}`;
    assert.equal((await h.post(`/threads/reply?workspace=${r.workspace}&channel=${r.channel}&message=${root}`, { body: 'resposta do Beto' }, r.beto.cookie)).status, 303);
    const { rows: [{ id: reply }] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM channel_reply');
    const anaThread = await r.events(r.ana, await (await h.get(threadUrl, r.ana.cookie)).text());
    const answered = await r.react(r.ana, 'thread', reply, 'heart', false);
    assert.equal(answered.status, 303);
    assert.equal(answered.headers.get('location'), `${threadUrl}#m-thread-${reply}`);
    assert(await anaThread.until(new RegExp(`"id":"${reply}"[^\\n]*"reactions":\\[\\{"code":"heart","count":1\\}\\]`)), anaThread.text);
    // Reação na mensagem raiz pela página da thread volta para a thread e chega ao vivo marcada como raiz.
    const rootReaction = await r.react(r.beto, 'channel', root, 'eyes', false, { from: 'thread' });
    assert.equal(rootReaction.headers.get('location'), `${threadUrl}#m-channel-${root}`);
    assert(await anaThread.until(new RegExp(`"id":"${root}"[^\\n]*"root":true,"reactions":\\[\\{"code":"eyes","count":1\\}\\]`)), anaThread.text);
    const page = await (await h.get(threadUrl, r.ana.cookie)).text();
    assert.match(page, /aria-label="Estou vendo, 1 pessoa"/);
    assert.match(page, /aria-label="Amei, 1 pessoa"/);
    // Conversa direta: só os dois participantes.
    assert.equal((await h.post(`/direct/start?workspace=${r.workspace}`, { peer: r.beto.id }, r.ana.cookie)).status, 303);
    const { rows: [{ id: conversation }] } = await h.db.query<{ id: string }>('SELECT id FROM direct_conversation');
    assert.equal((await h.post(`/direct/send?workspace=${r.workspace}`, { conversation, body: 'segredo da Ana' }, r.ana.cookie)).status, 303);
    const { rows: [{ id: direct }] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM direct_message');
    const dmUrl = `/direct?workspace=${r.workspace}&conversation=${conversation}`;
    const betoDm = await r.events(r.beto, await (await h.get(dmUrl, r.beto.cookie)).text());
    assert.equal((await r.react(r.gui, 'direct', direct, 'up')).status, 403);
    assert.equal((await r.react(r.fora, 'direct', direct, 'up')).status, 404);
    await h.db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [r.workspace, r.fora.id]);
    assert.equal((await h.post('/workspaces/select', { workspace: r.workspace }, r.fora.cookie)).status, 303);
    assert.equal((await r.react(r.fora, 'direct', direct, 'up')).status, 404, 'membro do workspace que não está na conversa');
    assert.equal(await count(h.db, 'direct_reaction'), 0);
    assert.deepEqual(await (await r.react(r.beto, 'direct', direct, 'laugh', true)).json(), { reactions: [{ code: 'laugh', count: 1, mine: true }] });
    assert(await betoDm.until(/"reactions":\[\{"code":"laugh","count":1\}\]/), betoDm.text);
    assert.match(await (await h.get(dmUrl, r.ana.cookie)).text(), /aria-label="Engraçado, 1 pessoa"/);
    // A outra ponta removida: o histórico continua legível, sem botões de reação.
    await h.db.query("UPDATE account SET removed_at = now() WHERE id=$1", [r.beto.id]);
    const removedView = await (await h.get(dmUrl, r.ana.cookie)).text();
    assert.doesNotMatch(removedView, /class="react-form"/);
  } finally { await h.close(); }
});

test('teto de 60 reações por minuto e por conta (429), sem gastar o teto de edições do autor', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.ana, 'alvo');
    for (let turn = 0; turn < 60; turn++) assert.equal((await r.react(r.beto, 'channel', id, 'up', true)).status, 200);
    const blocked = await r.react(r.beto, 'channel', id, 'up', true);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    // O autor ainda edita: reações recebidas não contam como edições.
    await h.db.query(`INSERT INTO message (channel_id, author_id, body, changed_at) SELECT $1, $2, 'x', now() FROM generate_series(1, 130)`, [r.channel, r.ana.id]);
    assert.equal((await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id, body: 'editada' }, r.ana.cookie)).status, 303);
  } finally { await h.close(); }
});

test('exportação e exclusão da conta cobrem as reações; a mensagem de outra pessoa fica', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const id = await r.send(r.ana, 'texto da Ana');
    assert.equal((await r.react(r.beto, 'channel', id, 'done')).status, 303);
    assert.equal((await r.react(r.ana, 'channel', id, 'done')).status, 303);
    let exported = '';
    for await (const chunk of exportChunks(h.db, r.beto.id)) exported += chunk;
    const data = JSON.parse(exported) as Record<string, { code: string; message_id: string }[]>;
    assert.deepEqual(data.channel_reactions.map(item => [item.message_id, item.code]), [[id, 'done']]);
    assert.deepEqual(data.thread_reactions, []);
    assert.doesNotMatch(exported, /texto da Ana/, 'a exportação não traz o texto de outra pessoa');
    await h.db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 second' WHERE id=$1", [r.beto.id]);
    assert.deepEqual(await eraseDueAccount(h.db, r.beto.id), { ok: true });
    assert.deepEqual((await h.db.query<{ account_id: string }>('SELECT account_id FROM channel_reaction')).rows, [{ account_id: r.ana.id }]);
  } finally { await h.close(); }
});

test('migração 1053: três tabelas aditivas, chave composta, códigos fechados e cascata', async () => {
  const db: Database = await openDatabase();
  try {
    assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1053')).rows.length, 1);
    for (const table of ['channel_reaction', 'thread_reaction', 'direct_reaction']) {
      const { rows } = await db.query<{ column_name: string }>('SELECT column_name FROM information_schema.columns WHERE table_name=$1 ORDER BY ordinal_position', [table]);
      assert.equal(rows.length, 4);
      const { rows: constraints } = await db.query<{ contype: string }>("SELECT contype FROM pg_constraint WHERE conrelid = $1::regclass AND contype <> 'n' ORDER BY contype", [table]);
      assert.deepEqual(constraints.map(row => row.contype), ['c', 'f', 'f', 'p']);
    }
  } finally { await db.close(); }
});

test('a lista de reações do navegador (live.js) é a mesma do servidor', async () => {
  const script = await readFile('apps/web/public/live.js', 'utf8');
  const block = script.match(/const reactionCatalog = \[([\s\S]*?)\];/)?.[1] ?? '';
  const entries = [...block.matchAll(/\['(\w+)', '((?:\\u\{[0-9A-F]+\}|\\u[0-9A-F]{4})+)', '([^']+)'\]/g)];
  assert.equal(entries.length, reactionCodes.length);
  for (const [index, entry] of entries.entries()) {
    const decoded = entry[2].replace(/\\u\{([0-9A-F]+)\}|\\u([0-9A-F]{4})/g, (_, long: string | undefined, short: string | undefined) => String.fromCodePoint(parseInt(long ?? short!, 16)));
    assert.deepEqual([entry[1], decoded, entry[3]], [reactionCodes[index].code, reactionCodes[index].glyph, reactionCodes[index].label]);
  }
});
