import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { parseTrustedProxies } from '../apps/web/src/client-ip.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { FactorRequired, requireActiveFactor, sessionIsStrong } from '../apps/web/src/privileged.ts';
import { rotateSession } from '../apps/web/src/session-rotation.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { expectedPhrase } from '../apps/web/src/emergency.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { VirtualAuthenticator } from './support/virtual-authenticator.ts';

// Passkey como segundo fator forte dos acessos privilegiados (privileged.ts, migração 1053): conta com 2FA OU passkey, e sessão aberta com
// fator forte. Contas e dados sintéticos; autenticador virtual; cada requisição vem de um IP diferente (proxy confiável).
const passphrase = 'test-only-passphrase';
const publicOrigin = 'https://talkbyte.example.test';
const rpId = 'talkbyte.example.test';
const sessionName = '__Host-tb_session';
const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db, publicOrigin, undefined, undefined, parseTrustedProxies('127.0.0.1'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(base + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: publicOrigin, 'X-Forwarded-For': `203.1.${(++sequence >> 8) & 255}.${sequence & 255}`, Cookie: cookie, 'User-Agent': chrome,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string>, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  const jar = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  const tokenOf = (cookie: string) => cookie.split(';').map(item => item.trim()).find(item => item.startsWith(sessionName + '='))?.split('=')[1] ?? '';
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: passphrase, username: name.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [email]);
    return { cookie: jar(response), email, id: row.id };
  }
  const fresh = async (account: string) => {
    await db.query('UPDATE account_totp SET last_step=0 WHERE account_id=$1', [account]);
    const { rows: [row] } = await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id=$1', [account]);
    return totpCode(db.secrets!.open(row.secret, `totp:${account}`));
  };
  async function enable2fa(user: { id: string; cookie: string }) {
    await post('/settings/2fa/start', { password: passphrase }, user.cookie);
    await post('/settings/2fa/confirm', { code: await fresh(user.id) }, user.cookie);
  }
  const payload = (data: object) => ({ payload: JSON.stringify(data) });
  async function addPasskey(user: { id: string; cookie: string }, device: VirtualAuthenticator, code = '') {
    const asked = await post('/settings/passkeys/options', { password: passphrase, code }, user.cookie);
    assert.equal(asked.status, 200);
    const options = await asked.json() as { challenge: string; user: { id: string } };
    device.handle = Buffer.from(options.user.id, 'base64url');
    const made = device.create(options.challenge, publicOrigin, { flags: { bs: true } });
    return post('/settings/passkeys/register', payload({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject, label: 'Chave' }), user.cookie);
  }
  const challengeFor = async (path: string, cookie = '') => (await (await post(path, {}, cookie)).json() as { challenge: string }).challenge;
  const assertion = (device: VirtualAuthenticator, challenge: string) => payload(device.get(challenge, publicOrigin, { user: true }));
  const passkeyLogin = async (device: VirtualAuthenticator) => {
    const done = await post('/login/passkey/verify', assertion(device, await challengeFor('/login/passkey/options')));
    assert.equal(done.status, 200);
    return jar(done);
  };
  async function stepUp(cookie: string, device: VirtualAuthenticator, purpose: string) {
    const { challenge } = await (await post('/settings/stepup/options', {}, cookie)).json() as { challenge: string };
    return post('/settings/stepup/verify', payload({ ...device.get(challenge, publicOrigin, { user: true }), purpose }), cookie);
  }
  const method = async (cookie: string) => (await db.query<{ auth_method: string | null }>('SELECT auth_method FROM session WHERE token_hash=$1', [hashToken(tokenOf(cookie))])).rows[0]?.auth_method;
  const close = async () => { delete process.env.TALKBYTE_PRIVACY_OFFICERS; delete process.env.TALKBYTE_FEED_MODERATORS; server.closeAllConnections(); server.close(); await db.close(); };
  return { db, post, get, jar, tokenOf, register, fresh, enable2fa, addPasskey, challengeFor, assertion, passkeyLogin, stepUp, method, payload, close };
}

const audit = '/settings/privacy/audit';

