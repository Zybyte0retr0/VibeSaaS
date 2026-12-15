import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { hashToken } from '../apps/web/src/auth.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { deviceLabel, trustedCookieName, trustedLimit } from '../apps/web/src/login.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { decodeQr } from './qr-decode.ts';

// Verificação em duas etapas no login (migração 1038), com contas sintéticas e o segredo TOTP gerado no teste.
const passphrase = 'test-only-passphrase';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

async function setup(publicOrigin?: string) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, publicOrigin);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const origin = publicOrigin ?? base;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '', agent = chrome) => fetch(base + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, 'User-Agent': agent, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string>, cookie = '', agent = chrome) => send('POST', path, fields, cookie, agent);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  const cookiesOf = (response: Response) => response.headers.getSetCookie();
  const jar = (response: Response) => cookiesOf(response).map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const cookie = jar(response);
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie, email, id: row.id };
  }
  const secretOf = async (account: string) => db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account])).rows[0].secret, `totp:${account}`);
  const fresh = async (account: string) => { await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [account]); return totpCode(await secretOf(account)); };
  async function enable(user: { id: string; cookie: string }) {
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, user.cookie)).status, 200);
    const done = await post('/settings/2fa/confirm', { code: await fresh(user.id) }, user.cookie);
    assert.equal(done.status, 200);
    return [...(await done.text()).matchAll(/<code>([A-Z2-7]{5}-[A-Z2-7]{5})<\/code>/g)].map(match => match[1]);
  }
  const login = (email: string, cookie = '', password = passphrase) => post('/login', { email, password }, cookie);
  const sessions = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM session')).rows[0].n;
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, register, secretOf, fresh, enable, login, jar, cookiesOf, sessions, close };
}

test('rótulo do dispositivo: navegador e sistema, sem versões nem identificadores', () => {
  assert.equal(deviceLabel(chrome), 'Chrome em Windows');
  assert.equal(deviceLabel('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0'), 'Firefox em Linux');
  assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari em iOS');
  assert.equal(deviceLabel(chrome.replace('Chrome/130.0.0.0 Safari/537.36', 'Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0')), 'Edge em Windows');
  assert.equal(deviceLabel('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) talkbyte/0.1 Chrome/130 Electron/33.0.0 Safari/537.36'), 'TalkByte Desktop em Linux');
  assert.equal(deviceLabel(undefined), 'Navegador desconhecido');
  assert.equal(deviceLabel('x'.repeat(5000)).length < 60, true);
});

test('login sem 2FA continua criando a sessão na hora', { timeout: 60000 }, async () => {
  const { login, register, get, close } = await setup();
  try {
    const ana = await register('Ana');
    const response = await login(ana.email);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/');
    const cookie = response.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await get('/dashboard', cookie)).status, 200);
    assert.equal((await get('/login/code')).status, 303);
  } finally { await close(); }
});

