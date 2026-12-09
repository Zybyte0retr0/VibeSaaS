import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

async function start(db: Awaited<ReturnType<typeof openDatabase>>) {
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    api: (path: string, fields: Record<string, string>, authorization = '') => fetch(origin + path, {
      method: 'POST', body: new URLSearchParams(fields), headers: { Authorization: authorization }
    }),
    get: (path: string, cookie = '') => fetch(origin + path, {
      headers: { Cookie: cookie }, redirect: 'manual'
    }),
    post: (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin) =>
      fetch(origin + path, {
        method: 'POST', body: new URLSearchParams(fields),
        headers: { Origin: requestOrigin, Cookie: cookie }, redirect: 'manual'
      }),
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    })
  };
}

function session(response: Response) {
  assert.equal(response.status, 303);
  const cookie = response.headers.get('set-cookie');
  assert(cookie);
  assert(cookie.includes('HttpOnly'));
  assert(cookie.includes('SameSite=Lax'));
  return cookie.split(';')[0];
}

const account = { name: 'Ana', email: 'ana@example.test', password: 'test-only-passphrase' };

test('cadastro, canais, mensagens, isolamento, autenticação e revogação', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    assert.equal((await app.get('/')).headers.get('location'), '/login');
    assert.equal((await app.get('/style.css')).status, 200);
    assert.deepEqual(await (await app.get('/health')).json(), { status: 'ok' });
    assert.equal((await app.post('/register', account, '', 'https://other.example')).status, 403);
    const ana = session(await app.post('/register', account));
    assert.equal((await app.post('/register', account)).status, 409);
    assert.match(await (await app.get('/', ana)).text(), /Workspace de Ana/);
    const created = await app.post('/channels', { name: 'produto' }, ana);
    assert.equal(created.status, 303);
    const location = created.headers.get('location')!;
    const channel = new URLSearchParams(location.split('?')[1]).get('channel')!;
    assert.equal((await app.post('/channels', { name: 'produto' }, ana)).status, 409);

    const message = { channel, body: '<script>rascunho</script>' };
    assert.equal((await app.post('/messages', message, ana)).status, 303);
    assert.equal((await app.post('/messages', { channel, body: ' ' }, ana)).status, 400);
    const history = await (await app.get(location, ana)).text();
    assert.match(history, /&lt;script&gt;rascunho&lt;\/script&gt;/);
    assert.doesNotMatch(history, /<script>/);
    const other = session(await app.post('/register', { ...account, email: 'outra@example.test' }));
    assert.equal((await app.get(location, other)).status, 404);
    assert.equal((await app.post('/messages', message, other)).status, 404);
    assert.doesNotMatch(await (await app.get('/', other)).text(), /rascunho|> produto</);

    assert.equal((await app.post('/logout', {}, ana)).status, 303);
    assert.equal((await app.get('/', ana)).headers.get('location'), '/login');
    assert.equal((await app.post('/login', { ...account, password: 'incorrecta' })).status, 401);
    const renewed = session(await app.post('/login', account));
    assert.match(await (await app.get(location, renewed)).text(), /rascunho/);
  } finally {
    await app.close();
    await db.close();
  }
});

