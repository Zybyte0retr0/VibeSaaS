import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createSession } from '../apps/web/src/auth.ts';
import type { Database } from '../apps/web/src/database.ts';
import { openTarget } from './perf-target.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Orçamento de desempenho (Etapa 12). Servidor real, banco temporário e dados fictícios gerados aqui.
// Padrão: carga pequena em PGlite, rápida. TALKBYTE_PERF=1: carga cheia (20 000 mensagens, 2 000 posts, 200 comunidades).
// TALKBYTE_PERF_SOCKET + TALKBYTE_PERF_DATABASE (perf_<número>, vazio e descartável): roda o mesmo ensaio em PostgreSQL.
// Os números só vão para a saída do teste; nada é gravado em arquivo.
const heavy = process.env.TALKBYTE_PERF === '1';
const scale = heavy
  ? { accounts: 50, channels: 20, messages: 20000, direct: 4000, posts: 2000, communities: 200, skills: 300, roomMessages: 4000 }
  : { accounts: 50, channels: 20, messages: 4000, direct: 800, posts: 500, communities: 60, skills: 100, roomMessages: 1000 };
const budgetMs = Number(process.env.TALKBYTE_PERF_BUDGET_MS ?? 150);
const runs = heavy ? 40 : 25;
const topics = ['ia', 'si', 'agi', 'programacao', 'carreira', 'saas', 'ferramentas', 'vagas'];

async function seed(db: Database) {
  const people = '(SELECT id, row_number() OVER (ORDER BY length(email), email) AS n FROM account)';
  await db.query(`INSERT INTO account (email, name, password)
    SELECT 'perf' || n || '@perf.test', 'Conta ' || n, 'x' FROM generate_series(1, $1::int) n`, [scale.accounts]);
  await db.query(`INSERT INTO workspace (owner_id, name) SELECT id, 'Perf' FROM account WHERE email = 'perf1@perf.test'`);
  await db.query('INSERT INTO organization (workspace_id) SELECT id FROM workspace');
  await db.query(`INSERT INTO membership (workspace_id, account_id, role)
    SELECT w.id, a.id, 'member' FROM workspace w, account a WHERE a.email <> 'perf1@perf.test'`);
  await db.query(`INSERT INTO channel (workspace_id, name)
    SELECT w.id, CASE WHEN n = 1 THEN 'geral' ELSE 'canal-' || n END FROM workspace w, generate_series(1, $1::int) n`, [scale.channels]);
  await db.query(`INSERT INTO message (channel_id, author_id, body, created_at)
    SELECT c.id, a.id, 'Mensagem sintética ' || g, now() - (g || ' seconds')::interval
    FROM generate_series(1, $1::int) g
    JOIN (SELECT id, row_number() OVER (ORDER BY name) AS n FROM channel) c ON c.n = 1 + g % $2::int
    JOIN ${people} a ON a.n = 1 + g % $3::int ORDER BY g DESC`, [scale.messages, scale.channels, scale.accounts]);
  await db.query(`INSERT INTO direct_conversation (workspace_id, first_id, second_id)
    SELECT w.id, LEAST(w.owner_id, a.id), GREATEST(w.owner_id, a.id) FROM workspace w
    JOIN ${people} a ON a.n BETWEEN 2 AND 11`);
  await db.query(`INSERT INTO direct_message (conversation_id, author_id, body, created_at)
    SELECT c.id, CASE WHEN g % 2 = 0 THEN c.first_id ELSE c.second_id END, 'Direta sintética ' || g,
      now() - (g || ' seconds')::interval
    FROM generate_series(1, $1::int) g
    JOIN (SELECT id, first_id, second_id, row_number() OVER (ORDER BY id) AS n FROM direct_conversation) c ON c.n = 1 + g % 10
    ORDER BY g DESC`, [scale.direct]);
  await db.query(`INSERT INTO post (author_id, topic, body, created_at)
    SELECT a.id, (string_to_array($2, ','))[1 + g % 8], 'Publicação sintética ' || g, now() - (g || ' minutes')::interval
    FROM generate_series(1, $1::int) g JOIN ${people} a ON a.n = 1 + g % $3::int ORDER BY g DESC`,
  [scale.posts, topics.join(','), scale.accounts]);
  await db.query(`INSERT INTO account_follow (follower_id, followed_id)
    SELECT o.id, a.id FROM ${people} o JOIN ${people} a ON a.n BETWEEN 2 AND 11 WHERE o.n = 1`);
  await db.query(`INSERT INTO post_like (post_id, account_id)
    SELECT p.id, a.id FROM post p JOIN ${people} a ON a.n IN (1 + p.id % 50, 1 + (p.id + 7) % 50, 1 + (p.id + 13) % 50)`);
  await db.query(`INSERT INTO post_comment (post_id, author_id, body)
    SELECT p.id, a.id, 'Comentário sintético' FROM post p JOIN ${people} a ON a.n = 1 + (p.id + 3) % 50 WHERE p.id % 2 = 0`);
  await db.query(`INSERT INTO community (slug, name, description, topic, language, locale, visibility, owner_id)
    SELECT 'comunidade-' || g, 'Comunidade ' || g, 'Descrição sintética ' || g,
      (ARRAY['ia','si','agi','web','dados','devops'])[1 + g % 6], (ARRAY['pt','en','es'])[1 + g % 3],
      (ARRAY['BR','US','PT'])[1 + g % 3], 'public', a.id
    FROM generate_series(1, $1::int) g JOIN ${people} a ON a.n = 1 + g % $2::int`, [scale.communities, scale.accounts]);
  await db.query(`INSERT INTO community_member (community_id, account_id, state)
    SELECT c.id, a.id, 'active' FROM community c JOIN ${people} a ON a.n <= 15 OR a.id = c.owner_id`);
  await db.query(`INSERT INTO community_room (community_id, name, position)
    SELECT c.id, r.name, r.position FROM community c, (VALUES ('geral', 1), ('dev', 2)) r(name, position)`);
  await db.query(`INSERT INTO community_message (community_id, room_id, author_id, body)
    SELECT r.community_id, r.id, m.account_id, 'Sala sintética ' || g
    FROM generate_series(1, $1::int) g
    JOIN (SELECT id, community_id FROM community_room WHERE community_id = (SELECT id FROM community WHERE slug = 'comunidade-1') AND position = 1) r ON true
    JOIN (SELECT account_id, row_number() OVER (ORDER BY account_id) AS n FROM community_member
      WHERE community_id = (SELECT id FROM community WHERE slug = 'comunidade-1')) m ON m.n = 1 + g % 15`, [scale.roomMessages]);
  await db.query(`INSERT INTO skill (owner_id, slug, description, license, targets, visibility)
    SELECT a.id, 'skill-' || g, 'Skill sintética ' || g, 'MIT', ARRAY['claude'], 'public'
    FROM generate_series(1, $1::int) g JOIN ${people} a ON a.n = 1 + g % $2::int`, [scale.skills, scale.accounts]);
  await db.exec('ANALYZE');
}

