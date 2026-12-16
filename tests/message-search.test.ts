import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { cleanTerm, excerpt, likePattern, parseCursor } from '../apps/web/src/message-search.ts';

// Busca de mensagens (migração 1037): autorização por consulta, apagadas, conta removida, cursor composto, taxa, escape. Contas sintéticas, PGlite.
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
  const close = async () => { abort.abort(); server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, get, register, close };
}

async function room(h: Awaited<ReturnType<typeof harness>>) {
  const ana = await h.register('Ana');
  const beto = await h.register('Beto');
  const carla = await h.register('Carla');
  const gui = await h.register('Gui');
  const fora = await h.register('Fora');
  const { rows: [{ id: workspace }] } = await h.db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [ana.id]);
  const { rows: [{ id: other }] } = await h.db.query<{ id: string }>('SELECT id FROM workspace WHERE owner_id=$1', [fora.id]);
  await h.db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member'),($1,$3,'member'),($1,$4,'guest')",
    [workspace, beto.id, carla.id, gui.id]);
  for (const who of [beto, carla, gui]) assert.equal((await h.post('/workspaces/select', { workspace }, who.cookie)).status, 303);
  const { rows: [{ id: channel }] } = await h.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 ORDER BY name LIMIT 1', [workspace]);
  const send = async (who: { cookie: string }, body: string) => {
    assert.equal((await h.post(`/messages?workspace=${workspace}`, { channel, body }, who.cookie)).status, 303);
    return (await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM message WHERE channel_id=$1', [channel])).rows[0].id;
  };
  const search = async (who: { cookie: string }, q: string, extra = '', ws = workspace) => {
    const response = await h.get(`/search?workspace=${ws}&q=${encodeURIComponent(q)}${extra}`, who.cookie);
    return { status: response.status, text: await response.text(), headers: response.headers };
  };
  return { ana, beto, carla, gui, fora, workspace, other, channel, send, search };
}

const hits = (text: string) => (text.match(/<li>\s*<p class="hit-where">/g) ?? []).length;

test('termo, padrão e trecho: validação, escape do LIKE, cursor e marcação', () => {
  assert.deepEqual(cleanTerm('  deploy   produção '), { term: 'deploy produção' });
  for (const bad of ['', 'ab', '  a  ', 'x'.repeat(81), 'a\u0000bc', 'abc\u0007']) assert('error' in cleanTerm(bad), JSON.stringify(bad));
  assert.equal(likePattern('50%_a\\b'), '%50\\%\\_a\\\\b%');
  assert.deepEqual(parseCursor('2026-12-15T10:00:00.123456Z.2.77'), { at: '2026-12-15T10:00:00.123456Z', rank: 2, id: '77' });
  for (const bad of ['', 'x', '2026-12-15T10:00:00Z.2.77', '2026-12-15T10:00:00.123456Z.4.77', '2026-12-15T10:00:00.123456Z.1.99999999999999999999', '2026-13-45T10:00:00.123456Z.1.1']) {
    assert.equal(parseCursor(bad), undefined, bad);
  }
  const pieces = excerpt('Antes <b>DEPLOY</b> depois Deploy fim', 'deploy');
  assert.deepEqual(pieces.filter(piece => piece.mark).map(piece => piece.text), ['DEPLOY', 'Deploy']);
  assert.equal(pieces.map(piece => piece.text).join(''), 'Antes <b>DEPLOY</b> depois Deploy fim');
  const long = excerpt('a'.repeat(500) + ' alvo ' + 'b'.repeat(500), 'alvo');
  assert.equal(long[0].text, '…');
  assert.equal(long.at(-1)?.text, '…');
  assert(long.reduce((sum, piece) => sum + piece.text.length, 0) < 200);
});