test('conta, sessão e mensagens sobrevivem à reinicialização do banco', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'talkbyte-test-'));
  const path = join(directory, 'postgres');
  try {
    const firstDb = await openDatabase(path);
    const firstApp = await start(firstDb);
    let cookie: string;
    try {
      cookie = session(await firstApp.post('/register', account));
      const workspace = await (await firstApp.get('/', cookie)).text();
      const channel = workspace.match(/name="channel" value="([\w-]+)"/)?.[1];
      assert(channel);
      assert.equal((await firstApp.post('/messages', { channel, body: 'Mensagem persistida' }, cookie)).status, 303);
    } finally {
      await firstApp.close();
      await firstDb.close();
    }

    const nextDb = await openDatabase(path);
    const nextApp = await start(nextDb);
    try {
      assert.match(await (await nextApp.get('/', cookie)).text(), /Mensagem persistida/);
    } finally {
      await nextApp.close();
      await nextDb.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('convites de uso único, papéis e revogação entre três contas', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const member = session(await app.post('/register', { ...account, name: 'Bia', email: 'bia@example.test' }));
    const outsider = session(await app.post('/register', { ...account, name: 'Caio', email: 'caio@example.test' }));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/access\?workspace=([\w-]+)/)?.[1];
    const channel = home.match(/name="channel" value="([\w-]+)"/)?.[1];
    assert(workspace && channel);
    const scope = `?workspace=${workspace}`;
    const room = `/${scope}&channel=${channel}`;
    async function invite(role: string) {
      const res = await app.post('/access/invites' + scope, { role }, owner);
      assert.equal(res.status, 201);
      const code = (await res.text()).match(/name="invite-code" readonly value="([\w-]+)"/)?.[1];
      assert(code);
      return code;
    }

    assert.equal((await app.post('/access/invites' + scope, { role: 'owner' }, owner)).status, 400);
    const code = await invite('member');
    assert.equal((await app.get(room, outsider)).status, 404);
    assert.equal((await app.get('/access' + scope, outsider)).status, 404);
    assert.equal((await app.post('/messages' + scope, { channel, body: 'Privada' }, outsider)).status, 404);
    assert.equal((await app.get('/events' + scope + '&channel=' + channel, outsider)).status, 404);
    const accepted = await app.post('/invites/accept', { code }, member);
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.get('location'), '/' + scope);
    assert.equal((await app.post('/invites/accept', { code }, outsider)).status, 404);
    assert.equal((await app.post('/access/invites' + scope, { role: 'administrator' }, member)).status, 404);
    assert.equal((await app.post('/channels' + scope, { name: 'restrito' }, member)).status, 403);

    assert.equal((await app.post('/messages' + scope, { channel, body: 'Olá, Bia' }, owner)).status, 303);
    assert.equal((await app.post('/messages' + scope, { channel, body: 'Olá, Ana' }, member)).status, 303);
    for (const cookie of [owner, member]) {
      const history = await (await app.get(room, cookie)).text();
      assert.match(history, /Olá, Bia/);
      assert.match(history, /Olá, Ana/);
    }

    const expired = await invite('guest');
    await db.query("UPDATE invitation SET expires_at = now() - interval '1 second' WHERE used_at IS NULL");
    assert.equal((await app.post('/invites/accept', { code: expired }, outsider)).status, 404);
    const revoked = await invite('guest');
    const { rows: [pending] } = await db.query<{ id: string }>(
      'SELECT id FROM invitation WHERE used_at IS NULL AND expires_at > now()');
    assert.equal((await app.post('/access/revoke-invite' + scope, { id: pending.id }, owner)).status, 303);
    assert.equal((await app.post('/invites/accept', { code: revoked }, outsider)).status, 404);

    const guest = await invite('guest');
    assert.equal((await app.post('/invites/accept', { code: guest }, outsider)).status, 303);
    assert.equal((await app.get(room, outsider)).status, 200);
    assert.equal((await app.post('/messages' + scope, { channel, body: 'Sem permissão' }, outsider)).status, 403);

    const { rows: [bia] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email = $1', ['bia@example.test']);
    assert.equal((await app.post('/access/revoke-member' + scope, { id: bia.id }, owner)).status, 303);
    assert.equal((await app.get(room, member)).status, 404);
    assert.equal((await app.post('/messages' + scope, { channel, body: 'Acesso revogado' }, member)).status, 404);
    assert.equal((await app.get('/', member)).status, 200);
  } finally {
    await app.close();
    await db.close();
  }
});

test('stream mantém a ordem, recupera a partir do cursor e encerra após logout', async () => {
  const db = await openDatabase();
  const app = await start(db);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const owner = session(await app.post('/register', account));
    const home = await (await app.get('/', owner)).text();
    const channel = home.match(/name="channel" value="([\w-]+)"/)?.[1];
    assert(channel);
    const events = `/events?channel=${channel}`;
    assert.equal((await app.get('/live.js')).status, 200);
    assert.equal((await app.get(events + '&after=9223372036854775808', owner)).status, 400);
    for (const body of ['Mensagem anterior', 'Mensagem recuperada']) {
      assert.equal((await app.post('/messages', { channel, body }, owner)).status, 303);
    }
    const { rows: [first] } = await db.query<{ id: string }>('SELECT id::text FROM message ORDER BY id LIMIT 1');
    const response = await app.get(events + '&after=' + first.id, owner);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
    reader = response.body!.getReader();

    async function receive(pattern: RegExp) {
      let data = '';
      const timeout = setTimeout(() => void reader?.cancel(), 5000);
      try {
        while (!pattern.test(data)) {
          const event = await reader!.read();
          assert(!event.done, 'Stream terminou antes do evento esperado.');
          data += Buffer.from(event.value).toString('utf8');
        }
        return data;
      } finally {
        clearTimeout(timeout);
      }
    }

    assert.doesNotMatch(await receive(/Mensagem recuperada/), /Mensagem anterior/);
    assert.equal((await app.post('/messages', { channel, body: 'Mensagem em tempo real' }, owner)).status, 303);
    await receive(/Mensagem em tempo real/);
    assert.equal((await app.post('/logout', {}, owner)).status, 303);
    await receive(/event: revoked/);
    assert((await reader.read()).done);
  } finally {
    await reader?.cancel();
    await app.close();
    await db.close();
  }
});

