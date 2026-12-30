import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import pg from 'pg';
import { createSession, getViewer, hashToken, listAccess } from '../apps/web/src/auth.ts';
import { openDatabase, type Database, type Queryable } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { unreadCap, workspaceNews } from '../apps/web/src/dashboard.ts';
import { communityNews, listCommunities } from '../apps/web/src/communities.ts';
import { listFeed, validFeedCursor } from '../apps/web/src/feed.ts';
import { readCursor } from '../apps/web/src/page-cursor.ts';
import { sendChannelMessage } from '../apps/web/src/messages.ts';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { changeMessage, type ChangeKind } from '../apps/web/src/message-edit.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Desempenho com muito conteúdo e envio sem duplicar. Dados fictícios gerados aqui, em banco temporário.
// O orçamento conta consultas (não tempo): não depende da máquina. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'envio_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
const engines: [string, () => Promise<Opened>][] = [['PGlite', pglite], ...(socket ? [['PostgreSQL', postgres] as [string, () => Promise<Opened>]] : [])];

const id = async (db: Queryable, sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0].id;

async function person(db: Database, name: string) {
  const account = await id(db, "INSERT INTO account (email, name, password) VALUES ($1,$2,'x') RETURNING id", [`${name}@envio.test`, name]);
  return account;
}
async function space(db: Database, owner: string, name: string, members: string[] = []) {
  const workspace = await id(db, 'INSERT INTO workspace (owner_id, name) VALUES ($1,$2) RETURNING id', [owner, name]);
  await db.query('INSERT INTO organization (workspace_id) VALUES ($1)', [workspace]);
  for (const member of members) await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [workspace, member]);
  return workspace;
}
const channelOf = (db: Database, workspace: string, name: string) =>
  id(db, 'INSERT INTO channel (workspace_id, name) VALUES ($1,$2) RETURNING id', [workspace, name]);

// Servidor real com contador das consultas feitas pelas requisições (inclusive em transações). Tarefas de fundo do servidor não contam.
async function start(db: Database, seen?: (sql: string, params?: unknown[]) => void) {
  let count = 0;
  const request = new AsyncLocalStorage<true>();
  const counted = (target: Queryable) => <T>(sql: string, params?: unknown[]) => { if (request.getStore()) { count++; seen?.(sql, params); } return target.query<T>(sql, params); };
  const spy: Database = {
    ...db, query: counted(db), exec: db.exec.bind(db), close: db.close.bind(db),
    transaction: operation => db.transaction(tx => operation({ query: counted(tx), exec: tx.exec.bind(tx) }))
  };
  const server = createTalkByteServer(spy);
  server.prependListener('request', () => request.enterWith(true));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const get = (path: string, token: string) => fetch(origin + path, { headers: { Cookie: 'tb_session=' + token }, redirect: 'manual' });
  return {
    get,
    post: (path: string, fields: Record<string, string>, token: string) => fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), headers: { Origin: origin, Cookie: 'tb_session=' + token }, redirect: 'manual'
    }),
    async page(path: string, token: string) {
      const response = await get(path, token);
      assert.equal(response.status, 200, path);
      return response.text();
    },
    async queries(path: string, token: string) {
      await this.page(path, token);
      count = 0;
      await this.page(path, token);
      return count;
    },
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })
  };
}

