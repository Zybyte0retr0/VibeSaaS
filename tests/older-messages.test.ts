import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { Client } from 'pg';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// "Mensagens mais antigas": páginas por cursor em canal, thread, conversa direta, sala e fio de comunidade, links para mensagem
// antiga e tempo real sobre páginas antigas. Contas e textos sintéticos. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
type Who = { cookie: string; id: string };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'older_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

async function harness(open: () => Promise<Opened>) {
  const { db, close: closeDb } = await open();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', headers: Record<string, string> = {}) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie, ...headers }
  });
  const get = (path: string, cookie = '', signal?: AbortSignal) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual', signal });
  async function page(path: string, who: Who, status = 200) {
    const response = await get(path, who.cookie);
    assert.equal(response.status, status, path);
    return (await response.text()).replaceAll('&amp;', '&');
  }
  async function register(name: string): Promise<Who> {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id };
  }
  const close = async () => { server.close(); server.closeAllConnections(); await closeDb(); };
  return { db, post, get, page, register, close };
}

const ids = (html: string, prefix: string) => [...html.matchAll(new RegExp(`<article id="${prefix}-(\\d+)"(?![^>]*data-root)`, 'g'))].map(match => match[1]);
const older = (html: string) => html.match(/<a class="older-link" data-older href="([^"]+)">Mensagens mais antigas<\/a>/)?.[1];
const start = /<p class="older history-start" data-older-box>Início da conversa<\/p>/;
const bad = ['abc', '-1', '1.5', '', '99999999999999999999', '9223372036854775808', "1'--"];

// Segue o link até o começo e devolve os ids de cada página, da mais nova para a mais antiga.
async function walk(h: Awaited<ReturnType<typeof harness>>, path: string, who: Who, prefix: string) {
  const pages: string[][] = [];
  let next: string | undefined = path;
  while (next) {
    const html: string = await h.page(next, who);
    pages.push(ids(html, prefix));
    next = older(html);
    if (!next) assert.match(html, start);
    assert(pages.length < 30, 'a paginação não termina');
  }
  return pages;
}
function complete(pages: string[][], expected: string[], sizes: number[]) {
  assert.deepEqual(pages.map(item => item.length), sizes);
  assert.deepEqual([...pages].reverse().flat(), expected, 'sem repetir, sem pular e na ordem');
}
const column = async (db: Database, sql: string, params: unknown[]) => (await db.query<{ id: string }>(sql, params)).rows.map(row => row.id);