test('mensagens diretas são privadas, paginadas e encerram o SSE após revogação', { timeout: 12000 }, async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const member = session(await app.post('/register', { ...account, name: 'Bia', email: 'direct-member@example.test' }));
    const admin = session(await app.post('/register', { ...account, name: 'Caio', email: 'direct-admin@example.test' }));
    const guest = session(await app.post('/register', { ...account, name: 'Débora', email: 'direct-guest@example.test' }));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/access\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = `?workspace=${workspace}`;
    assert.match(home, /Mensagens diretas/);
    for (const [cookie, role] of [[member, 'member'], [admin, 'administrator'], [guest, 'guest']]) {
      const invite = await app.post('/access/invites' + scope, { role }, owner);
      assert.equal(invite.status, 201);
      const code = (await invite.text()).match(/name="invite-code" readonly value="([\w-]+)"/)?.[1];
      assert(code);
      assert.equal((await app.post('/invites/accept', { code }, cookie)).status, 303);
    }
    const { rows: ids } = await db.query<{ id: string; name: string }>(
      'SELECT id, name FROM account ORDER BY name');
    const find = (name: string) => ids.find(row => row.name === name)!.id;
    const ownerId = find('Ana');
    const memberId = find('Bia');

    assert.equal((await app.get('/direct' + scope)).status, 401);
    assert.equal((await app.get('/direct' + scope, guest)).status, 404);
    assert.equal((await app.post('/direct/start' + scope, { peer: find('Débora') }, owner)).status, 404);
    assert.equal((await app.post('/direct/start' + scope, { peer: ownerId }, owner)).status, 404);
    const search = await (await app.get('/direct' + scope + '&q=Bia', owner)).text();
    assert.match(search, /<option[^>]*>Bia/);
    assert.doesNotMatch(search, /Caio|Débora/);

    const starts = await Promise.all([
      app.post('/direct/start' + scope, { peer: memberId }, owner),
      app.post('/direct/start' + scope, { peer: ownerId }, member)
    ]);
    assert.deepEqual(starts.map(result => result.status), [303, 303]);
    const location = starts[0].headers.get('location');
    assert(location);
    assert.equal(starts[1].headers.get('location'), location);
    const conversation = new URL(location, app.origin).searchParams.get('conversation');
    assert(conversation);
    const events = `/direct/events${scope}&conversation=${conversation}`;
    assert.equal((await app.get(location, admin)).status, 404);
    assert.equal((await app.get(events, admin)).status, 404);
    assert.equal((await app.get('/direct?conversation=' + conversation, member)).status, 404);
    assert.equal((await app.post('/direct/send' + scope, { conversation, body: 'Inválida' }, admin)).status, 404);
    assert.equal((await app.post('/direct/send' + scope, { conversation, body: 'Inválida' }, owner, 'https://other.example')).status, 403);

    const live = await fetch(app.origin + events, { headers: { Cookie: member }, signal: AbortSignal.timeout(6500) });
    assert.equal(live.status, 200);
    assert.match(live.headers.get('content-type') ?? '', /^text\/event-stream/);
    const stream = live.body!.getReader();
    let frames = '';
    async function waitFor(text: string) {
      while (!frames.includes(text)) {
        const frame = await stream.read();
        assert(!frame.done, `Evento ausente: ${text}`);
        frames += Buffer.from(frame.value).toString();
      }
    }

    assert.equal((await app.post('/direct/send' + scope, { conversation, body: '<b>Mensagem privada</b>' }, owner)).status, 303);
    await waitFor('Mensagem privada');
    const cursor = frames.match(/^id: (\d+)$/m)?.[1];
    assert(cursor);
    assert.match(await (await app.get(location, member)).text(), /&lt;b&gt;Mensagem privada&lt;\/b&gt;/);
    assert.equal((await app.post('/direct/send' + scope, { conversation, body: 'Resposta de Bia' }, member)).status, 303);
    assert.match(await (await app.get(location, owner)).text(), /Resposta de Bia/);
    const replay = await fetch(app.origin + events, {
      headers: { Cookie: owner, 'Last-Event-ID': cursor }, signal: AbortSignal.timeout(6500)
    });
    assert.equal(replay.status, 200);
    const replayReader = replay.body!.getReader();
    let resumed = '';
    while (!resumed.includes('Resposta de Bia')) {
      const frame = await replayReader.read();
      assert(!frame.done);
      resumed += Buffer.from(frame.value).toString();
    }
    assert.doesNotMatch(resumed, /Mensagem privada/);
    await replayReader.cancel();

    await db.query(`
      INSERT INTO direct_message (conversation_id, author_id, body)
      SELECT $1, $2, 'Histórico ' || i FROM generate_series(1, 50) i
    `, [conversation, ownerId]);
    const latest = await (await app.get(location, owner)).text();
    assert.doesNotMatch(latest, /Mensagem privada/);
    const before = latest.match(/before=(\d+)">Mensagens anteriores/)?.[1];
    assert(before);
    const older = await (await app.get(`${location}&before=${before}`, owner)).text();
    assert.match(older, /Mensagem privada/);
    assert.doesNotMatch(older, /Histórico 50|data-events/);
    assert.equal((await app.get(`${location}&before=9223372036854775808`, owner)).status, 400);

    const [revoked, send, reopening] = await Promise.all([
      app.post('/access/revoke-member' + scope, { id: memberId }, owner),
      app.post('/direct/send' + scope, { conversation, body: 'Envio concorrente' }, member),
      app.post('/direct/start' + scope, { peer: ownerId }, member)
    ]);
    assert.equal(revoked.status, 303);
    assert([303, 404].includes(send.status));
    assert([303, 404].includes(reopening.status));
    const { rows: [race] } = await db.query<{ total: number }>(
      'SELECT count(*)::integer AS total FROM direct_message WHERE conversation_id = $1 AND body = $2',
      [conversation, 'Envio concorrente']
    );
    assert.equal(race.total, send.status === 303 ? 1 : 0);
    await waitFor('event: revoked');
    assert.equal((await stream.read()).done, true);
    assert.equal((await app.get(location, member)).status, 404);
    assert.equal((await app.get(location, owner)).status, 404);
    assert.equal((await app.get(events, member)).status, 404);
    assert.equal((await app.post('/direct/send' + scope, { conversation, body: 'Após revogação' }, owner)).status, 404);
    assert.equal((await app.post('/direct/start' + scope, { peer: memberId }, owner)).status, 404);
    assert.deepEqual((await db.query('SELECT version FROM talkbyte_migration WHERE version = 1002')).rows, [{ version: 1002 }]);
  } finally {
    await app.close();
    await db.close();
  }
});

