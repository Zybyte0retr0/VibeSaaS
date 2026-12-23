import assert from 'node:assert/strict';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { AgentNotices, maxNoticesPerAccount } from '../apps/web/src/agent-notices.ts';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { allowedEndpoint, vapidFileName, WebPush } from '../apps/web/src/web-push.ts';

// A4 · Avisos de limite (migração 1068). Contas, computadores e sinais sintéticos; o serviço de push é uma função local.
// PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; reopen: () => Promise<Database>; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const dir = await mkdtemp(join(tmpdir(), 'tb-notices-'));
  const opened: Opened = {
    db: await openDatabase(join(dir, 'db'), { keyDir: dir }),
    reopen: async () => { await opened.db.close(); return opened.db = await openDatabase(join(dir, 'db'), { keyDir: dir }); },
    close: async () => { await opened.db.close(); await rm(dir, { recursive: true, force: true }); }
  };
  return opened;
}
async function postgres(): Promise<Opened> {
  const dir = await mkdtemp(join(tmpdir(), 'tb-notices-'));
  const name = 'notices_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const opened: Opened = {
    db: await openPostgres(socket!, name, 'postgres', { keyDir: dir }),
    reopen: async () => { await opened.db.close(); return opened.db = await openPostgres(socket!, name, 'postgres', { keyDir: dir }); },
    close: async () => { await opened.db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); await rm(dir, { recursive: true, force: true }); }
  };
  return opened;
}

async function seed(db: Database, name: string) {
  const { rows: [{ id: account }] } = await db.query<{ id: string }>(
    "INSERT INTO account (email, name, password) VALUES ($1, $2, 'x:y') RETURNING id", [`${name}-${randomBytes(4).toString('hex')}@example.test`, name]);
  const { rows: [{ id: workspace }] } = await db.query<{ id: string }>(
    'INSERT INTO workspace (name, owner_id) VALUES ($1, $2) RETURNING id', [name, account]);
  const { rows: [{ id: device }] } = await db.query<{ id: string }>(
    'INSERT INTO device (workspace_id, name, token_hash) VALUES ($1, $2, $3) RETURNING id', [workspace, 'PC de ' + name, randomBytes(32).toString('hex')]);
  const session = await createSession(db, account);
  return { account, workspace, device, hash: hashToken(session) };
}

