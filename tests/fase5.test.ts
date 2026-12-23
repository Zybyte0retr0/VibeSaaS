import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { defaultMinAge, minAge, needsAgeDeclaration } from '../apps/web/src/age.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { expireGuests } from '../apps/web/src/guest-expiry.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';

// LGPD fase 5: convidados com validade (1045), relatório do painel e declaração de idade mínima (1046). Contas sintéticas, PGlite.
const passphrase = 'test-only-passphrase';

async function setup() {
  const db = await openDatabase();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const send = (method: string, path: string, fields: Record<string, string> = {}, cookie = '') => fetch(origin + path, {
    method, redirect: 'manual', body: method === 'POST' ? new URLSearchParams(fields) : undefined,
    headers: { Origin: origin, Cookie: cookie, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) } });
  const post = (path: string, fields: Record<string, string>, cookie = '') => send('POST', path, fields, cookie);
  const get = (path: string, cookie = '') => send('GET', path, {}, cookie);
  const cookieOf = (response: Response) => response.headers.getSetCookie().map(item => item.split(';')[0]).filter(item => !item.endsWith('=')).join('; ');
  async function register(name: string, fields: Record<string, string> = { age: '1' }) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, password: passphrase, username: name.toLowerCase() + '-dev', ...fields });
    const { rows: [row] } = await db.query<{ id: string; ws: string }>('SELECT a.id, w.id AS ws FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { response, cookie: cookieOf(response), email, id: row?.id, ws: row?.ws };
  }
  async function invite(owner: { cookie: string; ws: string }, who: { cookie: string }, role: string, days = '') {
    const created = await post(`/access/invites?workspace=${owner.ws}`, { role, ...(days ? { days } : {}), ...(role === 'administrator' ? { password: passphrase } : {}) }, owner.cookie);
    if (created.status !== 201) return created.status;
    const code = (await created.text()).match(/value="([\w-]{43})"/)?.[1] ?? '';
    return (await post('/invites/accept', { code }, who.cookie)).status;
  }
  const close = async () => { server.closeAllConnections(); server.close(); await db.close(); delete process.env.TALKBYTE_MIN_AGE; };
  return { db, post, get, register, invite, cookieOf, close };
}