test('canais e threads: acha, marca, escapa e nunca cruza workspace, convidado lê canal mas não conversa direta', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const root = await r.send(r.ana, 'Plano de Deploy <script>alert(1)</script> para amanhã');
    await r.send(r.beto, 'outra coisa sem relação');
    assert.equal((await h.post(`/threads/reply?workspace=${r.workspace}&channel=${r.channel}&message=${root}`, { body: 'resposta sobre o deploy da noite' }, r.beto.cookie)).status, 303);
    // Outro workspace com o mesmo termo: o texto de Fora não aparece para Ana e o de Ana não aparece para Fora.
    const { rows: [{ id: otherChannel }] } = await h.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 LIMIT 1', [r.other]);
    assert.equal((await h.post(`/messages?workspace=${r.other}`, { channel: otherChannel, body: 'deploy secreto do outro workspace' }, r.fora.cookie)).status, 303);

    for (const who of [r.ana, r.beto, r.gui]) {
      const found = await r.search(who, 'DEPLOY');
      assert.equal(found.status, 200);
      assert.equal(hits(found.text), 2, 'mensagem e resposta');
      assert.match(found.text, /<mark>Deploy<\/mark>/);
      assert.match(found.text, /<mark>deploy<\/mark>/);
      assert.match(found.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.doesNotMatch(found.text, /<script>alert|secreto do outro/);
      assert.match(found.text, new RegExp(`href="/\\?workspace=${r.workspace}&amp;channel=${r.channel}#m-channel-${root}"`));
      assert.match(found.text, new RegExp(`href="/threads\\?workspace=${r.workspace}&amp;channel=${r.channel}&amp;message=${root}#m-thread-\\d+"`));
      assert.doesNotMatch(found.text, /Resultados mais antigos/);
      assert.doesNotMatch(found.text, /\b2 resultados|total/i, 'sem total');
    }
    const outside = await r.search(r.fora, 'deploy', '', r.other);
    assert.equal(hits(outside.text), 1);
    assert.doesNotMatch(outside.text, /Plano de Deploy/);
    // Quem não é do workspace não o consulta (nem sabe se ele existe).
    assert.equal((await r.search(r.fora, 'deploy', '', r.workspace)).status, 404);
    assert.equal((await h.get(`/search?workspace=${r.workspace}&q=deploy`)).status, 401);
    // Escopos.
    assert.equal(hits((await r.search(r.ana, 'deploy', '&scope=channels')).text), 2);
    assert.equal(hits((await r.search(r.ana, 'deploy', '&scope=direct')).text), 0);
    assert.equal((await r.search(r.ana, 'deploy', '&scope=tudo')).status, 400);
    // Sem resultado.
    assert.match((await r.search(r.ana, 'inexistente')).text, /Nenhum resultado para/);
    // Um membro removido perde a busca na hora.
    await h.db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [r.workspace, r.beto.id]);
    const gone = await r.search(r.beto, 'deploy');
    assert.notEqual(gone.status, 200);
    assert.doesNotMatch(gone.text, /Plano de Deploy/);
  } finally { await h.close(); }
});

test('conversas diretas: só os dois participantes; convidado e terceiros não veem nem contam', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    assert.equal((await h.post(`/direct/start?workspace=${r.workspace}`, { peer: r.beto.id }, r.ana.cookie)).status, 303);
    const { rows: [{ id: conversation }] } = await h.db.query<{ id: string }>('SELECT id FROM direct_conversation');
    assert.equal((await h.post(`/direct/send?workspace=${r.workspace}`, { conversation, body: 'senha-fictícia-tango combinada' }, r.ana.cookie)).status, 303);
    await r.send(r.carla, 'tango no canal público');
    for (const who of [r.ana, r.beto]) {
      const found = await r.search(who, 'tango');
      assert.equal(hits(found.text), 2);
      assert.match(found.text, /Conversa com (Ana|Beto)/);
      assert.match(found.text, new RegExp(`href="/direct\\?workspace=${r.workspace}&amp;conversation=${conversation}#m-direct-\\d+"`));
      assert.equal(hits((await r.search(who, 'tango', '&scope=direct')).text), 1);
    }
    for (const who of [r.carla, r.gui]) {
      const found = await r.search(who, 'tango');
      assert.equal(hits(found.text), 1, 'só o canal');
      assert.doesNotMatch(found.text, /senha-fictícia|Conversa com/);
      assert.equal(hits((await r.search(who, 'tango', '&scope=direct')).text), 0);
    }
    // Quem deixa de ser do workspace não lê mais a conversa; a conta de fora nunca leu.
    assert.equal(hits((await r.search(r.fora, 'tango', '', r.other)).text), 0);
    await h.db.query('DELETE FROM membership WHERE workspace_id=$1 AND account_id=$2', [r.workspace, r.beto.id]);
    assert.equal(hits((await r.search(r.ana, 'tango', '&scope=direct')).text), 0, 'sem a outra ponta ativa a conversa não é lida');
  } finally { await h.close(); }
});