test('login com 2FA: senha certa gera só um desafio; senha errada, nada; o token não vai para o banco', { timeout: 60000 }, async () => {
  const { db, login, register, enable, get, post, sessions, cookiesOf, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const before = await sessions();
    const wrong = await login(ana.email, '', 'senha-errada-123');
    assert.equal(wrong.status, 401);
    assert.equal(cookiesOf(wrong).length, 0);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0);
    const right = await login(ana.email);
    assert.equal(right.status, 303);
    assert.equal(right.headers.get('location'), '/login/code');
    assert.equal(await sessions(), before, 'nenhuma sessão nova antes do código');
    const cookies = cookiesOf(right);
    assert.equal(cookies.length, 1);
    assert.match(cookies[0], /^tb_login=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=300$/);
    const token = cookies[0].split(';')[0].split('=')[1];
    const { rows } = await db.query<{ token_hash: string; attempts: number; ttl: number }>(
      'SELECT token_hash, attempts, extract(epoch FROM expires_at - created_at)::int AS ttl FROM account_login_challenge');
    assert.deepEqual(rows, [{ token_hash: hashToken(token), attempts: 0, ttl: 300 }]);
    // A página do código e a do código de recuperação.
    const page = await (await get('/login/code', 'tb_login=' + token)).text();
    assert.match(page, /name="code" inputmode="numeric" autocomplete="one-time-code"/);
    assert.match(page, /name="remember" value="1"/);
    assert.match(page, /Usar código de recuperação/);
    const recoveryPage = await (await get('/login/code?recovery=1', 'tb_login=' + token)).text();
    assert.match(recoveryPage, /Código de recuperação \(10 letras e números\)/);
    // O navegador compila pattern com a flag v: a classe precisa ser válida nesse modo.
    for (const html of [page, recoveryPage]) for (const [, pattern] of html.matchAll(/pattern="([^"]+)"/g)) assert.doesNotThrow(() => new RegExp(`^(?:${pattern})$`, 'v'), pattern);
    // Sem o cookie, ou com cookie desconhecido, o segundo passo não existe; Origin errado é recusado.
    assert.equal((await get('/login/code')).status, 303);
    assert.equal((await get('/login/code', 'tb_login=' + 'a'.repeat(43))).status, 303);
    assert.equal((await post('/login/code', { mode: 'totp', code: '000000' })).status, 401);
    // Novo login da mesma conta substitui o desafio anterior (um por vez).
    const second = await login(ana.email);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 1);
    assert.equal((await get('/login/code', 'tb_login=' + token)).status, 303);
    assert.equal((await get('/login/code', cookiesOf(second)[0].split(';')[0])).status, 200);
  } finally { await close(); }
});

test('código certo cria a sessão, consome o desafio e não aceita replay do mesmo passo', { timeout: 60000 }, async () => {
  const { db, login, register, enable, get, post, fresh, sessions, cookiesOf, jar, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const first = await login(ana.email);
    const challenge = jar(first);
    const code = await fresh(ana.id);
    const before = await sessions();
    const done = await post('/login/code', { mode: 'totp', code }, challenge);
    assert.equal(done.status, 303);
    assert.equal(done.headers.get('location'), '/');
    const cookies = cookiesOf(done);
    assert.match(cookies[0], /^tb_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax/);
    assert.match(cookies[1], /^tb_login=; .*Max-Age=0/);
    assert.equal(cookies.length, 2, 'sem "lembrar" não há cookie de dispositivo');
    assert.equal(await sessions(), before + 1);
    assert.equal((await get('/dashboard', cookies[0].split(';')[0])).status, 200);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 0);
    // O desafio é de uso único.
    assert.equal((await post('/login/code', { mode: 'totp', code }, challenge)).status, 401);
    // Replay: o mesmo passo TOTP não vale em um segundo login.
    const again = jar(await login(ana.email));
    const replay = await post('/login/code', { mode: 'totp', code }, again);
    assert.equal(replay.status, 401);
    assert.match(await replay.text(), /Código inválido ou já usado\. Restam 4 tentativas\./);
    assert.equal(await sessions(), before + 1);
    // Formato inválido: 400, sem gastar tentativa.
    for (const bad of ['', '12345', 'abcdef', '1234567']) assert.equal((await post('/login/code', { mode: 'totp', code: bad }, again)).status, 400);
    assert.equal((await db.query<{ attempts: number }>('SELECT attempts FROM account_login_challenge')).rows[0].attempts, 1);
    // Um código de recuperação não vale na tela do aplicativo (e vice-versa).
    assert.equal((await post('/login/code', { mode: 'totp', code: 'ABCDE-FGHIJ' }, again)).status, 400);
  } finally { await close(); }
});

test('código de recuperação entra uma vez e é consumido', { timeout: 60000 }, async () => {
  const { db, login, register, enable, post, get, jar, cookiesOf, close } = await setup();
  try {
    const ana = await register('Ana');
    const [one, two] = await enable(ana);
    const done = await post('/login/code', { mode: 'recovery', code: one.toLowerCase() }, jar(await login(ana.email)));
    assert.equal(done.status, 303);
    assert.equal((await get('/dashboard', cookiesOf(done)[0].split(';')[0])).status, 200);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM account_recovery_code WHERE used_at IS NULL')).rows[0].n, 7);
    const reuse = await post('/login/code', { mode: 'recovery', code: one }, jar(await login(ana.email)));
    assert.equal(reuse.status, 401);
    assert.equal((await post('/login/code', { mode: 'recovery', code: two }, jar(await login(ana.email)))).status, 303);
  } finally { await close(); }
});