test('responsável só com passkey entra; com senha (conta sem 2FA e sem passkey) é barrado com a orientação certa', { timeout: 90000 }, async () => {
  const { post, get, jar, register, addPasskey, passkeyLogin, method, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    process.env.TALKBYTE_PRIVACY_OFFICERS = `${ana.id},${beto.id}`;
    assert.equal(await method(ana.cookie), 'password');
    // Beto: sem 2FA e sem passkey. A página 403 manda ativar a 2FA ou cadastrar uma passkey.
    const denied = await get(audit, beto.cookie);
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /ative a verificação em duas etapas ou cadastre uma passkey/);
    assert.equal((await get('/settings/privacy/emergency', beto.cookie)).status, 403);
    // Ana cadastra a passkey, mas a sessão atual foi aberta só com a senha: ainda não basta.
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device)).status, 200);
    const weak = await get(audit, ana.cookie);
    assert.equal(weak.status, 403);
    assert.match(await weak.text(), /Entre de novo com um segundo fator/);
    // Login com passkey: sessão forte, sem TOTP em lugar nenhum.
    const strong = await passkeyLogin(device);
    assert.equal(await method(strong), 'passkey');
    assert.equal((await get(audit, strong)).status, 200);
    assert.equal((await get('/settings/privacy/emergency', strong)).status, 200);
    assert.equal((await get('/settings/privacy/audit/verify', strong)).status, 200);
    // Quem não é responsável continua recebendo 404, não a página de segundo fator.
    const caio = await register('Caio');
    assert.equal((await get(audit, caio.cookie)).status, 404);
    void post; void jar;
  } finally { await close(); }
});

test('senha + passkey no segundo passo e senha + código valem; dispositivo lembrado e sessão só de senha não', { timeout: 120000 }, async () => {
  const { db, post, get, jar, register, enable2fa, fresh, addPasskey, challengeFor, assertion, method, close } = await setup();
  try {
    const ana = await register('Ana');
    process.env.TALKBYTE_PRIVACY_OFFICERS = ana.id;
    await enable2fa(ana);
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device, await fresh(ana.id))).status, 200);
    // Segundo passo com passkey.
    const pending = jar(await post('/login', { email: ana.email, password: passphrase }));
    const second = await post('/login/code/passkey/verify', assertion(device, await challengeFor('/login/code/passkey/options', pending)), pending);
    assert.equal(second.status, 200);
    const viaPasskey = jar(second);
    assert.equal(await method(viaPasskey), 'passkey');
    assert.equal((await get(audit, viaPasskey)).status, 200);
    // Senha + código do aplicativo, e lembrar o dispositivo.
    const pendingCode = jar(await post('/login', { email: ana.email, password: passphrase }));
    const coded = await post('/login/code', { code: await fresh(ana.id), remember: '1' }, pendingCode);
    assert.equal(coded.status, 303);
    const viaCode = jar(coded);
    assert.equal(await method(viaCode.split('; ').filter(item => item.startsWith(sessionName)).join('')), 'totp');
    assert.equal((await get(audit, viaCode)).status, 200);
    // Segundo login no mesmo navegador: o dispositivo lembrado dispensa o código, mas a sessão não vale como fator forte.
    const remembered = viaCode.split('; ').filter(item => !item.startsWith(sessionName)).join('; ');
    const again = await post('/login', { email: ana.email, password: passphrase }, remembered);
    assert.equal(again.headers.get('location'), '/');
    const trustedSession = jar(again).split('; ').filter(item => item.startsWith(sessionName)).join('');
    assert.equal(await method(trustedSession), 'trusted');
    const blocked = await get(audit, trustedSession);
    assert.equal(blocked.status, 403);
    assert.match(await blocked.text(), /Entre de novo com um segundo fator/);
    // Sessão antiga, sem registro de como foi aberta (nula), também não vale.
    await db.query("UPDATE session SET auth_method = NULL WHERE token_hash = $1", [hashToken(trustedSession.split('=')[1])]);
    assert.equal((await get(audit, trustedSession)).status, 403);
  } finally { await close(); }
});

test('a rotação do token herda como a sessão foi aberta: forte continua forte e fraca continua fraca', { timeout: 90000 }, async () => {
  const { db, get, tokenOf, register, addPasskey, passkeyLogin, method, close } = await setup();
  try {
    const ana = await register('Ana');
    process.env.TALKBYTE_PRIVACY_OFFICERS = ana.id;
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(ana, device)).status, 200);
    const strong = await passkeyLogin(device);
    const old = tokenOf(strong);
    await db.query("UPDATE session SET issued_at = clock_timestamp() - interval '7 hours' WHERE token_hash = $1", [hashToken(old)]);
    const rotated = await get('/settings', strong);
    const next = rotated.headers.getSetCookie().map(item => item.split(';')[0]).find(item => item.startsWith(sessionName + '=') && !item.endsWith('='))?.split('=')[1];
    assert(next && next !== old, 'a rotação trocou o token');
    assert.equal(await method(`${sessionName}=${next}`), 'passkey');
    assert.equal((await get(audit, `${sessionName}=${next}`)).status, 200);
    // Rotação direta (troca de senha, 2FA): mesma herança, também para a sessão fraca.
    const weak = await createSession(db, ana.id, 'password');
    const successor = await rotateSession(db, ana.id, weak, { force: true });
    assert(successor);
    assert.equal(await method(`${sessionName}=${successor}`), 'password');
    assert.equal((await get(audit, `${sessionName}=${successor}`)).status, 403);
    const legacy = await createSession(db, ana.id);
    await db.query('UPDATE session SET auth_method = NULL WHERE token_hash = $1', [hashToken(legacy)]);
    const legacyNext = await rotateSession(db, ana.id, legacy, { force: true });
    assert.equal(await method(`${sessionName}=${legacyNext}`), null);
  } finally { await close(); }
});

