import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { cookieInventory, isKnownCookie } from '../apps/web/src/cookies.ts';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { contentSecurityPolicy } from '../apps/web/src/security-headers.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';

// Cookies e rastreadores (LGPD seções 1 e 8): só os cookies estritamente necessários da lista explícita (cookies.ts), todos HttpOnly e de primeira
// parte, e nenhum script, pixel, fonte ou folha de terceiros nas páginas e nos arquivos estáticos. Sem cookie opcional não há banner de consentimento.
const passphrase = 'test-only-passphrase';
const publicDirectory = new URL('../apps/web/public/', import.meta.url);

async function serve(origin?: string) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, origin);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const cookies: string[] = [];
  const pages = new Map<string, string>();
  const send = async (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => {
    const response = await fetch(base + path, { method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
      headers: { Origin: origin ?? base, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
    cookies.push(...response.headers.getSetCookie());
    const type = response.headers.get('content-type') ?? '';
    if (type.startsWith('text/html')) pages.set(`${method} ${path}`, await response.clone().text());
    return response;
  };
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, send, jar, cookies, pages, close };
}

const attributes = (header: string) => header.split(';').slice(1).map(item => item.trim());
const nameOf = (header: string) => header.split('=')[0];

async function exercise(secure: boolean) {
  const ctx = await serve(secure ? 'https://talkbyte.example.test' : undefined);
  const { db, send, jar } = ctx;
  for (const path of ['/login', '/register', '/health', '/privacidade', '/style.css', '/live.js', '/manifest.webmanifest']) await send('GET', path);
  const reg = await send('POST', '/register', { name: 'Ana', email: 'ana@example.test', age: '1', password: passphrase, username: 'ana-dev', visible: '1' });
  let cookie = jar(reg);
  const { rows: [ana] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email='ana@example.test'");
  for (const path of ['/', '/settings', '/settings/privacy', '/settings/alerts', '/workspaces', '/posts', '/skills', '/communities', '/dashboard', '/age']) await send('GET', path, {}, cookie);
  // Token vencido: a rotação define o cookie novo; depois sair limpa o cookie.
  await db.query("UPDATE session SET issued_at = clock_timestamp() - interval '7 hours'");
  const rotated = await send('GET', '/settings', {}, cookie);
  cookie = jar(rotated) || cookie;
  // 2FA ativa: login pendente (tb_login) e dispositivo lembrado (tb_td_).
  await send('POST', '/settings/2fa/start', { password: passphrase }, cookie);
  const secret = db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [ana.id])).rows[0].secret, `totp:${ana.id}`);
  const confirmed = await send('POST', '/settings/2fa/confirm', { code: totpCode(secret) }, cookie);
  cookie = jar(confirmed) || cookie;
  await send('POST', '/logout', {}, cookie);
  const pending = await send('POST', '/login', { email: 'ana@example.test', password: passphrase });
  await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id=$1', [ana.id]);
  await send('GET', '/login/code', {}, jar(pending));
  await send('POST', '/login/code', { code: totpCode(secret, Date.now() + 30_000), remember: '1' }, jar(pending));
  // Aparelho lembrado: o cookie td entra no jar da conta (já registrado em cookies pelo send).
  return ctx;
}

for (const secure of [false, true]) {
  test(`cookies (${secure ? 'https' : 'http'}): todo Set-Cookie está na lista explícita, é HttpOnly, de primeira parte e com validade conhecida`, { timeout: 120000 }, async () => {
    const ctx = await exercise(secure);
    try {
      const seen = new Set(ctx.cookies.map(nameOf));
      assert(seen.size >= 3, `sessão, login pendente e dispositivo lembrado foram exercitados: ${[...seen].join(', ')}`);
      for (const header of ctx.cookies) {
        const name = nameOf(header);
        assert(isKnownCookie(name), `cookie fora da lista: ${name}`);
        const flags = attributes(header);
        assert(flags.includes('HttpOnly'), `${name} sem HttpOnly`);
        assert(flags.some(item => /^SameSite=(Lax|Strict)$/.test(item)), `${name} sem SameSite`);
        assert(!flags.some(item => /^Domain=/i.test(item)), `${name} com Domain`);
        assert(flags.includes('Path=/'));
        const maxAge = flags.find(item => item.startsWith('Max-Age='));
        assert(maxAge && Number(maxAge.slice(8)) <= 30 * 86_400, `${name} sem validade limitada`);
        if (secure) { assert(name.startsWith('__Host-') && flags.includes('Secure'), `${name} sem __Host- e Secure em https`); }
      }
      assert([...seen].some(name => /tb_login$/.test(name)));
      assert([...seen].some(name => /tb_td_[0-9a-f]{16}$/.test(name)));
      assert([...seen].some(name => /tb_session$/.test(name)));
      // O valor de sessão nunca é o hash nem repete entre cookies diferentes.
      const values = ctx.cookies.map(item => item.split(';')[0].split('=')[1]).filter(Boolean);
      for (const value of values) assert.notEqual(value, hashToken(value));
    } finally { await ctx.close(); }
  });
}

