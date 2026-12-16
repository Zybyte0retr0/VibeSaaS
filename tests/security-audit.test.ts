import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { diffVersions, type SkillFile } from '../apps/web/src/skills.ts';

// Regressões da auditoria de segurança da Etapa 12 (docs/SECURITY_AUDIT.md). Contas sintéticas.
async function harness(publicOrigin?: string) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, publicOrigin);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const origin = publicOrigin ?? base;
  const post = (path: string, fields: Record<string, string | string[]>, cookie = '') => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of Array.isArray(value) ? value : [value]) body.append(key, item);
    return fetch(base + path, { method: 'POST', body, redirect: 'manual',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
  };
  const get = (path: string, cookie = '') => fetch(base + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  async function register(name: string) {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    return response.headers.get('set-cookie')!.split(';')[0];
  }
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, get, register, close };
}

test('um workspace por conta tem teto: a criação em série para no 20º (429)', { timeout: 90000 }, async () => {
  const { post, register, close } = await harness();
  try {
    const owner = await register('Dona');
    let created = 0;
    let refused = 0;
    for (let index = 0; index < 24; index++) {
      const response = await post('/workspaces/create', { name: `Espaço ${index}` }, owner);
      if (response.status === 303) created++;
      else { assert.equal(response.status, 429); refused++; }
    }
    // O workspace do cadastro conta: 19 novos somam 20.
    assert.equal(created, 19);
    assert.equal(refused, 5);
  } finally { await close(); }
});

test('pedidos de entrada: entrar e sair em laço não burla o limite por hora', { timeout: 90000 }, async () => {
  const { post, register, close } = await harness();
  try {
    const owner = await register('Dono');
    const guest = await register('Visita');
    const created = await post('/communities', { name: 'Com aprovação', topic: 't', language: 'l', locale: 'p', description: '', visibility: 'approval' }, owner);
    const community = created.headers.get('location')!;
    let accepted = 0;
    let refused = 0;
    for (let index = 0; index < 14; index++) {
      const joined = await post(community + '/join', {}, guest);
      if (joined.status === 303) accepted++;
      else { assert.equal(joined.status, 429); refused++; }
      await post(community + '/leave', {}, guest);
    }
    assert.equal(accepted, 10);
    assert.equal(refused, 4);
  } finally { await close(); }
});

test('entradas em comunidades públicas em laço também têm teto por hora', { timeout: 90000 }, async () => {
  const { post, register, close } = await harness();
  try {
    const owner = await register('Dono');
    const guest = await register('Visita');
    const created = await post('/communities', { name: 'Aberta', topic: 't', language: 'l', locale: 'p', description: '', visibility: 'public' }, owner);
    const community = created.headers.get('location')!;
    let accepted = 0;
    for (let index = 0; index < 34; index++) {
      if ((await post(community + '/join', {}, guest)).status === 303) accepted++;
      await post(community + '/leave', {}, guest);
    }
    assert.equal(accepted, 30);
  } finally { await close(); }
});

test('a comparação de versões divide um orçamento de células e não trava o servidor', () => {
  const lines = (prefix: string) => Array.from({ length: 2000 }, (_, index) => prefix + index).join('\n');
  const files = (prefix: string, hash: string): SkillFile[] => Array.from({ length: 20 }, (_, index) =>
    ({ path: `f${index}.md`, content: lines(prefix), size: 1, sha256: hash + index }));
  const diffs = diffVersions(files('a', 'x'), files('b', 'y'));
  assert.equal(diffs.length, 20);
  assert.ok(diffs.filter(item => !item.tooLarge).length <= 2, 'no máximo ~8M células por comparação');
  assert.ok(diffs.filter(item => item.tooLarge).length >= 18);
  // Arquivos pequenos continuam comparados linha a linha.
  const small = diffVersions([{ path: 'SKILL.md', content: 'a\nb', size: 3, sha256: '1' }], [{ path: 'SKILL.md', content: 'a\nc', size: 3, sha256: '2' }]);
  assert.equal(small[0].tooLarge, false);
  assert.deepEqual(small[0].lines.map(line => line.kind), [' ', '-', '+']);
});

test('páginas de skill de outra pessoa avisam que o texto são instruções para a IA', { timeout: 60000 }, async () => {
  const { post, get, register, close } = await harness();
  try {
    const author = await register('Autora');
    const reader = await register('Leitor');
    const markdown = '---\nname: revisor\ndescription: Resumo\n---\nCorpo\n';
    const created = await post('/skills', { license: 'MIT', target: ['claude'], visibility: 'public', skill_md: markdown }, author);
    const skill = created.headers.get('location')!;
    const warning = /instruções para a IA/;
    assert.match(await (await get(skill, reader)).text(), warning);
    assert.match(await (await get(skill + '/v/1', reader)).text(), warning);
  } finally { await close(); }
});

test('com origem pública https o servidor envia HSTS; em http não', { timeout: 60000 }, async () => {
  const secure = await harness('https://talkbyte.example.test');
  try {
    assert.match((await secure.get('/login')).headers.get('strict-transport-security') ?? '', /^max-age=\d+/);
  } finally { await secure.close(); }
  const plain = await harness();
  try {
    assert.equal((await plain.get('/login')).headers.get('strict-transport-security'), null);
  } finally { await plain.close(); }
});

test('um endereço (slug) em formato de UUID não sequestra o link de outra comunidade', { timeout: 60000 }, async () => {
  const { post, get, register, close } = await harness();
  try {
    const owner = await register('Dona');
    const squatter = await register('Intruso');
    const victim = (await post('/communities', { name: 'Comunidade legítima', topic: 't', language: 'l', locale: 'p', description: 'a verdadeira', visibility: 'public' }, owner))
      .headers.get('location')!;
    const id = victim.split('/').at(-1)!;
    // O intruso registra, como endereço, o UUID da comunidade alheia.
    await post('/communities', { name: 'Isca', slug: id, topic: 't', language: 'l', locale: 'p', description: 'a isca', visibility: 'public' }, squatter);
    // Uma atualização move a linha da vítima para depois da isca na ordem física da tabela.
    for (const visibility of ['approval', 'public']) assert.equal((await post(victim + '/visibility', { visibility }, owner)).status, 303);
    for (let attempt = 0; attempt < 3; attempt++) {
      const page = await (await get(victim, owner)).text();
      assert.match(page, /Comunidade legítima/);
      const joinPage = await (await get(victim, squatter)).text();
      assert.doesNotMatch(joinPage, /a isca/, 'o link por id nunca abre a comunidade que só tem esse texto como endereço');
    }
    const other = await register('Outra');
    const view = await (await get(victim, other)).text();
    assert.match(view, /a verdadeira/);
    assert.doesNotMatch(view, /a isca/);
    // E o POST de entrada pelo link por id entra na comunidade certa.
    assert.equal((await post(victim + '/join', {}, other)).status, 303);
    const { rows } = await (async () => { const r = await get(victim + '/members', other); return { rows: [r.status] }; })();
    assert.deepEqual(rows, [200]);
  } finally { await close(); }
});
