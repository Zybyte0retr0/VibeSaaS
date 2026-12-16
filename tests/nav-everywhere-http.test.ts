import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Contas sintéticas. A navegação nova do workspace vale também para DM, thread e sala de comunidade.
test('navegação compartilhada em Mensagens diretas, thread e comunidade, sem vazar workspace nas comunidades', { timeout: 60000 }, async () => {
  const db = await openDatabase();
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
  try {
    const response = await post('/register', { name: 'Ana', email: 'ana@example.test', age: '1', password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [access] } = await db.query<{ workspace_id: string }>('SELECT id AS workspace_id FROM workspace LIMIT 1');
    const query = `?workspace=${access.workspace_id}`;
    const common = (html: string) => {
      assert.match(html, /<nav class="top-nav" aria-label="Atalhos principais">/);
      assert.match(html, /<details class="tools" data-remember="talkbyte-tools"><summary>Mais ferramentas<\/summary>/);
      assert.match(html, /<small>Perfil<\/small>/);
      assert.match(html, /aria-label="Perfil e pessoas"/);
      assert.match(html, /class="gear" href="\/settings" aria-label="Configurações"/);
      assert.doesNotMatch(html, /Perfil e pessoas<\/small>/);
    };

    const direct = await (await get(`/direct${query}`, cookie)).text();
    common(direct);
    assert.match(direct, /href="\/direct\?workspace=[0-9a-f-]{36}" title="Mensagens diretas" aria-current="page"/);
    assert.equal((direct.match(/aria-current="page"[^>]*>(?:<svg[\s\S]*?<\/svg>)?<span class="label"/g) ?? []).length, 1);
    assert.match(direct, /<a href="\/workspaces">(?:<svg[\s\S]*?<\/svg>)?Workspaces<\/a>/);

    const channel = (await db.query<{ id: string }>('SELECT id FROM channel LIMIT 1')).rows[0].id;
    await post(`/messages?workspace=${access.workspace_id}`, { channel, body: 'Mensagem sintética' }, cookie);
    const parent = (await db.query<{ id: string }>('SELECT id FROM message LIMIT 1')).rows[0].id;
    const thread = await (await get(`/threads${query}&channel=${channel}&message=${parent}`, cookie)).text();
    common(thread);
    assert.doesNotMatch(thread, /top-nav[\s\S]{0,400}aria-current="page"[^>]*title/);
    assert.match(thread, /Voltar ao canal/);

    // Comunidade: sem Mensagens diretas, sem lista de workspaces, só destinos que não leem workspace.
    const created = await post('/communities', { name: 'Dev com SI', topic: 'SI e AGI', language: 'geral', locale: 'português',
      description: 'Superinteligência, AGI e programação', visibility: 'public' }, cookie);
    const room = await (await get(created.headers.get('location')!, cookie)).text();
    common(room);
    assert.match(room, /title="Comunidades" aria-current="page"/);
    assert.doesNotMatch(room, /Mensagens diretas|Aceitar convite|href="\/workspaces"|Abrir |Dispositivos|Remote Control|Gerenciar acesso|workspace=/);
    const tools = room.match(/<summary>Mais ferramentas<\/summary>([\s\S]*?)<\/details>/)![1];
    assert.deepEqual([...tools.matchAll(/href="([^"]+)"/g)].map(match => match[1]), ['/community-blocks', '/feed', '/']);
    assert.match(room, /class="drawer-open"/);

    // Telas centrais: mesma barra, Comunidades marcada, ferramentas sem dados de workspace.
    const base = new URL(created.headers.get('location')!, origin).pathname.replace(/\/rooms\/.*$/, '');
    for (const path of ['/communities', `${base}/members`, `${base}/moderation`, '/community-blocks']) {
      const html = await (await get(path, cookie)).text();
      assert.match(html, /<nav class="top-nav" aria-label="Atalhos principais">/, path);
      assert.match(html, /title="Comunidades" aria-current="page"/, path);
      assert.doesNotMatch(html, /Mensagens diretas|Voltar ao workspace|href="\/workspaces"|Dispositivos|workspace=/, path);
      const items = html.match(/<summary>Mais ferramentas<\/summary>([\s\S]*?)<\/details>/)![1];
      assert.deepEqual([...items.matchAll(/href="([^"]+)"/g)].map(match => match[1]), ['/community-blocks', '/feed', '/'], path);
    }

    // Lateral das mensagens diretas: botões secundários e mensagem vazia com recuo próprio.
    assert.match(direct, /<button class="secondary">Buscar<\/button>/);
    assert.match(direct, /<p class="side-empty">Nenhum membro disponível\.<\/p>/);
    assert.match(direct, /<span class="name">Ana<\/span><small>Perfil<\/small>/);
    assert.match(direct, /title="Perfil e pessoas · Ana"/);
  } finally {
    server.close();
    await db.close();
  }
});