test('apagadas e editadas nunca vazam; conta removida aparece como Conta removida', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const gone = await r.send(r.ana, 'texto apagado zebra');
    const edited = await r.send(r.beto, 'versão antiga zebra');
    assert.equal(hits((await r.search(r.carla, 'zebra')).text), 2);
    assert.equal((await h.post(`/messages/delete?workspace=${r.workspace}`, { kind: 'channel', id: gone }, r.ana.cookie)).status, 303);
    assert.equal((await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id: edited, body: 'versão nova girafa' }, r.beto.cookie)).status, 303);
    const after = await r.search(r.carla, 'zebra');
    assert.equal(hits(after.text), 0);
    assert.equal(hits((await r.search(r.carla, 'girafa')).text), 1);
    // O marcador de apagada (um ponto) também não é encontrável por quem o procura.
    assert.equal(hits((await r.search(r.carla, '...')).text), 0);
    // Conta removida: o nome vem da própria linha anonimizada.
    await r.send(r.carla, 'relato sobre hipopótamo');
    await h.db.query("UPDATE account SET name='Conta removida', removed_at=now() WHERE id=$1", [r.carla.id]);
    const found = await r.search(r.ana, 'hipopótamo');
    assert.equal(hits(found.text), 1);
    assert.match(found.text, /<strong>Conta removida<\/strong>/);
    assert.doesNotMatch(found.text, /Carla/);
  } finally { await h.close(); }
});

test('paginação: cursor composto sem repetir nem pular, mesmo com datas iguais entre tipos', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const parent = await r.send(r.ana, 'raiz da paginação');
    await h.post(`/direct/start?workspace=${r.workspace}`, { peer: r.beto.id }, r.ana.cookie);
    const { rows: [{ id: conversation }] } = await h.db.query<{ id: string }>('SELECT id FROM direct_conversation');
    // 60 mensagens com a MESMA data nos três tipos (desempate por tipo e id).
    await h.db.query("INSERT INTO message (channel_id, author_id, body, created_at) SELECT $1, $2, 'abacaxi canal ' || n, timestamptz '2026-12-01 10:00:00.123456+00' FROM generate_series(1, 25) n", [r.channel, r.ana.id]);
    await h.db.query("INSERT INTO channel_reply (parent_id, author_id, body, created_at) SELECT $1, $2, 'abacaxi resposta ' || n, timestamptz '2026-12-01 10:00:00.123456+00' FROM generate_series(1, 20) n", [parent, r.ana.id]);
    await h.db.query("INSERT INTO direct_message (conversation_id, author_id, body, created_at) SELECT $1, $2, 'abacaxi conversa ' || n, timestamptz '2026-12-01 10:00:00.123456+00' FROM generate_series(1, 15) n", [conversation, r.ana.id]);
    const seen: string[] = [];
    let extra = '';
    let pages = 0;
    for (;;) {
      const page = await r.search(r.ana, 'abacaxi', extra);
      assert.equal(page.status, 200);
      const links = [...page.text.matchAll(/href="([^"]+#m-(?:channel|thread|direct)-\d+)"/g)].map(match => match[1]);
      assert.equal(links.length, hits(page.text));
      seen.push(...links);
      pages++;
      const next = page.text.match(/href="[^"]*&amp;before=([^"]+)">Resultados mais antigos/)?.[1];
      if (!next) break;
      assert(links.length === 20, 'só a última página é curta');
      extra = `&before=${next}`;
    }
    assert.equal(pages, 3);
    assert.equal(seen.length, 60);
    assert.equal(new Set(seen).size, 60, 'sem repetição');
    assert.equal((await r.search(r.ana, 'abacaxi', '&before=lixo')).status, 400);
    // Uma resposta fora das 50 últimas da thread abre a página de arquivo (before) que a contém.
    await h.db.query("INSERT INTO channel_reply (parent_id, author_id, body) SELECT $1, $2, 'enchimento ' || n FROM generate_series(1, 60) n", [parent, r.ana.id]);
    const { rows: [{ id: oldest }] } = await h.db.query<{ id: string }>('SELECT min(id)::text AS id FROM channel_reply');
    const found = await r.search(r.ana, 'abacaxi resposta 1', '&scope=channels');
    const link = found.text.match(/href="([^"]*threads[^"]*)"/g)?.find(item => item.includes(`before=${Number(oldest) + 1}`));
    assert(link, 'link com before para a resposta antiga');
  } finally { await h.close(); }
});