for (const [engine, open] of engines) {
  test(`${engine}: orçamento de consultas das telas principais não cresce com o número de itens`, { timeout: 240000 }, async () => {
    const { db, close } = await open();
    const app = await start(db);
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const ws = await space(db, ana, 'Principal', [bia]);
      const first = await channelOf(db, ws, 'geral');
      const token = await createSession(db, ana);
      const community = await id(db, `INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
        VALUES ('um','Um','','ia','pt','BR','public',$1) RETURNING id`, [bia]);
      const room = await id(db, "INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id", [community]);
      await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [community, ana, bia]);
      await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'oi')", [first, bia]);
      await db.query("INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1,$2,$3,'oi')", [community, room, bia]);
      const pages = ['/dashboard', `/?workspace=${ws}&channel=${first}`, `/direct?workspace=${ws}`, '/communities', `/communities/${community}/rooms/${room}`, '/feed'];
      const measure = async () => {
        const out: number[] = [];
        for (const path of pages) out.push(await app.queries(path, token));
        return out;
      };
      const few = await measure();
      // Muito mais de tudo: workspaces, canais, mensagens, contatos, comunidades, mensagens de sala e itens importados.
      for (let n = 0; n < 15; n++) {
        const other = await person(db, 'p' + n);
        await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [ws, other]);
        await space(db, other, 'Alheio ' + n, [ana]);
        const channel = await channelOf(db, ws, 'canal-' + n);
        await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1,$2,'m' || g FROM generate_series(1,8) g", [channel, other]);
        await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'m')", [first, other]);
        const next = await id(db, `INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
          VALUES ($1,$1,'','ia','pt','BR','public',$2) RETURNING id`, ['com-' + n, bia]);
        await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [next, ana, bia]);
        const nextRoom = await id(db, "INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id", [next]);
        await db.query("INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1,$2,$3,'oi')", [next, nextRoom, bia]);
        await db.query("INSERT INTO community_message (community_id, room_id, author_id, body) VALUES ($1,$2,$3,'oi')", [community, room, other]).catch(() => undefined);
        await db.query("INSERT INTO feed_entry (account_id, url, title) VALUES ($1,$2,'item')", [ana, 'https://example.test/' + n]);
      }
      const many = await measure();
      for (const [index, path] of pages.entries()) {
        assert(many[index] <= few[index] + 1, `${path}: ${few[index]} consultas com poucos itens, ${many[index]} com muitos`);
      }
      // Teto por tela: subir um número destes pede justificativa (uma consulta nova por requisição).
      // Canal e sala: +1 pela busca das fotos dos autores (photos.ts), uma por página, qualquer que seja o número de mensagens.
      console.log('consultas', engine, few.join(' '), '->', many.join(' '));
      // Canal: +1, as marcas pessoais (silenciados, menções neles e salvos, marks.ts). Diretas: +2, as marcas e os status dos contatos.
      const budget = [12, 18, 8, 5, 14, 7];
      for (const [index, path] of pages.entries()) assert(many[index] <= budget[index], `${path}: ${many[index]} consultas, teto ${budget[index]}`);
    } finally { await app.close(); await close(); }
  });

  test(`${engine}: só o workspace ativo é carregado, e a perda de acesso vale na requisição seguinte`, { timeout: 120000 }, async () => {
    const { db, close } = await open();
    const app = await start(db);
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      await space(db, ana, 'Meu');
      const shared = await space(db, bia, 'Da Bia', [ana]);
      await channelOf(db, shared, 'geral');
      const token = await createSession(db, ana);
      await db.query('UPDATE session SET active_workspace=$2 WHERE token_hash=$1', [hashToken(token), shared]);
      const viewer = await getViewer(db, token);
      assert.equal(viewer?.active?.workspace_id, shared);
      assert(!('access' in viewer!));
      assert.equal((await listAccess(db, ana)).length, 2);
      // A tela mostra a lista completa.
      assert.match(await app.page(`/?workspace=${shared}`, token), /Abrir Meu/);
      await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [shared, ana]);
      assert.equal((await app.get(`/?workspace=${shared}`, token)).status, 404);
      assert.equal((await getViewer(db, token))?.active, undefined);
      assert.equal((await listAccess(db, ana)).length, 1);
      // Sem escolha na sessão, o ativo é o próprio (dono primeiro).
      await db.query('UPDATE session SET active_workspace=NULL WHERE token_hash=$1', [hashToken(token)]);
      assert.equal((await getViewer(db, token))?.active?.role, 'owner');
    } finally { await app.close(); await close(); }
  });

  test(`${engine}: contagem de não lidas para em ${unreadCap} e respeita leitura, autor e datas`, { timeout: 120000 }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const ws = await space(db, ana, 'Meu', [bia]);
      await db.query("UPDATE account SET read_baseline = now() - interval '30 days' WHERE id=$1", [ana]);
      const busy = await channelOf(db, ws, 'cheio');
      const old = await channelOf(db, ws, 'antigo');
      const seen = await channelOf(db, ws, 'lido');
      await channelOf(db, ws, 'vazio');
      await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1,$2,'m' FROM generate_series(1,130)", [busy, bia]);
      await db.query("INSERT INTO message (channel_id, author_id, body, created_at) SELECT $1,$2,'m', now() - interval '20 days' FROM generate_series(1,3)", [old, bia]);
      await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1,$2,'m' FROM generate_series(1,5)", [seen, bia]);
      await db.query("INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'minha')", [seen, ana]);
      await db.query('INSERT INTO channel_read (account_id, channel_id, last_id) SELECT $1,$2,min(id)+2 FROM message WHERE channel_id=$2', [ana, seen]);
      const news = await workspaceNews(db, ws, ana);
      assert.deepEqual(news.channels.map(item => [item.name, item.unread]), [['lido', 2], ['cheio', unreadCap]]);

      const community = await id(db, `INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
        VALUES ('um','Um','','ia','pt','BR','public',$1) RETURNING id`, [bia]);
      const room = await id(db, "INSERT INTO community_room (community_id, name, position) VALUES ($1,'geral',1) RETURNING id", [community]);
      await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [community, ana, bia]);
      await db.query("INSERT INTO community_message (community_id, room_id, author_id, body) SELECT $1,$2,$3,'m' FROM generate_series(1,120)", [community, room, bia]);
      const since = new Date(Date.now() - 86_400_000);
      assert.deepEqual((await communityNews(db, ana, since)).map(item => [item.name, item.news]), [['Um', 100]]);
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [ana, bia]);
      assert.deepEqual(await communityNews(db, ana, since), []);
    } finally { await close(); }
  });

  test(`${engine}: cursor percorre comunidades e Fontes sem pular nem repetir; ?page= antigo abre o começo`, { timeout: 180000 }, async () => {
    const { db, close } = await open();
    const app = await start(db);
    try {
      const ana = await person(db, 'Ana');
      await space(db, ana, 'Meu');
      const token = await createSession(db, ana);
      await db.query(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
        SELECT 'c' || g, 'Sala ' || (g % 7), '', 'ia', 'pt', 'BR', 'public', $1 FROM generate_series(1, 47) g`, [ana]);
      // Lotes com o mesmo instante, como numa importação.
      await db.query(`INSERT INTO feed_entry (account_id, url, title, imported_at)
        SELECT $1, 'https://example.test/' || g, 'Item ' || g, timestamptz '2026-01-01 10:00:00.123456Z' + ((g / 9) || ' microseconds')::interval
        FROM generate_series(1, 47) g`, [ana]);
      const walk = async <T>(load: (cursor: ReturnType<typeof readCursor>) => Promise<{ items: T[]; previous?: string; next?: string }>) => {
        const read = (text: string) => readCursor(new URLSearchParams(text), () => true);
        const pages: T[][] = [];
        let result = await load(undefined);
        assert.equal(result.previous, undefined);
        pages.push(result.items);
        while (result.next) { result = await load(read(result.next)); pages.push(result.items); }
        const back: T[][] = [result.items];
        while (result.previous !== undefined) { result = await load(read(result.previous)); back.unshift(result.items); }
        assert.deepEqual(back, pages);
        return pages.flat();
      };
      const communities = await walk(async cursor => listCommunities(db, ana, { q: '', topic: '', language: '', locale: '', cursor: cursor ?? undefined }));
      const expected = (await db.query<{ id: string }>('SELECT id FROM community ORDER BY lower(name), id')).rows.map(row => row.id);
      assert.deepEqual(communities.map(item => item.id), expected);
      const entries = await walk(async cursor => {
        const found = await listFeed(db, ana, { query: '', category: '', favorite: false, cursor: cursor ?? undefined });
        return { items: found.entries, previous: found.previous, next: found.next };
      });
      const urls = (await db.query<{ url: string }>('SELECT url FROM feed_entry ORDER BY imported_at DESC, url')).rows.map(row => row.url);
      assert.deepEqual(entries.map(item => item.url), urls);
      // Pela rota: links seguem o cursor, filtros ficam, ?page= antigo vale como primeira página e cursor inválido é recusado.
      for (const [path, marker] of [['/communities?q=Sala', /\/c\d|\/communities\//], ['/feed?q=Item', /Item /]] as const) {
        const html = await app.page(path, token);
        const next = html.match(/href="([^"]*after=[^"]*)"/)?.[1].replaceAll('&amp;', '&');
        assert(next, path);
        assert(next.includes('q=' + path.split('=')[1]), path);
        assert.match(await app.page(next, token), marker);
        assert.equal(await app.page(path + '&page=9999', token), html);
        for (const bad of ['after=%21', 'before=abc', 'after=' + Buffer.from('["x","y"]').toString('base64url'),
          'after=' + Buffer.from('["2026-13-40T00:00:00.000000Z","a"]').toString('base64url')]) {
          assert.equal((await app.get(`${path}&${bad}`, token)).status, 400, path + ' ' + bad);
        }
      }
      assert(!validFeedCursor('2026-02-30T00:00:00.000000Z', 'u'));
    } finally { await app.close(); await close(); }
  });

  test(`${engine}: a última mensagem de cada canal e conversa usa o índice da sala, mesmo com canais parados`, { timeout: 180000 }, async () => {
    const { db, close } = await open();
    const found: { sql: string; params?: unknown[] }[] = [];
    const app = await start(db, (sql, params) => { if (/AS latest/.test(sql) && /ORDER BY m\./.test(sql)) found.push({ sql, params }); });
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const ws = await space(db, ana, 'Meu', [bia]);
      const busy = await channelOf(db, ws, 'geral');
      for (const name of ['parado', 'vazio']) await channelOf(db, ws, name);
      await db.query("INSERT INTO message (channel_id, author_id, body) SELECT $1,$2,'m' FROM generate_series(1,20000)", [busy, bia]);
      const token = await createSession(db, ana);
      await app.post(`/direct/start?workspace=${ws}`, { peer: bia }, token);
      await db.query("INSERT INTO direct_message (conversation_id, author_id, body) SELECT c.id,$1,'m' FROM direct_conversation c, generate_series(1,20000)", [bia]);
      await db.query('INSERT INTO direct_conversation (workspace_id, first_id, second_id) SELECT $1, LEAST($2::uuid,id), GREATEST($2::uuid,id) FROM account WHERE id=$3',
        [await space(db, bia, 'Outro'), ana, bia]);
      await db.exec('ANALYZE');
      await app.page(`/?workspace=${ws}`, token);
      await app.page(`/direct?workspace=${ws}`, token);
      assert.equal(found.length, 2);
      for (const { sql, params } of found) {
        const plan = (await db.query<{ 'QUERY PLAN': string }>('EXPLAIN ' + sql, params)).rows.map(row => row['QUERY PLAN']).join('\n');
        assert.match(plan, /message_channel_order|direct_message_history|direct_message_send_key|message_send_key/, plan);
        assert.doesNotMatch(plan, /using (direct_)?message_pkey/, plan);
      }
    } finally { await app.close(); await close(); }
  });

  test(`${engine}: repetir o envio do mesmo formulário não duplica (canal, thread e direta)`, { timeout: 180000 }, async () => {
    const { db, close } = await open();
    const app = await start(db);
    const servers: Awaited<ReturnType<typeof start>>[] = [];
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const ws = await space(db, ana, 'Meu', [bia]);
      const channel = await channelOf(db, ws, 'geral');
      const a = await createSession(db, ana);
      const b = await createSession(db, bia);
      await db.query('UPDATE session SET active_workspace=$1', [ws]);
      const count = async (table: string) => Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0].n);
      const parent = await id(db, "INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'raiz') RETURNING id::text AS id", [channel, bia]);
      const started = await app.post(`/direct/start?workspace=${ws}`, { peer: bia }, a);
      const conversation = new URL(started.headers.get('location')!, 'http://x').searchParams.get('conversation')!;

      const cases = [
        { table: 'message', page: `/?workspace=${ws}&channel=${channel}`, path: `/messages?workspace=${ws}`, fields: { channel } },
        { table: 'channel_reply', page: `/threads?workspace=${ws}&channel=${channel}&message=${parent}`,
          path: `/threads/reply?workspace=${ws}&channel=${channel}&message=${parent}`, fields: {} },
        { table: 'direct_message', page: `/direct?workspace=${ws}&conversation=${conversation}`,
          path: `/direct/send?workspace=${ws}`, fields: { conversation } }
      ];
      for (const item of cases) {
        // Um servidor por caso: a taxa de envio (20 em 10 s por conta, em memória) não é o assunto daqui.
        const app = await start(db);
        servers.push(app);
        const composer = async () => {
          const html = await app.page(item.page, a);
          const found = html.match(/name="key" value="([0-9a-f-]{36})" data-draft="([^"]+)" data-confirmed="([^"]*)"/);
          assert(found, item.table);
          return { key: found[1], draft: found[2], confirmed: found[3].split(' ') };
        };
        const form = await composer();
        assert(form.draft.startsWith(ana + ':'), 'o rascunho é separado por conta');
        assert.notEqual(form.key, (await composer()).key);
        const before = await count(item.table);
        const send = (body: string, key: string | undefined, token = a) => {
          const fields: Record<string, string> = { body };
          for (const [name, value] of Object.entries({ ...item.fields, key })) if (value) fields[name] = value;
          return app.post(item.path, fields, token);
        };
        // Clique duplo e reenvios simultâneos: um registro só, e a mesma resposta em todas as tentativas.
        const answers = await Promise.all(Array.from({ length: 5 }, () => send('olá', form.key)));
        assert.deepEqual(answers.map(answer => answer.status), [303, 303, 303, 303, 303], item.table);
        assert.equal(new Set(answers.map(answer => answer.headers.get('location'))).size, 1);
        assert.equal(await count(item.table), before + 1, item.table);
        assert((await composer()).confirmed.includes(form.key), 'a página confirma a chave gravada');
        // Texto diferente no mesmo formulário é outra mensagem; sem chave (formulário antigo) nada muda.
        await send('outro texto', form.key);
        await send('sem chave', undefined);
        await send('sem chave', undefined);
        assert.equal(await count(item.table), before + 4, item.table);
        // A chave é por autor: a mesma, vinda de outra conta, grava a mensagem dela.
        assert.equal((await send('olá', form.key, b)).status, 303);
        assert.equal(await count(item.table), before + 5, item.table);
      }
      // Quem perdeu o acesso não recebe nem a confirmação da repetição.
      const key = randomUUID();
      assert(await sendChannelMessage(db, ws, bia, b, channel, 'antes', key));
      await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [ws, bia]);
      assert.equal(await sendChannelMessage(db, ws, bia, b, channel, 'antes', key), false);
    } finally { for (const server of [app, ...servers]) await server.close(); await close(); }
  });

  test(`${engine}: editar, apagar, retenção e exclusão de conta tiram o resumo do texto, e o formulário original não recria a mensagem`, { timeout: 180000 }, async () => {
    const { db, close } = await open();
    let app = await start(db);
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const ws = await space(db, ana, 'Meu', [bia]);
      const channel = await channelOf(db, ws, 'geral');
      const a = await createSession(db, ana);
      const b = await createSession(db, bia);
      await db.query('UPDATE session SET active_workspace=$1', [ws]);
      const parent = await id(db, "INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,'raiz') RETURNING id::text AS id", [channel, bia]);
      const started = await app.post(`/direct/start?workspace=${ws}`, { peer: bia }, a);
      const conversation = new URL(started.headers.get('location')!, 'http://x').searchParams.get('conversation')!;
      const cases: { kind: ChangeKind; table: string; path: string; fields: Record<string, string> }[] = [
        { kind: 'channel', table: 'message', path: `/messages?workspace=${ws}`, fields: { channel } },
        { kind: 'thread', table: 'channel_reply', path: `/threads/reply?workspace=${ws}&channel=${channel}&message=${parent}`, fields: {} },
        { kind: 'direct', table: 'direct_message', path: `/direct/send?workspace=${ws}`, fields: { conversation } }
      ];
      const rows = async (table: string) => (await db.query<{ id: string; author: string; body: string; key: string | null }>(
        `SELECT id::text AS id, author_id::text AS author, body, send_key AS key FROM ${table} WHERE author_id IN ($1,$2) AND body <> 'raiz' ORDER BY ${table}.id`, [ana, bia])).rows;
      for (const item of cases) {
        const send = async (body: string, key: string, token = a) => (await app.post(item.path, { ...item.fields, body, key }, token)).status;
        const change = async (row: string, body: string | null) => assert(await changeMessage(db, ws, ana, a, item.kind, row, body), item.table);
        // Editar: sobra só a chave, e o formulário original não traz o texto antigo de volta.
        const edited = randomUUID();
        assert.equal(await send('sim', edited), 303);
        assert.match((await rows(item.table))[0].key!, new RegExp(`^${edited}\\.[0-9a-f]{32}$`));
        await change((await rows(item.table))[0].id, 'outra coisa');
        assert.equal((await rows(item.table))[0].key, edited, item.table);
        await change((await rows(item.table))[0].id, 'mais uma');
        assert.equal(await send('sim', edited), 303);
        assert.deepEqual((await rows(item.table)).map(row => [row.body, row.key]), [['mais uma', edited]], item.table);
        // Apagar, inclusive duas mensagens do mesmo formulário com textos diferentes (a chave pura fica numa só).
        const removed = randomUUID();
        assert.equal(await send('um', removed), 303);
        assert.equal(await send('dois', removed), 303);
        for (const row of (await rows(item.table)).slice(1)) await change(row.id, null);
        assert.deepEqual((await rows(item.table)).slice(1).map(row => [row.body, row.key]), [['.', removed], ['.', null]], item.table);
        assert.equal(await send('um', removed), 303);
        assert.equal(await send('dois', removed), 303);
        assert.equal((await rows(item.table)).length, 3, item.table);
      }
      // Servidor novo: a taxa de envio (20 em 10 s por conta, em memória) não é o assunto daqui.
      await app.close();
      app = await start(db);
      // Retenção do workspace (canal e thread; diretas ficam de fora).
      const old = randomUUID();
      for (const item of cases.slice(0, 2)) assert.equal((await app.post(item.path, { ...item.fields, body: 'vence', key: old }, a)).status, 303);
      await db.query("UPDATE message SET created_at = now() - interval '40 days' WHERE channel_id=$1", [channel]);
      await db.query("UPDATE channel_reply SET created_at = now() - interval '40 days'");
      await db.query("INSERT INTO workspace_policy (workspace_id, message_retention_days, retention_effective_at) VALUES ($1,30,now() - interval '1 day')", [ws]);
      await runRetention(db, {});
      for (const item of cases.slice(0, 2)) {
        const last = (await rows(item.table)).at(-1)!;
        assert.deepEqual([last.body, last.key], ['.', old], item.table);
        const before = (await rows(item.table)).length;
        assert.equal((await app.post(item.path, { ...item.fields, body: 'vence', key: old }, a)).status, 303);
        assert.equal((await rows(item.table)).length, before, item.table);
      }
      // Exclusão de conta: o texto de quem saiu fica na sala alheia, sem chave nem resumo, e a sessão apagada não reenvia.
      await db.query('DELETE FROM workspace_policy');
      const gone = randomUUID();
      for (const item of cases) assert.equal((await app.post(item.path, { ...item.fields, body: 'fica', key: gone }, b)).status, 303);
      assert((await eraseDueAccount(db, bia, false, true)).ok);
      for (const item of cases) {
        const before = await rows(item.table);
        assert.deepEqual(before.filter(row => row.author === bia && row.body !== '.').map(row => [row.body, row.key]), [['fica', null]], item.table);
        assert.notEqual((await app.post(item.path, { ...item.fields, body: 'fica', key: gone }, b)).status, 200);
        assert.equal((await rows(item.table)).length, before.length, item.table);
      }
    } finally { await app.close(); await close(); }
  });
}
