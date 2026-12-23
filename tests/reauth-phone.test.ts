import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { createPasswordSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { startChallenge } from '../apps/web/src/login.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { revokeCredentials } from '../apps/web/src/revocation.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { VirtualAuthenticator } from './support/virtual-authenticator.ts';

// A sessão de um celular ligado é restrita: não troca senha, não mexe em 2FA ou passkeys, não pareia nem concede administrador, e não
// perde a restrição. Dados sintéticos. PGlite sempre; PostgreSQL (com as disputas reais) com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
const password = 'frase-sintetica-de-teste';
const denied = 'Faça isso no computador';

async function pglite() {
  const db = await openDatabase();
  return { db, raw: undefined as undefined | (() => Promise<pg.Client>), close: () => db.close() };
}
async function postgres() {
  const name = 'phone_' + randomBytes(6).toString('hex');
  const connect = async (database: string) => {
    const client = new pg.Client({ host: socket, port: 5432, user: 'postgres', database, ssl: false });
    await client.connect();
    return client;
  };
  const admin = await connect('postgres');
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, raw: () => connect(name), close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
type Opened = { db: Database; raw: undefined | (() => Promise<pg.Client>); close: () => Promise<void> };

function browser(origin: string) {
  const jar = new Map<string, string>();
  const keep = (response: Response) => {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      if (pair.slice(at + 1)) jar.set(pair.slice(0, at), pair.slice(at + 1)); else jar.delete(pair.slice(0, at));
    }
    return response;
  };
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  return {
    jar,
    token: () => jar.get('tb_session') ?? '',
    get: async (path: string) => keep(await fetch(origin + path, { headers: { Cookie: cookie() }, redirect: 'manual' })),
    post: async (path: string, fields: Record<string, string>) => keep(await fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie() }
    }))
  };
}

async function setup(open: () => Promise<Opened>) {
  const opened = await open();
  const { db } = opened;
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://localhost:${address.port}`; // passkeys não funcionam em endereço IP
  const email = 'ana@example.test';
  const pc = browser(origin);
  assert.equal((await pc.post('/register', { name: 'Ana', email, password, age: '1' })).status, 303);
  const { rows: [{ id, workspace }] } = await db.query<{ id: string; workspace: string }>('SELECT owner_id AS id, id AS workspace FROM workspace');
  const scope = '?workspace=' + workspace;
  const login = async () => {
    const other = browser(origin);
    assert.equal((await other.post('/login', { email, password })).status, 303);
    return other;
  };
  let device = '';
  // A troca de senha revoga o computador: quem repete o ciclo pareia de novo com a senha do momento.
  const pair = async (current = password) => {
    const html = await (await pc.post('/devices/pair' + scope, { password: current })).text();
    const code = html.match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
    const made = await fetch(origin + '/api/bridge/v1/pair', { method: 'POST', body: new URLSearchParams({ code, name: 'PC sintético' }) });
    device = (await made.json() as { id: string }).id;
  };
  await pair();
  const redeem = async (phone: ReturnType<typeof browser>) => {
    const page = await (await pc.post('/settings/phones/code', { device })).text();
    assert.equal((await phone.post('/link', { code: page.match(/data-pair-code>([0-9A-Z]{4}-[0-9A-Z]{4})</)![1], label: 'Celular' })).status, 303);
    return (await (await pc.get('/settings/phones/status')).json() as { pending: string[] }).pending[0];
  };
  const link = async () => {
    const phone = await login();
    assert.equal((await pc.post('/settings/phones/decide', { id: await redeem(phone), decision: 'allow' })).status, 200);
    return phone;
  };
  const count = async (table: string) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
  const sessions = async () => (await db.query('SELECT token_hash, family FROM session ORDER BY token_hash')).rows;
  const hash = async () => (await db.query<{ password: string }>('SELECT password FROM account')).rows[0].password;
  const close = async () => { server.close(); server.closeAllConnections(); await opened.close(); };
  return { db, pair, raw: opened.raw, id, workspace, scope, origin, email, pc, login, link, redeem, count, sessions, hash, close };
}