test('curinga literal, termo curto, método e limite de taxa por conta', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    await r.send(r.ana, 'Meta de 100% concluída');
    await r.send(r.ana, 'Meta de 1000 itens');
    await r.send(r.ana, 'snake_case e snakeXcase');
    assert.equal(hits((await r.search(r.ana, '100%')).text), 1);
    assert.equal(hits((await r.search(r.ana, 'snake_case')).text), 1);
    assert.equal(hits((await r.search(r.ana, 'meta de 1%')).text), 0);
    for (const q of ['ab', '  ', 'x'.repeat(81)]) {
      const response = await r.search(r.ana, q);
      assert.equal(response.status, 400, JSON.stringify(q));
      assert.match(response.text, /role="alert"/);
    }
    assert.equal((await h.get(`/search?workspace=${r.workspace}&q=a%00bc`, r.ana.cookie)).status, 400);
    assert.equal((await h.get(`/search?workspace=${r.workspace}`, r.ana.cookie)).status, 200, 'sem termo só mostra o formulário');
    assert.equal((await h.post(`/search?workspace=${r.workspace}`, { q: 'meta' }, r.ana.cookie)).status, 404);
    // A taxa é por conta: Beto não é afetado pelas buscas de Ana. As recusas (400) não gastam a cota.
    let blocked: Awaited<ReturnType<typeof r.search>> | undefined;
    for (let index = 0; index < 40 && !blocked; index++) {
      const response = await r.search(r.ana, 'meta');
      if (response.status === 429) blocked = response;
    }
    assert(blocked, 'o limite por minuto precisa responder 429');
    assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal((await r.search(r.beto, 'meta')).status, 200);
  } finally { await h.close(); }
});

test('mine: o fluxo diz só à própria conexão que a mensagem é dela, e a raiz editada na thread volta para a thread', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    const r = await room(h);
    const read = async (cookie: string) => {
      const page = await (await h.get(`/?workspace=${r.workspace}&channel=${r.channel}`, cookie)).text();
      const url = page.match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
      const response = await h.get(url, cookie, true);
      assert.equal(response.status, 200);
      const decoder = new TextDecoder();
      const body = response.body!.getReader();
      let text = '';
      void (async () => { for (;;) { const { value, done } = await body.read(); if (done) return; text += decoder.decode(value); } })().catch(() => {});
      return { get text() { return text; } };
    };
    const own = await read(r.ana.cookie);
    const other = await read(r.beto.cookie);
    const id = await r.send(r.ana, 'minha mensagem ao vivo');
    for (let index = 0; index < 100 && !(own.text.includes('minha mensagem') && other.text.includes('minha mensagem')); index++) await new Promise(done => setTimeout(done, 50));
    assert.match(own.text, /"mine":true/);
    assert.match(other.text, /"mine":false/);
    assert.doesNotMatch(own.text + other.text, /author_id/);
    // Raiz editada e apagada pela página da thread voltam para a thread (e só com o formulário da raiz).
    const threadUrl = `/threads?workspace=${r.workspace}&channel=${r.channel}&message=${id}`;
    assert.match(await (await h.get(threadUrl, r.ana.cookie)).text(), /name="from" value="thread"/);
    const edit = await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id, body: 'editada na thread', from: 'thread' }, r.ana.cookie);
    assert.equal(edit.headers.get('location'), threadUrl);
    const away = await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id, body: 'editada no canal' }, r.ana.cookie);
    assert.match(away.headers.get('location') ?? '', /^\/\?channel=/);
    const erase = await h.post(`/messages/delete?workspace=${r.workspace}`, { kind: 'channel', id, from: 'thread' }, r.ana.cookie);
    assert.equal(erase.headers.get('location'), threadUrl);
    // Um valor forjado em "from" por quem não é o autor não redireciona nem altera nada.
    assert.equal((await h.post(`/messages/edit?workspace=${r.workspace}`, { kind: 'channel', id, body: 'x', from: 'thread' }, r.beto.cookie)).status, 404);
  } finally { await h.close(); }
});

test('migração 1037: índices trigram parciais sobre as três tabelas', { timeout: 60000 }, async () => {
  const h = await harness();
  try {
    assert.equal((await h.db.query('SELECT 1 FROM talkbyte_migration WHERE version=1037')).rows.length, 1);
    const { rows } = await h.db.query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('message_body_trgm','channel_reply_body_trgm','direct_message_body_trgm') ORDER BY indexname");
    assert.equal(rows.length, 3);
    for (const row of rows) assert.match(row.indexdef, /USING gin \(body gin_trgm_ops\) WHERE \(deleted_at IS NULL\)/);
  } finally { await h.close(); }
});
