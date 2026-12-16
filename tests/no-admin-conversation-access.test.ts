import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor, seedLifecycle } from './lifecycle-seed.ts';

// LGPD seção 5: a CEZBYTE não lê conversas e não existe rota para isso. Estas provas travam essa afirmação da central de privacidade:
//  1. nenhuma rota do servidor tem nome de acesso administrativo e nenhum módulo de operação (incidentes, auditoria, fila LGPD) toca nas
//     tabelas de conversa;
//  2. um responsável de privacidade com 2FA ativa, que não é membro, recebe negativa em toda rota que mostraria uma conversa alheia.
const source = (name: string) => readFileSync(new URL(`../apps/web/src/${name}`, import.meta.url), 'utf8');
const conversationTables = /\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:message|channel_reply|direct_message|direct_conversation|community_message|agent_job|agent_job_event|remote_session_event|post_comment)\b/i;

test('nenhuma rota de acesso administrativo a conversas existe', () => {
  // Literais de rota ('/x') e regexes de rota (path.match(/^\/x$/)) do servidor; a matriz de rotas garante que não há outra forma de rotear.
  const server = source('server.ts');
  const routes = [...new Set([...server.matchAll(/'(\/[^']*)'/g)].map(match => match[1]).concat([...server.matchAll(/\.match\((\/\^[^\n]*?\$\/)\)/g)].map(match => match[1])))];
  const suspicious = routes.filter(route => /admin|operator|staff|support|impersonat|sudo|break-?glass|override|godmode|conversation-?access|read-?as/i.test(route));
  assert.deepEqual(suspicious, [], 'rota com nome de acesso administrativo');
  // As únicas rotas que lidam com conversa exigem o contexto do próprio workspace, DM ou comunidade (matriz de rotas cobre as outras contas).
  const conversational = routes.filter(route => /\/(?:messages|direct|threads|search|rooms|typing)\b/.test(route));
  assert.ok(conversational.length >= 8, 'as rotas de conversa foram encontradas');
  assert.ok(!routes.some(route => /\/settings\/privacy\/(?:queue|incidents|audit)\S*(?:messages|direct|thread|room|chat|conversa)/i.test(route)));
});

test('módulos de operação (incidentes, auditoria, fila LGPD) não leem tabelas de conversa', () => {
  for (const file of ['incidents.ts', 'incident-views.ts', 'incident-migration.ts', 'audit.ts', 'audit-views.ts', 'audit-migration.ts', 'privileged.ts']) {
    assert.doesNotMatch(source(file), conversationTables, file);
  }
  // A fila e as decisões de privacidade (privacy.ts) só podem tocar em tabelas de solicitação; a exceção é a contagem do próprio titular
  // em "Meus dados" (overview), que lê só COUNT da própria conta e nunca o texto.
  const privacy = source('privacy.ts');
  const operational = privacy.slice(privacy.indexOf('function needOfficer'), privacy.indexOf('// ---- Documentos legais'));
  assert.doesNotMatch(operational, conversationTables, 'fila e bloqueio de dados');
  const view = source('audit-migration.ts');
  for (const column of ['body', 'detail', 'prompt', 'content']) assert.doesNotMatch(view.slice(view.indexOf('CREATE VIEW')), new RegExp(`\\b${column}\\b`), `a view da trilha não projeta ${column}`);
});

test('responsável com 2FA que não é membro não alcança conversa alheia por nenhuma rota', { timeout: 120000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const seed = await seedLifecycle(db, 'noadm');
    await db.query("UPDATE community SET visibility = 'approval' WHERE id = $1", [seed.community]);
    const { rows: [room] } = await db.query<{ id: string }>('SELECT id FROM community_room WHERE community_id = $1 LIMIT 1', [seed.community]);
    const registered = await fetch(origin + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: 'Dan', email: 'dan@example.test', age: '1', password: 'test-only-passphrase', username: 'dan-dev' }) });
    const dan = registered.headers.getSetCookie()[0].split(';')[0];
    const { rows: [account] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email='dan@example.test'");
    process.env.TALKBYTE_PRIVACY_OFFICERS = account.id;
    await enableFactor(db, account.id);
    const ana = 'tb_session=' + seed.anaToken;
    const ws = `workspace=${seed.workspace}`;
    const paths = [
      `/?channel=${seed.channel}&${ws}`, `/threads?channel=${seed.channel}&message=${seed.message}&${ws}`, `/direct?conversation=${seed.conversation}&${ws}`, `/direct?${ws}`,
      `/search?q=sint%C3%A9tica&${ws}`, `/communities/${seed.community}`, `/communities/${seed.community}/rooms/${room.id}`, `/communities/${seed.community}/members`,
      `/communities/${seed.community}/moderation`, `/settings/privacy/queue`, '/settings/privacy', '/settings/privacy/audit', '/settings/privacy/incidents', '/dashboard', '/posts/saved'
    ];
    const probe = async (path: string, cookie: string) => {
      const response = await fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
      return { status: response.status, text: await response.text() };
    };
    // Controle positivo: quem é membro vê o conteúdo; assim a busca por "sintética" prova alguma coisa.
    const control = await probe(`/?channel=${seed.channel}&${ws}`, ana);
    assert.equal(control.status, 200);
    assert.match(control.text, /sintética/);
    for (const path of paths) {
      const { status, text } = await probe(path, dan);
      assert.ok(status < 500, `${path} respondeu ${status}`);
      assert.doesNotMatch(text, /mensagem sintética|resposta sintética|dm sintética|sala sintética/, `${path} mostrou conversa alheia`);
    }
    // Os endpoints de conversa respondem com negativa, não com a página.
    for (const path of paths.slice(0, 3).concat(paths.slice(6, 7))) assert.ok([302, 303, 403, 404].includes((await probe(path, dan)).status), path);
    // Escrever em canal alheio também é negado.
    const before = (await db.query('SELECT count(*)::int AS n FROM message')).rows[0].n;
    const write = await fetch(origin + `/messages?${ws}`, { method: 'POST', redirect: 'manual', headers: { Origin: origin, Cookie: dan, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ channel: seed.channel, body: 'intrusão' }) });
    assert.ok([403, 404].includes(write.status), String(write.status));
    assert.equal((await db.query('SELECT count(*)::int AS n FROM message')).rows[0].n, before);
    // A central informa isso a qualquer titular.
    const center = await probe('/settings/privacy', ana);
    assert.match(center.text, /Leitura de conversas pela CEZBYTE/);
    assert.match(center.text, /não existe no TalkByte tela, rota nem função/);
  } finally {
    delete process.env.TALKBYTE_PRIVACY_OFFICERS;
    server.closeAllConnections(); server.close(); await db.close();
  }
});