let clock = 0;
function signal(state: string, cycle: number, extra: Record<string, string> = {}, now = Date.now()) {
  clock = Math.max(clock + 1, now - 30_000);
  return new URLSearchParams({ provider: 'fixture', model: 'modelo-a', state, cycle: String(cycle), observedAt: String(clock), ...extra });
}
async function restore(notices: AgentNotices, device: string, cycle: number) {
  assert(await notices.report(device, signal('limited', cycle)));
  assert(await notices.report(device, signal('available', cycle)));
}
const rows = async (db: Database, sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows.length;

for (const [label, open, skip] of [['PGlite', pglite, false], ['PostgreSQL', postgres, !socket]] as const) {
  test(`${label}: avisos são persistentes, só metadados e isolados por conta`, { skip, timeout: 120_000 }, async () => {
    const opened = await open();
    try {
      let db = opened.db;
      const ana = await seed(db, 'ana');
      const bia = await seed(db, 'bia');
      let alerted: string[] = [];
      let notices = new AgentNotices(db, owner => alerted.push(owner));
      const now = Date.now();
      // Recusas: campo extra, estado inventado, futuro, velho, janela fora da lista e reset sem "limited".
      for (const bad of [
        { ...Object.fromEntries(signal('limited', 1)), prompt: 'segredo' },
        { ...Object.fromEntries(signal('limited', 1)), state: 'estimated' },
        { ...Object.fromEntries(signal('limited', 1)), observedAt: String(now + 5000) },
        { ...Object.fromEntries(signal('limited', 1)), observedAt: String(now - 61_000) },
        { ...Object.fromEntries(signal('limited', 1)), window: 'sempre' },
        { ...Object.fromEntries(signal('available', 1)), resetAt: String(now + 1000) }
      ]) assert.equal(await notices.report(ana.device, new URLSearchParams(bad)), false, JSON.stringify(Object.keys(bad)));
      // Primeiro "disponível" não avisa.
      assert(await notices.report(bia.device, signal('available', 1)));
      assert.equal((await notices.list(bia.account)).length, 0);
      const limited = signal('limited', 1, { window: 'weekly', resetAt: String(Date.now() + 3_600_000) });
      assert(await notices.report(ana.device, limited));
      assert.equal(await notices.report(ana.device, limited), false, 'repetido');
      assert((await notices.limited(ana.account)).has(JSON.stringify([ana.device, 'fixture', 'modelo-a'])));
      assert.equal((await notices.limited(bia.account)).size, 0);
      // O medidor sobrevive ao reinício: a confirmação posterior ainda gera um único aviso.
      db = await opened.reopen();
      notices = new AgentNotices(db, owner => alerted.push(owner));
      const [first, second] = [signal('available', 1), signal('available', 1)];
      assert.deepEqual(await Promise.all([notices.report(ana.device, first), notices.report(ana.device, first)]).then(r => r.sort()), [false, true]);
      assert(await notices.report(ana.device, second));
      assert.equal(await notices.report(ana.device, signal('limited', 1)), false, 'ciclo encerrado');
      db = await opened.reopen();
      notices = new AgentNotices(db, owner => alerted.push(owner));
      const [notice, ...more] = await notices.list(ana.account);
      assert.equal(more.length, 0);
      assert.equal(notice.kind, 'restored');
      assert.equal(notice.window, 'weekly');
      assert.equal(notice.device, 'PC de ana');
      assert.equal(notice.unread, true);
      assert.deepEqual(alerted, [ana.account]);
      // Outra conta não lê nem marca.
      assert.equal((await notices.list(bia.account)).length, 0);
      assert.equal(await notices.read(bia.account, bia.hash, notice.id), false);
      assert.equal(await notices.read(ana.account, bia.hash, notice.id), false, 'sessão de outra conta');
      assert.equal(await notices.unread(ana.account), 1);
      assert(await notices.cursorValid(ana.account, notice.seq));
      assert.equal(await notices.cursorValid(ana.account, notice.seq + 1), false);
      assert.equal(await notices.cursorValid(bia.account, notice.seq), false);
      // "Marcar tudo" não alcança o que chegou depois do que foi exibido.
      await restore(notices, ana.device, 2);
      assert(await notices.read(ana.account, ana.hash, 'all', notice.seq));
      assert.equal(await notices.unread(ana.account), 1);
      // Alerta desligado: o aviso continua na sala, sem chamar o envio.
      assert(await notices.savePreferences(ana.account, ana.hash, { restored: false, estimated: false }));
      alerted = [];
      await restore(notices, ana.device, 3);
      assert.deepEqual(alerted, []);
      assert.equal((await notices.list(ana.account)).length, 3);
      // Computador revogado: não informa mais e os avisos saem da sala.
      await db.query('UPDATE device SET revoked_at = now() WHERE id = $1', [ana.device]);
      assert.equal(await notices.report(ana.device, signal('limited', 4)), false);
      assert.equal((await notices.list(ana.account)).length, 0);
      assert.equal(await notices.unread(ana.account), 0);
    } finally { await opened.close(); }
  });

  test(`${label}: lembrete estimado é opcional, rotulado e não confirma`, { skip, timeout: 120_000 }, async () => {
    const opened = await open();
    try {
      const db = opened.db;
      const ana = await seed(db, 'ana');
      const notices = new AgentNotices(db);
      const reset = Date.now() + 60_000;
      assert(await notices.report(ana.device, signal('limited', 1, { resetAt: String(reset) })));
      assert.equal(await notices.sweep(reset + 1000), 0, 'desligado por padrão');
      assert(await notices.savePreferences(ana.account, ana.hash, { restored: true, estimated: true }));
      assert.equal(await notices.sweep(reset - 1000), 0, 'antes do horário');
      assert.equal((await Promise.all([notices.sweep(reset + 1000), notices.sweep(reset + 1000)])).reduce((a, b) => a + b), 1);
      assert.deepEqual((await notices.list(ana.account)).map(item => item.kind), ['estimated']);
      assert(await notices.report(ana.device, signal('available', 1)));
      assert.deepEqual((await notices.list(ana.account)).map(item => item.kind), ['restored', 'estimated']);
    } finally { await opened.close(); }
  });

  test(`${label}: teto, retenção, exportação e exclusão da conta`, { skip, timeout: 120_000 }, async () => {
    const opened = await open();
    try {
      const db = opened.db;
      const ana = await seed(db, 'ana');
      const notices = new AgentNotices(db);
      await db.query(`INSERT INTO limit_notice (owner_id, device_id, provider, model, cycle, kind)
        SELECT $1, $2, 'fixture', 'antigo', n, 'restored' FROM generate_series(1, $3::int) n`, [ana.account, ana.device, maxNoticesPerAccount]);
      await restore(notices, ana.device, 1);
      assert.equal(await rows(db, 'SELECT 1 FROM limit_notice WHERE owner_id = $1', [ana.account]), maxNoticesPerAccount);
      assert(await notices.savePreferences(ana.account, ana.hash, { restored: true, estimated: true }));
      const push = new WebPush(db, { enabled: true });
      assert(await push.subscribe(ana.account, ana.hash, 'https://fcm.googleapis.com/fcm/send/ficticio', 'Teste'));
      let text = '';
      for await (const chunk of exportChunks(db, ana.account)) text += chunk;
      const data = JSON.parse(text);
      assert.equal(data.limit_notices.length, maxNoticesPerAccount);
      assert.equal(data.limit_meters.length, 1);
      assert.equal(data.notification_preferences.length, 1);
      assert.equal(data.push_devices.length, 1);
      assert.doesNotMatch(text, /googleapis|sealed|endpoint/);
      // Retenção: só o vencido sai; o medidor com reset futuro fica.
      await db.query("UPDATE limit_notice SET created_at = now() - interval '8 days' WHERE model = 'antigo'");
      await db.query("UPDATE limit_meter SET observed_at = now() - interval '8 days'");
      await db.query(`INSERT INTO limit_meter (device_id, provider, model, cycle, state, observed_at, reset_at)
        VALUES ($1, 'fixture', 'semanal', 1, 'limited', now() - interval '8 days', now() + interval '1 day')`, [ana.device]);
      const report = await runRetention(db, {});
      assert.equal(report.limit_notice, maxNoticesPerAccount - 1);
      assert.equal(report.limit_meter, 1);
      assert.equal(await rows(db, 'SELECT 1 FROM limit_notice'), 1);
      // Sessão encerrada: a inscrição push sai na retenção.
      await db.query('DELETE FROM session WHERE account_id = $1', [ana.account]);
      assert.equal((await runRetention(db, {})).push_subscription, 1);
      const hash = hashToken(await createSession(db, ana.account));
      assert(await push.subscribe(ana.account, hash, 'https://fcm.googleapis.com/fcm/send/ficticio', 'Teste'));
      await db.query("UPDATE account SET deletion_requested_at = now() - interval '8 days', deletion_due_at = now() - interval '1 day' WHERE id = $1", [ana.account]);
      assert.equal((await eraseDueAccount(db, ana.account)).ok, true);
      for (const table of ['limit_notice', 'limit_meter', 'notification_pref', 'push_subscription']) {
        assert.equal(await rows(db, `SELECT 1 FROM ${table}`), 0, table);
      }
    } finally { await opened.close(); }
  });

  test(`${label}: push sem corpo, assinado, só para sessão viva e destino conhecido`, { skip, timeout: 120_000 }, async () => {
    const opened = await open();
    try {
      const db = opened.db;
      const ana = await seed(db, 'ana');
      const bia = await seed(db, 'bia');
      const calls: { url: string; init: RequestInit }[] = [];
      let status = 201;
      const push = new WebPush(db, { enabled: true, send: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(null, { status });
      }) as typeof fetch });
      for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'https://a@fcm.googleapis.com/x',
        'https://fcm.googleapis.com.example.test/x', 'https://evil.test/.push.apple.com', 'nada']) {
        assert.equal(allowedEndpoint(bad), false, bad);
        assert.equal(await push.subscribe(ana.account, ana.hash, bad, 'x'), false, bad);
      }
      const endpoint = 'https://updates.push.services.mozilla.com/wpush/v2/ficticio';
      assert.equal(await new WebPush(db, { enabled: false }).subscribe(ana.account, ana.hash, endpoint, 'x'), false);
      assert(await push.subscribe(ana.account, ana.hash, endpoint, 'Celular de teste'));
      const { rows: [stored] } = await db.query<{ sealed: string }>('SELECT sealed FROM push_subscription');
      assert.doesNotMatch(stored.sealed, /mozilla|ficticio/);
      assert.equal(await push.dispatch(bia.account), 0);
      assert.equal(await push.dispatch(ana.account), 1);
      assert.equal(await push.dispatch(ana.account), 0, 'um por minuto');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, endpoint);
      assert.equal(calls[0].init.body, undefined);
      assert.equal(calls[0].init.redirect, 'error');
      // Assinatura VAPID confere com a chave pública entregue ao navegador, e a chave privada fica 0600 no diretório de dados.
      const authorization = (calls[0].init.headers as Record<string, string>).Authorization;
      const [, head, claims, signature, key] = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(authorization)!;
      const point = Buffer.from(key, 'base64url');
      const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
      assert(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
      assert.equal(JSON.parse(Buffer.from(claims, 'base64url').toString()).aud, 'https://updates.push.services.mozilla.com');
      assert.equal(await new WebPush(db, { enabled: true }).publicKey(), key, 'reutilizada após reiniciar');
      const file = join(db.keyDir!, vapidFileName);
      assert.match(await readFile(file, 'utf8'), /PRIVATE KEY/);
      if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
      // Outra conta não revoga; a dona sim.
      const [{ id }] = await push.list(ana.account);
      assert.equal(await push.remove(bia.account, bia.hash, { id }), false);
      assert.equal(await push.remove(bia.account, bia.hash, { endpoint }), false);
      assert(await push.remove(ana.account, ana.hash, { id }));
      // 410 apaga; sessão encerrada não envia.
      assert(await push.subscribe(ana.account, ana.hash, endpoint, 'x'));
      status = 410;
      assert.equal(await push.dispatch(ana.account), 0);
      assert.equal((await push.list(ana.account)).length, 0);
      status = 201;
      assert(await push.subscribe(ana.account, ana.hash, endpoint, 'x'));
      await db.query('DELETE FROM session WHERE account_id = $1', [ana.account]);
      calls.length = 0;
      assert.equal(await push.dispatch(ana.account), 0);
      assert.equal(calls.length, 0);
    } finally { await opened.close(); }
  });

  test(`${label}: HTTP, SSE com cursor conferido, isolamento e preferências`, { skip, timeout: 120_000 }, async () => {
    const opened = await open();
    const sent: string[] = [];
    const server = createTalkByteServer(opened.db, undefined, undefined, undefined, undefined,
      { enabled: true, send: (async (url: string) => { sent.push(url); return new Response(null, { status: 201 }); }) as typeof fetch });
    const aborts: AbortController[] = [];
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      assert(address && typeof address !== 'string');
      const origin = `http://127.0.0.1:${address.port}`;
      const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
        method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie } });
      const get = (path: string, cookie: string, headers: Record<string, string> = {}, signal?: AbortSignal) =>
        fetch(origin + path, { headers: { Cookie: cookie, ...headers }, redirect: 'manual', signal });
      const register = async (name: string) => {
        const response = await post('/register', { name, email: `${name}@example.test`, age: '1', password: 'test-only-passphrase' });
        const cookie = response.headers.get('set-cookie')!.split(';')[0];
        const workspace = (await (await get('/', cookie)).text()).match(/\/devices\?workspace=([\w-]+)/)![1];
        return { cookie, scope: '?workspace=' + workspace };
      };
      const ana = await register('ana');
      const bia = await register('bia');
      const code = (await (await post('/devices/pair' + ana.scope, { password: 'test-only-passphrase' }, ana.cookie)).text()).match(/name="pairing-code" readonly value="([\w-]+)"/)![1];
      const paired = await (await fetch(origin + '/api/bridge/v1/pair', { method: 'POST', body: new URLSearchParams({ code, name: '<b>PC</b>' }) })).json() as { token: string };
      const bridge = (fields: URLSearchParams) => fetch(origin + '/api/bridge/v1/agent/limit', { method: 'POST', body: fields, headers: { Authorization: 'Bearer ' + paired.token } });
      const stream = async (owner: typeof ana, after: string, headers: Record<string, string> = {}) => {
        const abort = new AbortController();
        aborts.push(abort);
        const response = await get(`/agent/limits/events${owner.scope}&after=${after}`, owner.cookie, headers, abort.signal);
        let text = '';
        if (response.ok) void (async () => {
          try { for await (const chunk of response.body!) text += Buffer.from(chunk).toString(); } catch { /* abortado */ }
        })();
        const until = async (pattern: RegExp) => {
          for (let i = 0; i < 100 && !pattern.test(text); i++) await wait(100);
          assert.match(text, pattern);
        };
        return { response, until, text: () => text };
      };

      const mine = await stream(ana, '0');
      const theirs = await stream(bia, '0');
      assert.equal(mine.response.status, 200);
      await theirs.until(/"unread":0/);
      assert.equal((await post('/settings/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/ficticio' }, ana.cookie)).status, 201);
      assert.equal((await post('/settings/push/subscribe', { endpoint: 'https://intranet.example.test/x' }, ana.cookie)).status, 400);
      assert.equal((await bridge(signal('limited', 1))).status, 204);
      assert.equal((await bridge(signal('available', 1))).status, 204);
      await mine.until(/event: notice\ndata: .*"alert":true.*"unread":1/);
      for (let i = 0; i < 50 && !sent.length; i++) await wait(50);
      assert.equal(sent.length, 1);
      assert.doesNotMatch(theirs.text(), /event: notice|<b>PC/);
      const id = /^id: (\d+)$/m.exec(mine.text())![1];

      const room = await (await get(`/agent${ana.scope}&room=limits`, ana.cookie)).text();
      assert.match(room, /Limite restabelecido · confirmado/);
      assert.match(room, /&lt;b&gt;PC&lt;\/b&gt;/);
      assert.match(room, /<b data-unread aria-label="não lidos">1<\/b>/);
      // Lateral do workspace também traz o contador.
      assert.match(await (await get('/' + ana.scope, ana.cookie)).text(), /data-unread aria-label="não lidos">1</);
      assert.doesNotMatch(await (await get(`/agent${bia.scope}&room=limits`, bia.cookie)).text(), /Limite restabelecido · confirmado/);

      // Retomada: o cursor é conferido contra a própria conta.
      assert.equal((await stream(ana, id)).response.status, 200);
      assert.equal((await stream(ana, String(Number(id) + 1))).response.status, 404);
      assert.equal((await stream(bia, id)).response.status, 404);
      assert.equal((await stream(ana, 'x')).response.status, 404);
      assert.equal((await stream(ana, '0', { 'Last-Event-ID': String(Number(id) + 1) })).response.status, 404);
      assert.equal((await get(`/agent/limits/events${ana.scope}`, bia.cookie)).status, 404);
      const resumed = await stream(ana, id);
      await resumed.until(/event: state/);
      assert.doesNotMatch(resumed.text(), /event: notice/);
      assert.equal((await stream(ana, '0')).response.status, 429, 'três fluxos por conta');

      const [{ id: notice }] = await (await get('/agent/limits' + ana.scope, ana.cookie)).json() as { id: string }[];
      assert.equal((await post('/agent/read' + bia.scope, { id: notice }, bia.cookie)).status, 404);
      assert.equal((await post('/agent/read' + ana.scope, { id: notice }, ana.cookie)).status, 303);
      await mine.until(/event: state\ndata: {"unread":0}/);

      assert.equal((await post('/settings/notifications', {}, ana.cookie)).status, 303);
      const settings = await (await get('/settings/notifications', ana.cookie)).text();
      assert.doesNotMatch(settings, /name="(restored|estimated)" value="1" checked/);
      assert.match(settings, /Aparelhos inscritos/);
      assert.equal((await get('/notices', ana.cookie)).headers.get('location'), `/agent${ana.scope}&room=limits`);
      assert.equal((await get('/notices', '')).status, 401);

      // Sair encerra o fluxo.
      assert.equal((await post('/logout', {}, ana.cookie)).status, 303);
      await wait(1500);
      assert.equal((await get(`/agent/limits/events${ana.scope}`, ana.cookie)).status, 401);
    } finally {
      for (const abort of aborts) abort.abort();
      server.closeAllConnections();
      server.close();
      await opened.close();
    }
  });
}