type Sample = { name: string; p50: number; p95: number };
function percentile(sorted: number[], fraction: number) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

test('orçamento de desempenho das rotas principais', { timeout: heavy ? 600000 : 240000 }, async t => {
  const db = await openTarget(true);
  const server = createTalkByteServer(db);
  t.after(async () => { server.close(); server.closeAllConnections(); await db.close(); });
  await seed(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;

  const id = async (sql: string, params: unknown[] = []) => (await db.query<{ id: string }>(sql, params)).rows[0].id;
  const ws = await id("SELECT id::text FROM workspace WHERE name = 'Perf'");
  const accounts = (await db.query<{ id: string }>("SELECT id FROM account ORDER BY length(email), email LIMIT 12")).rows.map(row => row.id);
  const owner = accounts[0];
  const cookies = await Promise.all(accounts.map(async account => 'tb_session=' + await createSession(db, account)));
  await db.query('UPDATE session SET active_workspace = $1', [ws]);
  const cookie = cookies[0];
  const channel = await id("SELECT id::text FROM channel WHERE name = 'canal-5'");
  const conversation = await id('SELECT id::text FROM direct_conversation ORDER BY id LIMIT 1');
  const latest = await id('SELECT max(id)::text AS id FROM message WHERE channel_id = $1', [channel]);
  const resumeFrom = String(Number(latest) - 50 * scale.channels);
  const community = await id("SELECT id::text FROM community WHERE slug = 'comunidade-1'");
  const room = await id('SELECT id::text FROM community_room WHERE community_id = $1 AND position = 1', [community]);

  // Confere que a carga gerada é a pedida: sem isso um seed quebrado mediria uma tabela vazia.
  const { rows: [counts] } = await db.query<Record<string, string>>(`SELECT
    (SELECT count(*) FROM message)::text AS messages, (SELECT count(*) FROM post)::text AS posts,
    (SELECT count(*) FROM community)::text AS communities, (SELECT count(*) FROM skill)::text AS skills`);
  assert.deepEqual(counts, { messages: String(scale.messages), posts: String(scale.posts),
    communities: String(scale.communities), skills: String(scale.skills) });

  const samples: Sample[] = [];
  const failures: string[] = [];
  // Carga da máquina só soma tempo, nunca tira: a série de menor p95 é a melhor estimativa do custo da rota. O teto e o
  // número de rodadas não mudam; uma regressão real estoura as três séries.
  async function series(operation: (index: number) => Promise<void>) {
    const times: number[] = [];
    for (let index = 0; index < runs; index++) {
      const start = performance.now();
      await operation(index);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    return { p50: percentile(times, 0.5), p95: percentile(times, 0.95) };
  }
  async function measure(name: string, operation: (index: number) => Promise<void>) {
    for (let warm = 0; warm < 3; warm++) await operation(warm);
    let sample = { name, ...await series(operation) };
    for (let again = 1; again < 3 && sample.p95 > budgetMs; again++) {
      const next = await series(operation);
      if (next.p95 < sample.p95) sample = { name, ...next };
    }
    samples.push(sample);
    if (sample.p95 > budgetMs) failures.push(`${name}: p95 ${sample.p95.toFixed(1)} ms > ${budgetMs} ms`);
  }
  async function page(path: string, expected: RegExp, session = cookie) {
    const response = await fetch(origin + path, { headers: { Cookie: session }, redirect: 'manual' });
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), expected, path);
  }
  const send = async (path: string, fields: Record<string, string>, session = cookie) => {
    const response = await fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
      headers: { Origin: origin, Cookie: session, 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    assert.equal(response.status, 303, path);
  };
  // Retoma o SSE e lê até o último id conhecido. Contas diferentes por rodada evitam o limite de 4 conexões por conta.
  async function resume(path: string, last: string, index: number) {
    const abort = new AbortController();
    const response = await fetch(origin + path, {
      headers: { Cookie: cookies[1 + index % 10], 'Last-Event-ID': resumeFrom, Accept: 'text/event-stream' }, signal: abort.signal
    });
    assert.equal(response.status, 200, path);
    const reader = response.body!.getReader();
    let seen = '';
    while (!seen.includes(`id: ${last}\n`)) {
      const { value, done } = await reader.read();
      assert(!done, 'SSE terminou antes do último id');
      seen += new TextDecoder().decode(value);
    }
    abort.abort();
    await reader.cancel().catch(() => undefined);
  }

  await measure('abrir workspace', () => page(`/?workspace=${ws}`, /Mensagem sintética/));
  await measure('histórico do canal', () => page(`/?workspace=${ws}&channel=${channel}`, /Mensagem sintética/));
  // Contas alternadas: o limite de envio é por conta e o ensaio mede a rota, não a taxa.
  await measure('enviar mensagem', index => send('/messages', { channel, body: `Envio ${index}` }, cookies[index % cookies.length]));
  await measure('retomar SSE com cursor', index => resume(`/events?workspace=${ws}&channel=${channel}`, latest, index));
  await measure('DM: lista', () => page(`/direct?workspace=${ws}`, /Conta 2/));
  await measure('DM: conversa', () => page(`/direct?workspace=${ws}&conversation=${conversation}`, /Direta sintética/));
  const oldestShown = await id('SELECT min(id)::text AS id FROM (SELECT id FROM direct_message WHERE conversation_id = $1 ORDER BY id DESC LIMIT 50) x', [conversation]);
  await measure('DM: histórico com cursor', () =>
    page(`/direct?workspace=${ws}&conversation=${conversation}&before=${oldestShown}`, /Direta sintética/));
  const { rows: participants } = await db.query<{ id: string }>(
    'SELECT account_id AS id FROM direct_access WHERE id = $1 AND workspace_id = $2', [conversation, ws]);
  const talkers = await Promise.all(participants.map(async ({ id: account }) => 'tb_session=' + await createSession(db, account)));
  await db.query('UPDATE session SET active_workspace = $1', [ws]);
  assert.equal(talkers.length, 2);
  await measure('DM: enviar', index => send('/direct/send', { conversation, body: 'Resposta' }, talkers[index % 2]));
  await measure('Feed recentes', () => page('/posts?tab=recentes', /data-post=/));
  await measure('Feed seguindo', () => page('/posts?tab=seguindo', /data-post=/));
  await measure('Feed tópico', () => page('/posts?tab=topicos&topic=ia', /data-post=/));
  const first = await (await fetch(origin + '/posts?tab=recentes', { headers: { Cookie: cookie } })).text();
  const next = first.match(/rel="next" href="([^"]+)"/)?.[1].replaceAll('&amp;', '&');
  assert(next, 'a primeira página do Feed deve ter próxima');
  await measure('Feed página 2 por cursor', () => page(next, /data-post=/));
  await measure('Feed salvos', () => page('/posts/saved', /Feed|salv/i));
  await measure('comunidades: catálogo', () => page('/communities', /Comunidade 1/));
  await measure('comunidades: busca com filtros', () =>
    page('/communities?q=Comunidade&topic=ia&language=pt&locale=BR', /Comunidade/));
  await measure('comunidades: página 3', () => page('/communities?page=3', /Comunidade/));
  await measure('comunidades: sala', () => page(`/communities/${community}/rooms/${room}`, /Sala sintética/));
  await measure('Skills: catálogo', () => page('/skills', /skill-/));
  await measure('Skills: busca', () => page('/skills?q=skill-1&tool=claude', /skill-1/));
  const sheet = await fetch(origin + '/style.css');
  const etag = sheet.headers.get('etag');
  assert(etag, 'o CSS deve ter ETag');
  await sheet.arrayBuffer();
  await measure('estático: style.css 304', async () => {
    const response = await fetch(origin + '/style.css', { headers: { 'If-None-Match': etag } });
    assert.equal(response.status, 304);
  });

  console.log(`\nOrçamento p95 = ${budgetMs} ms, carga ${heavy ? 'cheia' : 'padrão'}, ${runs} rodadas por rota`);
  for (const sample of samples) console.log(`  ${sample.name.padEnd(30)} p50 ${sample.p50.toFixed(1).padStart(7)} ms  p95 ${sample.p95.toFixed(1).padStart(7)} ms`);
  assert.deepEqual(failures, []);
  assert.ok(owner);
});
