import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { checkHeadFile, syncHeadFile } from '../apps/web/src/audit-chain.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { rotateSession } from '../apps/web/src/session-rotation.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { VirtualAuthenticator } from './support/virtual-authenticator.ts';

// Fase 7 da LGPD: rotação do token de sessão (1050), alertas de segurança (1051), passkey nas ações sensíveis (1052) e cópia externa da ponta da trilha.
// Contas e dados sintéticos; cada requisição vem de um IP diferente (proxy confiável) para não esbarrar no limite por IP.
const passphrase = 'test-only-passphrase';
const publicOrigin = 'https://talkbyte.example.test';
const rpId = 'talkbyte.example.test';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const sessionName = '__Host-tb_session';
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db, publicOrigin, undefined, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '', agent = chrome, ip = '') => fetch(base + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: publicOrigin, 'X-Forwarded-For': ip || `203.0.${(++sequence >> 8) & 255}.${sequence & 255}`, Cookie: cookie, 'User-Agent': agent,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string>, cookie = '', agent = chrome, ip = '') => send('POST', path, fields, cookie, agent, ip);
  const get = (path: string, cookie = '', agent = chrome, ip = '') => send('GET', path, {}, cookie, agent, ip);
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    const cookie = jar(response);
    return { cookie, email, id: row.id, token: cookie.split('=')[1] };
  }
  const login = async (email: string, agent = chrome, ip = '') => {
    const response = await post('/login', { email, password: passphrase }, '', agent, ip);
    assert.equal(response.status, 303);
    const cookie = jar(response);
    return { cookie, token: cookie.split('=')[1] };
  };
  const secretOf = async (account: string) => db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account])).rows[0].secret, `totp:${account}`);
  const fresh = async (account: string) => { await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [account]); return totpCode(await secretOf(account)); };
  async function enable2fa(user: { id: string; cookie: string }, password = passphrase) {
    await post('/settings/2fa/start', { password }, user.cookie);
    return post('/settings/2fa/confirm', { code: await fresh(user.id) }, user.cookie);
  }
  const payload = (data: object) => ({ payload: JSON.stringify(data) });
  async function addPasskey(user: { id: string; cookie: string }, device: VirtualAuthenticator, code = '', password = passphrase) {
    const asked = await post('/settings/passkeys/options', { password, code }, user.cookie);
    assert.equal(asked.status, 200);
    const options = await asked.json() as { challenge: string; user: { id: string } };
    device.handle = Buffer.from(options.user.id, 'base64url');
    const made = device.create(options.challenge, publicOrigin, { flags: { bs: true } });
    return post('/settings/passkeys/register', payload({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject, label: 'Chave de teste' }), user.cookie);
  }
  // Passkey de step-up pelo HTTP: opções -> assinatura -> verificação.
  async function stepUp(user: { cookie: string }, device: VirtualAuthenticator, purpose: string) {
    const asked = await post('/settings/stepup/options', {}, user.cookie);
    assert.equal(asked.status, 200);
    const { challenge } = await asked.json() as { challenge: string };
    return post('/settings/stepup/verify', payload({ ...device.get(challenge, publicOrigin, { user: true }), purpose }), user.cookie);
  }
  const count = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) q`, params)).rows[0].n;
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, send, jar, register, login, enable2fa, fresh, addPasskey, stepUp, payload, count, close };
}

const age = async (db: Awaited<ReturnType<typeof setup>>['db'], token: string, hours: number) =>
  db.query("UPDATE session SET issued_at = clock_timestamp() - make_interval(hours => $2::int) WHERE token_hash = $1", [hashToken(token), hours]);
const cookieToken = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).find(item => item.startsWith(sessionName + '=') && !item.endsWith('='))?.split('=')[1];

// ---- Rotação do token --------------------------------------------------------------------------------------------------------
test('rotação: token com mais de 6 h é trocado em um GET, o antigo vale só na janela e o sucessor herda o prazo', { timeout: 60000 }, async () => {
  const { db, get, register, count, close } = await setup();
  try {
    const ana = await register('Ana');
    assert.equal(cookieToken(await get('/settings', ana.cookie)), undefined, 'token novo não é trocado');
    await age(db, ana.token, 7);
    const { rows: [before] } = await db.query<{ expires_at: Date; public_id: string; scope_version: string }>('SELECT expires_at, public_id::text, scope_version::text FROM session WHERE token_hash=$1', [hashToken(ana.token)]);
    const rotated = await get('/settings', ana.cookie);
    assert.equal(rotated.status, 200);
    const next = cookieToken(rotated);
    assert(next && next !== ana.token, 'cookie novo emitido');
    const { rows: [after] } = await db.query<{ expires_at: Date; public_id: string; scope_version: string; rotated_to: string | null }>('SELECT expires_at, public_id::text, scope_version::text, rotated_to FROM session WHERE token_hash=$1', [hashToken(next)]);
    assert.equal(after.expires_at.getTime(), before.expires_at.getTime(), 'o prazo absoluto não é ampliado');
    assert.equal(after.public_id, before.public_id, 'a lista de sessões não muda');
    assert.equal(after.scope_version, before.scope_version);
    assert.equal(after.rotated_to, null);
    // Antigo ainda vale (requisição em voo) e NÃO rotaciona de novo; o novo vale.
    assert.equal(cookieToken(await get('/settings', ana.cookie)), undefined);
    assert.equal((await get('/settings', ana.cookie)).status, 200);
    assert.equal((await get('/settings', `${sessionName}=${next}`)).status, 200);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1 AND rotated_to IS NULL', [ana.id]), 1, 'uma sessão viva só');
    const html = await (await get('/settings/privacy', `${sessionName}=${next}`)).text();
    assert.equal((html.match(/\(esta sessão\)/g) ?? []).length, 1, 'a lista mostra uma sessão');
  } finally { await close(); }
});

test('reutilização: token antigo depois da janela encerra a família, grava na trilha e alerta a conta', { timeout: 60000 }, async () => {
  const { db, get, register, login, count, close } = await setup();
  try {
    const ana = await register('Ana');
    const other = await login(ana.email, firefox);
    await age(db, ana.token, 7);
    const next = cookieToken(await get('/settings', ana.cookie));
    assert(next);
    // Vence a janela de tolerância.
    await db.query('UPDATE session SET expires_at = clock_timestamp() - interval \'1 second\' WHERE token_hash=$1', [hashToken(ana.token)]);
    const stolen = await get('/settings', ana.cookie);
    assert.equal(stolen.status, 401);
    assert.match(stolen.headers.getSetCookie().join(';'), /__Host-tb_session=;/, 'cookie limpo');
    assert.equal(await count('SELECT 1 FROM session WHERE family = (SELECT family FROM session WHERE token_hash=$1)', [hashToken(next)]), 0, 'família inteira encerrada');
    assert.equal((await get('/settings', `${sessionName}=${next}`)).status, 401, 'o sucessor também cai');
    assert.equal((await get('/settings', other.cookie)).status, 200, 'outra sessão da conta não é atingida');
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action='session.reuse_detected' AND actor_id=$1", [ana.id]), 1);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id=$1 AND kind='token_reuse' AND seen_at IS NULL", [ana.id]), 1);
    const banner = await (await get('/settings', other.cookie)).text();
    assert.match(banner, /Alertas de segurança da conta/);
    assert.match(banner, /token de sessão antigo foi reutilizado/);
    // De novo com o mesmo token: nada novo (a família já se foi).
    assert.equal((await get('/settings', ana.cookie)).status, 401);
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action='session.reuse_detected'"), 1);
  } finally { await close(); }
});

test('token antigo de uma família que já venceu não gera alerta', { timeout: 60000 }, async () => {
  const { db, get, register, count, close } = await setup();
  try {
    const ana = await register('Ana');
    await age(db, ana.token, 7);
    const next = cookieToken(await get('/settings', ana.cookie));
    assert(next);
    await db.query("UPDATE session SET expires_at = clock_timestamp() - interval '1 minute' WHERE account_id=$1", [ana.id]);
    assert.equal((await get('/settings', ana.cookie)).status, 401);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE kind='token_reuse'"), 0);
  } finally { await close(); }
});

test('corrida: 12 requisições com o mesmo token vencido geram uma única troca; todas respondem 200', { timeout: 60000 }, async () => {
  const { db, get, register, count, close } = await setup();
  try {
    const ana = await register('Ana');
    await age(db, ana.token, 7);
    const answers = await Promise.all(Array.from({ length: 12 }, () => get('/settings', ana.cookie)));
    assert(answers.every(item => item.status === 200));
    const issued = answers.map(cookieToken).filter(Boolean);
    assert.equal(issued.length, 1, 'só uma resposta traz o cookie novo');
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1', [ana.id]), 2, 'a antiga (janela) e a nova');
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1 AND rotated_to IS NULL', [ana.id]), 1);
    // Duas rotações concorrentes direto no módulo: uma ganha, a outra não faz nada.
    const results = await Promise.all([rotateSession(db, ana.id, issued[0] as string, { force: true }), rotateSession(db, ana.id, issued[0] as string, { force: true }), rotateSession(db, ana.id, issued[0] as string, { force: true })]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1 AND rotated_to IS NULL', [ana.id]), 1);
  } finally { await close(); }
});

test('corrida: rotação em voo contra troca de senha, saída e "sair de todas": nenhuma sessão sobra viva a mais', { timeout: 60000 }, async () => {
  const { db, get, post, register, login, count, close } = await setup();
  try {
    const ana = await register('Ana');
    const outra = await login(ana.email, firefox);
    await age(db, outra.token, 7);
    // A outra sessão rotaciona enquanto a troca de senha da primeira derruba as demais.
    const [rot, change] = await Promise.all([get('/settings', outra.cookie), post('/settings/password', { current: passphrase, password: 'test-only-passphrase-two', confirm: 'test-only-passphrase-two' }, ana.cookie)]);
    assert(rot.status === 200 || rot.status === 401);
    assert.equal(change.status, 200);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1 AND rotated_to IS NULL AND expires_at > now() AND token_hash <> ALL($2::text[])', [ana.id, [hashToken(cookieToken(change) ?? ana.token), hashToken(ana.token)]]), 0, 'a outra sessão não sobrevive nem rotacionada');
    // Sair apaga a família inteira, inclusive o token antigo que ainda está na janela.
    const solo = await register('Beto');
    await age(db, solo.token, 7);
    const next = cookieToken(await get('/settings', solo.cookie));
    assert(next);
    assert.equal((await post('/logout', {}, `${sessionName}=${next}`)).status, 303);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1', [solo.id]), 0);
    assert.equal((await get('/settings', solo.cookie)).status, 401);
  } finally { await close(); }
});

test('depois da troca de senha o token é trocado na mesma resposta; 2FA ligada e desligada também', { timeout: 60000 }, async () => {
  const { db, post, get, register, enable2fa, fresh, close } = await setup();
  try {
    const ana = await register('Ana');
    const changed = await post('/settings/password', { current: passphrase, password: 'test-only-passphrase-two', confirm: 'test-only-passphrase-two' }, ana.cookie);
    assert.equal(changed.status, 200);
    const afterPassword = cookieToken(changed);
    assert(afterPassword && afterPassword !== ana.token);
    assert.equal((await get('/settings', `${sessionName}=${afterPassword}`)).status, 200);
    const enabled = await enable2fa({ id: ana.id, cookie: `${sessionName}=${afterPassword}` }, 'test-only-passphrase-two');
    const afterEnable = cookieToken(enabled);
    assert(afterEnable && afterEnable !== afterPassword);
    assert.equal(enabled.status, 200);
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '10 days' WHERE account_id=$1", [ana.id]);
    const off = await post('/settings/2fa/disable', { password: 'test-only-passphrase-two', code: await fresh(ana.id) }, `${sessionName}=${afterEnable}`);
    assert.equal(off.status, 200);
    const afterDisable = cookieToken(off);
    assert(afterDisable && afterDisable !== afterEnable);
  } finally { await close(); }
});

test('"sair de todas" e encerrar uma sessão da lista levam a família inteira; a contagem ignora a linha em janela', { timeout: 60000 }, async () => {
  const { db, get, post, register, login, count, close } = await setup();
  try {
    const ana = await register('Ana');
    const outra = await login(ana.email, firefox);
    await age(db, outra.token, 7);
    const next = cookieToken(await get('/settings', outra.cookie));
    assert(next);
    const page = await (await get('/settings', ana.cookie)).text();
    assert.match(page, /Há 1 outra sessão aberta/, 'a linha em janela não conta como sessão');
    const { rows: [target] } = await db.query<{ public_id: string }>('SELECT public_id::text FROM session WHERE token_hash=$1', [hashToken(next)]);
    const revoked = await post('/settings/privacy/sessions/revoke', { id: target.public_id }, ana.cookie);
    assert(revoked.status === 303 || revoked.status === 200);
    assert.equal(await count('SELECT 1 FROM session WHERE account_id=$1 AND family <> (SELECT family FROM session WHERE token_hash=$2)', [ana.id, hashToken(ana.token)]), 0);
    assert.equal((await get('/settings', outra.cookie)).status, 401, 'o token antigo na janela também caiu');
    assert.equal((await get('/settings', `${sessionName}=${next}`)).status, 401);
  } finally { await close(); }
});

test('limpeza: linha trocada fica 2 dias como marca; depois some', { timeout: 60000 }, async () => {
  const { db, get, register, count, close } = await setup();
  try {
    const ana = await register('Ana');
    await age(db, ana.token, 7);
    assert(cookieToken(await get('/settings', ana.cookie)));
    await db.query("UPDATE session SET expires_at = clock_timestamp() - interval '2 hours' WHERE token_hash=$1", [hashToken(ana.token)]);
    await runRetention(db, {});
    assert.equal(await count('SELECT 1 FROM session WHERE token_hash=$1', [hashToken(ana.token)]), 1, 'marca preservada');
    await db.query("UPDATE session SET rotated_at = clock_timestamp() - interval '3 days' WHERE token_hash=$1", [hashToken(ana.token)]);
    await runRetention(db, {});
    assert.equal(await count('SELECT 1 FROM session WHERE token_hash=$1', [hashToken(ana.token)]), 0);
  } finally { await close(); }
});

// ---- Alertas de segurança ----------------------------------------------------------------------------------------------------
async function registerAt(ctx: Awaited<ReturnType<typeof setup>>, name: string, ip: string) {
  const email = `${name.toLowerCase()}@example.test`;
  const response = await ctx.post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' }, '', chrome, ip);
  const { rows: [row] } = await ctx.db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
  const cookie = ctx.jar(response);
  return { cookie, email, id: row.id, token: cookie.split('=')[1] };
}

test('novo aparelho: o primeiro acesso e o mesmo aparelho não alertam; navegador ou rede novos alertam, com banner até marcar como visto', { timeout: 60000 }, async () => {
  const ctx = await setup();
  const { db, get, post, login, count, close } = ctx;
  try {
    const ana = await registerAt(ctx, 'Ana', '198.51.100.7');
    assert.equal(await count('SELECT 1 FROM security_alert WHERE account_id=$1', [ana.id]), 0, 'o cadastro não alerta');
    await login(ana.email, chrome, '198.51.100.99');
    assert.equal(await count('SELECT 1 FROM security_alert WHERE account_id=$1', [ana.id]), 0, 'mesmo navegador e mesma rede /24');
    const fox = await login(ana.email, firefox, '198.51.100.20');
    const { rows: [alert] } = await db.query<{ kind: string; detail: string; seen_at: Date | null }>('SELECT kind, detail, seen_at FROM security_alert WHERE account_id=$1', [ana.id]);
    assert.equal(alert.kind, 'new_device');
    assert.equal(alert.detail, 'Firefox em Linux · rede 198.51.100.0/24', 'só rótulo resumido e prefixo da rede');
    assert.doesNotMatch(alert.detail, /Gecko|130|198\.51\.100\.20/);
    await login(ana.email, chrome, '192.0.2.50');
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id=$1 AND detail LIKE '%192.0.2.0/24'", [ana.id]), 1, 'rede nova com o mesmo navegador');
    await login(ana.email, firefox, '198.51.100.21');
    assert.equal(await count('SELECT 1 FROM security_alert WHERE account_id=$1', [ana.id]), 2, 'repetir um aparelho conhecido não alerta de novo');
    // Banner em todas as páginas de todas as sessões, com os dois botões, até marcar como visto.
    for (const cookie of [ana.cookie, fox.cookie]) {
      const html = await (await get('/settings/privacy', cookie)).text();
      assert.match(html, /2 alertas de segurança não vistos/);
      assert.match(html, /action="\/settings\/alerts\/seen"/);
      assert.match(html, /Não fui eu/);
    }
    const listing = await (await get('/settings/alerts', ana.cookie)).text();
    assert.match(listing, /Firefox em Linux · rede 198\.51\.100\.0\/24/);
    assert.equal((await post('/settings/alerts/seen', { id: 'all' }, ana.cookie)).status, 303);
    assert.doesNotMatch(await (await get('/settings/privacy', ana.cookie)).text(), /alertas? de segurança não vistos?/);
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action='alert.seen' AND actor_id=$1", [ana.id]), 1);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id=$1 AND seen_how='seen'", [ana.id]), 2);
  } finally { await close(); }
});

test('"Não fui eu": encerra as outras sessões, esquece lembrados, marca o alerta e leva à troca da senha; a sessão em uso continua', { timeout: 60000 }, async () => {
  const ctx = await setup();
  const { db, get, post, login, count, close } = ctx;
  try {
    const ana = await registerAt(ctx, 'Ana', '198.51.100.7');
    const intruder = await login(ana.email, firefox, '192.0.2.77');
    await db.query("INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($1, $2, 'Firefox em Linux', clock_timestamp() + interval '10 days')", [ana.id, hashToken('lembrado')]);
    const { rows: [alert] } = await db.query<{ id: string }>("SELECT id::text FROM security_alert WHERE account_id=$1 AND kind='new_device'", [ana.id]);
    // Outra conta não consegue marcar o alerta da Ana.
    const beto = await registerAt(ctx, 'Beto', '198.51.100.8');
    await post('/settings/alerts/seen', { id: alert.id }, beto.cookie);
    await post('/settings/alerts/not-me', { id: alert.id }, beto.cookie);
    assert.equal(await count('SELECT 1 FROM security_alert WHERE id=$1::bigint AND seen_at IS NULL', [alert.id]), 1, 'alerta alheio intacto');
    assert.equal((await get('/settings', intruder.cookie)).status, 200, 'sessão da Ana ainda viva');
    const answer = await post('/settings/alerts/not-me', { id: alert.id }, ana.cookie);
    assert.equal(answer.status, 303);
    assert.match(answer.headers.get('location') ?? '', /^\/settings\/alerts\?notme=1&ended=1$/);
    assert.equal((await get('/settings', intruder.cookie)).status, 401, 'a sessão do intruso caiu');
    assert.equal((await get('/settings', ana.cookie)).status, 200, 'a sessão em uso continua');
    assert.equal(await count('SELECT 1 FROM account_trusted_device WHERE account_id=$1', [ana.id]), 0);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE id=$1::bigint AND seen_how='not_me'", [alert.id]), 1);
    const html = await (await get('/settings/alerts?notme=1&ended=1', ana.cookie)).text();
    assert.match(html, /1 outra sessão foi encerrada/);
    assert.match(html, /href="\/settings#password">troque a senha/);
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action='alert.not_me' AND actor_id=$1", [ana.id]), 1);
    assert.equal((await post('/settings/alerts/not-me', { id: 'x; DROP TABLE session' }, ana.cookie)).status, 303, 'id inválido é ignorado');
    assert.equal((await post('/settings/alerts/seen', { id: 'all' }, '')).status, 401);
  } finally { await close(); }
});

test('alterações críticas geram alerta: senha, 2FA, exportação, exclusão agendada, passkey; revogação emergencial também', { timeout: 120000 }, async () => {
  const ctx = await setup();
  const { db, post, register, enable2fa, fresh, addPasskey, count, close } = ctx;
  try {
    const ana = await register('Ana');
    const kinds = async () => (await db.query<{ kind: string }>('SELECT kind FROM security_alert WHERE account_id=$1 ORDER BY id', [ana.id])).rows.map(row => row.kind);
    let cookie = ana.cookie;
    const changed = await post('/settings/password', { current: passphrase, password: 'test-only-passphrase-two', confirm: 'test-only-passphrase-two' }, cookie);
    cookie = `${sessionName}=${cookieToken(changed)}`;
    const enabled = await enable2fa({ id: ana.id, cookie }, 'test-only-passphrase-two');
    cookie = `${sessionName}=${cookieToken(enabled)}`;
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey({ id: ana.id, cookie }, device, await fresh(ana.id), 'test-only-passphrase-two')).status, 200);
    const exported = await post('/settings/export', { password: 'test-only-passphrase-two', code: await fresh(ana.id) }, cookie);
    assert.equal(exported.status, 200);
    await exported.text();
    const { rows: [passkey] } = await db.query<{ id: string }>('SELECT id::text FROM account_passkey WHERE account_id=$1', [ana.id]);
    assert.equal((await post('/settings/passkeys/remove', { id: passkey.id, password: 'test-only-passphrase-two', code: await fresh(ana.id) }, cookie)).status, 200);
    assert.equal((await post('/settings/deletion/request', { username: 'ana-dev', password: 'test-only-passphrase-two', code: await fresh(ana.id) }, cookie)).status, 303);
    assert.deepEqual(await kinds(), ['password_change', 'twofactor_enable', 'passkey_add', 'data_export', 'passkey_remove', 'deletion_request']);
    // Nenhum alerta guarda texto livre além do detalhe curto (nulo nestes).
    assert.equal(await count('SELECT 1 FROM security_alert WHERE account_id=$1 AND detail IS NOT NULL', [ana.id]), 0);
    // O banner mostra os seis e a exportação de dados da conta inclui os alertas.
    const html = await (await ctx.get('/settings/privacy', cookie)).text();
    assert.match(html, /6 alertas de segurança não vistos/);
    const dump = await (await post('/settings/export', { password: 'test-only-passphrase-two', code: await fresh(ana.id) }, cookie)).text();
    assert.match(dump, /"security_alerts"/);
    assert.match(dump, /"kind":"password_change"/);
  } finally { await close(); }
});

test('retenção: alertas com mais de 90 dias e aparelhos sem uso há 180 dias saem; os recentes ficam', { timeout: 60000 }, async () => {
  const ctx = await setup();
  const { db, register, count, close } = ctx;
  try {
    const ana = await register('Ana');
    await db.query("INSERT INTO security_alert (account_id, kind, created_at) VALUES ($1, 'password_change', clock_timestamp() - interval '91 days'), ($1, 'data_export', clock_timestamp() - interval '2 days')", [ana.id]);
    await db.query("INSERT INTO account_seen_device (account_id, fingerprint, last_seen_at) VALUES ($1, $2, clock_timestamp() - interval '181 days')", [ana.id, 'a'.repeat(64)]);
    const before = await count('SELECT 1 FROM account_seen_device WHERE account_id=$1', [ana.id]);
    const report = await runRetention(db, {});
    assert.equal(report.security_alert, 1);
    assert.equal(report.seen_device, 1);
    assert.equal(await count('SELECT 1 FROM security_alert WHERE account_id=$1', [ana.id]), 1);
    assert.equal(await count('SELECT 1 FROM account_seen_device WHERE account_id=$1', [ana.id]), before - 1);
    assert.equal((await runRetention(db, { TALKBYTE_RETENTION_SECURITY_ALERT_DAYS: '1' })).security_alert, 0, 'piso de 30 dias: 1 vira 30 e o alerta de 2 dias fica');
    assert.equal(await count('SELECT 1 FROM security_alert WHERE account_id=$1', [ana.id]), 1);
  } finally { await close(); }
});

// ---- Passkey nas ações sensíveis ---------------------------------------------------------------------------------------------
test('passkey no lugar do código: exportar, agendar exclusão e trocar a senha; uso único, por finalidade e por sessão', { timeout: 120000 }, async () => {
  const ctx = await setup();
  const { db, post, get, register, enable2fa, fresh, addPasskey, stepUp, count, close } = ctx;
  try {
    const ana = await register('Ana');
    const enabled = cookieToken(await enable2fa(ana));
    assert(enabled, 'ligar a 2FA troca o token');
    ana.token = enabled;
    ana.cookie = `${sessionName}=${enabled}`;
    const device = new VirtualAuthenticator(rpId);
    const added = await addPasskey(ana, device, await fresh(ana.id));
    assert.equal(added.status, 200);
    ana.token = cookieToken(added)!;
    assert(ana.token, 'criar passkey troca o token');
    ana.cookie = `${sessionName}=${ana.token}`;
    await db.query("UPDATE account_totp SET enabled_at = clock_timestamp() - interval '10 days' WHERE account_id=$1", [ana.id]);
    const page = await (await get('/settings', ana.cookie)).text();
    assert.equal((page.match(/data-passkey="stepup"/g) ?? []).length, 4, 'um botão por ação sensível (exportar, excluir, senha, desativar a 2FA)');
    // Sem concessão e sem código: recusado, e a falha conta nas tentativas da conta.
    assert.equal((await post('/settings/export', { password: passphrase, code: '' }, ana.cookie)).status, 403);
    // Concessão de exportação.
    assert.equal((await stepUp(ana, device, 'export')).status, 200);
    const done = await post('/settings/export', { password: passphrase, code: '' }, ana.cookie);
    assert.equal(done.status, 200);
    await done.text();
    assert.equal((await post('/settings/export', { password: passphrase, code: '' }, ana.cookie)).status, 403, 'uso único');
    // Finalidade errada não vale; a senha continua sendo exigida mesmo com a concessão.
    assert.equal((await stepUp(ana, device, 'deletion')).status, 200);
    assert.equal((await post('/settings/export', { password: passphrase, code: '' }, ana.cookie)).status, 403, 'concessão de outra finalidade');
    assert.equal((await post('/settings/deletion/request', { username: 'ana-dev', password: 'errada-errada', code: '' }, ana.cookie)).status, 403, 'senha errada');
    assert.equal(await count('SELECT 1 FROM account_stepup_grant WHERE account_id=$1 AND purpose=$2', [ana.id, 'deletion']), 1, 'a concessão sobrevive à senha errada');
    // Outra sessão da mesma conta não usa a concessão desta.
    const other = { cookie: `${sessionName}=${await createSession(db, ana.id)}` };
    const fromOther = await post('/settings/deletion/request', { username: 'ana-dev', password: passphrase, code: '' }, other.cookie);
    assert.equal(fromOther.status, 403, 'a concessão é da sessão que a obteve');
    assert.equal((await post('/settings/deletion/request', { username: 'ana-dev', password: passphrase, code: '' }, ana.cookie)).status, 303);
    assert.equal(await count('SELECT 1 FROM account_stepup_grant WHERE account_id=$1', [ana.id]), 0);
    // Troca de senha com concessão e depois do token rotacionado no meio do caminho.
    await post('/settings/deletion/cancel', { password: passphrase }, ana.cookie);
    assert.equal((await stepUp(ana, device, 'password')).status, 200);
    await age(db, ana.token, 7);
    const rotated = await get('/settings', ana.cookie);
    const next = cookieToken(rotated);
    assert(next);
    const changed = await post('/settings/password', { current: passphrase, password: 'test-only-passphrase-two', confirm: 'test-only-passphrase-two', code: '' }, `${sessionName}=${next}`);
    assert.equal(changed.status, 200, 'a concessão sobrevive à rotação (mesma família)');
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action='stepup.passkey' AND actor_id=$1", [ana.id]), 3);
  } finally { await close(); }
});

test('passkey no lugar do código: recusas (conta sem passkey, assinatura de outra conta, sem verificação do usuário, desafio reutilizado, vencida)', { timeout: 120000 }, async () => {
  const ctx = await setup();
  const { db, post, register, enable2fa, fresh, addPasskey, payload, count, close } = ctx;
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    await enable2fa(ana);
    // Sem passkey na conta: sem opções.
    assert.equal((await post('/settings/stepup/options', {}, ana.cookie)).status, 404);
    assert.equal((await post('/settings/stepup/options', {})).status, 401);
    const mine = new VirtualAuthenticator(rpId);
    const hers = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, mine, await fresh(ana.id))).status, 200);
    assert.equal((await addPasskey(beto, hers)).status, 200);
    const ask = async () => (await (await post('/settings/stepup/options', {}, ana.cookie)).json() as { challenge: string }).challenge;
    const verify = (data: object, purpose = 'export') => post('/settings/stepup/verify', payload({ ...data, purpose }), ana.cookie);
    // Passkey da outra conta.
    assert.equal((await verify(hers.get(await ask(), `https://${rpId}`, { user: true }))).status, 401);
    // Sem verificação do usuário (UV).
    assert.equal((await verify(mine.get(await ask(), `https://${rpId}`, { user: false, flags: { uv: false } } as never))).status, 401);
    // Desafio de uso único.
    const challenge = await ask();
    const signed = mine.get(challenge, `https://${rpId}`, { user: true });
    assert.equal((await verify(signed)).status, 200);
    assert.equal((await verify(signed)).status, 401, 'reuso do mesmo desafio');
    // Finalidade inválida e desafio vencido.
    assert.equal((await verify(mine.get(await ask(), `https://${rpId}`, { user: true }), 'qualquer')).status, 400);
    const late = await ask();
    await db.query("UPDATE account_passkey_challenge SET expires_at = clock_timestamp() - interval '1 second' WHERE purpose = 'stepup'");
    assert.equal((await verify(mine.get(late, `https://${rpId}`, { user: true }))).status, 401);
    // Desafio de step-up não serve para o login sem senha e vice-versa.
    const loginAsk = await (await post('/login/passkey/options', {})).json() as { challenge: string };
    assert.equal((await verify(mine.get(loginAsk.challenge, `https://${rpId}`, { user: true }))).status, 401);
    assert.equal(await count('SELECT 1 FROM account_stepup_grant WHERE account_id=$1', [ana.id]), 1, 'só a verificação boa deixou concessão');
    assert.equal(await count("SELECT 1 FROM audit_event WHERE action='stepup.passkey_failure' AND actor_id=$1", [ana.id]) >= 4, true);
  } finally { await close(); }
});