test('adaptador de cota não ganha permissão de execução nem transmite campos extras', async () => {
  const { createRegistry } = await import(new URL('../apps/bridge/adapters/registry.mjs', import.meta.url).href);
  let sample: Record<string, unknown> = { private: 'discard', cycle: 2, observedAt: Date.now(), state: 'limited' };
  const entry = { id: 'fixture', create: () => ({
    models: async () => ['a'], streamText() { throw new Error('unexpected'); },
    readLimit: async () => sample
  }) };
  assert.throws(() => createRegistry([entry, entry]));
  const registry = createRegistry([entry]);
  await assert.rejects(registry.connect('unregistered', 'a'));
  await assert.rejects(registry.connect('fixture', 'b'));
  const connection = await registry.connect('fixture', 'a');
  assert.equal(connection.execution, undefined);
  const sent: string[][] = [];
  const request = async (endpoint: string, fields: object) => {
    assert.equal(endpoint, 'limit');
    sent.push(Object.keys(fields).sort());
    return { status: 204 };
  };
  assert(await connection.reportLimit(request));
  sample = { ...sample, window: 'weekly', resetAt: Date.now() + 1000 };
  assert(await connection.reportLimit(request));
  sample = { ...sample, state: 'available', window: 'texto livre' };
  assert(await connection.reportLimit(request));
  assert.deepEqual(sent, [['cycle', 'model', 'observedAt', 'provider', 'state'],
    ['cycle', 'model', 'observedAt', 'provider', 'resetAt', 'state', 'window'], ['cycle', 'model', 'observedAt', 'provider', 'state']]);
});