test('5 códigos errados destroem o desafio; o limite da conta (account_code_miss) vale entre desafios', { timeout: 60000 }, async () => {
  const { db, login, register, enable, post, get, fresh, jar, cookiesOf, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const challenge = jar(await login(ana.email));
    for (let i = 1; i <= 4; i++) {
      const response = await post('/login/code', { mode: 'totp', code: '000000' }, challenge);
      assert.equal(response.status, 401);
      assert.match(await response.text(), new RegExp(`Restam ${5 - i} tentativa`));
    }
    const last = await post('/login/code', { mode: 'totp', code: '000000' }, challenge);
    assert.equal(last.status, 401);
    assert.match(await last.text(), /Muitos códigos errados\. Entre de novo/);
    assert.match(cookiesOf(last)[0], /^tb_login=; .*Max-Age=0/);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0);
    assert.equal((await get('/login/code', challenge)).status, 303);
    // As 5 falhas contam na conta: com o código certo agora, o segundo desafio é recusado como "muitas tentativas".
    const again = jar(await login(ana.email));
    const limited = await post('/login/code', { mode: 'totp', code: await fresh(ana.id) }, again);
    assert.equal(limited.status, 429);
    assert.match(await limited.text(), /Aguarde 15 minutos/);
    // Passada a janela, volta a valer.
    await db.query("UPDATE account_code_miss SET at = at - interval '16 minutes'");
    assert.equal((await post('/login/code', { mode: 'totp', code: await fresh(ana.id) }, again)).status, 303);
  } finally { await close(); }
});

test('desafio vencido, conta com 2FA desativada no meio e conta removida não entram', { timeout: 60000 }, async () => {
  const { db, login, register, enable, post, fresh, jar, close } = await setup();
  try {
    const ana = await register('Ana');
    const bia = await register('Bia');
    await enable(ana); await enable(bia);
    const expired = jar(await login(ana.email));
    await db.query("UPDATE account_login_challenge SET expires_at = clock_timestamp() - interval '1 second'");
    const late = await post('/login/code', { mode: 'totp', code: await fresh(ana.id) }, expired);
    assert.equal(late.status, 401);
    assert.match(await late.text(), /login expirou/);
    const withdrawn = jar(await login(bia.email));
    await db.query('DELETE FROM account_totp WHERE account_id=$1', [bia.id]);
    assert.equal((await post('/login/code', { mode: 'totp', code: '123456' }, withdrawn)).status, 401);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge WHERE account_id=$1', [bia.id])).rows.length, 0);
  } finally { await close(); }
});