test('convidado com validade: o agendador remove o acesso vencido, registra na trilha e só afeta convidados vencidos', { timeout: 90000 }, async () => {
  const { db, post, get, register, invite, close } = await setup();
  try {
    const ana = await register('Ana'); const gui = await register('Gui'); const gabi = await register('Gabi'); const mel = await register('Mel'); const bia = await register('Bia'); const gil = await register('Gil');
    assert.equal(await invite(ana, mel, 'member', '5'), 400, 'a validade só vale para o papel convidado');
    assert.equal((await post(`/access/invites?workspace=${ana.ws}`, { role: 'guest', days: '366' }, ana.cookie)).status, 400);
    assert.equal((await post(`/access/invites?workspace=${ana.ws}`, { role: 'guest', days: 'x' }, ana.cookie)).status, 400);
    assert.equal(await invite(ana, mel, 'member'), 303);
    assert.equal(await invite(ana, gui, 'guest', '3'), 303);
    assert.equal(await invite(ana, gabi, 'guest'), 303);
    assert.equal(await invite(bia, gil, 'guest', '2'), 303);
    const state = async () => (await db.query<{ account_id: string; workspace_id: string; role: string; days: number | null }>(
      `SELECT account_id::text, workspace_id::text, role, round(extract(epoch FROM (expires_at - clock_timestamp())) / 86400)::int AS days FROM membership ORDER BY role, account_id`)).rows;
    const byAccount = (rows: Awaited<ReturnType<typeof state>>, id: string) => rows.find(row => row.account_id === id);
    const first = await state();
    assert.equal(byAccount(first, gui.id)?.days, 3);
    assert.equal(byAccount(first, gabi.id)?.days, null);
    assert.equal(byAccount(first, mel.id)?.days, null);
    assert.equal((await get(`/?workspace=${ana.ws}`, gui.cookie)).status, 200);
    // Nada vencido: o agendador não remove ninguém.
    assert.equal(await expireGuests(db), 0);
    assert.equal((await state()).length, first.length);
    // O dono altera a validade; membro comum não mexe; quem não é convidado não recebe validade.
    const access = await (await get(`/access?workspace=${ana.ws}`, ana.cookie)).text();
    assert.match(access, /Validade do convidado em dias/);
    assert.match(access, /Acesso até/);
    const guestForm = `/access/guest-expiry?workspace=${ana.ws}`;
    assert.equal((await post(guestForm, { id: gabi.id, days: '10' }, mel.cookie)).status, 404);
    assert.equal((await post(guestForm, { id: mel.id, days: '10' }, ana.cookie)).status, 404, 'membro não é convidado');
    assert.equal((await post(guestForm, { id: gabi.id, days: '0' }, ana.cookie)).status, 400);
    assert.equal((await post(guestForm, { id: gil.id, days: '10' }, ana.cookie)).status, 404, 'convidado de outro workspace');
    assert.equal((await post(guestForm, { id: gabi.id, days: '10' }, ana.cookie)).status, 303);
    assert.equal(byAccount(await state(), gabi.id)?.days, 10);
    assert.equal((await post(guestForm, { id: gabi.id, days: '' }, ana.cookie)).status, 303);
    assert.equal(byAccount(await state(), gabi.id)?.days, null);
    // Vence (simulado no banco): só os convidados vencidos saem, e o acesso cai na hora seguinte.
    await db.query("UPDATE membership SET expires_at = clock_timestamp() - interval '1 minute' WHERE account_id = ANY($1::uuid[])", [[gui.id, gil.id]]);
    const report = await runRetention(db, {});
    assert.equal(report.guest_expiry, 2);
    const after = await state();
    assert.equal(byAccount(after, gui.id), undefined);
    assert.equal(byAccount(after, gil.id), undefined);
    assert.ok(byAccount(after, gabi.id) && byAccount(after, mel.id), 'convidado sem validade e membro ficam');
    assert.notEqual((await get(`/?workspace=${ana.ws}`, gui.cookie)).status, 200);
    assert.equal((await get(`/?workspace=${ana.ws}`, gabi.cookie)).status, 200);
    const trail = (await db.query<{ target_ref: string; workspace_id: string; actor_id: string | null; result: string }>(
      "SELECT target_ref, workspace_id::text, actor_id::text, result FROM audit_event WHERE action = 'member.expire' ORDER BY target_ref")).rows;
    assert.deepEqual(trail.map(row => row.target_ref).sort(), [gui.id, gil.id].sort());
    assert.ok(trail.every(row => row.actor_id === null && row.result === 'ok'));
    assert.match(await (await get(`/workspace-privacy?workspace=${ana.ws}`, ana.cookie)).text(), /Acesso de convidado encerrado por validade/);
    // Idempotente, e a retenção registrou só a contagem.
    assert.equal(await expireGuests(db), 0);
    assert.equal((await db.query<{ removed: number }>("SELECT removed FROM retention_run WHERE job = 'guest_expiry'")).rows[0].removed, 2);
    // Mudar o papel tira a validade (o membro promovido não expira mais).
    assert.equal(await invite(ana, gui, 'guest', '1'), 303);
    assert.equal((await post(`/access/role?workspace=${ana.ws}`, { id: gui.id, role: 'member' }, ana.cookie)).status, 303);
    await db.query("UPDATE membership SET expires_at = clock_timestamp() - interval '1 day' WHERE account_id = $1", [gui.id]);
    assert.equal(await expireGuests(db), 0, 'só convidados expiram, mesmo com expires_at antigo');
  } finally { await close(); }
});

