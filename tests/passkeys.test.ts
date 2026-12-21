import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { eraseDueAccount } from '../apps/web/src/account-data.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { passkeySupport, userHandle } from '../apps/web/src/passkeys.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { b64u, VirtualAuthenticator } from './support/virtual-authenticator.ts';

// Passkeys (WebAuthn, migração 1047): registro, login sem senha, segundo passo, remoção, exclusão e recusas. Autenticador virtual, contas sintéticas.
const passphrase = 'test-only-passphrase';
const changed = 'test-only-changed-passphrase';
const publicOrigin = 'https://talkbyte.example.test';
const rpId = 'talkbyte.example.test';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

async function setup(options: { origin?: string; desktop?: string } = {}) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, options.origin ?? publicOrigin, options.desktop, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const origin = options.origin ?? publicOrigin;
  // Cada requisição de teste vem de um IP diferente (proxy confiável), para não esbarrar no limite de 15 por minuto por IP.
  let sequence = 0;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(base + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, 'X-Forwarded-For': `203.0.${(++sequence >> 8) & 255}.${sequence & 255}`, Cookie: cookie, 'User-Agent': chrome, ...(options.desktop ? { 'x-talkbyte-desktop': options.desktop, Host: `127.0.0.1:${address.port}` } : {}),
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string>, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie: jar(response), email, id: row.id };
  }
  const secretOf = async (account: string) => db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account])).rows[0].secret, `totp:${account}`);
  const fresh = async (account: string) => { await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [account]); return totpCode(await secretOf(account)); };
  async function enable2fa(user: { id: string; cookie: string }) {
    await post('/settings/2fa/start', { password: passphrase }, user.cookie);
    await post('/settings/2fa/confirm', { code: await fresh(user.id) }, user.cookie);
  }
  const payload = (data: object) => ({ payload: JSON.stringify(data) });
  // Registra uma passkey pelo caminho HTTP completo (senha -> opções -> registro).
  async function addPasskey(user: { id: string; cookie: string }, device: VirtualAuthenticator, label = '', extra: Record<string, string> = {}) {
    const asked = await post('/settings/passkeys/options', { password: passphrase, label, ...extra }, user.cookie);
    assert.equal(asked.status, 200);
    const options = await asked.json() as { challenge: string; user: { id: string } };
    device.handle = Buffer.from(options.user.id, 'base64url');
    const made = device.create(options.challenge, origin, { flags: { bs: true } });
    return post('/settings/passkeys/register', payload({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject, label }), user.cookie);
  }
  async function challengeFor(path: string, cookie = '') {
    const response = await post(path, {}, cookie);
    assert.equal(response.status, 200);
    return (await response.json() as { challenge: string }).challenge;
  }
  const assertion = (device: VirtualAuthenticator, challenge: string, extra: Parameters<VirtualAuthenticator['get']>[2] = {}) => payload(device.get(challenge, origin, { user: true, ...extra }));
  const audit = async (action: string) => (await db.query<{ result: string; actor_id: string | null }>('SELECT result, actor_id::text FROM audit_event WHERE action = $1 ORDER BY id', [action])).rows;
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, register, enable2fa, fresh, addPasskey, challengeFor, assertion, payload, audit, jar, origin, base, close };
}

test('passkeySupport: rpId é o host; IP, desktop e http fora de localhost ficam sem a opção', () => {
  assert.deepEqual(passkeySupport('https://talkbyte.example.test', false), { available: true, rpId: 'talkbyte.example.test', origin: 'https://talkbyte.example.test' });
  assert.deepEqual(passkeySupport('http://localhost:3000', false), { available: true, rpId: 'localhost', origin: 'http://localhost:3000' });
  for (const origin of ['http://127.0.0.1:3000', 'http://[::1]:3000', 'http://192.168.0.5:3000', 'http://talkbyte.example.test']) assert.equal(passkeySupport(origin, false).available, false, origin);
  const desktop = passkeySupport('http://127.0.0.1:41000', true);
  assert.equal(desktop.available, false);
  assert.match(desktop.available ? '' : desktop.reason, /desktop/);
  assert.equal(passkeySupport('nao é url', false).available, false);
  assert.equal(userHandle('a').length, 32);
});