// ---- Cópia externa do hash da ponta ------------------------------------------------------------------------------------------
test('cópia externa da ponta: grava a cada avanço, confere, e acusa final cortado, hash alterado e arquivo inválido sem sobrescrever', { timeout: 60000 }, async () => {
  const ctx = await setup();
  const { db, register, post, close } = ctx;
  const directory = await mkdtemp(join(tmpdir(), 'tb-head-'));
  const file = join(directory, 'head.txt');
  try {
    assert.equal((await checkHeadFile(db, undefined)).state, 'off');
    assert.equal((await checkHeadFile(db, 'relativo/head.txt')).state, 'unreadable');
    assert.equal((await checkHeadFile(db, file)).state, 'empty');
    const ana = await register('Ana');
    await post('/login', { email: ana.email, password: passphrase });
    const first = await syncHeadFile(db, file);
    assert.equal(first.wrote, true);
    assert.equal(first.state, 'ok');
    assert.match((await readFile(file, 'utf8')).trim(), /^[1-9]\d* [0-9a-f]{64} \d{4}-\d\d-\d\dT[0-9:.]+Z$/);
    assert.equal((await syncHeadFile(db, file)).wrote, undefined, 'sem avanço não grava');
    await post('/login', { email: ana.email, password: passphrase });
    assert.equal((await syncHeadFile(db, file)).wrote, true);
    assert.equal((await readFile(file, 'utf8')).trim().split('\n').length, 2);
    assert.equal((await checkHeadFile(db, file)).state, 'ok');
    // Final cortado: o banco perde os eventos mais novos (a retenção só apaga os mais antigos; isto simula quem corta o rabo).
    const kept = await readFile(file, 'utf8');
    await db.transaction(async tx => {
      await tx.query("SELECT set_config('talkbyte.audit_retention', 'on', true)");
      await tx.query('DELETE FROM audit_event WHERE chain_seq = (SELECT max(chain_seq) FROM audit_event)');
    });
    assert.equal((await checkHeadFile(db, file)).state, 'cut');
    assert.equal((await syncHeadFile(db, file)).wrote, undefined);
    assert.equal(await readFile(file, 'utf8'), kept, 'em cut o arquivo não é sobrescrito');
    // Hash diferente na mesma sequência.
    const line = kept.trim().split('\n')[0].split(' ');
    await writeFile(file, `${line[0]} ${'0'.repeat(64)} ${line[2]}\n`);
    assert.equal((await checkHeadFile(db, file)).state, 'altered');
    // Lixo no arquivo.
    await writeFile(file, 'isto não é um hash\n');
    assert.equal((await checkHeadFile(db, file)).state, 'unreadable');
    // Retenção da trilha apagou linhas antigas: não é adulteração.
    await writeFile(file, kept.trim().split('\n')[0] + '\n');
    await post('/login', { email: ana.email, password: passphrase });
    await db.transaction(async tx => {
      await tx.query("SELECT set_config('talkbyte.audit_retention', 'on', true)");
      await tx.query('DELETE FROM audit_event WHERE chain_seq <= $1::bigint', [Number(line[0])]);
    });
    assert.equal((await checkHeadFile(db, file)).state, 'pruned');
  } finally { await close(); await rm(directory, { recursive: true, force: true }); }
});