type Setup = Awaited<ReturnType<typeof setup>>;
const actions = (h: Setup): [string, Record<string, string>][] => [
  ['/settings/password', { current: password, password: 'outra-frase-sintetica', confirm: 'outra-frase-sintetica' }],
  ['/settings/password', { current: password, password: 'outra-frase-sintetica', confirm: 'outra-frase-sintetica', passkeys: 'remove' }],
  ['/settings/2fa/start', { password }],
  ['/settings/2fa/confirm', { code: '000000' }],
  ['/settings/2fa/disable', { password, code: '000000' }],
  ['/settings/2fa/recovery', { password, code: '000000' }],
  ['/settings/passkeys/options', { password }],
  ['/settings/passkeys/remove', { password, id: '00000000-0000-0000-0000-000000000000' }],
  ['/devices/pair' + h.scope, { password }],
  ['/access/invites' + h.scope, { role: 'administrator', password }],
  ['/access/role' + h.scope, { id: '00000000-0000-0000-0000-000000000000', role: 'administrator', password }]
];

for (const [engine, open] of [['PGlite', pglite], ...(socket ? [['PostgreSQL', postgres]] : [])] as [string, () => Promise<Opened>][]) {
  test(`${engine}: celular ligado é recusado no servidor e continua restrito; a tela explica em vez de oferecer`, async () => {
    const h = await setup(open);
    try {
      const phone = await h.link();
      const before = { hash: await h.hash(), sessions: await h.sessions(), devices: await h.count('device_pairing'), invites: await h.count('invitation') };
      for (const [path, fields] of actions(h)) {
        const response = await phone.post(path, fields);
        const text = await response.text();
        assert.equal(response.status, 403, path + ': ' + text.slice(0, 200));
        assert.match(text, new RegExp(denied), path);
      }
      assert.deepEqual({ hash: await h.hash(), sessions: await h.sessions(), devices: await h.count('device_pairing'), invites: await h.count('invitation') }, before);
      assert.equal(await h.count('account_totp'), 0);
      assert.equal(await h.count('device_phone_session'), 1);
      assert.equal((await phone.post('/settings/phones/code', { device: 'x' })).status, 403);

      const settings = await (await phone.get('/settings')).text();
      assert.match(settings, new RegExp(denied));
      for (const action of ['/settings/password', '/settings/2fa/start', '/settings/passkeys/options']) {
        assert(!settings.includes(`action="${action}"`), action);
        assert((await (await h.pc.get('/settings')).text()).includes(`action="${action}"`) || action === '/settings/passkeys/options', action);
      }
      const access = await (await phone.get('/access' + h.scope)).text();
      assert.match(access, new RegExp(denied));
      assert(!access.includes('value="administrator"'));
      assert((await (await h.pc.get('/access' + h.scope)).text()).includes('value="administrator"'));
      // Convidar membro comum continua valendo no celular: só o papel de administrador é barrado.
      assert.equal((await phone.post('/access/invites' + h.scope, { role: 'member' })).status, 201);
    } finally { await h.close(); }
  });

  test(`${engine}: desafio de passkey pedido antes do vínculo não registra depois que a sessão vira de celular`, async () => {
    const h = await setup(open);
    try {
      const phone = await h.login();
      const options = await (await phone.post('/settings/passkeys/options', { password })).json() as { challenge: string; user: { id: string } };
      const key = new VirtualAuthenticator('localhost');
      key.handle = Buffer.from(options.user.id, 'base64url');
      const made = key.create(options.challenge, h.origin, { flags: { bs: true } });
      assert.equal((await h.pc.post('/settings/phones/decide', { id: await h.redeem(phone), decision: 'allow' })).status, 200);
      const response = await phone.post('/settings/passkeys/register', { payload: JSON.stringify({ clientDataJSON: made.clientDataJSON, attestationObject: made.attestationObject, label: 'Chave' }) });
      assert.equal(response.status, 403);
      assert.match(await response.text(), new RegExp(denied));
      assert.equal(await h.count('account_passkey'), 0);
    } finally { await h.close(); }
  });

  test(`${engine}: pedido ainda não permitido também é restrito, e outro cookie não muda o aparelho da sessão`, async () => {
    const h = await setup(open);
    try {
      const phone = await h.link();
      const other = await h.login();
      await h.redeem(other); // fica sem resposta
      assert.equal((await other.post('/settings/2fa/start', { password })).status, 403);
      // O celular ligado resgata outro código apresentando o cookie do aparelho que só está pendente.
      for (const [name, value] of other.jar) if (name.includes('tb_phone_')) phone.jar.set(name, value);
      await h.redeem(phone);
      await h.db.query("UPDATE device_link SET expires_at = clock_timestamp() - interval '1 second' WHERE approved_at IS NULL");
      assert.equal((await phone.post('/settings/2fa/start', { password })).status, 403);
    } finally { await h.close(); }
  });

  test(`${engine}: pedido vencido sem Permitir encerra a sessão em vez de liberá-la`, async () => {
    const h = await setup(open);
    try {
      const phone = await h.login();
      await h.redeem(phone);
      const { rows: [{ family }] } = await h.db.query<{ family: string }>('SELECT family::text AS family FROM device_phone_session');
      const sees = async () => (await h.db.query<{ ok: boolean }>('SELECT talkbyte_phone_sees($1::uuid, (SELECT id FROM device LIMIT 1)) AS ok', [family])).rows[0].ok;
      await h.db.query("UPDATE device_link SET expires_at = clock_timestamp() - interval '1 second'");
      // Antes de qualquer acesso do celular, e mesmo depois da retenção, a sessão não ganha nada.
      assert.equal(await sees(), false);
      await runRetention(h.db);
      assert.equal(await h.count('device_link'), 0);
      assert.equal(await h.count('device_phone_session'), 1);
      assert.equal(await sees(), false);
      const response = await phone.post('/settings/2fa/start', { password });
      assert.equal(response.status, 401);
      assert.match(await response.text(), /venceu sem ser permitido\. Entre de novo/);
      assert.equal((await h.db.query('SELECT 1 FROM session WHERE family = $1::uuid', [family])).rows.length, 0);
      assert.equal(await h.count('account_totp'), 0);
      assert.match(await (await h.pc.get('/settings')).text(), /Segurança/);
      // Entrar de novo funciona.
      assert.equal((await phone.post('/login', { email: h.email, password })).status, 303);
      assert.equal((await phone.get('/settings')).status, 200);
    } finally { await h.close(); }
  });

  test(`${engine}: a tela de espera e a navegação levam ao login com a explicação`, async () => {
    const h = await setup(open);
    try {
      for (const [path, accept] of [['/link/status', 'application/json'], ['/settings', 'text/html']]) {
        const phone = await h.login();
        await h.redeem(phone);
        await h.db.query("UPDATE device_link SET expires_at = clock_timestamp() - interval '1 second'");
        const response = await fetch(h.origin + path, { headers: { Cookie: 'tb_session=' + phone.token(), Accept: accept }, redirect: 'manual' });
        const next = '/login?vinculo=vencido';
        if (path === '/link/status') {
          assert.equal(response.status, 401);
          assert.equal((await response.json() as { next: string }).next, next);
        } else assert.equal(response.headers.get('location'), next);
        assert.match(await (await fetch(h.origin + next)).text(), /venceu sem ser permitido/);
      }
    } finally { await h.close(); }
  });

  test(`${engine}: troca de senha no computador encerra a sessão do celular`, async () => {
    const h = await setup(open);
    try {
      const phone = await h.link();
      const next = 'outra-frase-sintetica';
      assert.equal((await h.pc.post('/settings/password', { current: password, password: next, confirm: next })).status, 200);
      assert.equal((await phone.get('/settings')).status, 401);
      assert.equal((await phone.post('/settings/2fa/start', { password: next })).status, 401);
      for (const table of ['device_phone', 'device_phone_session', 'device_link']) assert.equal(await h.count(table), 0, table);
      assert.equal(await h.count('session WHERE rotated_to IS NULL'), 1);
    } finally { await h.close(); }
  });

  test(`${engine}: sessão e desafio não nascem de uma senha que já mudou`, async () => {
    const h = await setup(open);
    try {
      const old = await h.hash();
      const next = 'outra-frase-sintetica';
      assert.equal((await h.pc.post('/settings/password', { current: password, password: next, confirm: next })).status, 200);
      const before = await h.count('session');
      assert.equal(await createPasswordSession(h.db, h.id, 'password', old), undefined);
      assert.equal(await startChallenge(h.db, h.id, old), undefined);
      assert.deepEqual([await h.count('session'), await h.count('account_login_challenge')], [before, 0]);
    } finally { await h.close(); }
  });
}