test('registro: exige senha (e código com 2FA), grava só a chave pública e lista sem chave', { timeout: 60000 }, async () => {
  const { db, post, get, register, enable2fa, fresh, addPasskey, audit, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal((await post('/settings/passkeys/options', { password: 'errada-errada' }, ana.cookie)).status, 403);
    assert.equal((await post('/settings/passkeys/options', { password: passphrase })).status, 401);
    const device = new VirtualAuthenticator(rpId);
    const done = await addPasskey(ana, device, 'Notebook da Ana');
    assert.equal(done.status, 200);
    const { rows: [row] } = await db.query<{ credential_id: string; public_key: string; alg: number; label: string; sign_count: string }>('SELECT credential_id, public_key, alg, label, sign_count::text FROM account_passkey');
    assert.equal(row.credential_id, b64u(device.id));
    assert.equal(row.alg, -7);
    assert.equal(row.label, 'Notebook da Ana');
    assert.equal(row.sign_count, '0');
    assert.deepEqual((await audit('passkey.register')).map(item => item.result), ['ok']);
    const html = await (await get('/settings', ana.cookie)).text();
    assert.match(html, /Notebook da Ana/);
    assert.doesNotMatch(html, new RegExp(row.credential_id));
    // O mesmo autenticador não entra duas vezes.
    assert.equal((await addPasskey(ana, device, 'de novo')).status, 409);
    // Com 2FA ativa, criar passkey também pede o código.
    await enable2fa(ana);
    assert.equal((await post('/settings/passkeys/options', { password: passphrase }, ana.cookie)).status, 403);
    assert.equal((await post('/settings/passkeys/options', { password: passphrase, code: await fresh(ana.id) }, ana.cookie)).status, 200);
    const { rows: [leak] } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM account_passkey_challenge WHERE purpose = $1', ['register']);
    assert.equal(leak.n, 1, 'um desafio de registro por conta');
  } finally { await close(); }
});

test('desafio de registro: uso único, expira, é da sessão e da conta que o pediu', { timeout: 60000 }, async () => {
  const { db, post, register, payload, origin, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const device = new VirtualAuthenticator(rpId);
    const ask = async (user: { cookie: string }) => (await (await post('/settings/passkeys/options', { password: passphrase }, user.cookie)).json() as { challenge: string }).challenge;
    const body = (challenge: string) => { const made = device.create(challenge, origin); return payload({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject }); };
    // Desafio da Ana usado pelo Beto: recusado (e queimado).
    const mine = await ask(ana);
    assert.equal((await post('/settings/passkeys/register', body(mine), beto.cookie)).status, 400);
    assert.equal((await post('/settings/passkeys/register', body(mine), ana.cookie)).status, 400, 'já consumido');
    // Vencido.
    const old = await ask(ana);
    await db.query("UPDATE account_passkey_challenge SET expires_at = clock_timestamp() - interval '1 second'");
    assert.equal((await post('/settings/passkeys/register', body(old), ana.cookie)).status, 400);
    // Desafio inventado e verificação que falha também queima o desafio.
    assert.equal((await post('/settings/passkeys/register', body(b64u(Buffer.alloc(32, 1))), ana.cookie)).status, 400);
    const bad = await ask(ana);
    const wrongOrigin = device.create(bad, 'https://evil.example.test');
    assert.equal((await post('/settings/passkeys/register', payload({ clientDataJSON: wrongOrigin.clientDataJSON, attestationObject: wrongOrigin.attestationObject }), ana.cookie)).status, 400);
    assert.equal((await post('/settings/passkeys/register', body(bad), ana.cookie)).status, 400, 'queimado mesmo com falha');
    // Sem verificação do usuário.
    const noUv = await ask(ana);
    const weak = device.create(noUv, origin, { flags: { uv: false } });
    assert.equal((await post('/settings/passkeys/register', payload({ clientDataJSON: weak.clientDataJSON, attestationObject: weak.attestationObject }), ana.cookie)).status, 400);
    assert.equal((await db.query('SELECT 1 FROM account_passkey')).rows.length, 0);
    // E o caminho feliz ainda funciona depois de tantas recusas.
    assert.equal((await post('/settings/passkeys/register', body(await ask(ana)), ana.cookie)).status, 200);
  } finally { await close(); }
});