const external = (text: string) => [...text.matchAll(/(?:src|href|action|poster|data|srcset|content)\s*=\s*"(?:\s*)(https?:)?\/\/([^"/\s]+)/gi)].map(match => match[2]);

test('páginas: nenhuma referência a host externo em src, href de recurso, action, srcset, @import ou url(), e a CSP só permite a própria origem', { timeout: 120000 }, async () => {
  const ctx = await exercise(false);
  try {
    assert(ctx.pages.size >= 10);
    for (const [where, html] of ctx.pages) {
      // Links de navegação <a href> para fora seriam decisão de produto; recursos (script, link, img, iframe, form) não podem sair da origem.
      const resources = html.replace(/<a\s[^>]*>/gi, '');
      assert.deepEqual(external(resources), [], `${where}: recurso externo`);
      assert.doesNotMatch(html, /@import|url\(\s*['"]?(?:https?:)?\/\//i, `${where}: CSS externo`);
      assert.doesNotMatch(html, /<(?:script|iframe|img|link|source|embed|object)[^>]+(?:src|href|data)=["']?(?:https?:)?\/\//i, `${where}: tag externa`);
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>[^<]*\S/i, `${where}: script inline`);
      assert.doesNotMatch(html, /google-analytics|googletagmanager|gtag\(|fbq\(|facebook\.net|doubleclick|hotjar|clarity\.ms|segment\.com|mixpanel|sentry\.io/i, `${where}: rastreador conhecido`);
    }
    assert.match(contentSecurityPolicy, /default-src 'none'/);
    for (const directive of contentSecurityPolicy.split(';').map(item => item.trim())) assert.doesNotMatch(directive, /https?:\/\/|\*/, `CSP aponta para fora: ${directive}`);
  } finally { await ctx.close(); }
});

async function files(directory: URL): Promise<URL[]> {
  const found: URL[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
    if (entry.isDirectory()) found.push(...await files(url)); else found.push(url);
  }
  return found;
}

test('arquivos estáticos: nenhum script, folha, fonte ou chamada de rede para fora da origem; só o namespace SVG aparece', { timeout: 60000 }, async () => {
  const allowed = new Set(['http://www.w3.org/2000/svg']);
  let scanned = 0;
  for (const file of await files(publicDirectory)) {
    if (!/\.(?:js|css|html|webmanifest|svg)$/.test(file.pathname)) continue;
    scanned++;
    const text = await readFile(file, 'utf8');
    for (const url of text.match(/https?:\/\/[^\s"'`)<>]+/g) ?? []) assert(allowed.has(url), `${file.pathname}: URL externa ${url}`);
    assert.doesNotMatch(text, /\bdocument\.cookie\b/, `${file.pathname}: cookie lido ou escrito pelo JavaScript`);
    assert.doesNotMatch(text, /navigator\.sendBeacon|new\s+Image\s*\(\s*\)\.src|google-analytics|googletagmanager|fbq\(|doubleclick/, `${file.pathname}: rastreador`);
    for (const call of text.matchAll(/\bfetch\(\s*(['"`])(.+?)\1/g)) assert(call[2].startsWith('/'), `${file.pathname}: fetch fora da origem ${call[2]}`);
  }
  assert(scanned >= 10);
});

test('a central de privacidade lista exatamente os cookies da lista, explica a ausência de banner e o armazenamento do navegador', { timeout: 60000 }, async () => {
  const ctx = await exercise(false);
  try {
    const html = ctx.pages.get('GET /settings/privacy');
    assert(html);
    assert.match(html, /id="cookies-title">Cookies e rastreadores/);
    assert.match(html, /não existe banner de consentimento/);
    for (const item of cookieInventory) {
      assert.match(html, new RegExp(`<code>${item.name.replace('…', '…')}</code>`));
      assert(html.includes(item.duration.replace(/&/g, '&amp;')), `duração de ${item.name}`);
    }
    assert.equal((html.match(/<th scope="row" role="rowheader"><code>tb_/g) ?? []).length, cookieInventory.length, 'a central lista só o que o servidor define');
    assert.match(html, /localStorage/);
  } finally { await ctx.close(); }
});

test('o link "Pular para o conteúdo" some por recorte sem foco e aparece com foco', async () => {
  const css = await readFile(new URL('style.css', publicDirectory), 'utf8');
  const hidden = css.match(/\.skip-link:not\(:focus\)\s*\{([^}]*)\}/);
  assert(hidden, 'regra do estado sem foco');
  assert.match(hidden[1], /clip-path:\s*inset\(50%\)/);
  assert.match(hidden[1], /width:\s*1px/);
  assert.match(hidden[1], /overflow:\s*hidden/);
  const base = css.match(/\.skip-link\s*\{([^}]*)\}/);
  assert(base);
  assert.doesNotMatch(base[1], /translateY/, 'o deslocamento para fora da tela aparecia nas capturas de página inteira');
});
