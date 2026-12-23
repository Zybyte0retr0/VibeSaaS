import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { createSession, getViewer, hashToken } from '../apps/web/src/auth.ts';
import { heartbeat, newPairing, pairDevice } from '../apps/web/src/bridge.ts';
import { changeMember, createInvite } from '../apps/web/src/collaboration.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { ReauthError } from '../apps/web/src/reauth.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { totpCode } from '../apps/web/src/two-factor.ts';
import { VirtualAuthenticator } from './support/virtual-authenticator.ts';

// Reautenticação nas ações que entregam acesso, revogação na troca de senha e encerramento das outras sessões. Tudo sintético.
const passphrase = 'test-only-passphrase';
const changed = 'test-only-passphrase-two';
const rpId = 'talkbyte.example.test';
const publicOrigin = `https://${rpId}`;

async function setup(passkeys = false) {
  const db = await openDatabase();
  const server = createTalkByteServer(db, passkeys ? publicOrigin : undefined);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const origin = passkeys ? publicOrigin : base;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(base + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined, signal: AbortSignal.timeout(20000),
    headers: { Origin: origin, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }
  });
  const post = (path: string, fields: Record<string, string> = {}, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  const name = passkeys ? '__Host-tb_session' : 'tb_session';
  const tokenOf = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);
  const newCookie = (response: Response) => response.headers.getSetCookie().find(item => item.startsWith(name + '='))?.split(';')[0];
  async function register(who: string) {
    const email = `${who.toLowerCase()}@example.test`;
    const response = await post('/register', { name: who, email, age: '1', password: passphrase, username: who.toLowerCase() + '-dev', visible: '1' });
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id = a.id WHERE a.email = $1', [email]);
    const cookie = newCookie(response)!;
    return { cookie, email, id: row.id, ws: row.ws, scope: '?workspace=' + row.ws, get token() { return tokenOf(this.cookie); } };
  }
  const session = async (account: string) => `${name}=${await createSession(db, account)}`;
  const code = async (account: string) => {
    await db.query('UPDATE account_totp SET last_step = 0 WHERE account_id = $1', [account]);
    return totpCode(db.secrets!.open((await db.query<{ secret: string }>('SELECT secret FROM account_totp WHERE account_id = $1', [account])).rows[0].secret, `totp:${account}`));
  };
  async function enable(user: { id: string; cookie: string }) {
    assert.equal((await post('/settings/2fa/start', { password: passphrase }, user.cookie)).status, 200);
    const done = await post('/settings/2fa/confirm', { code: await code(user.id) }, user.cookie);
    assert.equal(done.status, 200);
    user.cookie = newCookie(done) ?? user.cookie;
    return [...(await done.text()).matchAll(/<code>([A-Z2-7]{4}(?:-[A-Z2-7]{4}){3})<\/code>/g)].map(match => match[1]);
  }
  const payload = (data: object) => ({ payload: JSON.stringify(data) });
  async function addPasskey(user: { id: string; cookie: string }, device: VirtualAuthenticator, factor = '') {
    const asked = await post('/settings/passkeys/options', { password: passphrase, code: factor }, user.cookie);
    assert.equal(asked.status, 200);
    const options = await asked.json() as { challenge: string; user: { id: string } };
    device.handle = Buffer.from(options.user.id, 'base64url');
    const made = device.create(options.challenge, publicOrigin, { flags: { bs: true } });
    const done = await post('/settings/passkeys/register', payload({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject, label: 'Chave sintética' }), user.cookie);
    assert.equal(done.status, 200);
    user.cookie = newCookie(done) ?? user.cookie;
  }
  async function stepUp(cookie: string, device: VirtualAuthenticator, purpose: string) {
    const asked = await post('/settings/stepup/options', {}, cookie);
    assert.equal(asked.status, 200);
    const { challenge } = await asked.json() as { challenge: string };
    assert.equal((await post('/settings/stepup/verify', payload({ ...device.get(challenge, publicOrigin, { user: true }), purpose }), cookie)).status, 200);
  }
  const count = async (sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) q`, params)).rows[0].n;
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); };
  return { db, base, origin, send, post, get, register, session, code, enable, addPasskey, stepUp, newCookie, tokenOf, count, close };
}

const pairings = 'SELECT 1 FROM device_pairing WHERE workspace_id = $1';

test('parear um Bridge exige a senha: sem ela, errada, limite de tentativas, sessão revogada e alerta', { timeout: 120000 }, async () => {
  const { db, post, register, count, close } = await setup();
  try {
    const ana = await register('Ana');
    const path = '/devices/pair' + ana.scope;
    for (const fields of [{} as Record<string, string>, { password: '' }, { password: 'senha-errada-123' }]) {
      const response = await post(path, fields, ana.cookie);
      assert.equal(response.status, 403);
      const html = await response.text();
      assert.match(html, /Senha incorreta\./);
      assert.doesNotMatch(html, /pairing-code|senha-errada-123/);
    }
    assert.equal(await count(pairings, [ana.ws]), 0);
    const ok = await post(path, { password: passphrase }, ana.cookie);
    assert.equal(ok.status, 201);
    const html = await ok.text();
    assert.match(html, /pairing-code/);
    assert(!html.includes(passphrase));
    assert.equal(await count(pairings, [ana.ws]), 1);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id = $1 AND kind = 'bridge_pair'", [ana.id]), 1);
    // Sessão revogada: nem pela rota nem pela função.
    const token = ana.token;
    await db.query('DELETE FROM session WHERE account_id = $1', [ana.id]);
    assert.equal((await post(path, { password: passphrase }, ana.cookie)).status, 401);
    assert.equal(await newPairing(db, ana.ws, ana.id, token, { password: passphrase }), undefined);
    await assert.rejects(newPairing(db, ana.ws, ana.id, token), ReauthError);
    assert.equal(await count(pairings, [ana.ws]), 1);
    // Cinco erros em 15 minutos: nem a senha certa passa.
    const beto = await register('Beto');
    for (let i = 0; i < 5; i++) assert.equal((await post('/devices/pair' + beto.scope, { password: 'errada-' + i }, beto.cookie)).status, 403);
    assert.equal((await post('/devices/pair' + beto.scope, { password: passphrase }, beto.cookie)).status, 429);
    assert.equal(await count(pairings, [beto.ws]), 0);
  } finally { await close(); }
});

test('parear com 2FA: código ou passkey da mesma sessão e finalidade, uso único, limite de códigos', { timeout: 120000 }, async () => {
  const { post, get, register, session, code, enable, addPasskey, stepUp, count, close } = await setup(true);
  try {
    const ana = await register('Ana');
    await enable(ana);
    const key = new VirtualAuthenticator(rpId);
    await addPasskey(ana, key, await code(ana.id));
    const path = '/devices/pair' + ana.scope;
    const page = await (await get('/devices' + ana.scope, ana.cookie)).text();
    assert.match(page, /name="code"/);
    assert.match(page, /data-purpose="bridge_pair"/);
    assert.match(page, /src="\/passkey\.js"/);
    const pair = async (fields: Record<string, string> = {}, cookie = ana.cookie) => (await post(path, { password: passphrase, ...fields }, cookie)).status;
    assert.equal(await pair(), 403, 'sem código');
    assert.equal(await pair({ code: '000000' }), 403, 'código errado');
    await stepUp(ana.cookie, key, 'password');
    assert.equal(await pair(), 403, 'concessão de outra finalidade');
    const other = await session(ana.id);
    await stepUp(other, key, 'bridge_pair');
    assert.equal(await pair(), 403, 'concessão de outra sessão');
    assert.equal(await count(pairings, [ana.ws]), 0);
    // O acerto pelo código zera os erros.
    assert.equal(await pair({ code: await code(ana.id) }), 201);
    await stepUp(ana.cookie, key, 'bridge_pair');
    assert.equal((await post(path, { password: 'senha-errada-123' }, ana.cookie)).status, 403, 'a passkey não dispensa a senha');
    assert.equal(await pair(), 201);
    assert.equal(await pair(), 403, 'uso único');
    for (let i = 0; i < 5; i++) await pair({ code: '00000' + i });
    assert.equal(await pair({ code: await code(ana.id) }), 429);
    assert.equal(await count(pairings, [ana.ws]), 2);
  } finally { await close(); }
});

test('convite e promoção a administrador exigem reautenticação; os demais papéis seguem sem atrito', { timeout: 120000 }, async () => {
  const { db, post, get, register, code, enable, count, close } = await setup();
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const invites = "SELECT 1 FROM invitation WHERE workspace_id = $1 AND role = 'administrator'";
    const role = async () => (await db.query<{ role: string }>('SELECT role FROM membership WHERE workspace_id = $1 AND account_id = $2', [ana.ws, beto.id])).rows[0]?.role;
    // Membro e convidado: como antes.
    assert.equal((await post('/access/invites' + ana.scope, { role: 'guest', days: '30' }, ana.cookie)).status, 201);
    const invited = await post('/access/invites' + ana.scope, { role: 'member' }, ana.cookie);
    assert.equal(invited.status, 201);
    const invite = (await invited.text()).match(/name="invite-code" readonly value="([\w-]+)"/)![1];
    assert.equal((await post('/invites/accept', { code: invite }, beto.cookie)).status, 303);
    assert.equal((await post('/access/role' + ana.scope, { id: beto.id, role: 'guest', days: '30' }, ana.cookie)).status, 303);
    assert.equal((await post('/access/role' + ana.scope, { id: beto.id, role: 'member' }, ana.cookie)).status, 303);

    const refuse = async (path: string, fields: Record<string, string>, message = /Senha incorreta\./, status = 403) => {
      const response = await post(path + ana.scope, fields, ana.cookie);
      assert.equal(response.status, status);
      const html = await response.text();
      assert.match(html, message);
      assert.doesNotMatch(html, /senha-errada-123/);
      return html;
    };
    const kept = await refuse('/access/invites', { role: 'administrator' });
    assert.match(kept, /<option value="administrator" selected>/);
    await refuse('/access/invites', { role: 'administrator', password: 'senha-errada-123' });
    const promote = { id: beto.id, role: 'administrator' };
    assert.match(await refuse('/access/role', promote), /<option value="administrator" selected>/);
    await refuse('/access/role', { ...promote, password: 'senha-errada-123' });
    assert.equal(await count(invites, [ana.ws]), 0);
    assert.equal(await role(), 'member');
    // As funções recusam sozinhas, sem depender da rota.
    await assert.rejects(createInvite(db, ana.ws, ana.id, ana.token, 'administrator'), ReauthError);
    await assert.rejects(changeMember(db, ana.ws, ana.id, ana.token, beto.id, 'administrator'), ReauthError);

    assert.equal((await post('/access/invites' + ana.scope, { role: 'administrator', password: passphrase }, ana.cookie)).status, 201);
    assert.equal((await post('/access/role' + ana.scope, { ...promote, password: passphrase }, ana.cookie)).status, 303);
    assert.equal(await role(), 'administrator');
    assert.equal(await count(invites, [ana.ws]), 1);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id = $1 AND kind IN ('admin_invite','admin_promotion')", [ana.id]), 2);
    assert.match(await (await get('/settings/alerts', ana.cookie)).text(), /promovida a administrador/);
    // Administrador não concede o papel: recusa de sempre, sem pedir a senha dele.
    assert.equal((await post('/access/invites' + ana.scope, { role: 'administrator', password: passphrase }, beto.cookie)).status, 404);

    await enable(ana);
    await refuse('/access/invites', { role: 'administrator', password: passphrase }, /Informe um código válido/);
    await refuse('/access/invites', { role: 'administrator', password: passphrase, code: '000000' }, /Informe um código válido/);
    assert.equal(await count(invites, [ana.ws]), 1);
    assert.equal((await post('/access/invites' + ana.scope, { role: 'administrator', password: passphrase, code: await code(ana.id) }, ana.cookie)).status, 201);
    // Sessão revogada: a função não grava.
    const token = ana.token;
    await db.query('DELETE FROM session WHERE account_id = $1', [ana.id]);
    assert.equal(await createInvite(db, ana.ws, ana.id, token, 'administrator', null, { password: passphrase, code: await code(ana.id) }), undefined);
    assert.equal(await count(invites, [ana.ws]), 2);
  } finally { await close(); }
});

async function furnish(ctx: Awaited<ReturnType<typeof setup>>, user: { id: string; ws: string; token: string }, tag: string) {
  const { db, session } = ctx;
  const pairing = await newPairing(db, user.ws, user.id, user.token, { password: passphrase });
  assert(pairing && pairing !== 'limit');
  const bridge = await pairDevice(db, pairing.code, 'PC ' + tag);
  assert(bridge && bridge !== 'limit');
  assert(await newPairing(db, user.ws, user.id, user.token, { password: passphrase }));
  const { rows: [job] } = await db.query<{ id: string }>(
    "INSERT INTO agent_job (owner_id, workspace_id, device_id, model, state, sequence) VALUES ($1, $2, $3, 'm', 'running', 2) RETURNING id", [user.id, user.ws, bridge.id]);
  const hex = () => randomBytes(32).toString('hex');
  await db.query("INSERT INTO device_phone (owner_id, phone_hash, label) VALUES ($1, $2, 'Celular')", [user.id, hex()]);
  await db.query(`INSERT INTO device_link_code (owner_id, workspace_id, device_id, issuer_family, code_hash, expires_at)
    VALUES ($1, $2, $3, gen_random_uuid(), $4, clock_timestamp() + interval '5 minutes')`, [user.id, user.ws, bridge.id, hex()]);
  await db.query("INSERT INTO push_subscription (account_id, session_family, endpoint_hash, sealed, label) VALUES ($1, gen_random_uuid(), $2, 'x', 'Navegador')", [user.id, hex()]);
  await db.query("INSERT INTO account_trusted_device (account_id, token_hash, label, expires_at) VALUES ($1, $2, 'Chrome', clock_timestamp() + interval '10 days')", [user.id, hex()]);
  await db.query("INSERT INTO account_passkey (account_id, credential_id, public_key, alg, label) VALUES ($1, $2, $3, -7, 'Chave antiga')", [user.id, 'c'.repeat(43) + tag, 'p'.repeat(91)]);
  const other = await session(user.id);
  assert(await createInvite(db, user.ws, user.id, user.token, 'administrator', null, { password: passphrase }));
  assert(await createInvite(db, user.ws, user.id, user.token, 'member'));
  return { bridge: bridge.token, job: job.id, other };
}

const access = async (ctx: Awaited<ReturnType<typeof setup>>, account: string, ws: string) => ({
  devices: await ctx.count('SELECT 1 FROM device WHERE workspace_id = $1 AND revoked_at IS NULL', [ws]),
  pairings: await ctx.count(pairings, [ws]),
  jobs: await ctx.count("SELECT 1 FROM agent_job WHERE workspace_id = $1 AND state = 'running'", [ws]),
  phones: await ctx.count('SELECT 1 FROM device_phone WHERE owner_id = $1', [account]),
  codes: await ctx.count('SELECT 1 FROM device_link_code WHERE owner_id = $1', [account]),
  push: await ctx.count('SELECT 1 FROM push_subscription WHERE account_id = $1', [account]),
  trusted: await ctx.count('SELECT 1 FROM account_trusted_device WHERE account_id = $1', [account]),
  admin: await ctx.count("SELECT 1 FROM invitation WHERE creator_id = $1 AND role = 'administrator' AND revoked_at IS NULL", [account]),
  member: await ctx.count("SELECT 1 FROM invitation WHERE creator_id = $1 AND role = 'member' AND revoked_at IS NULL", [account]),
  passkeys: await ctx.count('SELECT 1 FROM account_passkey WHERE account_id = $1', [account])
});
const full = { devices: 1, pairings: 1, jobs: 1, phones: 1, codes: 1, push: 1, trusted: 1, admin: 1, member: 1, passkeys: 1 };

test('troca de senha revoga Bridge, pareamentos, aparelhos, push, sessões, lembrados e convites de administrador; passkeys só se marcado', { timeout: 120000 }, async () => {
  const ctx = await setup();
  const { db, post, get, register, newCookie, count, close } = ctx;
  try {
    const ana = await register('Ana');
    const beto = await register('Beto');
    const mine = await furnish(ctx, ana, 'a');
    const theirs = await furnish(ctx, beto, 'b');
    const settings = await (await get('/settings', ana.cookie)).text();
    assert.match(settings, /computadores terão de ser pareados de novo/);
    assert.match(settings, /Chave antiga<\/strong><br><small>Criada em/);
    assert.match(settings, /<input type="checkbox" name="passkeys" value="remove"> Remover também as passkeys/);
    // Recusada: nada muda e a marcação fica.
    const refused = await post('/settings/password', { current: passphrase, password: changed, confirm: 'diferente-123456', passkeys: 'remove' }, ana.cookie);
    assert.equal(refused.status, 400);
    assert.match(await refused.text(), /value="remove" checked/);
    assert.deepEqual(await access(ctx, ana.id, ana.ws), full);

    const done = await post('/settings/password', { current: passphrase, password: changed, confirm: changed }, ana.cookie);
    assert.equal(done.status, 200);
    const text = await done.text();
    assert.match(text, /1 computador do Bridge foi revogado/);
    assert.match(text, /1 passkey continua valendo/);
    ana.cookie = newCookie(done)!;
    assert.deepEqual(await access(ctx, ana.id, ana.ws), { devices: 0, pairings: 0, jobs: 0, phones: 0, codes: 0, push: 0, trusted: 0, admin: 0, member: 1, passkeys: 1 });
    assert.equal(await heartbeat(db, mine.bridge), false);
    assert.equal(await count("SELECT 1 FROM agent_job_event WHERE session_id = $1 AND reason = 'device_revoked'", [mine.job]), 1);
    assert.equal((await get('/settings', mine.other)).status, 401);
    assert.equal((await get('/settings', ana.cookie)).status, 200);
    // A outra conta não muda.
    assert.deepEqual(await access(ctx, beto.id, beto.ws), full);
    assert.equal(await heartbeat(db, theirs.bridge), true);
    assert.equal((await get('/settings', theirs.other)).status, 200);

    const again = await post('/settings/password', { current: changed, password: passphrase, confirm: passphrase, passkeys: 'remove' }, ana.cookie);
    assert.equal(again.status, 200);
    assert.match(await again.text(), /As passkeys foram removidas/);
    assert.equal((await access(ctx, ana.id, ana.ws)).passkeys, 0);
    assert.equal(await count("SELECT 1 FROM security_alert WHERE account_id = $1 AND kind = 'passkey_remove'", [ana.id]), 1);
  } finally { await close(); }
});

// Fluxo ao vivo de um canal: resolve quando o servidor o encerra.
async function openStream(ctx: Awaited<ReturnType<typeof setup>>, cookie: string, ws: string) {
  const viewer = await getViewer(ctx.db, ctx.tokenOf(cookie));
  assert(viewer);
  const { rows: [channel] } = await ctx.db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id = $1 LIMIT 1', [ws]);
  const revision = hashToken(viewer.scope + ':' + viewer.active!.access_version);
  const response = await fetch(`${ctx.base}/events?workspace=${ws}&channel=${channel.id}&v=${revision}`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(20000) });
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  return async () => { for (;;) if ((await reader.read()).done) return true; };
}

test('ligar e desligar a 2FA e criar e remover passkey encerram as outras sessões e os fluxos delas; a atual segue com token novo', { timeout: 180000 }, async () => {
  const ctx = await setup(true);
  const { db, post, get, register, session, code, enable, addPasskey, newCookie, count, close } = ctx;
  try {
    const ana = await register('Ana');
    const act = async (label: string, run: () => Promise<void>) => {
      const other = await session(ana.id);
      const closed = await openStream(ctx, other, ana.ws);
      const before = ana.cookie;
      await run();
      assert.notEqual(ana.cookie, before, `${label}: token trocado`);
      assert.equal((await get('/settings', ana.cookie)).status, 200, label);
      assert.equal((await get('/settings', other)).status, 401, label);
      assert.equal(await closed(), true, `${label}: fluxo encerrado`);
      assert.equal(await count('SELECT 1 FROM session WHERE account_id = $1 AND rotated_to IS NULL', [ana.id]), 1, label);
    };
    let recovery: string[] = [];
    await act('ligar 2FA', async () => { recovery = await enable(ana); });
    const key = new VirtualAuthenticator(rpId);
    await act('criar passkey', async () => addPasskey(ana, key, await code(ana.id)));
    const { rows: [stored] } = await db.query<{ id: string }>('SELECT id FROM account_passkey WHERE account_id = $1', [ana.id]);
    await act('remover passkey', async () => {
      const done = await post('/settings/passkeys/remove', { id: stored.id, password: passphrase, code: await code(ana.id) }, ana.cookie);
      assert.equal(done.status, 200);
      ana.cookie = newCookie(done)!;
    });
    await act('desligar 2FA', async () => {
      assert.equal((await post('/settings/2fa/disable', { password: passphrase }, ana.cookie)).status, 400);
      const done = await post('/settings/2fa/disable', { password: passphrase, code: recovery[0] }, ana.cookie);
      assert.equal(done.status, 200);
      ana.cookie = newCookie(done)!;
    });
  } finally { await close(); }
});

test('desativar a 2FA aceita a passkey da finalidade própria, uma vez', { timeout: 120000 }, async () => {
  const { post, register, code, enable, addPasskey, stepUp, count, newCookie, close } = await setup(true);
  try {
    const ana = await register('Ana');
    await enable(ana);
    const key = new VirtualAuthenticator(rpId);
    await addPasskey(ana, key, await code(ana.id));
    await stepUp(ana.cookie, key, 'bridge_pair');
    assert.equal((await post('/settings/2fa/disable', { password: passphrase }, ana.cookie)).status, 400, 'outra finalidade');
    await stepUp(ana.cookie, key, 'twofactor_disable');
    const done = await post('/settings/2fa/disable', { password: passphrase }, ana.cookie);
    assert.equal(done.status, 200);
    assert(newCookie(done));
    assert.equal(await count('SELECT 1 FROM account_totp WHERE account_id = $1', [ana.id]), 0);
  } finally { await close(); }
});
