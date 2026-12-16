import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Regras estáticas de acessibilidade sobre o HTML real de cada tela, com contas e dados sintéticos.
const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map(match => match[0]);
const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

function check(path: string, html: string) {
  const where = `${path}: `;
  for (const tag of tags(html, 'img')) assert.ok(attribute(tag, 'alt') !== undefined, `${where}<img> sem alt: ${tag}`);
  assert.equal(tags(html, 'h1').length, 1, `${where}precisa de exatamente um h1`);
  assert.equal(tags(html, 'main').length, 1, `${where}precisa de exatamente um main`);
  assert.match(html, /<main[^>]*id="main-content"/, `${where}main#main-content`);
  assert.match(html, /<a class="skip-link" href="#main-content">/, `${where}link de pular`);
  assert.match(html, /<html lang="pt-BR"/, `${where}idioma`);
  if (!/auth-layout/.test(html)) assert.ok(tags(html, 'nav').length > 0, `${where}sem nav`);
  for (const tag of tags(html, 'nav')) {
    const name = attribute(tag, 'aria-label');
    assert.ok(name === undefined || name.length > 0, `${where}nav com rótulo vazio`);
  }
  // Controles de texto precisam de rótulo: <label> envolvendo, label for=id, aria-label ou aria-labelledby.
  const labelled = (control: string, index: number) => {
    if (/aria-label(ledby)?="[^"]+"/.test(control)) return true;
    const id = attribute(control, 'id');
    if (id && new RegExp(`<label[^>]*\\sfor="${id}"`).test(html)) return true;
    const before = html.slice(0, index);
    return before.lastIndexOf('<label') > before.lastIndexOf('</label>');
  };
  for (const match of html.matchAll(/<(input|select|textarea)\b[^>]*>/gi)) {
    if (/type="(hidden|submit)"/.test(match[0])) continue;
    assert.ok(labelled(match[0], match.index), `${where}controle sem rótulo: ${match[0]}`);
  }
  // Botões e links com nome: texto, aria-label ou title.
  for (const match of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    if (/\shidden(\s|>|=)/.test(match[2]) || (match[1] === 'a' && !/href=/.test(match[2]))) continue;
    const text = match[3].replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').trim();
    assert.ok(text || /aria-label="[^"]+"|title="[^"]+"/.test(match[2]), `${where}${match[1]} sem nome: ${match[0].slice(0, 100)}`);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(ids.filter((id, index) => ids.indexOf(id) !== index), [], `${where}ids duplicados`);
  assert.ok(!/tabindex="[1-9]/.test(html), `${where}tabindex positivo quebra a ordem do Tab`);
  // Regiões roláveis focáveis precisam de nome.
  for (const tag of tags(html, 'div').concat(tags(html, 'section'), tags(html, 'nav'))) {
    if (attribute(tag, 'tabindex') === '0') assert.ok(/aria-label(ledby)?="[^"]+"/.test(tag), `${where}região focável sem nome: ${tag}`);
  }
}

test('telas autenticadas e públicas: rótulos, alt, h1 único, landmarks, ids e Tab sem tabindex positivo', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    for (const path of ['/login', '/register']) check(path, await (await fetch(origin + path)).text());
    const response = await fetch(origin + '/register', {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ name: 'Acesso', email: 'a11y@example.test', age: '1', password: 'test-only-passphrase' }),
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }
    });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const home = await (await fetch(origin + '/', { headers: { Cookie: cookie } })).text();
    check('/', home);
    const workspace = home.match(/workspace=([0-9a-f-]{36})/)![1];
    const paths = ['/settings', '/profile', '/workspaces', '/feed', '/posts', '/posts/saved', '/posts/people', '/skills', '/skills/new',
      '/communities', '/community-blocks', '/agent', '/agent?room=limits', `/direct?workspace=${workspace}`, `/access?workspace=${workspace}`,
      `/devices?workspace=${workspace}`, `/remote?workspace=${workspace}`];
    for (const path of paths) {
      const answer = await fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
      assert.equal(answer.status, 200, path);
      check(path, await answer.text());
    }
  } finally {
    server.close();
    await db.close?.();
  }
});