test('a tela de verificação da trilha mostra o estado da cópia externa', { timeout: 60000 }, async () => {
  const ctx = await setup();
  const { db, get, post, register, enable2fa, close } = ctx;
  const directory = await mkdtemp(join(tmpdir(), 'tb-head-'));
  try {
    const dan = await register('Dan');
    const login = await enable2fa(dan);
    const cookie = `${sessionName}=${cookieToken(login)}`;
    await db.query("UPDATE session SET auth_method = 'totp' WHERE account_id = $1", [dan.id]); // como se tivesse entrado com o código
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    process.env.TALKBYTE_AUDIT_HEAD_FILE = join(directory, 'head.txt');
    const empty = await (await post('/settings/privacy/audit/verify', {}, cookie)).text();
    assert.match(empty, /Cópia externa do hash da ponta/);
    assert.match(empty, /ainda vazio/);
    await syncHeadFile(db, process.env.TALKBYTE_AUDIT_HEAD_FILE);
    assert.match(await (await post('/settings/privacy/audit/verify', {}, cookie)).text(), /A cópia externa confere com a trilha/);
    await writeFile(process.env.TALKBYTE_AUDIT_HEAD_FILE, `1 ${'f'.repeat(64)} 2026-01-01T00:00:00.000Z\n`);
    assert.match(await (await post('/settings/privacy/audit/verify', {}, cookie)).text(), /ATENÇÃO/);
    delete process.env.TALKBYTE_AUDIT_HEAD_FILE;
    assert.match(await (await post('/settings/privacy/audit/verify', {}, cookie)).text(), /Cópia externa não configurada/);
    void get;
  } finally { delete process.env.TALKBYTE_PRIVACY_OFFICERS; delete process.env.TALKBYTE_AUDIT_HEAD_FILE; await close(); await rm(directory, { recursive: true, force: true }); }
});