async function suite(label: string, open: () => Promise<Opened>) {
  await test(`${label}: canal, thread e conversa direta em páginas, com cursor validado e acesso conferido em cada uma`, { timeout: 180000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const beto = await h.register('Beto');
      const gui = await h.register('Gui');
      const fora = await h.register('Fora');
      const { rows: [{ id: workspace }] } = await h.db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
      await h.db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'guest')", [workspace, beto.id, gui.id]);
      for (const who of [beto, gui]) assert.equal((await h.post('/workspaces/select', { workspace }, who.cookie)).status, 303);
      const { rows: [{ id: channel }] } = await h.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
      const { rows: [{ id: otherChannel }] } = await h.db.query<{ id: string }>(
        'SELECT c.id FROM channel c JOIN workspace w ON w.id=c.workspace_id WHERE w.owner_id=$1 LIMIT 1', [fora.id]);
      await h.db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1, $2, 'segredo alheio ' || n FROM generate_series(1, 5) n", [otherChannel, fora.id]);
      await h.db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1, $2, 'canal ' || n FROM generate_series(1, 230) n", [channel, ana.id]);
      const all = await column(h.db, 'SELECT id::text FROM message WHERE channel_id=$1 ORDER BY message.id', [channel]);
      const path = `/?channel=${channel}&workspace=${workspace}`;
      // Três dias: cada página traz um separador por dia que mostra, e a mensagem apagada não o perde.
      await h.db.query(`UPDATE message SET created_at = CASE WHEN id <= $2::bigint THEN timestamptz '2026-12-13 02:59:00+00'
        WHEN id <= $3::bigint THEN timestamptz '2026-12-13 03:00:00+00' ELSE now() END WHERE channel_id = $1`, [channel, all[99], all[159]]);
      const days = (html: string) => [...html.matchAll(/<div class="day-separator" data-day="([^"]+)">([^<]+)<\/div>/g)].map(match => match[2]);
      const latest = await h.page(path, ana);
      assert.deepEqual(days(latest), ['13 de dezembro de 2026', 'Hoje']);
      const second = await h.page(older(latest)!, ana);
      assert.deepEqual(days(second), ['12 de dezembro de 2026', '13 de dezembro de 2026']);
      assert.equal((await h.post(`/messages/delete?workspace=${workspace}`, { kind: 'channel', id: all[100] }, ana.cookie)).status, 303);
      assert.match(await h.page(older(latest)!, ana), /data-day="2026-12-13">13 de dezembro de 2026<\/div>\s*<article id="m-channel-\d+"[^>]*data-deleted/);
      await h.db.query('UPDATE message SET created_at = now() WHERE channel_id = $1', [channel]);

      for (const who of [ana, beto, gui]) complete(await walk(h, path, who, 'm-channel'), all, [100, 50, 50, 30]);
      // Uma mensagem nova entre duas páginas não desloca a seguinte; o cursor pode apontar para uma mensagem apagada ou removida.
      const first = await h.page(path, ana);
      const next = older(first)!;
      assert.equal(next, `${path}&before=${all[130]}`);
      await h.db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, 'chegou depois')", [channel, ana.id]);
      assert.equal((await h.post(`/messages/delete?workspace=${workspace}`, { kind: 'channel', id: all[130] }, ana.cookie)).status, 303);
      assert.deepEqual(ids(await h.page(next, ana), 'm-channel'), all.slice(80, 130));
      await h.db.query('DELETE FROM message WHERE id = $1::bigint', [all[130]]);
      assert.deepEqual(ids(await h.page(next, ana), 'm-channel'), all.slice(80, 130));
      // Página antiga: sem caixa de envio nem tempo real, com volta para as recentes, e a marca de lido não anda.
      const read = async () => (await column(h.db, 'SELECT last_id::text AS id FROM channel_read WHERE channel_id=$1 AND account_id=$2', [channel, beto.id]))[0];
      const mark = await read();
      await h.db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1, $2, 'ainda não lida')", [channel, ana.id]);
      const archived = await h.page(next, beto);
      assert.equal(await read(), mark);
      assert.doesNotMatch(archived, /data-events=|id="composer"/);
      assert.match(archived, /Voltar às mensagens recentes<\/a>/);
      // Cursor de outro canal ou de outro workspace só recorta o canal pedido.
      const [foreign] = await column(h.db, 'SELECT id::text FROM message WHERE channel_id=$1 ORDER BY message.id LIMIT 1', [otherChannel]);
      const crossed = await h.page(`${path}&before=${foreign}`, ana);
      assert.equal(ids(crossed, 'm-channel').length, 0);
      assert.doesNotMatch(crossed, /segredo alheio/);
      assert.doesNotMatch(await h.page(`${path}&before=9223372036854775807`, ana), /segredo alheio/);
      for (const value of bad) await h.page(`${path}&before=${encodeURIComponent(value)}`, ana, 400);
      await h.page(`/?channel=${otherChannel}&workspace=${workspace}&before=${all[50]}`, ana, 404);
      await h.page(`${path}&before=${all[50]}`, fora, 404);

      // Endereço de mensagem antiga: busca, painel inicial e voltas sem script abrem a página que a contém.
      const target = all[10];
      const spot = `before=${Number(target) + 1}#m-channel-${target}`;
      const search = await h.page(`/search?workspace=${workspace}&q=${encodeURIComponent('canal 11')}&scope=channels`, beto);
      const hit = [...search.matchAll(/href="([^"]+#m-channel-\d+)"/g)].map(match => match[1]).find(href => href.endsWith(`#m-channel-${target}`));
      assert.equal(hit, `/?workspace=${workspace}&channel=${channel}&${spot}`);
      assert(ids(await h.page(hit.split('#')[0], beto), 'm-channel').includes(target));
      await h.db.query('INSERT INTO mention (account_id, workspace_id, channel_id, message_id, author_id) VALUES ($1,$2,$3,$4::bigint,$5)',
        [gui.id, workspace, channel, target, ana.id]);
      await h.db.query('DELETE FROM channel_read WHERE account_id=$1', [gui.id]);
      assert.match(await h.page('/dashboard', gui), new RegExp(`channel=${channel}&${spot}`));
      const react = await h.post(`/messages/react?workspace=${workspace}`, { kind: 'channel', id: target, code: 'up' }, beto.cookie);
      assert.equal(react.headers.get('location'), `/?channel=${channel}&workspace=${workspace}&${spot}`);
      const edit = await h.post(`/messages/edit?workspace=${workspace}`, { kind: 'channel', id: target, body: 'corrigida' }, ana.cookie);
      assert.equal(edit.headers.get('location'), `/?channel=${channel}&workspace=${workspace}&${spot}`);
      const recent = await h.post(`/messages/react?workspace=${workspace}`, { kind: 'channel', id: all.at(-1)!, code: 'up' }, beto.cookie);
      assert.equal(recent.headers.get('location'), `/?channel=${channel}&workspace=${workspace}#m-channel-${all.at(-1)}`);
      // Fixada fora da tela: o painel leva à página dela.
      assert.equal((await h.post(`/messages/pin?workspace=${workspace}`, { id: target, pin: '1' }, ana.cookie)).status, 303);
      assert.match(await h.page(path, ana), new RegExp(`href="/\\?channel=${channel}&workspace=${workspace}&${spot}">Ver na conversa`));

      // Threads do canal.
      const root = all[0];
      await h.db.query("INSERT INTO channel_reply (parent_id, author_id, body) SELECT $1::bigint, $2, 'resposta ' || n FROM generate_series(1, 120) n", [root, beto.id]);
      const replies = await column(h.db, 'SELECT id::text FROM channel_reply WHERE parent_id=$1::bigint ORDER BY channel_reply.id', [root]);
      const thread = `/threads?workspace=${workspace}&channel=${channel}&message=${root}`;
      complete(await walk(h, thread, gui, 'm-thread'), replies, [50, 50, 20]);
      for (const value of bad) await h.page(`${thread}&before=${encodeURIComponent(value)}`, ana, 400);
      await h.page(`${thread}&before=${replies[60]}`, fora, 404);

      // Mensagens diretas.
      const started = await h.post(`/direct/start?workspace=${workspace}`, { peer: beto.id }, ana.cookie);
      const location = started.headers.get('location')!;
      const conversation = new URL(location, 'http://local').searchParams.get('conversation')!;
      await h.db.query("INSERT INTO direct_message (conversation_id, author_id, body) SELECT $1, $2, 'direta ' || n FROM generate_series(1, 120) n", [conversation, ana.id]);
      const directs = await column(h.db, 'SELECT id::text FROM direct_message WHERE conversation_id=$1 ORDER BY direct_message.id', [conversation]);
      complete(await walk(h, location, beto, 'm-direct'), directs, [50, 50, 20]);
      for (const value of bad) await h.page(`${location}&before=${encodeURIComponent(value)}`, ana, 400);
      await h.page(`${location}&before=${directs[60]}`, gui, 404);
      await h.page(`${location}&before=${directs[60]}`, fora, 404);

      // Cada página volta a conferir o acesso: convidado vencido e membro removido perdem também as antigas.
      await h.db.query("UPDATE membership SET expires_at = now() - interval '1 second' WHERE workspace_id=$1 AND account_id=$2", [workspace, gui.id]);
      for (const link of [next, `${thread}&before=${replies[60]}`]) assert.notEqual((await h.get(link, gui.cookie)).status, 200, link);
      await h.db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [workspace, beto.id]);
      for (const link of [next, `${location}&before=${directs[60]}`, `${thread}&before=${replies[60]}`]) {
        const response = await h.get(link, beto.cookie);
        assert.notEqual(response.status, 200, link);
        assert(response.status < 500);
        assert.doesNotMatch(await response.text(), /canal \d|direta \d|resposta \d/);
      }
    } finally { await h.close(); }
  });

  await test(`${label}: edição e exclusão de mensagem antiga chegam ao vivo a quem está na conversa`, { timeout: 120000 }, async () => {
    const h = await harness(open);
    const abort = new AbortController();
    try {
      const ana = await h.register('Ana');
      const { rows: [{ id: workspace }] } = await h.db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
      const { rows: [{ id: channel }] } = await h.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 LIMIT 1', [workspace]);
      await h.db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1, $2, 'canal ' || n FROM generate_series(1, 150) n", [channel, ana.id]);
      const all = await column(h.db, 'SELECT id::text FROM message WHERE channel_id=$1 ORDER BY message.id', [channel]);
      const first = await h.page(`/?channel=${channel}&workspace=${workspace}`, ana);
      const events = first.match(/data-events="([^"]+)"/)![1];
      assert.match(events, new RegExp(`after=${all.at(-1)}&`));
      const stream = await h.get(events, ana.cookie, abort.signal);
      assert.equal(stream.status, 200);
      await h.page(older(first)!, ana);
      assert.equal((await h.post(`/messages/edit?workspace=${workspace}`, { kind: 'channel', id: all[0], body: 'antiga corrigida' }, ana.cookie)).status, 303);
      assert.equal((await h.post(`/messages/delete?workspace=${workspace}`, { kind: 'channel', id: all[1] }, ana.cookie)).status, 303);
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      let text = '';
      const limit = setTimeout(() => abort.abort(), 30000);
      while (!(text.includes('antiga corrigida') && text.includes(`"id":"${all[1]}"`))) text += decoder.decode((await reader.read()).value, { stream: true });
      clearTimeout(limit);
      assert.doesNotMatch(text, /event: message\n/, 'carregar a página antiga não faz o fluxo reenviar mensagens');
    } finally { abort.abort(); await h.close(); }
  });

  await test(`${label}: sala e fio de comunidade em páginas, sem bloqueados e sem vazar para quem saiu`, { timeout: 180000 }, async () => {
    const h = await harness(open);
    try {
      const dona = await h.register('Dona');
      const membro = await h.register('Membro');
      const chato = await h.register('Chato');
      const fora = await h.register('Fora');
      const created = await h.post('/communities', { name: 'Dev com SI', topic: 'SI', language: 'geral', locale: 'português', description: '', visibility: 'public' }, dona.cookie);
      const base = created.headers.get('location')!;
      const community = base.split('/').pop()!;
      for (const who of [membro, chato]) assert.equal((await h.post(`${base}/join`, {}, who.cookie)).status, 303);
      const roomPath = (await h.page(base, dona)).match(/data-community-events="([^"?]+)\/events/)![1];
      const room = roomPath.split('/').pop()!;
      const insert = (author: string, count: number) => h.db.query(
        "INSERT INTO community_message (community_id, room_id, author_id, body) SELECT $1, $2, $3, 'sala ' || n FROM generate_series(1, $4::int) n",
        [community, room, author, count]);
      await insert(dona.id, 70);
      await insert(chato.id, 10);
      await insert(dona.id, 60);
      const all = await column(h.db, 'SELECT id::text FROM community_message WHERE room_id=$1 ORDER BY community_message.id', [room]);
      complete(await walk(h, roomPath, membro, 'm'), all, [50, 50, 40]);
      assert.equal((await h.post('/community-blocks', { account: chato.id, action: 'block', back: base }, membro.cookie)).status, 303);
      complete(await walk(h, roomPath, membro, 'm'), [...all.slice(0, 70), ...all.slice(80)], [50, 50, 30]);
      const archived = await h.page(`${roomPath}?before=${all[50]}`, membro);
      assert.doesNotMatch(archived, /data-community-events=|id="composer"/);
      for (const value of bad) await h.page(`${roomPath}?before=${encodeURIComponent(value)}`, dona, 400);
      await h.page(`${roomPath}?before=${all[50]}`, fora, 404);
      const reacted = await h.post(`${base}/reactions`, { kind: 'message', id: all[5], code: 'up' }, dona.cookie);
      assert.equal(reacted.headers.get('location'), `${roomPath}?before=${Number(all[5]) + 1}#m-${all[5]}`);
      assert.equal((await h.post(`${roomPath}/pins`, { message: all[5], pin: '1' }, dona.cookie)).headers.get('location'), `${roomPath}?before=${Number(all[5]) + 1}#m-${all[5]}`);
      assert.match(await h.page(roomPath, dona), new RegExp(`href="${roomPath}\\?before=${Number(all[5]) + 1}#m-${all[5]}">Ver na conversa`));

      const root = all[0];
      await h.db.query(`INSERT INTO community_reply (community_id, room_id, message_id, author_id, body)
        SELECT $1, $2, $3::bigint, $4, 'fio ' || n FROM generate_series(1, 260) n`, [community, room, root, dona.id]);
      const replies = await column(h.db, 'SELECT id::text FROM community_reply WHERE message_id=$1::bigint ORDER BY community_reply.id', [root]);
      const thread = `${roomPath}/threads/${root}`;
      complete(await walk(h, thread, membro, 'r'), replies, [200, 50, 10]);
      for (const value of bad) await h.page(`${thread}?before=${encodeURIComponent(value)}`, dona, 400);
      const old = await h.post(`${base}/replies/${replies[0]}/edit`, { body: 'fio corrigido' }, dona.cookie);
      assert.equal(old.headers.get('location'), `${thread}?before=${Number(replies[0]) + 1}#r-${replies[0]}`);
      await h.page(`${thread}?before=${replies[100]}`, fora, 404);
      assert.equal((await h.post(`${base}/leave`, {}, membro.cookie)).status, 303);
      for (const link of [`${roomPath}?before=${all[50]}`, `${thread}?before=${replies[100]}`]) {
        assert.doesNotMatch(await h.page(link, membro, 404), /sala \d|fio \d/);
      }
    } finally { await h.close(); }
  });
}

await suite('PGlite', pglite);
if (socket) await suite('PostgreSQL', postgres);
else test('PostgreSQL: mensagens mais antigas (pule sem TALKBYTE_TEST_SOCKET)', { skip: 'defina TALKBYTE_TEST_SOCKET para executar contra PostgreSQL descartável' }, () => {});