test('revogação emergencial com passkey no lugar do código: só passkey, uso único, finalidade certa; sem concessão não revoga', { timeout: 120000 }, async () => {
  const { db, post, get, register, addPasskey, passkeyLogin, stepUp, close } = await setup();
  try {
    const dan = await register('Dan');
    const beto = await register('Beto');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(dan, device)).status, 200);
    const strong = await passkeyLogin(device);
    const page = await (await get('/settings/privacy/emergency', strong)).text();
    assert.match(page, /data-passkey="stepup" data-purpose="emergency"/);
    assert.doesNotMatch(page, /name="code"/, 'conta só com passkey não tem campo de código');
    assert.match(page, /src="\/passkey\.js"/);
    const form = (extra: Record<string, string> = {}) => ({ account: beto.id, phrase: expectedPhrase(beto.id), password: passphrase, code: '', ...extra });
    const sessions = async () => (await db.query('SELECT 1 FROM session WHERE account_id = $1', [beto.id])).rows.length;
    assert.equal(await sessions(), 1);
    // Sem concessão: recusado, nada revogado.
    assert.equal((await post('/settings/privacy/emergency', form(), strong)).status, 403);
    assert.equal(await sessions(), 1);
    // Concessão de outra finalidade não vale.
    assert.equal((await stepUp(strong, device, 'export')).status, 200);
    assert.equal((await post('/settings/privacy/emergency', form(), strong)).status, 403);
    assert.equal(await sessions(), 1);
    // Código qualquer (a conta não tem 2FA) não substitui a passkey.
    assert.equal((await post('/settings/privacy/emergency', form({ code: '123456' }), strong)).status, 403);
    // Passkey da finalidade certa: revoga. A concessão é de uso único.
    assert.equal((await stepUp(strong, device, 'emergency')).status, 200);
    const done = await post('/settings/privacy/emergency', form(), strong);
    assert.equal(done.status, 200);
    assert.match(await done.text(), /Revogação concluída/);
    assert.equal(await sessions(), 0);
    assert.equal((await db.query("SELECT 1 FROM audit_event WHERE action='emergency.revoke' AND actor_id=$1", [dan.id])).rows.length, 1);
    assert.equal((await post('/settings/privacy/emergency', form(), strong)).status, 403, 'uso único');
    // Sessão só de senha não chega nem a gastar a senha: 403 antes.
    process.env.TALKBYTE_PRIVACY_OFFICERS = beto.id;
    const betoDevice = new VirtualAuthenticator(rpId);
    const betoLogin = await post('/login', { email: beto.email, password: passphrase });
    const weak = betoLogin.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
    assert.equal((await addPasskey({ id: beto.id, cookie: weak }, betoDevice)).status, 200);
    assert.equal((await stepUp(weak, betoDevice, 'emergency')).status, 200, 'o step-up em si vale para qualquer sessão da conta');
    assert.equal((await post('/settings/privacy/emergency', { account: dan.id, phrase: expectedPhrase(dan.id), password: passphrase, code: '' }, weak)).status, 403);
    assert.equal((await db.query('SELECT 1 FROM account_stepup_grant WHERE account_id=$1', [beto.id])).rows.length, 1, 'a concessão não foi gasta');
  } finally { await close(); }
});