test('relatório do painel: só contagens do próprio workspace, só para o dono', { timeout: 60000 }, async () => {
  const { db, post, get, register, invite, close } = await setup();
  try {
    const ana = await register('Ana'); const adm = await register('Adm'); const mel = await register('Mel'); const gui = await register('Gui'); const bia = await register('Bia');
    await invite(ana, adm, 'administrator'); await invite(ana, mel, 'member'); await invite(ana, gui, 'guest', '30');
    await post(`/access/invites?workspace=${ana.ws}`, { role: 'member' }, ana.cookie);
    await enableFactor(db, mel.id);
    await db.query(`INSERT INTO privacy_request (protocol, account_id, channel, kind, scope, workspace_id) VALUES ('LGPD-2026-AAAAAAA1', $1, 'account', 'access', 'workspace', $2)`, [mel.id, ana.ws]);
    const page = await (await get(`/workspace-privacy?workspace=${ana.ws}`, ana.cookie)).text();
    assert.match(page, /Relatório do painel/);
    const json = await get(`/workspace-privacy/report?workspace=${ana.ws}`, ana.cookie);
    assert.equal(json.status, 200);
    assert.match(json.headers.get('content-disposition') ?? '', /attachment/);
    const text = await json.text();
    const { counts } = JSON.parse(text) as { counts: Record<string, unknown> };
    assert.deepEqual(counts.roles, { owner: 1, administrator: 1, member: 1, guest: 1 });
    assert.equal(counts.twoFactorActive, 1);
    assert.equal(counts.twoFactorInactive, 3);
    assert.equal(counts.openInvites, 1);
    assert.equal(counts.guestsWithExpiry, 1);
    assert.deepEqual(counts.requestsByStatus, { received: 1 });
    // Sem dados pessoais: nenhum e-mail, nome ou identificador de conta no arquivo.
    for (const secret of ['example.test', 'Mel', 'Gui', mel.id, gui.id, ana.id]) assert.ok(!text.includes(secret), secret);
    // Outro dono vê só o que é dele; administrador, membro e convidado recebem 404.
    assert.equal((await get(`/workspace-privacy/report?workspace=${ana.ws}`, bia.cookie)).status, 404);
    for (const who of [adm, mel, gui]) assert.equal((await get(`/workspace-privacy/report?workspace=${ana.ws}`, who.cookie)).status, 404);
    assert.equal((await get(`/workspace-privacy/report?workspace=${ana.ws}`)).status === 200, false);
    assert.equal((await post(`/workspace-privacy/report?workspace=${ana.ws}`, {}, ana.cookie)).status, 405);
    const mine = JSON.parse(await (await get(`/workspace-privacy/report?workspace=${bia.ws}`, bia.cookie)).text()) as { counts: { roles: Record<string, number>; requestsByStatus: object } };
    assert.deepEqual(mine.counts.roles, { owner: 1, administrator: 0, member: 0, guest: 0 });
    assert.deepEqual(mine.counts.requestsByStatus, {});
  } finally { await close(); }
});