for (const alg of ['es256', 'rs256'] as const) {
  test(`login com passkey (${alg}): sem senha e sem código, desafio de uso único, replay recusado`, { timeout: 60000 }, async () => {
    const { db, post, get, register, enable2fa, fresh, addPasskey, challengeFor, assertion, audit, jar, close } = await setup();
    try {
      const ana = await register('Ana');
      await enable2fa(ana);
      const device = new VirtualAuthenticator(rpId, alg);
      assert.equal((await addPasskey(ana, device, 'x', { code: await fresh(ana.id) })).status, 200);
      const challenge = await challengeFor('/login/passkey/options');
      const body = assertion(device, challenge);
      const ok = await post('/login/passkey/verify', body);
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { ok: true, redirect: '/' });
      const session = jar(ok);
      assert.equal((await get('/settings', session)).status, 200, 'sessão válida sem senha nem código');
      assert.equal((await audit('passkey.login')).length, 1);
      // Replay da mesma resposta: o desafio já foi usado.
      assert.equal((await post('/login/passkey/verify', body)).status, 401);
      assert.equal((await db.query('SELECT 1 FROM account_passkey_challenge')).rows.length, 0);
      // Segunda vez com desafio novo funciona (contador sobe).
      assert.equal((await post('/login/passkey/verify', assertion(device, await challengeFor('/login/passkey/options')))).status, 200);
      const { rows: [row] } = await db.query<{ sign_count: string; last_used_at: Date | null }>('SELECT sign_count::text, last_used_at FROM account_passkey');
      assert.equal(row.sign_count, '2');
      assert(row.last_used_at);
    } finally { await close(); }
  });
}

test('login com passkey: recusas (assinatura, origem, UV, vencido, credencial desconhecida, conta removida) e clonagem', { timeout: 60000 }, async () => {
  const { db, post, register, addPasskey, challengeFor, assertion, audit, origin, payload, close } = await setup();
  try {
    const ana = await register('Ana');
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device, 'a')).status, 200);
    const attempt = async (extra: Parameters<VirtualAuthenticator['get']>[2] = {}) => post('/login/passkey/verify', assertion(device, await challengeFor('/login/passkey/options'), extra));
    assert.equal((await attempt({ tamper: true })).status, 401);
    assert.equal((await post('/login/passkey/verify', payload(device.get(await challengeFor('/login/passkey/options'), 'https://evil.example.test', { user: true })))).status, 401);
    assert.equal((await attempt({ flags: { uv: false } })).status, 401);
    assert.equal((await attempt({ rpId: 'evil.example.test' })).status, 401);
    assert.equal((await attempt({ type: 'webauthn.create' })).status, 401);
    // Vencido.
    const old = await challengeFor('/login/passkey/options');
    await db.query("UPDATE account_passkey_challenge SET expires_at = clock_timestamp() - interval '1 second'");
    assert.equal((await post('/login/passkey/verify', assertion(device, old))).status, 401);
    // Desafio de registro não vale como desafio de login.
    const reg = (await (await post('/settings/passkeys/options', { password: passphrase }, ana.cookie)).json() as { challenge: string }).challenge;
    assert.equal((await post('/login/passkey/verify', assertion(device, reg))).status, 401);
    // Credencial desconhecida (outro autenticador).
    const stranger = new VirtualAuthenticator(rpId);
    assert.equal((await post('/login/passkey/verify', assertion(stranger, await challengeFor('/login/passkey/options')))).status, 401);
    // Corrida: o mesmo desafio em duas verificações ao mesmo tempo, só uma vale.
    const raced = await challengeFor('/login/passkey/options');
    const body = assertion(device, raced);
    const results = await Promise.all([post('/login/passkey/verify', body), post('/login/passkey/verify', body)]);
    assert.deepEqual(results.map(item => item.status).sort(), [200, 401]);
    // Clonagem: contador menor ou igual ao guardado.
    const counter = device.counter;
    assert.equal((await attempt({ count: counter })).status, 401);
    assert.equal((await attempt({ count: counter - 1 })).status, 401);
    assert.equal((await audit('passkey.clone_suspected')).length, 2);
    assert.equal((await attempt({ count: counter + 5 })).status, 200);
    assert.equal((await audit('passkey.login_failure')).length > 0, true);
    // Conta removida não entra.
    await db.query('UPDATE account SET removed_at = clock_timestamp() WHERE id = $1', [ana.id]);
    assert.equal((await attempt({ count: counter + 9 })).status, 401);
    void origin;
  } finally { await close(); }
});