test('lembrar dispositivo: cookie por conta, só o hash no banco, login só com senha e isolamento entre contas', { timeout: 90000 }, async () => {
  const { db, login, register, enable, post, get, fresh, jar, cookiesOf, close } = await setup();
  try {
    const ana = await register('Ana');
    const bia = await register('Bia');
    await enable(ana); await enable(bia);
    const done = await post('/login/code', { mode: 'totp', code: await fresh(ana.id), remember: '1' }, jar(await login(ana.email)));
    assert.equal(done.status, 303);
    const trusted = cookiesOf(done).find(item => item.startsWith('tb_td_'))!;
    const name = trustedCookieName(ana.id, false);
    assert.match(name, /^tb_td_[0-9a-f]{16}$/);
    assert(trusted.startsWith(name + '='));
    assert.match(trusted, /^tb_td_[0-9a-f]{16}=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
    const token = trusted.split(';')[0].split('=')[1];
    const { rows } = await db.query<{ token_hash: string; label: string; days: number; account_id: string }>(
      "SELECT token_hash, label, round(extract(epoch FROM expires_at - created_at) / 86400)::int AS days, account_id FROM account_trusted_device");
    assert.deepEqual(rows, [{ token_hash: hashToken(token), label: 'Chrome em Windows', days: 30, account_id: ana.id }]);
    // Com o cookie, só a senha: sessão direta, sem desafio, e o uso é registrado.
    await db.query("UPDATE account_trusted_device SET last_used_at = last_used_at - interval '1 day'");
    const quick = await login(ana.email, `${name}=${token}`);
    assert.equal(quick.headers.get('location'), '/');
    assert.match(cookiesOf(quick)[0], /^tb_session=/);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0);
    assert.equal((await db.query("SELECT 1 FROM account_trusted_device WHERE last_used_at > clock_timestamp() - interval '1 minute'")).rows.length, 1);
    // Senha errada com o cookie continua errada.
    assert.equal((await login(ana.email, `${name}=${token}`, 'senha-errada-123')).status, 401);
    // O cookie da Ana não vale para a Bia (nome e conta), nem com o nome da Bia e o token da Ana.
    const asBia = await login(bia.email, `${name}=${token}`);
    assert.equal(asBia.headers.get('location'), '/login/code');
    const swapped = await login(bia.email, `${trustedCookieName(bia.id, false)}=${token}`);
    assert.equal(swapped.headers.get('location'), '/login/code');
    assert(cookiesOf(swapped).some(item => item.startsWith(trustedCookieName(bia.id, false) + '=;')), 'cookie inválido é apagado');
    // Duas contas no mesmo navegador não se sobrescrevem: a Bia lembra o dela e as duas continuam valendo.
    const bDone = await post('/login/code', { mode: 'totp', code: await fresh(bia.id), remember: '1' }, jar(await login(bia.email)));
    const bToken = cookiesOf(bDone).find(item => item.startsWith('tb_td_'))!.split(';')[0].split('=')[1];
    const both = `${name}=${token}; ${trustedCookieName(bia.id, false)}=${bToken}`;
    assert.equal((await login(ana.email, both)).headers.get('location'), '/');
    assert.equal((await login(bia.email, both)).headers.get('location'), '/');
    // Vencido não vale.
    await db.query("UPDATE account_trusted_device SET expires_at = clock_timestamp() - interval '1 second' WHERE account_id=$1", [ana.id]);
    assert.equal((await login(ana.email, both)).headers.get('location'), '/login/code');
    assert.equal((await get('/login/code')).status, 303);
  } finally { await close(); }
});

test('Configurações: lista, remover um, remover todos e exportação sem hash', { timeout: 90000 }, async () => {
  const { db, login, register, enable, post, get, fresh, jar, cookiesOf, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const remember = async (agent: string) => {
      const response = await post('/login/code', { mode: 'totp', code: await fresh(ana.id), remember: '1' }, jar(await login(ana.email)), agent);
      return { session: cookiesOf(response)[0].split(';')[0], trusted: cookiesOf(response).find(item => item.startsWith('tb_td_'))!.split(';')[0] };
    };
    const one = await remember(chrome);
    const two = await remember('Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0');
    const page = await (await get('/settings', `${one.session}; ${one.trusted}`)).text();
    assert.match(page, /Dispositivos lembrados/);
    assert.match(page, /Chrome em Windows<\/strong> <span class="badge">este dispositivo<\/span>/);
    assert.match(page, /Firefox em Linux<\/strong><br>/);
    assert.match(page, /Lembrado em <time[^>]*>[^<]+<\/time> · último uso em/);
    assert.doesNotMatch(page, /token_hash|[0-9a-f]{64}/);
    // Sem sessão ou com outra origem, nada muda.
    assert.equal((await post('/settings/trusted/remove-all', {})).status, 401);
    const ids = (await db.query<{ id: string }>('SELECT id FROM account_trusted_device ORDER BY created_at')).rows.map(row => row.id);
    assert.equal((await post('/settings/trusted/remove', { id: 'nao-e-uuid' }, one.session)).status, 400);
    const removed = await post('/settings/trusted/remove', { id: ids[0] }, `${one.session}; ${one.trusted}`);
    assert.equal(removed.status, 200);
    assert.match(await removed.text(), /Dispositivo removido/);
    assert(cookiesOf(removed).some(item => /^tb_td_[0-9a-f]{16}=;.*Max-Age=0/.test(item)), 'o cookie do dispositivo removido é apagado');
    assert.equal((await login(ana.email, one.trusted)).headers.get('location'), '/login/code');
    assert.equal((await login(ana.email, two.trusted)).headers.get('location'), '/');
    // Outra conta não remove o dispositivo alheio.
    const bia = await register('Bia');
    await post('/settings/trusted/remove', { id: ids[1] }, bia.cookie);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 1);
    // Exportação: lista sem hash.
    const exported = await post('/settings/export', { password: passphrase, code: await fresh(ana.id) }, one.session);
    const data = JSON.parse(await exported.text());
    assert.deepEqual(Object.keys(data.trusted_devices[0]).sort(), ['created_at', 'expires_at', 'id', 'label', 'last_used_at']);
    assert.doesNotMatch(JSON.stringify(data), /token_hash/);
    // Remover todos.
    await db.query(`INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at)
      VALUES ($1, repeat('a', 64), 'Chrome em Windows', now() + interval '1 day')`, [ana.id]);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 2);
    const all = await post('/settings/trusted/remove-all', {}, one.session);
    assert.match(await all.text(), /Todos os dispositivos lembrados foram removidos/);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 0);
  } finally { await close(); }
});

