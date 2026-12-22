import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { createCommunity, joinCommunity, readable, sendCommunityMessage, setBlock } from '../apps/web/src/communities.ts';
import { extractMentions, markRead } from '../apps/web/src/read-state.ts';
import { hashToken } from '../apps/web/src/auth.ts';

// Contas e mensagens sintéticas. Mesmas verificações em PGlite e, com TALKBYTE_TEST_SOCKET, em PostgreSQL (banco próprio).
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'dash_' + randomBytes(6).toString('hex');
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

test('menções: só @usuario válido, sem e-mail, sem repetição, no máximo 10', () => {
  assert.deepEqual(extractMentions('oi @Ana-Dev e @ana-dev, @beto_1!'), ['ana-dev', 'beto_1']);
  assert.deepEqual(extractMentions('escreva para fulano@ana-dev.com ou @@duplo ou a@b'), []);
  assert.deepEqual(extractMentions('@ab @1abc @ok-nome'), ['ok-nome']);
  assert.equal(extractMentions(Array.from({ length: 15 }, (_, index) => `@pessoa${index}`).join(' ')).length, 10);
});

test('comunidades continuam isoladas: nenhuma consulta delas lê tabelas de workspace, mensagens ou leitura', () => {
  const directory = new URL('../apps/web/src/communities/', import.meta.url);
  const forbidden = /\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:workspace|workspace_access|membership|organization|channel|message|channel_reply|direct_\w+|mention|channel_read|dashboard_visit|session)\b/i;
  for (const file of readdirSync(directory)) {
    const source = readFileSync(new URL(file, directory), 'utf8');
    // `session` só aparece como FROM em lockSession (shared.ts); o resto é proibido.
    const hits = source.split('\n').filter(line => forbidden.test(line) && !/FROM session\b/i.test(line));
    assert.deepEqual(hits, [], file);
  }
});

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: migração 1022 cria as tabelas e reabre sem erro`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const { rows } = await db.query<{ version: number }>('SELECT version FROM talkbyte_migration WHERE version=1022');
      assert.equal(rows.length, 1);
      for (const table of ['channel_read', 'direct_read', 'mention', 'dashboard_visit']) {
        assert.equal(Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0].n), 0);
      }
      const { rows: [account] } = await db.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_name='account' AND column_name='home_page'");
      assert.equal(account.column_name, 'home_page');
    } finally { await close(); }
  });

  test(`${label}: contagens, menções, marcar lido, acesso removido, outro workspace e preferência`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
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
    const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
    async function register(name: string, username: string) {
      const email = `${username}@example.test`;
      const response = await post('/register', { name, username, email, age: '1', password: 'test-only-passphrase' });
      assert.equal(response.status, 303);
      const cookie = response.headers.get('set-cookie')!.split(';')[0];
      const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
      await db.query("UPDATE account SET registered_at = now() - interval '3 hours' WHERE id=$1", [row.id]);
      const { rows: [space] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [row.id]);
      return { cookie, id: row.id, token: cookie.split('=')[1], workspace: space.id };
    }
    try {
      const ana = await register('Ana', 'ana-dev');
      const beto = await register('Beto', 'beto-dev');
      const caio = await register('Caio', 'caio-dev');
      const zed = await register('Zed', 'zed-dev');
      await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'), ($1,$3,'guest')",
        [ana.workspace, beto.id, caio.id]);
      const { rows: [{ id: geral }] } = await db.query<{ id: string }>("SELECT id FROM channel WHERE workspace_id=$1 AND name='geral'", [ana.workspace]);
      await db.query("INSERT INTO channel(workspace_id,name) VALUES ($1,'produto')", [ana.workspace]);
      const { rows: [{ id: produto }] } = await db.query<{ id: string }>("SELECT id FROM channel WHERE workspace_id=$1 AND name='produto'", [ana.workspace]);
      assert.equal((await post('/workspaces/select', { workspace: ana.workspace }, beto.cookie)).status, 303);

      // Sem sessão, nada. Origem inválida nas escritas.
      assert.equal((await get('/dashboard')).status, 401);
      assert.equal((await post('/dashboard/read', {}, ana.cookie, 'http://evil.test')).status, 403);
      assert.equal((await post('/settings/home', { home: 'dashboard' }, ana.cookie, 'http://evil.test')).status, 403);
      assert.equal((await post('/dashboard/read', {})).status, 401);

      // Painel vazio com estado amigável.
      const empty = await (await get('/dashboard', ana.cookie)).text();
      assert.match(empty, /Nenhuma mensagem direta nova/);
      assert.match(empty, /Todos os canais estão em dia/);
      assert.match(empty, /Ninguém mencionou você/);
      assert.match(empty, /Sem movimento novo no Feed/);

      // Beto escreve três mensagens em #geral (duas mencionam) e uma em #produto. Zed não é do workspace.
      const send = (cookie: string, channel: string, body: string) => post('/messages', { channel, body }, cookie);
      assert.equal((await send(beto.cookie, geral, '<b>olá</b> @ana-dev veja isto')).status, 303);
      assert.equal((await send(beto.cookie, geral, 'de novo @caio-dev @zed-dev @fantasma')).status, 303);
      assert.equal((await send(beto.cookie, geral, 'mail beto@ana-dev.com')).status, 303);
      assert.equal((await send(beto.cookie, produto, 'sem menção')).status, 303);
      assert.equal((await send(ana.cookie, produto, 'minha própria mensagem')).status, 303);
      const mentions = await db.query<{ account_id: string }>('SELECT account_id FROM mention ORDER BY account_id');
      assert.deepEqual(mentions.rows.map(row => row.account_id).sort(), [ana.id, caio.id].sort());

      const dash = await (await get('/dashboard', ana.cookie)).text();
      assert.match(dash, /aria-label="3 não lidas"/);
      assert.match(dash, /aria-label="1 não lida"/);
      assert.match(dash, /<strong>Beto<\/strong> em #geral/);
      assert.match(dash, /&lt;b&gt;olá&lt;\/b&gt; @ana-dev veja isto/);
      assert.doesNotMatch(dash, /<b>olá<\/b>/);
      assert.doesNotMatch(dash, /minha própria mensagem/);
      // Zed (conta de fora) e Caio (convidado, só menção) não veem os dados da Ana.
      const outsider = await (await get('/dashboard', zed.cookie)).text();
      assert.doesNotMatch(outsider, /olá|#geral|Beto/);
      assert.equal(Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM mention WHERE account_id=$1', [zed.id])).rows[0].n), 0);
      // Beto está no workspace da Ana: vê o que a Ana escreveu, mas nunca as próprias mensagens.
      const betoView = await (await get('/dashboard', beto.cookie)).text();
      assert.match(betoView, /aria-label="1 não lida"/);
      assert.doesNotMatch(betoView, /Ninguém mencionou você[\s\S]*olá/);
      // O convidado enxerga canais e a menção, e nenhuma conversa direta.
      assert.match(await (await get('/dashboard', caio.cookie)).text(), /Ninguém mencionou você/); // Caio ainda está no próprio workspace
      assert.equal((await post('/workspaces/select', { workspace: ana.workspace }, caio.cookie)).status, 303);
      const guest = await (await get('/dashboard', caio.cookie)).text();
      assert.match(guest, /de novo @caio-dev @zed-dev @fantasma/);

      // Abrir o canal marca como lido (cursor só avança). A menção some junto.
      assert.equal((await get(`/?channel=${geral}`, ana.cookie)).status, 200);
      const read = await (await get('/dashboard', ana.cookie)).text();
      assert.doesNotMatch(read, /aria-label="3 não lidas"/);
      assert.match(read, /Ninguém mencionou você/);
      assert.match(read, /aria-label="1 não lida"/); // #produto continua
      const before = (await db.query<{ last_id: string }>('SELECT last_id::text FROM channel_read WHERE account_id=$1 AND channel_id=$2', [ana.id, geral])).rows[0].last_id;
      // Cursor forjado é limitado à última mensagem existente e nunca recua.
      assert.equal(await markRead(db, ana.workspace, ana.id, ana.token, 'channel', geral, '999999999'), true);
      assert.equal((await db.query<{ last_id: string }>('SELECT last_id::text FROM channel_read WHERE account_id=$1 AND channel_id=$2', [ana.id, geral])).rows[0].last_id, before);
      assert.equal(await markRead(db, ana.workspace, ana.id, ana.token, 'channel', geral, '1'), true);
      assert.equal((await db.query<{ last_id: string }>('SELECT last_id::text FROM channel_read WHERE account_id=$1 AND channel_id=$2', [ana.id, geral])).rows[0].last_id, before);
      // Quem não tem acesso ao canal não grava nada; token de outra sessão também não.
      assert.equal(await markRead(db, zed.workspace, zed.id, zed.token, 'channel', geral, before), false);
      assert.equal(await markRead(db, ana.workspace, ana.id, 'x'.repeat(43), 'channel', geral, before), false);
      assert.equal(Number((await db.query<{ n: string }>('SELECT count(*) AS n FROM channel_read WHERE account_id=$1', [zed.id])).rows[0].n), 0);
      // Mensagem nova depois do cursor volta a contar.
      assert.equal((await send(beto.cookie, geral, 'mais uma @ana-dev')).status, 303);
      assert.match(await (await get('/dashboard', ana.cookie)).text(), /Beto<\/strong> em #geral/);

      // Marcar tudo como lido.
      assert.equal((await post('/dashboard/read', {}, ana.cookie)).status, 303);
      const all = await (await get('/dashboard', ana.cookie)).text();
      assert.match(all, /Todos os canais estão em dia/);
      assert.match(all, /Ninguém mencionou você/);

      // Mensagens diretas: contagem, leitura ao abrir e isolamento.
      const started = await post('/direct/start', { peer: ana.id }, beto.cookie);
      assert.equal(started.status, 303);
      const conversation = started.headers.get('location')!.match(/conversation=([0-9a-f-]{36})/)![1];
      assert.equal((await post('/direct/send', { conversation, body: 'oi, Ana <i>x</i>' }, beto.cookie)).status, 303);
      assert.equal((await post('/direct/send', { conversation, body: 'tudo bem?' }, beto.cookie)).status, 303);
      const directs = await (await get('/dashboard', ana.cookie)).text();
      assert.match(directs, /aria-label="2 não lidas"/);
      assert.match(directs, /<span class="dash-name">Beto<\/span>/);
      assert.doesNotMatch(await (await get('/dashboard', zed.cookie)).text(), /<span class="dash-name">Beto<\/span>/);
      assert.equal((await get(`/direct?workspace=${ana.workspace}&conversation=${conversation}`, ana.cookie)).status, 200);
      assert.match(await (await get('/dashboard', ana.cookie)).text(), /Nenhuma mensagem direta nova/);
      // Arquivo antigo (before) não marca como lido.
      assert.equal((await post('/direct/send', { conversation, body: 'ainda aqui' }, beto.cookie)).status, 303);
      await get(`/direct?workspace=${ana.workspace}&conversation=${conversation}&before=999999`, ana.cookie);
      assert.match(await (await get('/dashboard', ana.cookie)).text(), /aria-label="1 não lida"/);

      // Removido do workspace deixa de ver canais, conversas e menções (mesmo com o cursor e as menções gravados).
      await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [ana.workspace, beto.id]);
      const removed = await (await get('/dashboard', beto.cookie)).text();
      assert.doesNotMatch(removed, /#geral|minha própria|Ana<\/span>/);
      assert.match(removed, /Você não tem um workspace ativo/);
      await db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [ana.workspace, caio.id]);
      assert.doesNotMatch(await (await get('/dashboard', caio.cookie)).text(), /@caio-dev/);

      // Preferência: padrão Workspace, redireciona só em "/" puro.
      assert.equal((await get('/', zed.cookie)).status, 200);
      assert.equal((await post('/settings/home', { home: 'dashboard' }, zed.cookie)).status, 303);
      const home = await get('/', zed.cookie);
      assert.equal(home.status, 303);
      assert.equal(home.headers.get('location'), '/dashboard');
      assert.equal((await get(`/?workspace=${zed.workspace}`, zed.cookie)).status, 200);
      assert.equal((await get('/', ana.cookie)).status, 200); // outra conta não muda
      const settings = await (await get('/settings?home=1', zed.cookie)).text();
      assert.match(settings, /name="home" value="dashboard" required checked/);
      assert.match(settings, /Tela inicial salva/);
      assert.equal((await post('/settings/home', { home: 'github' }, zed.cookie)).status, 400);
      assert.equal((await post('/settings/home', { home: 'x' }, zed.cookie)).status, 400);
      assert.equal((await post('/settings/home', { home: 'workspace' }, zed.cookie)).status, 303);
      assert.equal((await get('/', zed.cookie)).status, 200);
      // A página do dashboard nunca vem de cache e usa o tema da conta.
      assert.equal((await get('/dashboard', ana.cookie)).headers.get('cache-control'), 'no-store');
    } finally {
      server.close();
      await close();
    }
  });

  test(`${label}: SSE com a tela aberta marca a mensagem recebida como lida`, { skip, timeout: 60000 }, async () => {
    const { db, close } = await open();
    const server = createTalkByteServer(db);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    async function register(name: string) {
      const email = `${name.toLowerCase()}@example.test`;
      const response = await post('/register', { name, email, age: '1', password: 'test-only-passphrase' });
      const cookie = response.headers.get('set-cookie')!.split(';')[0];
      const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
      const { rows: [space] } = await db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [row.id]);
      return { cookie, id: row.id, workspace: space.id };
    }
    try {
      const ana = await register('Ana');
      const beto = await register('Beto');
      await db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [ana.workspace, beto.id]);
      await post('/workspaces/select', { workspace: ana.workspace }, beto.cookie);
      const { rows: [{ id: geral }] } = await db.query<{ id: string }>("SELECT id FROM channel WHERE workspace_id=$1 AND name='geral'", [ana.workspace]);
      await post('/messages', { channel: geral, body: 'primeira' }, beto.cookie);
      const controller = new AbortController();
      const stream = await fetch(`${origin}/events?channel=${geral}&after=0`, { headers: { Cookie: ana.cookie }, signal: controller.signal });
      assert.equal(stream.status, 200);
      const reader = stream.body!.getReader();
      const chunk = new TextDecoder().decode((await reader.read()).value);
      assert.match(chunk, /primeira/);
      let last = '';
      for (let attempt = 0; attempt < 40 && !last; attempt++) {
        const { rows } = await db.query<{ last_id: string }>('SELECT last_id::text FROM channel_read WHERE account_id=$1 AND channel_id=$2', [ana.id, geral]);
        last = rows[0]?.last_id ?? '';
        if (!last) await new Promise(resolve => setTimeout(resolve, 50));
      }
      controller.abort();
      assert.ok(last, 'cursor gravado pelo SSE');
      assert.equal(last, (await db.query<{ id: string }>('SELECT max(id)::text AS id FROM message WHERE channel_id=$1', [geral])).rows[0].id);
      assert.match(await (await fetch(origin + '/dashboard', { headers: { Cookie: ana.cookie } })).text(), /Todos os canais estão em dia/);
    } finally {
      server.close();
      await close();
    }
  });

  test(`${label}: comunidades e Feed (bloqueio, suspensão, janela da visita) sem tocar em workspace`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    const server = createTalkByteServer(db);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    const get = (path: string, cookie: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
    async function register(name: string) {
      const email = `${name.toLowerCase()}@example.test`;
      const response = await post('/register', { name, email, age: '1', password: 'test-only-passphrase' });
      const cookie = response.headers.get('set-cookie')!.split(';')[0];
      const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
      await db.query("UPDATE account SET registered_at = now() - interval '3 hours' WHERE id=$1", [row.id]);
      return { cookie, id: row.id, token: cookie.split('=')[1] };
    }
    try {
      const ana = await register('Ana');
      const beto = await register('Beto');
      const caio = await register('Caio');
      const zed = await register('Zed');
      const id = await createCommunity(db, ana.id, ana.token, {
        name: 'Dev com SI', description: 'Superinteligência', topic: 'SI e AGI', language: 'geral', locale: 'português', visibility: 'public'
      });
      await joinCommunity(db, beto.id, beto.token, id);
      await joinCommunity(db, caio.id, caio.token, id);
      const room = (await readable(db, ana.id, id))!;
      await sendCommunityMessage(db, beto.id, beto.token, id, room, 'novidade <i>da</i> comunidade');
      await sendCommunityMessage(db, caio.id, caio.token, id, room, 'outra novidade');
      await sendCommunityMessage(db, ana.id, ana.token, id, room, 'minha mensagem');
      let view = await (await get('/dashboard', ana.cookie)).text();
      assert.match(view, /Dev com SI/);
      assert.match(view, /aria-label="2 novidades"/);
      // Bloquear quem escreveu tira a mensagem da contagem; quem não participa nada vê.
      await setBlock(db, ana.id, ana.token, caio.id, true);
      view = await (await get('/dashboard', ana.cookie)).text();
      assert.match(view, /aria-label="1 novidade"/);
      assert.doesNotMatch(await (await get('/dashboard', zed.cookie)).text(), /Dev com SI/);
      // Quem saiu deixa de ver.
      await db.query("UPDATE community_member SET state='left' WHERE community_id=$1 AND account_id=$2", [id, beto.id]);
      assert.doesNotMatch(await (await get('/dashboard', beto.cookie)).text(), /Dev com SI/);
      // No Feed o bloqueio vale nos dois sentidos (feed-notices.test.ts): desfeito aqui para o Caio poder interagir abaixo.
      await setBlock(db, ana.id, ana.token, caio.id, false);

      // Feed: Ana publica; Beto e Caio curtem e comentam. Em alta = contagem de outras pessoas na janela.
      await post('/posts', { topic: 'ia', body: 'Publicação <script>x</script> da Ana', language: '', code: '' }, ana.cookie);
      await post('/posts', { topic: 'si', body: 'Segunda sem interação', language: '', code: '' }, ana.cookie);
      const posts = await db.query<{ id: string; body: string }>('SELECT id::text, body FROM post ORDER BY id');
      const hot = posts.rows[0].id;
      await post(`/posts/${hot}/like`, {}, beto.cookie);
      await post(`/posts/${hot}/like`, {}, caio.cookie);
      await post(`/posts/${hot}/comments`, { body: 'comentário do Beto' }, beto.cookie);
      await post(`/posts/${hot}/like`, {}, ana.cookie); // curtida própria só conta para as outras pessoas
      view = await (await get('/dashboard', zed.cookie)).text();
      assert.match(view, /3 curtidas · 1 comentário/);
      assert.match(await (await get('/dashboard', ana.cookie)).text(), /2 curtidas · 1 comentário/);
      assert.match(view, /Publicação &lt;script&gt;x&lt;\/script&gt; da Ana/);
      assert.ok(view.indexOf('Publicação &lt;script') < view.indexOf('Segunda sem interação'), 'mais interações primeiro');
      assert.match(view, /sem recomendação/);
      // Bloqueio por quem lê esconde o autor; suspensão esconde para os outros mas não para a própria autora.
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [zed.id, ana.id]);
      assert.doesNotMatch(await (await get('/dashboard', zed.cookie)).text(), /Segunda sem interação/);
      await db.query('DELETE FROM account_block WHERE blocker_id=$1', [zed.id]);
      await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() + interval '1 day')", [ana.id]);
      assert.doesNotMatch(await (await get('/dashboard', zed.cookie)).text(), /Segunda sem interação/);
      assert.match(await (await get('/dashboard', ana.cookie)).text(), /Segunda sem interação/);
      await db.query('DELETE FROM account_feed_suspension');
      // Publicação removida pela moderação some.
      await db.query("UPDATE post SET removed_at=now(), body=NULL, code=NULL, code_language=NULL WHERE id=$1", [posts.rows[1].id]);
      assert.doesNotMatch(await (await get('/dashboard', zed.cookie)).text(), /Segunda sem interação/);

      // Janela: a visita só avança depois de 30 minutos. Recarregar não esvazia a lista.
      assert.match(await (await get('/dashboard', zed.cookie)).text(), /Publicação &lt;script/);
      await db.query("UPDATE dashboard_visit SET last_visit = now() - interval '1 hour' WHERE account_id=$1", [zed.id]);
      await db.query("UPDATE post SET created_at = now() - interval '2 hours' WHERE id=$1", [hot]);
      await db.query("UPDATE post_like SET created_at = now() - interval '2 hours' WHERE post_id=$1", [hot]);
      await db.query("UPDATE post_comment SET created_at = now() - interval '2 hours' WHERE post_id=$1", [hot]);
      const next = await (await get('/dashboard', zed.cookie)).text();
      assert.doesNotMatch(next, /Publicação &lt;script/);
      const { rows: [visit] } = await db.query<{ since: Date; last_visit: Date }>('SELECT since, last_visit FROM dashboard_visit WHERE account_id=$1', [zed.id]);
      assert.ok(Date.now() - visit.since.getTime() < 3_700_000 && Date.now() - visit.since.getTime() > 3_500_000, 'since = visita anterior');
      assert.match(await (await get('/dashboard', zed.cookie)).text(), /Novidades desde/);
      // Sessão expirada não grava a visita.
      await db.query('UPDATE session SET expires_at = now() - interval \'1 minute\' WHERE token_hash=$1', [hashToken(zed.token)]);
      assert.equal((await get('/dashboard', zed.cookie)).status, 401);
    } finally {
      server.close();
      await close();
    }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
