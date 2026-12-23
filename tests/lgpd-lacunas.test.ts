import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { exportChunks, exportPlan, exportSections, portableSections } from '../apps/web/src/account-data.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { deletionOutcomes } from '../apps/web/src/deletion-outcomes.ts';
import { representativeSteps } from '../apps/web/src/representatives.ts';
import { hasSecret, labelsOf, maskPersonal, scanText } from '../apps/web/src/secret-scan.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// LGPD-102/103 (segredos e máscara), 039 (portabilidade com escopo), 037 (exceções da exclusão), 041 (representantes), 074/079/080 (conteúdo).
// Todos os valores abaixo são sintéticos e inválidos para uso real. Os que parecem chaves são montados em partes para não acionar o gitleaks.
const aws = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0In0', 'abcdefghijk'].join('.');

test('segredos sintéticos são detectados e dados pessoais válidos são mascarados', () => {
  const secrets = [
    '-----BEGIN RSA PRIVATE KEY-----', aws, 'ghp_' + 'a'.repeat(36), 'xoxb-1234567890-abcdef', 'sk-' + 'A1b2'.repeat(6),
    jwt, 'Authorization: Bearer ' + 'x'.repeat(30), 'postgres://app:segredo123@host/db', 'senha = hunter2xyz'
  ];
  for (const text of secrets) assert(hasSecret(scanText('veja ' + text + ' ok')), text);
  assert.deepEqual(scanText('texto comum sobre uma função e um token de design').filter(item => item.class === 'secret'), []);

  const text = 'CPF 529.982.247-25 e 111.111.111-11, CNPJ 11.444.777/0001-61, cartão 4111 1111 1111 1111, mail ana@example.test, tel (11) 91234-5678.';
  const found = scanText(text);
  assert.deepEqual(labelsOf(found, 'personal'), ['CPF', 'CNPJ', 'número de cartão', 'e-mail', 'telefone']);
  const masked = maskPersonal(text, found);
  for (const raw of ['529.982.247-25', '11.444.777/0001-61', '4111 1111 1111 1111', 'ana@example.test', '91234-5678']) assert(!masked.includes(raw), raw);
  assert(masked.includes('111.111.111-11'), 'CPF com dígitos repetidos é inválido e não é tocado');
  assert.match(masked, /\[mascarado: CPF\]/);
  // Entrada grande e hostil termina rápido (padrões lineares).
  const started = Date.now();
  scanText('a'.repeat(200_000) + '1'.repeat(200_000) + '='.repeat(50_000));
  assert(Date.now() - started < 2000);
});

async function harness() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string | string[]>, cookie = '') => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) for (const item of [value].flat()) body.append(key, item);
    return fetch(origin + path, { method: 'POST', body, redirect: 'manual', headers: { Origin: origin, Cookie: cookie } });
  };
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  const api = (path: string, fields: Record<string, string>, bearer = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), headers: bearer ? { Authorization: 'Bearer ' + bearer } : {} });
  const register = async (name: string) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const home = await (await get('/', cookie)).text();
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email = $1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id, scope: '?workspace=' + home.match(/\/devices\?workspace=([\w-]+)/)![1] };
  };
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); };
  return { db, post, get, api, register, close };
}

test('o envio ao agente bloqueia credenciais e mascara dados pessoais por padrão', async () => {
  const h = await harness();
  try {
    const owner = await h.register('Alice');
    const page = await h.post('/devices/pair' + owner.scope, { password: 'test-only-passphrase' }, owner.cookie);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const device = await (await h.api('/api/bridge/v1/pair', { code, name: 'PC' })).json() as { id: string; token: string };
    const next = () => h.api('/api/bridge/v1/agent/next', { model: 'fixture-local' }, device.token);
    await next();
    const selection = device.id + '|fixture-local';
    const agentPage = await (await h.get('/agent' + owner.scope, owner.cookie)).text();
    assert.match(agentPage, /name="unmasked"/);
    assert.match(agentPage, /aria-describedby="prompt-guard"/);

    const blocked = await h.post('/agent/start' + owner.scope, { selection, prompt: 'use a chave ' + aws + ' aqui' }, owner.cookie);
    assert.equal(blocked.status, 303);
    const back = blocked.headers.get('location')!;
    assert.match(back, /&blocked=1$/);
    assert(!back.includes('AKIA'), 'o segredo não é devolvido');
    const message = await (await h.get(back, owner.cookie)).text();
    assert.match(message, /parecia conter credenciais/);
    assert(!message.includes(aws));
    assert.equal((await (await next()).text()).includes('prompt'), false, 'nada foi enfileirado');

    const masked = await h.post('/agent/start' + owner.scope, { selection, prompt: 'meu CPF é 529.982.247-25' }, owner.cookie);
    assert.equal(masked.status, 303);
    assert.match(masked.headers.get('location')!, /&masked=1$/);
    const job = await (await next()).json() as { prompt: string };
    assert.equal(job.prompt, 'meu CPF é [mascarado: CPF]');

    const session = masked.headers.get('location')!.match(/session=([\w-]+)/)![1];
    assert.equal((await h.post('/agent/cancel' + owner.scope, { id: session }, owner.cookie)).status, 303);
    const raw = await h.post('/agent/start' + owner.scope, { selection, prompt: 'meu CPF é 529.982.247-25', unmasked: '1' }, owner.cookie);
    assert.equal(raw.status, 303);
    assert.doesNotMatch(raw.headers.get('location')!, /masked/);
  } finally { await h.close(); }
});