test('contador 0 e 0: autenticadores que não contam continuam entrando', { timeout: 60000 }, async () => {
  const { post, register, addPasskey, challengeFor, assertion, close } = await setup();
  try {
    const ana = await register('Ana');
    const device = new VirtualAuthenticator(rpId);
    device.counts = false;
    assert.equal((await addPasskey(ana, device, 'a')).status, 200);
    for (let i = 0; i < 3; i++) assert.equal((await post('/login/passkey/verify', assertion(device, await challengeFor('/login/passkey/options')))).status, 200);
  } finally { await close(); }
});

test('limite de senhas por conta (1060): a espera não atinge a passkey, que entra mesmo com a conta em espera', { timeout: 90000 }, async () => {
  const { db, post, register, addPasskey, challengeFor, assertion, jar, close } = await setup();
  try {
    const ana = await register('Ana');
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device, 'a')).status, 200);
    for (let i = 0; i < 10; i++) assert.equal((await post('/login', { email: ana.email, password: 'senha-errada-1234' })).status, 401);
    assert.equal((await post('/login', { email: ana.email, password: passphrase })).status, 401, 'senha certa em espera: resposta genérica');
    const entered = await post('/login/passkey/verify', assertion(device, await challengeFor('/login/passkey/options')));
    assert.equal(entered.status, 200, 'a passkey não passa pelo contador de senhas');
    assert.match(jar(entered), /tb_session=|__Host-tb_session=/);
    assert.equal((await db.query('SELECT 1 FROM login_miss')).rows.length, 10, 'a passkey não grava nem apaga erros de senha');
  } finally { await close(); }
});

test('segundo passo: depois da senha, a passkey troca o login pendente por sessão; sem o cookie ou com outra conta, não', { timeout: 60000 }, async () => {
  const { db, post, get, register, enable2fa, fresh, addPasskey, challengeFor, assertion, jar, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    await enable2fa(ana);
    await enable2fa(beto);
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device, 'a', { code: await fresh(ana.id) })).status, 200);
    const other = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(beto, other, 'b', { code: await fresh(beto.id) })).status, 200);
    const login = await post('/login', { email: ana.email, password: passphrase });
    assert.equal(login.headers.get('location'), '/login/code');
    const pending = jar(login);
    const page = await (await get('/login/code', pending)).text();
    assert.match(page, /data-passkey="second"/);
    assert.match(page, /src="\/passkey\.js"/);
    assert.equal((await post('/login/code/passkey/options', {})).status, 401, 'sem cookie de login pendente');
    // Passkey do Beto no login pendente da Ana.
    const stolen = await challengeFor('/login/code/passkey/options', pending);
    assert.equal((await post('/login/code/passkey/verify', assertion(other, stolen), pending)).status, 401);
    const good = await challengeFor('/login/code/passkey/options', pending);
    const done = await post('/login/code/passkey/verify', assertion(device, good), pending);
    assert.equal(done.status, 200);
    assert.equal((await get('/settings', jar(done))).status, 200);
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge WHERE account_id = $1', [ana.id])).rows.length, 0, 'login pendente consumido');
    // Conta sem passkey não oferece o botão nem opções.
    const noKey = await register('Caio');
    await enable2fa(noKey);
    const pendingCaio = jar(await post('/login', { email: noKey.email, password: passphrase }));
    assert.doesNotMatch(await (await get('/login/code', pendingCaio)).text(), /data-passkey/);
    assert.equal((await post('/login/code/passkey/options', {}, pendingCaio)).status, 404);
  } finally { await close(); }
});