test('Bridge local pareia e confirma ou recusa uma solicitação antes da revogação', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'talkbyte-bridge-'));
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const outsider = session(await app.post('/register', { ...account, email: 'external@example.test' }));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = `?workspace=${workspace}`;
    assert.equal((await app.get('/devices' + scope, outsider)).status, 404);
    assert.equal((await app.post('/devices/pair' + scope, {}, outsider)).status, 404);

    const page = await app.post('/devices/pair' + scope, {}, owner);
    assert.equal(page.status, 201);
    const pairCode = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
    assert(pairCode);
    async function cli(args: string[], input = '') {
      const processHandle = spawn(process.execPath, ['apps/bridge/bridge.mjs', ...args], {
        env: { ...process.env, TALKBYTE_BRIDGE_DIR: directory }, stdio: ['pipe', 'pipe', 'pipe']
      });
      processHandle.stdout.resume();
      processHandle.stderr.resume();
      processHandle.stdin.end(input);
      const [exit] = await once(processHandle, 'close');
      return exit;
    }
    assert.equal(await cli(['pair', app.origin, 'Notebook de teste'], pairCode + '\n'), 0);
    assert.equal(await cli(['connect', '--once']), 0);
    assert.equal((await app.api('/api/bridge/v1/pair', { code: pairCode, name: 'Duplicado' })).status, 404);
    assert.equal((await app.api('/api/bridge/v1/heartbeat', {}, 'Bearer invalid')).status, 401);
    const { rows: [device] } = await db.query<{ id: string }>('SELECT id FROM device');
    const probe = await app.post('/remote/start' + scope, { id: device.id }, owner);
    assert.equal(probe.status, 303);
    assert.equal(await cli(['review-session'], 's\n'), 0);
    const probePage = await (await app.get(probe.headers.get('location')!, owner)).text();
    assert.match(probePage, /Diagnóstico concluído/);
    const cancelledProbe = await app.post('/remote/start' + scope, { id: device.id }, owner);
    const cancelledId = new URL(cancelledProbe.headers.get('location')!, app.origin).searchParams.get('session');
    assert(cancelledId);
    assert.equal((await app.post('/remote/cancel' + scope, { id: cancelledId }, owner)).status, 303);
    assert.match(await (await app.get(cancelledProbe.headers.get('location')!, owner)).text(), /Cancelado/);
    const statusPath = '/devices/status' + scope;
    const cancelPath = '/devices/cancel-request' + scope;
    const { token } = JSON.parse(await readFile(join(directory, 'device.json'), 'utf8'));
    const authorization = `Bearer ${token}`;
    const decide = (id: string) => app.api('/api/bridge/v1/requests/decide', { id, decision: 'approved' }, authorization);

    assert.equal((await app.post(statusPath, { id: device.id }, outsider)).status, 404);
    assert.equal((await app.post(statusPath, { id: device.id }, owner)).status, 303);
    const next = await app.api('/api/bridge/v1/requests/next', {}, authorization);
    const approved = await next.json() as { id: string; operation: string };
    assert.equal(approved.operation, 'bridge.status');
    assert.match(await (await app.get('/devices' + scope, owner)).text(), /Aguardando aprovação local/);
    assert.equal(await cli(['review-status'], 's\n'), 0);
    assert.match(await (await app.get('/devices' + scope, owner)).text(), /Confirmado localmente/);
    assert.equal((await decide(approved.id)).status, 404);

    assert.equal((await app.post(statusPath, { id: device.id }, owner)).status, 303);
    assert.equal(await cli(['review-status'], 'n\n'), 0);
    assert.match(await (await app.get('/devices' + scope, owner)).text(), /Recusado localmente/);

    assert.equal((await app.post(statusPath, { id: device.id }, owner)).status, 303);
    const pending = await (await app.api('/api/bridge/v1/requests/next', {}, authorization)).json();
    assert.equal((await app.post(cancelPath, { id: pending.id }, outsider)).status, 404);
    assert.equal((await app.post(cancelPath, { id: pending.id }, owner)).status, 303);
    assert.equal((await decide(pending.id)).status, 404);

    assert.equal((await app.post(statusPath, { id: device.id }, owner)).status, 303);
    const expiring = await (await app.api('/api/bridge/v1/requests/next', {}, authorization)).json();
    await db.query("UPDATE bridge_request SET expires_at = now() - interval '1 second' WHERE id = $1", [expiring.id]);
    assert.equal((await decide(expiring.id)).status, 404);
    assert.equal((await app.api('/api/bridge/v1/requests/next', {}, authorization)).status, 204);

    assert.equal((await app.post(statusPath, { id: device.id }, owner)).status, 303);
    const revoked = await (await app.api('/api/bridge/v1/requests/next', {}, authorization)).json();
    assert.equal((await app.post('/devices/revoke' + scope, { id: device.id }, outsider)).status, 404);
    assert.equal((await app.post('/devices/revoke' + scope, { id: device.id }, owner)).status, 303);
    assert.equal(await cli(['connect', '--once']), 1);
    assert.equal((await decide(revoked.id)).status, 401);
    assert.equal((await app.api('/api/bridge/v1/requests/next', {}, authorization)).status, 401);
  } finally {
    await app.close();
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('migração registra o esquema legado sem perder o workspace existente', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { migrations } = await import('../apps/web/src/migrations.ts');
  const directory = await mkdtemp(join(tmpdir(), 'talkbyte-legacy-'));
  const path = join(directory, 'postgres');
  try {
    const legacy = new PGlite(path);
    try {
      await legacy.exec(migrations[0]);
      await legacy.exec(`
        INSERT INTO account (email, name, password) VALUES ('legacy@example.test', 'Legado', 'fixture');
        INSERT INTO workspace (owner_id, name) SELECT id, 'Histórico' FROM account;
        INSERT INTO channel (workspace_id, name) SELECT id, 'geral' FROM workspace;
        INSERT INTO message (channel_id, author_id, body)
          SELECT channel.id, workspace.owner_id, 'Mensagem antiga' FROM channel JOIN workspace
          ON workspace.id = channel.workspace_id;
      `);
    } finally {
      await legacy.close();
    }
    const updated = await openDatabase(path);
    try {
      assert.deepEqual((await updated.query('SELECT body FROM message')).rows, [{ body: 'Mensagem antiga' }]);
      assert.deepEqual((await updated.query('SELECT role FROM workspace_access')).rows, [{ role: 'owner' }]);
      assert.equal((await updated.query('SELECT workspace_id FROM organization')).rows.length, 1);
      assert.equal((await updated.query('SELECT version FROM talkbyte_migration WHERE version < 1000')).rows.length, migrations.length);
    } finally {
      await updated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('sessão remota ordena eventos e bloqueia replay, concorrência e dispositivo revogado', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const outsider = session(await app.post('/register', { ...account, email: 'external@example.test' }));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = `?workspace=${workspace}`;
    const page = await app.post('/devices/pair' + scope, {}, owner);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
    assert(code);
    const pair = await app.api('/api/bridge/v1/pair', { code, name: 'Estação de teste' });
    assert.equal(pair.status, 201);
    const { id: device, token } = await pair.json();
    const authorization = `Bearer ${token}`;
    const next = () => app.api('/api/bridge/v1/sessions/next', {}, authorization);
    const transition = (id: string, action: string, sequence: string) =>
      app.api('/api/bridge/v1/sessions/transition', { id, action, sequence }, authorization);
    const startRemote = () => app.post('/remote/start' + scope, { id: device }, owner);

    assert.equal((await app.post('/remote/start' + scope, { id: device }, outsider)).status, 404);
    const starts = await Promise.all([startRemote(), startRemote()]);
    assert.deepEqual(starts.map(item => item.status).sort(), [303, 409]);
    const pending = await (await next()).json();
    const endpoint = `/remote/events${scope}&session=${pending.id}`;
    assert.equal((await app.get(endpoint, outsider)).status, 404);
    assert.equal((await transition(pending.id, 'complete', '1')).status, 409);
    assert.equal((await transition(pending.id, 'shell', '1')).status, 400);
    assert.equal((await transition(pending.id, 'approve', '1')).status, 204);
    assert.equal((await transition(pending.id, 'approve', '1')).status, 409);
    assert.equal((await (await next()).json()).state, 'running');

    const stream = await app.get(endpoint, owner);
    assert.equal(stream.status, 200);
    assert.equal((await app.post('/devices/revoke' + scope, { id: device }, owner)).status, 303);
    assert.equal((await transition(pending.id, 'complete', '2')).status, 401);
    assert.equal((await next()).status, 401);
    const events = await stream.text();
    assert.deepEqual([...events.matchAll(/^id: (\d+)$/gm)].map(match => match[1]), ['1', '2', '3']);
    assert.match(events, /"state":"revoked"/);
    assert.doesNotMatch(events, /"state":"completed"/);
    assert.match(events, /event: closed/);
  } finally {
    await app.close();
    await db.close();
  }
});

test('Feed RSS valida XML, deduplica publicações e preserva isolamento por conta', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const first = session(await app.post('/register', account));
    const second = session(await app.post('/register', { ...account, email: 'external@example.test' }));
    const rss = `<rss version="2.0"><channel>
      <item><title><![CDATA[<b>Primeiro item</b>]]></title><link>https://news.example.test/update</link></item>
      <item><title>Ignorado</title><link>javascript:alert(1)</link></item>
    </channel></rss>`;
    assert.equal((await app.get('/feed')).status, 401);
    assert.equal((await app.post('/feed', { rss }, first, 'https://other.example')).status, 403);
    assert.match(await (await app.post('/feed', { rss }, first)).text(), /1 novas publicações/);
    assert.match(await (await app.post('/feed', { rss }, first)).text(), /0 novas publicações/);
    const listing = await (await app.get('/feed', first)).text();
    assert.match(listing, /&lt;b&gt;Primeiro item&lt;\/b&gt;/);
    assert.doesNotMatch(listing, /javascript:|Ignorado|<b>/);
    assert.doesNotMatch(await (await app.get('/feed', second)).text(), /Primeiro item/);
    assert.equal((await app.post('/feed', { rss: '<!DOCTYPE rss SYSTEM "file:///example"><rss/>' }, first)).status, 400);
    assert.equal((await app.post('/feed', { rss: '<rss><channel>' }, first)).status, 400);
  } finally {
    await app.close();
    await db.close();
  }
});