test('revogação emergencial: conta com 2FA e passkey aceita o código ou a passkey', { timeout: 120000 }, async () => {
  const { db, post, get, register, enable2fa, fresh, addPasskey, passkeyLogin, stepUp, close } = await setup();
  try {
    const dan = await register('Dan');
    const beto = await register('Beto');
    process.env.TALKBYTE_PRIVACY_OFFICERS = dan.id;
    await enable2fa(dan);
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(dan, device, await fresh(dan.id))).status, 200);
    const strong = await passkeyLogin(device);
    const page = await (await get('/settings/privacy/emergency', strong)).text();
    assert.match(page, /name="code"/);
    assert.match(page, /data-purpose="emergency"/);
    const form = (extra: Record<string, string> = {}) => ({ account: beto.id, phrase: expectedPhrase(beto.id), password: passphrase, ...extra });
    assert.equal((await post('/settings/privacy/emergency', form({ code: '000000' }), strong)).status, 403);
    assert.equal((await stepUp(strong, device, 'emergency')).status, 200);
    assert.equal((await post('/settings/privacy/emergency', form({ code: '' }), strong)).status, 200);
    assert.equal((await db.query('SELECT 1 FROM session WHERE account_id = $1', [beto.id])).rows.length, 0);
    const again = await post('/settings/privacy/emergency', form({ code: await fresh(dan.id) }), strong);
    assert.equal(again.status, 200, 'o código do aplicativo continua valendo');
  } finally { await close(); }
});

test('moderador do Feed: mesma regra de conta e de sessão', { timeout: 90000 }, async () => {
  const { post, get, register, addPasskey, passkeyLogin, close } = await setup();
  try {
    const mod = await register('Mod');
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    assert.equal((await get('/posts/moderation', mod.cookie)).status, 403, 'senha sem 2FA');
    const device = new VirtualAuthenticator(rpId);
    assert.equal((await addPasskey(mod, device)).status, 200);
    assert.equal((await get('/posts/moderation', mod.cookie)).status, 403, 'conta com passkey, mas sessão só de senha');
    assert.equal((await get('/posts/moderation', await passkeyLogin(device))).status, 200);
    void post;
  } finally { await close(); }
});

test('requireActiveFactor: conta e sessão são conferidas no banco, por método de abertura', { timeout: 60000 }, async () => {
  const db = await openDatabase();
  try {
    const { rows: [a] } = await db.query<{ id: string }>("INSERT INTO account (email, name, password) VALUES ('a@officer.test', 'A', 'x:y') RETURNING id");
    const { rows: [b] } = await db.query<{ id: string }>("INSERT INTO account (email, name, password) VALUES ('b@officer.test', 'B', 'x:y') RETURNING id");
    const tokens = { password: await createSession(db, a.id, 'password'), trusted: await createSession(db, a.id, 'trusted'), totp: await createSession(db, a.id, 'totp'), passkey: await createSession(db, a.id, 'passkey') };
    // Sem fator na conta: nenhum método basta, e o motivo é a conta.
    for (const token of Object.values(tokens)) await assert.rejects(requireActiveFactor(db, a.id, 'officer', token), (error: unknown) => error instanceof FactorRequired && error.gap === 'account');
    // Passkey (UV obrigatória em todas) conta como fator da conta.
    await db.query("INSERT INTO account_passkey (account_id, credential_id, public_key, alg, label) VALUES ($1, $2, $3, -7, 'Chave')", [a.id, 'c'.repeat(43), 'p'.repeat(91)]);
    for (const weak of ['password', 'trusted'] as const) await assert.rejects(requireActiveFactor(db, a.id, 'moderator', tokens[weak]), (error: unknown) => error instanceof FactorRequired && error.gap === 'session');
    await requireActiveFactor(db, a.id, 'moderator', tokens.totp);
    await requireActiveFactor(db, a.id, 'officer', tokens.passkey);
    // Token de outra conta, inexistente ou vencido não vale.
    assert.equal(await sessionIsStrong(db, b.id, tokens.totp), false);
    assert.equal(await sessionIsStrong(db, a.id, 'x'.repeat(43)), false);
    await db.query("UPDATE session SET expires_at = clock_timestamp() - interval '1 second' WHERE token_hash = $1", [hashToken(tokens.totp)]);
    assert.equal(await sessionIsStrong(db, a.id, tokens.totp), false);
    // TOTP gerada mas não confirmada não conta como fator da conta.
    await db.query("INSERT INTO account_totp (account_id, secret) VALUES ($1, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')", [b.id]);
    await assert.rejects(requireActiveFactor(db, b.id, 'officer', await createSession(db, b.id, 'totp')), (error: unknown) => error instanceof FactorRequired && error.gap === 'account');
    await db.query('UPDATE account_totp SET enabled_at = clock_timestamp() WHERE account_id = $1', [b.id]);
    await requireActiveFactor(db, b.id, 'officer', await createSession(db, b.id, 'totp'));
    // Valor inválido é recusado pelo banco.
    await assert.rejects(db.query("UPDATE session SET auth_method = 'qualquer' WHERE account_id = $1", [a.id]));
  } finally { await db.close(); }
});