test('segundo passo: tentativas erradas contam para o limite do login pendente', { timeout: 60000 }, async () => {
  const { db, post, register, enable2fa, fresh, addPasskey, challengeFor, assertion, jar, close } = await setup();
  try {
    const ana = await register('Ana');
    await enable2fa(ana);
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device, 'a', { code: await fresh(ana.id) })).status, 200);
    const pending = jar(await post('/login', { email: ana.email, password: passphrase }));
    for (let i = 0; i < 5; i++) {
      const response = await post('/login/code/passkey/verify', assertion(device, await challengeFor('/login/code/passkey/options', pending), { tamper: true }), pending);
      assert.equal(response.status, 401);
    }
    assert.equal((await db.query('SELECT 1 FROM account_login_challenge')).rows.length, 0, 'login pendente apagado após 5 erros');
  } finally { await close(); }
});

test('remover passkey: pede senha, o aparelho removido não entra mais; trocar a senha NÃO apaga passkeys; excluir a conta apaga; exportação sem chave', { timeout: 90000 }, async () => {
  const { db, post, get, register, addPasskey, challengeFor, assertion, audit, close } = await setup();
  try {
    const ana = await register('Ana');
    const first = new VirtualAuthenticator(rpId);
    const second = new VirtualAuthenticator(rpId, 'rs256');
    await addPasskey(ana, first, 'Primeira');
    await addPasskey(ana, second, 'Segunda');
    const { rows: [target] } = await db.query<{ id: string }>("SELECT id FROM account_passkey WHERE label = 'Primeira'");
    assert.equal((await post('/settings/passkeys/remove', { id: target.id, password: 'errada-errada' }, ana.cookie)).status, 403);
    assert.equal((await db.query('SELECT 1 FROM account_passkey')).rows.length, 2);
    const removed = await post('/settings/passkeys/remove', { id: target.id, password: passphrase }, ana.cookie);
    assert.equal(removed.status, 200);
    assert.match(await removed.text(), /Passkey removida/);
    assert.equal((await audit('passkey.remove')).length, 1);
    assert.equal((await post('/login/passkey/verify', assertion(first, await challengeFor('/login/passkey/options')))).status, 401);
    // Trocar a senha mantém as passkeys (e a que sobrou continua entrando).
    const changedPassword = await post('/settings/password', { current: passphrase, password: changed, confirm: changed }, ana.cookie);
    assert.equal(changedPassword.status, 200);
    assert.equal((await db.query('SELECT 1 FROM account_passkey')).rows.length, 1);
    assert.equal((await post('/login/passkey/verify', assertion(second, await challengeFor('/login/passkey/options')))).status, 200);
    // Exportação: metadados, nunca credencial nem chave.
    const exported = await post('/settings/export', { password: changed }, ana.cookie);
    const text = await exported.text();
    const data = JSON.parse(text);
    assert.deepEqual(Object.keys(data.passkeys[0]).sort(), ['backed_up', 'created_at', 'id', 'label', 'last_used_at']);
    const { rows: [stored] } = await db.query<{ credential_id: string; public_key: string }>('SELECT credential_id, public_key FROM account_passkey');
    assert.equal(text.includes(stored.credential_id) || text.includes(stored.public_key), false);
    assert.doesNotMatch(await (await get('/settings', ana.cookie)).text(), new RegExp(stored.credential_id));
    // Exclusão da conta apaga passkeys e desafios.
    await db.query("INSERT INTO account_passkey_challenge (token_hash, purpose, account_id, expires_at) VALUES (repeat('a',64), 'second', $1, clock_timestamp() + interval '1 minute')", [ana.id]);
    await db.query("UPDATE account SET deletion_requested_at = clock_timestamp() - interval '8 days', deletion_due_at = clock_timestamp() - interval '1 day' WHERE id = $1", [ana.id]);
    assert.equal((await eraseDueAccount(db, ana.id, false, true)).ok, true);
    assert.equal((await db.query('SELECT 1 FROM account_passkey')).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM account_passkey_challenge WHERE account_id = $1', [ana.id])).rows.length, 0);
  } finally { await close(); }
});

test('limite de 10 passkeys por conta', { timeout: 90000 }, async () => {
  const { post, register, addPasskey, close } = await setup();
  try {
    const ana = await register('Ana');
    for (let i = 0; i < 10; i++) assert.equal((await addPasskey(ana, new VirtualAuthenticator(rpId), `k${i}`)).status, 200);
    assert.equal((await post('/settings/passkeys/options', { password: passphrase }, ana.cookie)).status, 409);
  } finally { await close(); }
});

test('rótulo: sem caracteres de controle nem marcas bidirecionais', { timeout: 60000 }, async () => {
  const { db, register, addPasskey, close } = await setup();
  try {
    const ana = await register('Ana');
    await addPasskey(ana, new VirtualAuthenticator(rpId), 'Meu‮ <b>PC</b>\u0007​');
    const { rows: [row] } = await db.query<{ label: string }>('SELECT label FROM account_passkey');
    assert.equal(row.label, 'Meu <b>PC</b>');
  } finally { await close(); }
});

test('app desktop e endereço IP: opção desativada com mensagem clara; o servidor recusa as rotas', { timeout: 60000 }, async () => {
  const desktop = await setup({ origin: 'http://127.0.0.1:1', desktop: 'chave-de-teste' });
  try {
    // A origem pública fictícia não casa com Host: o desktop confere só cabeçalho e porta; aqui basta ver o aviso na tela de login.
    const page = await (await desktop.get('/login')).text();
    assert.match(page, /Passkeys indisponíveis aqui/);
    assert.match(page, /aplicativo desktop/);
    assert.doesNotMatch(page, /data-passkey=/);
    assert.equal((await desktop.post('/login/passkey/options', {})).status, 400);
  } finally { await desktop.close(); }
  const ip = await setup({ origin: 'http://127.0.0.1:3000' });
  try {
    assert.match(await (await ip.get('/login')).text(), /endereço IP/);
    assert.equal((await ip.post('/login/passkey/options', {})).status, 400);
  } finally { await ip.close(); }
});

test('páginas com passkey carregam passkey.js sem script inline', { timeout: 60000 }, async () => {
  const { get, register, base, close } = await setup();
  try {
    const login = await (await get('/login')).text();
    assert.match(login, /<script src="\/passkey\.js" defer><\/script>/);
    assert.match(login, /data-passkey="login"/);
    const ana = await register('Ana');
    const settings = await (await get('/settings', ana.cookie)).text();
    assert.match(settings, /<script src="\/passkey\.js" defer><\/script>/);
    assert.match(settings, /data-passkey-register/);
    for (const html of [login, settings]) assert.equal([...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>/g)].length, 0);
    const script = await fetch(base + '/passkey.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type') ?? '', /javascript/);
    assert.match(script.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  } finally { await close(); }
});