if (socket) {
  // Uma conexão segura a linha, como faria a outra operação no meio do caminho; a disputada precisa esperar e enxergar o resultado.
  const held = async (h: Setup, hold: (client: pg.Client) => Promise<unknown>, rival: () => Promise<unknown>) => {
    const client = await h.raw!();
    try {
      await client.query('BEGIN');
      await hold(client);
      let done = false;
      const running = rival().then(value => { done = true; return value; });
      await wait(500);
      assert.equal(done, false, 'esperou a trava');
      await client.query('COMMIT');
      return await running;
    } finally { await client.end(); }
  };
  // O que rotateSession faz: marca o token antigo e insere o novo na mesma família.
  const rotate = async (client: pg.Client, token: string) => {
    await client.query('SELECT 1 FROM session WHERE token_hash = $1 FOR UPDATE', [hashToken(token)]);
    const next = hashToken('sintetico-' + randomBytes(8).toString('hex'));
    await client.query(`INSERT INTO session (token_hash, account_id, expires_at, active_workspace, scope_version, family, issued_at, auth_method)
      SELECT $2, account_id, expires_at, active_workspace, scope_version, family, clock_timestamp(), auth_method FROM session WHERE token_hash = $1`,
    [hashToken(token), next]);
    await client.query("UPDATE session SET rotated_to = $2, rotated_at = clock_timestamp() WHERE token_hash = $1", [hashToken(token), next]);
  };

  for (const path of ['troca de senha', 'revogação geral'] as const) {
    test(`PostgreSQL: ${path} disputando com a rotação do token do celular não deixa sessão sem restrição`, async () => {
      const h = await setup(postgres);
      try {
        const phone = await h.link();
        const next = 'outra-frase-sintetica';
        await held(h, client => rotate(client, phone.token()), path === 'troca de senha'
          ? () => h.pc.post('/settings/password', { current: password, password: next, confirm: next })
          : () => h.db.transaction(tx => revokeCredentials(tx, { keep: hashToken(h.pc.token()), passkeys: false })));
        assert.equal(await h.count('device_phone'), 0);
        assert.equal(await h.count('session WHERE rotated_to IS NULL'), 1);
      } finally { await h.close(); }
    });
  }

  test('PostgreSQL: login com a senha antiga durante a troca não cria sessão', async () => {
    const h = await setup(postgres);
    try {
      const before = await h.count('session');
      const late = browser(h.origin);
      const response = await held(h, client => client.query("UPDATE account SET password = 'scrypt$trocada'"),
        () => late.post('/login', { email: h.email, password })) as Response;
      assert.equal(response.status, 401);
      assert.equal(await h.count('session'), before);
    } finally { await h.close(); }
  });

  test('PostgreSQL: celular pedindo ações enquanto o computador troca a senha nunca sai da restrição', async () => {
    const h = await setup(postgres);
    try {
      let current = password;
      for (let round = 0; round < 4; round++) {
        if (round) await h.pair(current);
        const phone = browser(h.origin);
        assert.equal((await phone.post('/login', { email: h.email, password: current })).status, 303);
        assert.equal((await h.pc.post('/settings/phones/decide', { id: await h.redeem(phone), decision: 'allow' })).status, 200);
        const next = `frase-sintetica-rodada-${round}`;
        const [changed, ...tries] = await Promise.all([
          h.pc.post('/settings/password', { current, password: next, confirm: next }),
          phone.post('/settings/password', { current, password: 'pelo-celular-sintetico', confirm: 'pelo-celular-sintetico' }),
          phone.post('/settings/2fa/start', { password: current })
        ]);
        assert.equal(changed.status, 200);
        for (const attempt of tries) assert([401, 403].includes(attempt.status), 'celular: ' + attempt.status);
        assert.equal((await phone.get('/settings')).status, 401);
        assert.equal(await h.count('session WHERE rotated_to IS NULL'), 1);
        assert.equal(await h.count('account_totp'), 0);
        current = next;
      }
    } finally { await h.close(); }
  });
}