test('trocar a senha e desativar a 2FA apagam dispositivos lembrados e desafios pendentes', { timeout: 90000 }, async () => {
  const { db, login, register, enable, post, fresh, jar, cookiesOf, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    const remember = async () => {
      const response = await post('/login/code', { mode: 'totp', code: await fresh(ana.id), remember: '1' }, jar(await login(ana.email)));
      return cookiesOf(response)[0].split(';')[0];
    };
    const third = await remember();
    await login(ana.email);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 1);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 1);
    const changed = await post('/settings/password', { current: passphrase, password: 'outra-senha-bem-longa-1', confirm: 'outra-senha-bem-longa-1', code: await fresh(ana.id) }, third);
    assert.equal(changed.status, 200, 'troca de senha ok');
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0);
    // Desativar a 2FA apaga.
    await db.query("UPDATE account_totp SET enabled_at = enabled_at - interval '8 days'");
    const next = await post('/login/code', { mode: 'totp', code: await fresh(ana.id), remember: '1' }, jar(await post('/login', { email: ana.email, password: 'outra-senha-bem-longa-1' })));
    assert.equal(next.status, 303);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 1);
    const off = await post('/settings/2fa/disable', { password: 'outra-senha-bem-longa-1', code: await fresh(ana.id) }, cookiesOf(next)[0].split(';')[0]);
    assert.equal(off.status, 200);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 0);
    assert.equal((await post('/login', { email: ana.email, password: 'outra-senha-bem-longa-1' })).headers.get('location'), '/');
  } finally { await close(); }
});

test('limite de dispositivos lembrados: o mais antigo sai quando passa de 20', { timeout: 120000 }, async () => {
  const { db, login, register, enable, post, fresh, jar, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable(ana);
    await db.query(`INSERT INTO account_trusted_device (account_id, token_hash, label, created_at, expires_at)
      SELECT $1, lpad(n::text, 64, '0'), 'Antigo ' || n, clock_timestamp() - interval '1 hour' + n * interval '1 second', now() + interval '1 day'
      FROM generate_series(1, $2::int) n`, [ana.id, trustedLimit]);
    const response = await post('/login/code', { mode: 'totp', code: await fresh(ana.id), remember: '1' }, jar(await login(ana.email)));
    assert.equal(response.status, 303);
    const labels = (await db.query<{ label: string }>('SELECT label FROM account_trusted_device')).rows.map(row => row.label);
    assert(!labels.includes('Antigo 1'), 'o mais antigo saiu');
    assert(labels.includes('Antigo 2') && labels.includes('Chrome em Windows'));
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM account_trusted_device');
    assert.equal(rows[0].n, trustedLimit);
  } finally { await close(); }
});

test('exclusão da conta apaga desafios e dispositivos lembrados', { timeout: 60000 }, async () => {
  const { db, login, register, enable, post, fresh, jar, close } = await setup();
  try {
    const { eraseDueAccount } = await import('../apps/web/src/account-data.ts');
    const ana = await register('Ana');
    await enable(ana);
    await post('/login/code', { mode: 'totp', code: await fresh(ana.id), remember: '1' }, jar(await login(ana.email)));
    await login(ana.email);
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 1);
    await db.query("UPDATE account SET deletion_requested_at = now() - interval '8 days', deletion_due_at = now() - interval '1 day' WHERE id=$1", [ana.id]);
    assert.deepEqual(await eraseDueAccount(db, ana.id), { ok: true });
    assert.equal((await db.query('SELECT 1 FROM account_trusted_device')).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0);
  } finally { await close(); }
});