test('idade mínima (art. 14): cadastro exige a declaração; conta antiga declara no próximo login sem ficar trancada fora', { timeout: 60000 }, async () => {
  const { db, post, get, register, cookieOf, close } = await setup();
  try {
    assert.equal(minAge({}), defaultMinAge);
    assert.equal(minAge({ TALKBYTE_MIN_AGE: '16' }), 16);
    for (const bad of ['9', '22', 'x', '', '1', '180', '16.5']) assert.equal(minAge({ TALKBYTE_MIN_AGE: bad }), 18, bad);
    const form = await (await get('/register')).text();
    assert.match(form, /<input type="checkbox" name="age" required> Declaro ter pelo menos 18 anos de idade\./);
    assert.match(form, /não pedimos data de nascimento nem documento/);
    assert.doesNotMatch(form, /name="(birth|nascimento|birthdate)/i);
    // Sem a declaração a conta não nasce.
    const denied = await register('Sem', {});
    assert.equal(denied.response.status, 400);
    assert.match(await denied.response.text(), /pelo menos 18 anos/);
    assert.equal((await db.query("SELECT 1 FROM account WHERE email = 'sem@example.test'")).rows.length, 0);
    // Com a declaração: registro imutável com a versão vigente e origem "signup".
    const ana = await register('Ana');
    assert.equal(ana.response.status, 303);
    const rows = (await db.query<{ purpose: string; version: string; granted: boolean; source: string }>('SELECT purpose, version, granted, source FROM consent_record WHERE account_id = $1 AND purpose = $2', [ana.id, 'age_declaration'])).rows;
    assert.deepEqual(rows, [{ purpose: 'age_declaration', version: 'min-18', granted: true, source: 'signup' }]);
    await assert.rejects(db.query("UPDATE consent_record SET granted = false WHERE purpose = 'age_declaration'"), /imutável/);
    assert.equal(await needsAgeDeclaration(db, ana.id), false);
    const history = await (await get('/settings/privacy', ana.cookie)).text();
    assert.match(history, /Declaração de idade mínima \(18 anos\)/);
    assert.doesNotMatch(history, /Confirmação de idade mínima/);
    // Login de quem declarou volta ao workspace.
    const again = await post('/login', { email: ana.email, password: passphrase });
    assert.equal(again.headers.get('location'), '/');
    // Conta anterior à regra (sem declaração): o login leva a /age, mas o resto do produto continua aberto.
    await db.transaction(async tx => {
      await tx.query("SELECT set_config('talkbyte.erasing', 'on', true)");
      await tx.query("DELETE FROM consent_record WHERE account_id = $1 AND purpose = 'age_declaration'", [ana.id]);
    });
    assert.equal(await needsAgeDeclaration(db, ana.id), true);
    const login = await post('/login', { email: ana.email, password: passphrase });
    assert.equal(login.status, 303);
    assert.equal(login.headers.get('location'), '/age');
    const cookie = cookieOf(login);
    const page = await get('/age', cookie);
    assert.equal(page.status, 200);
    const text = await page.text();
    assert.match(text, /Declaro ter pelo menos 18 anos/);
    assert.match(text, /Agora não/);
    assert.equal((await get(`/?workspace=${ana.ws}`, cookie)).status, 200, 'sem a declaração o workspace segue acessível');
    assert.match(await (await get('/settings/privacy', cookie)).text(), /Confirmação de idade mínima/);
    assert.equal((await post('/age', {}, cookie)).status, 400);
    assert.equal((await db.query("SELECT 1 FROM consent_record WHERE purpose = 'age_declaration' AND account_id = $1", [ana.id])).rows.length, 0);
    assert.equal((await get('/age')).status === 200, false, 'sem sessão não abre');
    assert.equal((await post('/age', { age: '1' })).status === 303, false);
    assert.equal((await post('/age', { age: '1' }, cookie)).status, 303);
    assert.equal((await post('/age', { age: '1' }, cookie)).status, 303, 'repetir não duplica');
    const kept = (await db.query<{ source: string }>("SELECT source FROM consent_record WHERE purpose = 'age_declaration' AND account_id = $1", [ana.id])).rows;
    assert.deepEqual(kept, [{ source: 'login' }]);
    assert.match(await (await get('/age', cookie)).text(), /já está registrada/);
    assert.equal((await post('/login', { email: ana.email, password: passphrase })).headers.get('location'), '/');
    // Subir a idade mínima pede de novo; baixar não.
    assert.equal(await needsAgeDeclaration(db, ana.id, { TALKBYTE_MIN_AGE: '21' }), true);
    assert.equal(await needsAgeDeclaration(db, ana.id, { TALKBYTE_MIN_AGE: '16' }), false);
    process.env.TALKBYTE_MIN_AGE = '16';
    assert.match(await (await get('/register')).text(), /pelo menos 16 anos/);
  } finally { await close(); }
});
