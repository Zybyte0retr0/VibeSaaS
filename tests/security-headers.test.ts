import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { contentSecurityPolicy, sessionCookieName } from '../apps/web/src/security-headers.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

// Cabeçalhos e cookies de toda resposta (docs/SECURITY_AUDIT.md). Dados sintéticos, banco em memória.
const serverSource = readFileSync(new URL('../apps/web/src/server.ts', import.meta.url), 'utf8');
const publicDir = new URL('../apps/web/public/', import.meta.url);

async function boot(t: { after: (fn: () => Promise<void>) => void }, publicOrigin?: string) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, publicOrigin);
  t.after(async () => { server.close(); server.closeAllConnections(); await db.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  return { base, origin: publicOrigin ?? base };
}

function expectHeaders(response: Response, where: string, https = false) {
  const h = (name: string) => response.headers.get(name);
  assert.equal(h('content-security-policy'), contentSecurityPolicy, where);
  assert.equal(h('x-content-type-options'), 'nosniff', where);
  assert.equal(h('referrer-policy'), 'same-origin', where);
  assert.equal(h('cross-origin-opener-policy'), 'same-origin', where);
  assert.equal(h('cross-origin-resource-policy'), 'same-origin', where);
  assert.equal(h('x-frame-options'), 'DENY', where);
  assert.match(h('permissions-policy') ?? '', /camera=\(\).*geolocation=\(\).*microphone=\(\)/, where);
  assert.ok(h('cache-control'), where);
  assert.equal(h('strict-transport-security') !== null, https, where);
}

test('a CSP é estrita: sem unsafe-inline/eval, sem curingas e com as diretivas de bloqueio', () => {
  assert.doesNotMatch(contentSecurityPolicy, /unsafe-|\*|data:|http:/);
  for (const directive of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'",
    "frame-ancestors 'none'", "form-action 'self'", "base-uri 'none'", "object-src 'none'"]) assert.ok(contentSecurityPolicy.includes(directive), directive);
});

test('toda rota literal do server.ts, estático, 404 e método errado trazem os cabeçalhos; HSTS só em https', async t => {
  const { base } = await boot(t);
  const paths = new Set(['/', '/nao-existe', '/..%2f..%2fetc/passwd', '/style.css', '/manifest.webmanifest', '/sw.js']);
  for (const match of serverSource.matchAll(/path === '(\/[\w\-/.]*)'/g)) paths.add(match[1]);
  for (const name of readdirSync(publicDir)) paths.add('/' + name);
  assert.ok(paths.size > 60, `rotas encontradas: ${paths.size}`);
  for (const required of ['/typing', '/settings/presence', '/live.js']) assert.ok(paths.has(required), required);
  for (const path of paths) {
    for (const method of ['GET', 'POST']) {
      const response = await fetch(base + path, { method, redirect: 'manual', headers: method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}, body: method === 'POST' ? '' : undefined });
      expectHeaders(response, `${method} ${path} ${response.status}`);
      assert.ok(response.status < 500, `${method} ${path} ${response.status}`);
      await response.arrayBuffer();
    }
  }
  const secure = await boot(t, 'https://talkbyte.example.test');
  for (const path of ['/login', '/style.css']) {
    const response = await fetch(secure.base + path, { redirect: 'manual' });
    expectHeaders(response, 'https ' + path, true);
  }
});

test('estáticos sem cache de dados: HTML e manifesto no-store; arquivos públicos revalidam', async t => {
  const { base } = await boot(t);
  assert.equal((await fetch(base + '/login')).headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/manifest.webmanifest')).headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(base + '/style.css')).headers.get('cache-control'), 'no-cache');
});

test('cookie de sessão: HttpOnly, SameSite, sem Domain; __Host- e Secure só em https', async t => {
  const body = () => new URLSearchParams({ name: 'Ana', email: 'ana@example.test', age: '1', password: 'synthetic-headers-form', username: 'ana-dev' });
  for (const secure of [false, true]) {
    const { base, origin } = await boot(t, secure ? 'https://talkbyte.example.test' : undefined);
    const response = await fetch(base + '/register', { method: 'POST', redirect: 'manual', body: body(), headers: { Origin: origin } });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie') ?? '';
    assert.ok(cookie.startsWith(sessionCookieName(secure) + '='), cookie);
    assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
    assert.doesNotMatch(cookie, /Domain=/i);
    assert.equal(/; Secure$/.test(cookie), secure);
    assert.equal(cookie.startsWith('__Host-'), secure);
    // O cookie emitido abre a sessão; o nome sem prefixo não vale em https (injeção por subdomínio).
    const token = cookie.split(';')[0].split('=')[1];
    const probe = (name: string) => fetch(base + '/settings', { redirect: 'manual', headers: { Cookie: `${name}=${token}` } });
    assert.equal((await probe(sessionCookieName(secure))).status, 200);
    if (secure) assert.ok([303, 401].includes((await probe('tb_session')).status));
  }
});

test('nenhuma página tem script, estilo, handler ou javascript: inline que a CSP bloquearia', async t => {
  const { base, origin } = await boot(t);
  const jar = await fetch(base + '/register', { method: 'POST', redirect: 'manual', headers: { Origin: origin },
    body: new URLSearchParams({ name: 'Ana', email: 'ana@example.test', age: '1', password: 'synthetic-headers-form', username: 'ana-dev' }) });
  const cookie = (jar.headers.get('set-cookie') ?? '').split(';')[0];
  const paths = new Set(['/login', '/register', '/']);
  for (const match of serverSource.matchAll(/path === '(\/[\w\-/]*)'/g)) if (!match[1].startsWith('/api/')) paths.add(match[1]);
  assert.ok(paths.size > 40, `páginas encontradas: ${paths.size}`);
  let pages = 0;
  for (const path of paths) {
    for (const headers of [{}, { Cookie: cookie }] as Record<string, string>[]) {
      const response = await fetch(base + path, { redirect: 'follow', headers });
      expectHeaders(response, path);
      if (!(response.headers.get('content-type') ?? '').startsWith('text/html')) { await response.arrayBuffer(); continue; }
      const html = await response.text();
      pages++;
      assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/i, `${path}: script inline`);
      assert.doesNotMatch(html, /<style[\s>]/i, `${path}: <style> inline`);
      assert.doesNotMatch(html, /\sstyle\s*=/i, `${path}: atributo style`);
      assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${path}: handler inline`);
      assert.doesNotMatch(html, /(?:href|src|action|formaction)\s*=\s*["']\s*javascript:/i, `${path}: javascript:`);
    }
  }
  assert.ok(pages > 15, `páginas HTML varridas: ${pages}`);
});

test('a exportação de dados e os downloads saem com no-store e nosniff', () => {
  // A exportação passa por writeHead sem Cache-Control próprio: vale o no-store global de applySecurityHeaders.
  const exportBlock = serverSource.slice(serverSource.indexOf("path === '/settings/export'"), serverSource.indexOf("path === '/settings/export'") + 2500);
  assert.match(exportBlock, /talkbyte-meus-dados\.json/);
  assert.doesNotMatch(exportBlock, /Cache-Control['"]?\s*:\s*['"](?!no-store)/i);
});