test('em https os cookies ganham __Host-, Secure e SameSite=Strict; sem prefixo é ignorado', { timeout: 60000 }, async () => {
  const { db, post, fresh, cookiesOf, close } = await setup('https://talkbyte.example');
  try {
    const sent = (path: string, fields: Record<string, string>, cookie = '') => post(path, fields, cookie);
    const reg = await sent('/register', { name: 'Ana', email: 'ana@example.test', password: passphrase, username: 'ana-dev', visible: '1' });
    assert.match(cookiesOf(reg)[0], /^__Host-tb_session=/);
    const { rows: [account] } = await db.query<{ id: string }>("SELECT id FROM account WHERE email='ana@example.test'");
    const session = cookiesOf(reg)[0].split(';')[0];
    await sent('/settings/2fa/start', { password: passphrase }, session);
    await sent('/settings/2fa/confirm', { code: await fresh(account.id) }, session);
    const first = await sent('/login', { email: 'ana@example.test', password: passphrase });
    const challenge = cookiesOf(first)[0];
    assert.match(challenge, /^__Host-tb_login=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=300; Secure$/);
    // O cookie sem prefixo (injetável por subdomínio) não vale.
    assert.equal((await sent('/login/code', { mode: 'totp', code: '000000' }, 'tb_login=' + challenge.split(';')[0].split('=')[1])).status, 401);
    const done = await sent('/login/code', { mode: 'totp', code: await fresh(account.id), remember: '1' }, challenge.split(';')[0]);
    assert.equal(done.status, 303);
    const trusted = cookiesOf(done).find(item => item.startsWith('__Host-tb_td_'))!;
    assert.match(trusted, /^__Host-tb_td_[0-9a-f]{16}=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000; Secure$/);
    const bare = trusted.split(';')[0].replace('__Host-', '');
    const stripped = await sent('/login', { email: 'ana@example.test', password: passphrase }, bare);
    assert.equal(stripped.headers.get('location'), '/login/code');
  } finally { await close(); }
});

// Lê de volta o SVG que a página de ativação serve: refaz a matriz a partir do path (M x y h w v1 h-w z) e decodifica.
function matrixOfSvg(svg: string) {
  const box = svg.match(/viewBox="0 0 (\d+) \d+"/)!;
  const total = Number(box[1]), size = total - 8;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  for (const match of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let i = 0; i < Number(match[3]); i++) modules[Number(match[2]) - 4][Number(match[1]) - 4 + i] = true;
  }
  return modules;
}

test('ativação: o QR servido na página decodifica para a URI otpauth da conta, sem script nem estilo inline', { timeout: 60000 }, async () => {
  const { db, post, register, secretOf, close } = await setup();
  try {
    const ana = await register('Ana');
    const response = await post('/settings/2fa/start', { password: passphrase }, ana.cookie);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    const html = await response.text();
    const svg = html.match(/<svg class="qr"[\s\S]*?<\/svg>/)![0];
    assert.doesNotMatch(svg, /<script|style=|\son\w+=|href=/i);
    const secret = await secretOf(ana.id);
    const decoded = decodeQr(matrixOfSvg(svg));
    assert.equal(decoded.errors, 0);
    assert.equal(decoded.text, `otpauth://totp/TalkByte:ana-dev?secret=${secret}&issuer=TalkByte&algorithm=SHA1&digits=6&period=30`);
    assert(html.includes(secret.match(/.{4}/g)!.join(' ')), 'a chave em texto continua como alternativa');
    // O QR não fica em lugar nenhum depois: nem na tela de configurações, nem no banco.
    assert.equal((await db.query("SELECT 1 FROM account_totp WHERE secret ~ '^[A-Z2-7]{32}$'")).rows.length, 0);
  } finally { await close(); }
});