test('exportação: acesso completo, portabilidade e partes escolhidas', async () => {
  assert.deepEqual(exportPlan().omitted, []);
  const port = exportPlan({ mode: 'portability' });
  assert.deepEqual(port.names, portableSections.filter(name => exportSections.includes(name)));
  for (const name of ['sessions', 'security_alerts', 'consent_history', 'privacy_requests', 'passkeys', 'followers', 'trusted_devices']) assert(port.omitted.includes(name), name);
  assert.deepEqual(exportPlan({ only: ['posts', 'x; DROP TABLE'] }).names, ['posts']);
  assert.deepEqual(exportPlan({ mode: 'portability', only: ['sessions'] }).names, [], 'portabilidade não libera registros de segurança');
  assert.equal(exportPlan({ mode: 'invalid' as 'access' }).mode, 'access');

  const h = await harness();
  try {
    const ana = await h.register('Ana');
    const read = async (fields: Record<string, string | string[]>) => {
      const response = await h.post('/settings/export', { password: 'test-only-passphrase', ...fields }, ana.cookie);
      assert.equal(response.status, 200);
      return await response.json() as Record<string, unknown>;
    };
    const full = await read({});
    assert.equal(full.mode, 'access');
    assert(Array.isArray(full.sessions) && 'profile_notices' in full);
    const portable = await read({ mode: 'portability' });
    assert.equal(portable.mode, 'portability');
    assert(!('sessions' in portable) && !('profile_notices' in portable) && Array.isArray(portable.posts));
    assert((portable.sections_omitted as string[]).includes('sessions'));
    const some = await read({ section: ['posts', 'comments'] });
    assert.deepEqual(some.sections_included, ['posts', 'comments']);
    assert(!('channel_messages' in some));
    const text = (await (await h.get('/settings', ana.cookie)).text());
    assert.match(text, /name="mode" value="portability"/);
    assert.match(text, /name="section" value="posts"/);
    let streamed = '';
    for await (const chunk of exportChunks(h.db, ana.id, { only: ['posts'] })) streamed += chunk;
    assert.equal((JSON.parse(streamed) as { sections_included: string[] }).sections_included[0], 'posts');
  } finally { await h.close(); }
});

test('exclusão explica o que permanece e a central orienta representantes sem pedir documentos', async () => {
  assert(deletionOutcomes.some(item => item.kind === 'kept' && /Conta removida/.test(item.why)));
  const h = await harness();
  try {
    const ana = await h.register('Ana');
    const settings = await (await h.get('/settings', ana.cookie)).text();
    assert.match(settings, /O que é apagado e o que permanece, e por quê/);
    assert.match(settings, /art\. 16\) ainda está em validação jurídica/);
    for (const url of ['/privacidade', '/settings/privacy']) {
      const body = await (await h.get(url, url === '/privacidade' ? '' : ana.cookie)).text();
      assert.match(body, /Estou pedindo por outra pessoa/, url);
    }
    assert(representativeSteps.every(step => !/anexe|envie (o|seu|a) (documento|RG|CPF)/i.test(step) || /não/i.test(step)));
    assert(representativeSteps.some(step => /não os recebe/.test(step)));
  } finally { await h.close(); }
});

test('conteúdo fora do banco: cache do PWA, notificações e links externos não carregam texto de usuário', () => {
  const worker = readFileSync('apps/web/public/pwa-offline.js', 'utf8');
  // O push chega sem corpo: o worker nunca lê dados do evento e o texto da notificação é literal.
  assert.doesNotMatch(worker, /cache\.put|\.put\(|event\.data/);
  assert.match(worker, /\[fallback, stylesheet\]/);
  assert.match(worker, /showNotification\('TalkByte', \{\s*body: 'Há um novo aviso das IAs', tag: 'talkbyte-limits', icon: '\/pwa\/icon-192\.png'\s*\}\)/);
  const notice = readFileSync('apps/web/public/limits.js', 'utf8');
  const titles = [...notice.matchAll(/new Notification\(([^)]*)\)/g)].map(match => match[1]);
  assert(titles.length > 0 && titles.every(argument => argument === "'TalkByte', { body: 'Há um novo aviso das IAs', tag: id }"), 'título e corpo fixos');
  for (const file of ['views.ts', 'post-views.ts', 'community-views.ts', 'devprofile-views.ts']) {
    const source = readFileSync('apps/web/src/' + file, 'utf8');
    for (const anchor of source.match(/<a [^>]*href="\$\{escapeHtml\(entry\.url\)\}"[^>]*>/gi) ?? []) assert.match(anchor, /rel="[^"]*noopener[^"]*"/, anchor);
    assert.doesNotMatch(source, /target="_blank"(?![^>]*noopener)/);
  }
  assert.match(readFileSync('apps/web/src/security-headers.ts', 'utf8'), /Referrer-Policy', 'same-origin'/);
  assert.match(readFileSync('apps/web/src/security-headers.ts', 'utf8'), /Cache-Control', 'no-store'/);
});
