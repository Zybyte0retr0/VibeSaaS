import { sendDirect, startDirect } from '../apps/web/src/direct.ts';
import { getViewer, hashToken } from '../apps/web/src/auth.ts';
import { createChannel, sendChannelMessage } from '../apps/web/src/messages.ts';
import { localModel } from './ollama-fixture.ts';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../apps/web/src/database.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';

async function start(db: Awaited<ReturnType<typeof openDatabase>>, meters?:ReadonlySet<string>) {
  const server = createTalkByteServer(db,undefined,undefined,undefined,meters);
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
    assert.equal((await app.get('/register')).headers.get('referrer-policy'), 'same-origin');
    assert.equal((await app.api('/register', account)).status, 403);
    assert.equal((await app.post('/register', account, '', 'null')).status, 403);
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

    const token = ana.split('=')[1];
    const viewer = await getViewer(db, token);
    assert(viewer);
    const workspace = viewer.access[0].workspace_id;
    assert.equal(await sendChannelMessage(db, workspace, viewer.id, other.split('=')[1], channel, 'foreign'), false);
    assert.equal((await app.post('/logout', {}, ana)).status, 303);
    assert.equal(await sendChannelMessage(db, workspace, viewer.id, token, channel, 'stale'), false);
    assert.equal(await createChannel(db, workspace, viewer.id, token, 'stale'), undefined);
    assert.deepEqual((await db.query("SELECT id FROM channel WHERE name='stale'")).rows, []);
    assert.deepEqual((await db.query('SELECT body FROM message WHERE channel_id=$1', [channel])).rows, [{ body: message.body }]);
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
    const wrongSession = admin.split('=')[1];
    assert.equal(await startDirect(db, workspace, memberId, wrongSession, ownerId), undefined);
    assert.equal(await sendDirect(db, workspace, memberId, wrongSession, conversation, 'blocked'), false);
    assert.deepEqual((await db.query('SELECT id FROM direct_message')).rows, []);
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

test('threads de canal paginam respostas, respeitam papéis e encerram o SSE ao revogar acesso', { timeout: 15000 }, async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const member = session(await app.post('/register', { ...account, email: 'thread-member@example.test' }));
    const guest = session(await app.post('/register', { ...account, email: 'thread-guest@example.test' }));
    const outsider = session(await app.post('/register', { ...account, email: 'thread-outsider@example.test' }));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/access\?workspace=([\w-]+)/)?.[1];
    const channel = home.match(/name="channel" value="([\w-]+)"/)?.[1];
    assert(workspace && channel);
    for (const [cookie, role] of [[member, 'member'], [guest, 'guest']]) {
      const invite = await app.post(`/access/invites?workspace=${workspace}`, { role }, owner);
      const code = (await invite.text()).match(/name="invite-code" readonly value="([\w-]+)"/)?.[1];
      assert(code);
      assert.equal((await app.post('/invites/accept', { code }, cookie)).status, 303);
    }
    const sibling = (await app.post('/channels', { name: 'outro' }, owner)).headers.get('location');
    assert(sibling);
    const siblingId = new URL(sibling, app.origin).searchParams.get('channel');
    assert(siblingId);
    assert.equal((await app.post('/messages', { channel, body: 'Mensagem original do canal' }, owner)).status, 303);
    const timeline = await (await app.get('/', owner)).text();
    const parent = timeline.match(/&amp;message=(\d+)">Abrir thread/)?.[1];
    assert(parent);
    assert.match(timeline, /data-thread-base="\/threads\?/);
    const scope = `?workspace=${workspace}&channel=${channel}&message=${parent}`;
    const thread = '/threads' + scope;
    const events = '/threads/events' + scope;
    const submit = (body: string, cookie: string, origin?: string) => app.post('/threads/reply' + scope, { body }, cookie, origin);
    assert.equal((await app.get(thread)).status, 401);
    assert.equal((await app.get(thread, outsider)).status, 404);
    assert.equal((await app.get(events, outsider)).status, 404);
    assert.equal((await submit('Não autorizado', outsider)).status, 404);
    assert.equal((await app.get(thread.replace(channel, siblingId), owner)).status, 404);
    assert.equal((await app.get(events.replace(channel, siblingId), owner)).status, 404);
    assert.equal((await submit('Sem permissão de escrita', guest)).status, 403);
    assert.equal((await submit('Origem inválida', member, 'https://other.example')).status, 403);
    for (const invalid of ['  ', 'a\0b', 'a'.repeat(2001)]) {
      assert.equal((await submit(invalid, member)).status, 400);
    }
    const guestPage = await (await app.get(thread, guest)).text();
    assert.match(guestPage, /Mensagem original do canal/);
    assert.doesNotMatch(guestPage, /id="composer"/);

    const live = await fetch(app.origin + events, { headers: { Cookie: member }, signal: AbortSignal.timeout(6500) });
    assert.equal(live.status, 200);
    assert.match(live.headers.get('content-type') ?? '', /^text\/event-stream/);
    const stream = live.body!.getReader();
    let frames = '';
    async function waitFor(pattern: RegExp) {
      while (!pattern.test(frames)) {
        const frame = await stream.read();
        assert(!frame.done, `Evento ausente: ${pattern}`);
        frames += Buffer.from(frame.value).toString();
      }
    }
    assert.equal((await submit('<b>Primeira resposta</b>', owner)).headers.get('location'), thread + '#composer');
    await waitFor(/Primeira resposta/);
    const cursor = frames.match(/^id: (\d+)$/m)?.[1];
    assert(cursor);
    assert.equal((await submit('Segunda resposta', member)).status, 303);
    const current = await (await app.get(thread, owner)).text();
    assert.match(current, /data-reply-count="2"/);
    assert.match(current, /&lt;b&gt;Primeira resposta&lt;\/b&gt;/);
    assert.match(current, /Segunda resposta/);
    assert.doesNotMatch(await (await app.get('/', owner)).text(), /Primeira resposta|Segunda resposta/);
    const resumed = await fetch(app.origin + events, {
      headers: { Cookie: owner, 'Last-Event-ID': cursor }, signal: AbortSignal.timeout(6500)
    });
    const resumeReader = resumed.body!.getReader();
    let resumedFrames = '';
    while (!resumedFrames.includes('Segunda resposta')) {
      const frame = await resumeReader.read();
      assert(!frame.done);
      resumedFrames += Buffer.from(frame.value).toString();
    }
    assert.doesNotMatch(resumedFrames, /Primeira resposta/);
    await resumeReader.cancel();

    await db.query(`
      INSERT INTO channel_reply (parent_id, author_id, body)
      SELECT m.id, m.author_id, 'Histórico ' || i FROM message m CROSS JOIN generate_series(1, 50) i
      WHERE m.id = $1
    `, [parent]);
    const latest = await (await app.get(thread, owner)).text();
    assert.match(latest, /data-reply-count="52"/);
    assert.doesNotMatch(latest, /Primeira resposta|Segunda resposta/);
    const before = latest.match(/before=(\d+)">Respostas anteriores/)?.[1];
    assert(before);
    const archived = await (await app.get(`${thread}&before=${before}`, owner)).text();
    assert.match(archived, /&lt;b&gt;Primeira resposta&lt;\/b&gt;[\s\S]*Segunda resposta/);
    assert.doesNotMatch(archived, /Histórico 1|data-events|id="composer"/);
    assert.equal((await app.get(`${thread}&before=9223372036854775808`, owner)).status, 400);
    assert.equal((await app.get(`${events}&after=9223372036854775808`, owner)).status, 400);

    const { rows: [memberAccount] } = await db.query<{ id: string }>(
      'SELECT id FROM account WHERE email = $1', ['thread-member@example.test']);
    assert.equal((await app.post(`/access/revoke-member?workspace=${workspace}`, { id: memberAccount.id }, owner)).status, 303);
    assert.equal((await submit('Depois da revogação', owner)).status, 303);
    await waitFor(/event: revoked/);
    assert.doesNotMatch(frames, /Depois da revogação/);
    assert.equal((await stream.read()).done, true);
    assert.equal((await app.get(thread, member)).status, 404);
    assert.equal((await app.get(events, member)).status, 404);
    assert.equal((await submit('Sem participação', member)).status, 404);

    await db.query('DELETE FROM message WHERE id = $1', [parent]);
    assert.equal((await app.get(thread, owner)).status, 404);
    assert.deepEqual((await db.query('SELECT id FROM channel_reply WHERE parent_id = $1', [parent])).rows, []);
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
    const state = '/devices/pair-state' + scope;
    assert.equal((await app.post(state, { code: pairCode }, outsider)).status, 404);
    assert.equal((await app.post(state, { code: pairCode }, owner, 'https://other.example')).status, 403);
    const waiting = await (await app.post(state, { code: pairCode }, owner)).json();
    assert(waiting.remaining > 0 && waiting.remaining <= 600);
    assert.deepEqual(Object.keys(waiting), ['remaining']);
    const another = await app.post('/devices/pair' + scope, {}, owner);
    const expired = (await another.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
    assert(expired);
    await db.query("UPDATE device_pairing SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [hashToken(expired)]);
    assert((await (await app.post(state, { code: expired }, owner)).json()).remaining <= 0);
    assert.equal((await app.api('/api/bridge/v1/pair', { code: expired, name: 'Expirado' })).status, 404);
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
    assert.deepEqual(await (await app.post(state, { code: pairCode }, owner)).json(), { remaining: null });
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
      const { rows: [legacyAccount] } = await updated.query<{ username: string; public_code: string; discoverable: boolean }>(
        "SELECT username,public_code,discoverable FROM account WHERE name='Legado' AND email='legacy@example.test'");
      assert.match(legacyAccount.username, /^dev-[a-z0-9]{11}$/);
      assert.match(legacyAccount.public_code, /^[A-Z0-9]{11}$/);
      assert.equal(legacyAccount.discoverable, false);
      const { rows: versions } = await updated.query<{ version: number }>('SELECT version FROM talkbyte_migration');
      assert.deepEqual(versions.map(item => item.version).sort((a, b) => a - b),
        [...migrations.map((_, index) => index + 1), 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014, 1015, 1016, 1017]);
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

test('geração remota transmite, cancela e revoga com o adaptador em transporte de teste', { timeout: 15000 }, async t => {
  const { pathToFileURL } = await import('node:url');
  const module = (name: string) => pathToFileURL(join(process.cwd(), 'apps/bridge/adapters', name)).href;
  const { executeRemoteAgent } = await import(module('remote-agent.mjs'));
  const { createOllamaAdapter } = await import(module('ollama.mjs'));
  const db = await openDatabase();
  const app = await start(db,new Set(['codex@fixture']));
  try {
    const owner = session(await app.post('/register', account));
    const other = session(await app.post('/register', { ...account, email: 'independent@example.test' }));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = `?workspace=${workspace}`;
    const page = await app.post('/devices/pair' + scope, {}, owner);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
    assert(code);
    const pairing = await app.api('/api/bridge/v1/pair', { code, name: 'Estação de teste' });
    assert.equal(pairing.status, 201);
    const { id: device, token } = await pairing.json();
    const model = 'fixture-local';
    const request = (endpoint: string, fields: Record<string, string>) =>
      app.api('/api/bridge/v1/agent/' + endpoint, fields, `Bearer ${token}`);

    for (const mode of ['complete', 'cancel', 'revoke']) {
      assert.equal((await request('next', { model })).status, 204);
      const selection = `${device}|${model}`;
      if (mode === 'complete') {
        const privateRoom = await (await app.get('/agent' + scope + '&room=' + encodeURIComponent(selection), owner)).text();
        assert.match(privateRoom, /fixture-local/);
        assert.match(privateRoom, /name="prompt"/);
        const notices = '/agent/limits' + scope;
        const {connection} = await (await request('announce',{adapter:'codex',model,auth:'ok',contractVersion:'3',
          version:'fixture',instance:'fixture',capabilities:'detect,auth.status,chat.text,limit.read'})).json();
        assert.equal((await app.post('/integrations'+scope,{id:connection,action:'connect'},owner)).status,303);
        const sample = { connection, sequence:'1', cycle: '1', state: 'limited', observedAt: String(Date.now() - 500) };
        assert.equal((await request('limit',{...sample,provider:'spoofed'})).status,400);
        assert.equal((await app.api('/api/bridge/v1/agent/limit', sample)).status, 401);
        assert.equal((await request('limit', sample)).status, 204);
        assert.deepEqual(await (await app.get(notices, owner)).json(), []);
        const ready = { ...sample, sequence:'2', state: 'available', observedAt: String(Date.now()) };
        assert.equal((await request('limit', ready)).status, 204);
        assert.equal((await request('limit', ready)).status, 400);
        const inbox = await (await app.get(notices, owner)).json();
        assert.equal(inbox.length, 1);
        assert.equal(inbox[0].unread, true);
        assert.equal((await app.get(notices, other)).status, 404);
        const api='/api/limit-notices';
        await db.query(`INSERT INTO membership(workspace_id,account_id,role)
          SELECT $1,id,'member' FROM account WHERE email='independent@example.test'`,[workspace]);
        assert.equal((await (await app.get(api,other)).json()).unread,0);
        assert.equal((await app.post(api+'/read',{id:inbox[0].id},other)).status,404);
        assert.equal((await app.get(api)).status,401);
        const room = await (await app.get('/agent' + scope + '&room=limits', owner)).text();
        assert.match(room, /limite restabelecido/);
        assert.doesNotMatch(room, /name="prompt"|data-agent-events/);
        assert.equal((await app.post('/agent/read' + scope, { id: inbox[0].id }, owner)).status, 303);
        assert.equal((await (await app.get(notices, owner)).json())[0].unread, false);
        assert.match(await (await app.get('/agent' + scope, owner)).text(), /fixture-local/);
        assert.equal((await request('next', { model: 'fixture-replacement' })).status, 204);
        const stale = await app.post('/agent/start' + scope, { selection, prompt: 'Texto de teste' }, owner);
        assert.equal(stale.status, 409);
        assert.equal((await request('next', { model })).status, 204);
      }
      const start = await app.post('/agent/start' + scope, { selection, prompt: 'Texto de teste' }, owner);
      assert.equal(start.status, 303);
      const id = new URL(start.headers.get('location')!, app.origin).searchParams.get('session')!;
      const url = `/agent/events${scope}&session=${id}`;
      assert.equal((await app.get(url, other)).status, 404);
      const sse = await app.get(url, owner);
      assert.equal(sse.status, 200);
      let abortedAt: number | undefined;
      let opened = false;
      const adapter = createOllamaAdapter({
        transport: async (url: URL, options: RequestInit) => {
          if (url.pathname === '/api/tags') return Response.json({ models: [localModel(model)] });
          assert.equal(url.pathname, '/api/chat');
          opened = true;
          return new Response(new ReadableStream({
            start(controller) {
              options.signal?.addEventListener('abort', () => {
                abortedAt = performance.now();
                if (mode !== 'complete') controller.error(options.signal?.reason);
              }, { once: true });
              controller.enqueue(Buffer.from('{"message":{"content":"resposta parcial"}}\n'));
              if (mode === 'complete') {
                controller.enqueue(Buffer.from('{"done":true}\n'));
                controller.close();
              }
            }
          }));
        }
      });
      const worker = executeRemoteAgent({ request, adapter, model, approve: (job: { prompt: string }) => {
        assert.equal(job.prompt, 'Texto de teste');
        return true;
      } });
      const reader = sse.body!.getReader();
      let events = '';
      const read = async () => {
        const next = await reader.read();
        if (!next.done) events += Buffer.from(next.value).toString();
        return next.done;
      };
      while (!events.includes('resposta parcial')) assert.equal(await read(), false);
      assert(opened);
      if (mode !== 'complete') {
        const before = performance.now();
        const action = mode === 'cancel'
          ? await app.post('/agent/cancel' + scope, { id }, owner)
          : await app.post('/devices/revoke' + scope, { id: device }, owner);
        assert.equal(action.status, 303);
        if (mode === 'cancel') {
          assert.equal((await request('event', { id, action: 'cancelled_before_provider' })).status, 409);
        }
        assert.equal(await worker, mode === 'cancel' ? 'cancelled' : 'unavailable');
        assert(abortedAt !== undefined);
        t.diagnostic(`${mode}: abortamento observado em ${Math.round(abortedAt - before)} ms`);
      } else {
        assert.equal(await worker, 'completed');
      }
      while (!await read()) { /* drain until the terminal SSE event */ }
      assert.match(events, new RegExp(mode === 'complete' ? 'completed' : mode === 'cancel' ? 'cancelled' : 'revoked'));
      assert.match(events, /event: closed/);
      assert.equal((await request('event', { id, action: 'text', sequence: '999', text: 'posterior' })).status,
        mode === 'revoke' ? 401 : 409);
      if (mode === 'revoke') assert.equal((await request('next', { model })).status, 401);
      else {
        const replay = await fetch(app.origin + url, { headers: { Cookie: owner, 'Last-Event-ID': '3' } });
        const replayed = await replay.text();
        assert.doesNotMatch(replayed, /resposta parcial/);
        assert.match(replayed, /event: closed/);
      }
    }
  } finally {
    await app.close();
    await db.close();
  }
});

test('auditoria sobrevive ao reinício sem retomar a geração ou persistir conteúdo', { timeout: 15000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-agent-restart-'));
  const path = join(folder, 'db');
  let db = await openDatabase(path);
  let app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const home = await (await app.get('/', owner)).text();
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = `?workspace=${workspace}`;
    const page = await app.post('/devices/pair' + scope, {}, owner);
    const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
    assert(code);
    const pairing = await app.api('/api/bridge/v1/pair', { code, name: 'Estação de teste' });
    assert.equal(pairing.status, 201);
    const { id: device, token } = await pairing.json();
    const call = (endpoint: string, fields: Record<string, string>) =>
      app.api('/api/bridge/v1/agent/' + endpoint, fields, `Bearer ${token}`);
    const model = 'fixture-local';
    const selection = `${device}|${model}`;
    assert.equal((await call('next', { model })).status, 204);
    const starts = await Promise.all(Array.from({ length: 2 }, () =>
      app.post('/agent/start' + scope, { selection, prompt: 'entrada-efêmera' }, owner)));
    assert.deepEqual(starts.map(response => response.status).sort(), [303, 409]);
    const id = new URL(starts.find(response => response.status === 303)!.headers.get('location')!, app.origin)
      .searchParams.get('session')!;
    const event = (action: string, payload: Record<string, string> = {}) => call('event', { id, action, ...payload });
    const grantScope = (id: string) => ({ id, operation: 'agent.text.generate', model });
    const issue = (id: string) => call('grant', grantScope(id));
    const dispatch = (id: string, token: string) => call('dispatch', { ...grantScope(id), token });
    const approvals = await Promise.all([issue(id), issue(id)]);
    assert.deepEqual(approvals.map(response => response.status).sort(), [200, 409]);
    const grant = await approvals.find(response => response.ok)!.json();
    assert.equal((await event('text', { sequence: '3', text: 'cedo' })).status, 409);
    assert.equal((await dispatch(id, grant.token)).status, 204);
    assert.equal((await event('text', { sequence: '4', text: 'fora-de-ordem' })).status, 409);
    assert.equal((await event('text', { sequence: '3', text: 'resposta-efêmera' })).status, 204);
    assert.equal((await event('text', { sequence: '3', text: 'replay' })).status, 409);
    const persisted = await db.query('SELECT * FROM agent_job JOIN agent_job_event ON agent_job.id = session_id');
    assert.doesNotMatch(JSON.stringify(persisted.rows), /entrada-efêmera|resposta-efêmera/);

    const { rows: [schema] } = await db.query<{ has_feed: boolean }>(
      "SELECT to_regclass('public.feed_source') IS NOT NULL AS has_feed"
    );
    if (!schema.has_feed) await db.query('UPDATE talkbyte_migration SET version = 6 WHERE version = 1001');
    await app.close();
    await db.close();
    db = await openDatabase(path);
    assert.deepEqual((await db.query('SELECT version FROM talkbyte_migration WHERE version = 1001')).rows, [{ version: 1001 }]);
    if (!schema.has_feed) assert.deepEqual((await db.query('SELECT version FROM talkbyte_migration WHERE version = 6')).rows, []);
    app = await start(db);

    const timeline = await (await app.get(`/agent/events${scope}&session=${id}`, owner)).text();
    assert.match(timeline, /backend_restarted/);
    assert.match(timeline, /"state":"interrupted"/);
    assert.doesNotMatch(timeline, /resposta-efêmera|entrada-efêmera/);
    assert.match(await (await app.get('/agent' + scope, owner)).text(), /Resultado desconhecido/);
    assert.equal((await call('next', { model })).status, 204);
    assert.equal((await event('completed')).status, 409);

    const next = await app.post('/agent/start' + scope, { selection, prompt: 'outro pedido' }, owner);
    const nextId = new URL(next.headers.get('location')!, app.origin).searchParams.get('session')!;
    const secondGrant = await issue(nextId);
    assert.equal(secondGrant.status, 200);
    assert.equal((await dispatch(nextId, (await secondGrant.json()).token)).status, 204);
    const race = await Promise.all([
      app.post('/agent/cancel' + scope, { id: nextId }, owner),
      call('event', { id: nextId, action: 'completed' })
    ]);
    assert([303, 404].includes(race[0].status));
    assert([204, 409].includes(race[1].status));
    assert.notEqual(race[0].status === 303, race[1].status === 204);
    if (race[0].status === 303) {
      assert.equal((await call('event', { id: nextId, action: 'cancelled' })).status, 204);
      const { rows: [final] } = await db.query('SELECT end_reason FROM agent_job WHERE id = $1', [nextId]);
      assert.equal(final.end_reason, 'transport_aborted');
    }
    const waiting = await app.post('/agent/start' + scope, { selection, prompt: 'aguardando despacho' }, owner);
    const waitingId = new URL(waiting.headers.get('location')!, app.origin).searchParams.get('session')!;
    assert.equal((await issue(waitingId)).status, 200);
    assert.equal((await app.post('/agent/cancel' + scope, { id: waitingId }, owner)).status, 303);
    assert.equal((await call('event', { id: waitingId, action: 'cancelled_before_provider' })).status, 409);
    assert.equal((await call('event', { id: waitingId, action: 'cancelled_before_dispatch' })).status, 204);
    assert.equal((await call('event', { id: waitingId, action: 'completed' })).status, 409);
    assert.match(await (await app.get(`/agent/events${scope}&session=${waitingId}`, owner)).text(), /bridge_reported_not_started/);
    const expired = await app.post('/agent/start' + scope, { selection, prompt: 'expiração' }, owner);
    assert.equal(expired.status, 303);
    const expiredId = new URL(expired.headers.get('location')!, app.origin).searchParams.get('session')!;
    await db.query("UPDATE agent_job SET expires_at = now() - interval '1 second' WHERE id = $1", [expiredId]);
    assert.equal((await call('next', { model })).status, 204);
    assert.equal((await issue(expiredId)).status, 409);
    assert.match(await (await app.get(`/agent/events${scope}&session=${expiredId}`, owner)).text(), /deadline_elapsed/);
  } finally {
    await app.close();
    await db.close();
    await rm(folder, { recursive: true, force: true });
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

test('Feed cadastra, atualiza e remove fontes sem expor dados a outra conta', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const first = session(await app.post('/register', account));
    const second = session(await app.post('/register', { ...account, email: 'isolated@example.test' }));
    const sourceFields = { name: 'Fonte de teste', category: 'Pesquisa' };
    assert.equal((await app.post('/feed/sources', sourceFields, first)).status, 303);
    assert.equal((await app.post('/feed/sources', sourceFields, first)).status, 409);
    const feed = await (await app.get('/feed', first)).text();
    const id = feed.match(/<input name="id" type="hidden" value="([\w-]+)"/)?.[1];
    assert(id);
    assert.match(feed, /Pesquisa/);
    assert.doesNotMatch(await (await app.get('/feed', second)).text(), /Fonte de teste/);
    const items = Array.from({ length: 21 }, (_, index) => `<item><title>Artigo ${index}</title><link>https://example.test/article/${index}</link></item>`);
    const rss = `<rss><channel>${items.join('')}</channel></rss>`;
    assert.equal((await app.post('/feed', { rss, source: id }, second)).status, 404);
    assert.equal((await app.post('/feed/remove-source', { id }, second)).status, 404);
    assert.match(await (await app.post('/feed', { rss, source: id }, first)).text(), /21 novas publicações/);
    assert.match(await (await app.post('/feed', { rss, source: id }, first)).text(), /0 novas publicações/);
    assert.match(await (await app.get('/feed', first)).text(), /Próxima página/);
    assert.match(await (await app.get('/feed?page=2', first)).text(), /Página anterior/);
    assert.match(await (await app.get('/feed?q=Artigo%2020', first)).text(), /Artigo 20/);
    assert.doesNotMatch(await (await app.get('/feed?q=Artigo%2020', first)).text(), /Artigo 12/);

    const fields = { url: 'https://example.test/article/20', favorite: '1' };
    assert.equal((await app.post('/feed/favorite', fields, second)).status, 404);
    assert.equal((await app.post('/feed/favorite', fields, first)).status, 303);
    assert.match(await (await app.get('/feed?favorites=1', first)).text(), /Artigo 20/);
    assert.doesNotMatch(await (await app.get('/feed?favorites=1', second)).text(), /Artigo 20/);
    assert.equal((await app.post('/feed/remove-source', { id }, first)).status, 303);
    assert.equal((await app.post('/feed', { rss, source: id }, first)).status, 404);
    const retained = await (await app.get('/feed?favorites=1', first)).text();
    assert.match(retained, /Artigo 20/);
    assert.match(retained, /Fonte de teste ·/);
    assert.doesNotMatch(retained, /<option[^>]*>Fonte de teste/);
  } finally {
    await app.close();
    await db.close();
  }
});

test('Feed Atom importa links alternativos, filtra por categoria e exporta favoritos privados', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const other = session(await app.post('/register', { ...account, email: 'second@example.test' }));
    assert.equal((await app.post('/feed/sources', { name: 'Fonte Atom', category: 'Engenharia' }, owner)).status, 303);
    const page = await (await app.get('/feed', owner)).text();
    const source = page.match(/<input name="id" type="hidden" value="([\w-]+)"/)?.[1];
    assert(source);
    const atom = '<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:entry><a:title>Nota Atom</a:title>' +
      '<a:link rel="self" href="https://example.test/self"/><a:link href="https://example.test/note"/></a:entry></a:feed>';
    assert.match(await (await app.post('/feed', { rss: atom, format: 'atom', source }, owner)).text(), /1 novas publicações/);
    assert.doesNotMatch(await (await app.get('/feed?category=Outra', owner)).text(), /Nota Atom/);
    assert.match(await (await app.get('/feed?category=Engenharia', owner)).text(), /Nota Atom/);
    assert.equal((await app.post('/feed/favorite', { url: 'https://example.test/note', favorite: '1' }, owner)).status, 303);
    const exported = await (await app.get('/feed/favorites.json', owner)).json();
    assert.deepEqual(exported.entries, [{ title: 'Nota Atom', url: 'https://example.test/note' }]);
    assert.deepEqual((await (await app.get('/feed/favorites.json', other)).json()).entries, []);
    assert.equal((await app.post('/feed', { format: 'atom', rss: '<!DOCTYPE feed><feed/>' }, owner)).status, 400);
  } finally {
    await app.close();
    await db.close();
  }
});

test('concessão de despacho é vinculada, curta e consumida uma única vez pelo Bridge', { timeout: 30_000 }, async () => {
  const { pathToFileURL } = await import('node:url');
  const adapterPath = join(process.cwd(), 'apps/bridge/adapters/remote-agent.mjs');
  const { executeRemoteAgent } = await import(pathToFileURL(adapterPath).href);
  const folder = await mkdtemp(join(tmpdir(), 'talkbyte-grant-'));
  const path = join(folder, 'postgres');
  let db = await openDatabase(path);
  let app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const workspace = (await (await app.get('/', owner)).text()).match(/\/devices\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = '?workspace=' + workspace;
    async function pair(name: string) {
      const page = await app.post('/devices/pair' + scope, {}, owner);
      const code = (await page.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
      assert(code);
      return (await app.api('/api/bridge/v1/pair', { code, name })).json();
    }
    let device = await pair('A');
    const other = await pair('B');
    const model = 'fixture-local';
    const call = (endpoint: string, fields: Record<string, string>, bearer = device.token) =>
      app.api('/api/bridge/v1/agent/' + endpoint, fields, 'Bearer ' + bearer);
    let previousId = '';
    for (const mode of [
      'race', 'expire', 'restart', 'cancel-at-dispatch', 'cancel-after-consumption',
      'cancel-at-completion', 'revoke', 'revoke-after-consumption'
    ]) {
      await call('next', { model });
      const queued = await app.post('/agent/start' + scope, { selection: device.id + '|' + model, prompt: 'fixture' }, owner);
      assert.equal(queued.status, 303);
      const job = await (await call('next', { model })).json();
      const fields = { id: job.id, operation: job.operation, model };
      let calls = 0;
      let approvals = 0;
      let issued: Promise<{ token: string; expiresAt: number }> | undefined;
      const consumeStatuses: number[] = [];
      const bothReady = Promise.withResolvers<void>();
      let waiting = 0;
      const request = async (endpoint: string, payload: Record<string, string>) => {
        // Deliver identical issuance to both clients to race a replay at the database boundary.
        if (endpoint === 'next') return Response.json(job);
        if (endpoint === 'grant') {
          assert(approvals > 0);
          issued ??= (async () => {
            const response = await call('grant', fields);
            assert.equal(response.status, 200);
            const grant = await response.json();
            assert(grant.expiresAt > Date.now() && grant.expiresAt <= Date.now() + 5000);
            const valid = { ...fields, token: grant.token };
            assert.equal((await call('dispatch', { ...valid, model: 'other' })).status, 409);
            assert.equal((await call('dispatch', { ...valid, operation: 'unsupported' })).status, 400);
            assert.equal((await call('dispatch', { ...valid, token: 'z'.repeat(43) })).status, 409);
            assert.equal((await call('dispatch', valid, other.token)).status, 404);
            if (previousId) assert.equal((await call('dispatch', { ...valid, id: previousId })).status, 409);
            return grant;
          })();
          return Response.json(await issued);
        }
        if (endpoint === 'dispatch') {
          if (mode === 'race') {
            if (++waiting === 2) bothReady.resolve();
            await bothReady.promise;
          } else if (mode === 'expire') {
            await db.query("UPDATE agent_job SET dispatch_expires_at = now() - interval '1 second' WHERE id = $1", [job.id]);
          } else if (mode === 'cancel-at-dispatch') {
            assert.equal((await app.post('/agent/cancel' + scope, { id: job.id }, owner)).status, 303);
          } else if (mode === 'restart') {
            await app.close();
            await db.close();
            db = await openDatabase(path);
            app = await start(db);
          } else if (mode === 'revoke') {
            assert.equal((await app.post('/devices/revoke' + scope, { id: device.id }, owner)).status, 303);
          }
          const response = await call(endpoint, payload);
          consumeStatuses.push(response.status);
          // Hold the successful response until the owner has withdrawn permission.
          if (mode === 'cancel-after-consumption') {
            assert.equal((await app.post('/agent/cancel' + scope, { id: job.id }, owner)).status, 303);
          } else if (mode === 'revoke-after-consumption') {
            assert.equal((await app.post('/devices/revoke' + scope, { id: device.id }, owner)).status, 303);
          }
          return response;
        }
        if (mode === 'cancel-at-completion' && payload.action === 'completed') {
          assert.equal((await app.post('/agent/cancel' + scope, { id: job.id }, owner)).status, 303);
        }
        return call(endpoint, payload);
      };
      const worker = () => executeRemoteAgent({ request, model, approve: () => { approvals++; return true; },
        adapter: { async *streamText() { calls++; yield { type: 'text', text: 'synthetic' }; } } });
      if (mode === 'race') {
        assert.deepEqual((await Promise.all([worker(), worker()])).sort(), ['completed', 'unavailable']);
        assert.deepEqual(consumeStatuses.sort(), [204, 409]);
        assert.equal(calls, 1);
      } else if (mode === 'cancel-at-completion') {
        assert.equal(await worker(), 'cancelled');
        assert.equal(calls, 1);
        const timeline = await (await app.get(`/agent/events${scope}&session=${job.id}`, owner)).text();
        assert.match(timeline, /transport_abort_unconfirmed/);
        assert.doesNotMatch(timeline, /transport_aborted/);
      } else {
        const result = await worker();
        assert.equal(calls, 0, mode);
        assert.equal(result, mode.startsWith('cancel') ? 'cancelled' : 'unavailable');
        const expectedStatus = mode.endsWith('after-consumption') ? 204 : mode === 'revoke' ? 401 : 409;
        assert.deepEqual(consumeStatuses, [expectedStatus]);
        if (mode === 'cancel-after-consumption') {
          const timeline = await (await app.get(`/agent/events${scope}&session=${job.id}`, owner)).text();
          assert.match(timeline, /bridge_stopped_before_provider/);
          assert.doesNotMatch(timeline, /transport_aborted/);
          assert.equal((await call('event', { id: job.id, action: 'cancelled_before_provider' })).status, 409);
        }
        if (mode === 'revoke') device = await pair('C');
      }
      if (mode === 'expire') {
        await app.post('/agent/cancel' + scope, { id: job.id }, owner);
        await call('event', { id: job.id, action: 'cancelled_before_dispatch' });
      }
      previousId = mode === 'revoke' ? '' : job.id;
    }
  } finally {
    await app.close();
    await db.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('perfil tem código estável, nome único e busca optativa', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', { ...account, username: 'Dev_test' }));
    const peer = session(await app.post('/register', { ...account, email: 'peer@example.test' }));
    const profile = await (await app.get('/profile', owner)).text();
    const code = profile.match(/readonly value="([A-Z0-9]{11})"/)?.[1];
    assert(code);
    const search = async (q: string) => (await app.get('/profile?' + q, peer)).text();
    assert.equal((await app.get('/profile?q=dev_test')).status, 401);
    assert.doesNotMatch(await search('q=dev_test'), /@dev_test/);
    assert.doesNotMatch(await search('by=code&q=' + code), /@dev_test/);
    const fields = { name: account.name, username: 'DEV_TEST', visible: 'on' };
    assert.equal((await app.post('/profile', fields, peer)).status, 409);
    assert.equal((await app.post('/profile', { ...fields, name: 'p.0.r.r.a' }, owner)).status, 400);
    assert.equal((await app.post('/profile', fields, owner)).status, 303);
    for (const q of ['q=dev', 'q=dev_tes%', 'by=code&q=' + code.slice(0, 10)]) {
      assert.doesNotMatch(await search(q), /@dev_test/);
    }
    for (const q of ['q=dev_test', 'by=code&q=' + code]) {
      const result = await search(q);
      assert.match(result, /@dev_test/);
      assert(!result.includes(account.email));
    }
    assert.equal((await app.post('/profile', { name: 'Ana', username: 'dev_test' }, owner)).status, 303);
    assert.doesNotMatch(await search('by=code&q=' + code), /@dev_test/);
    for (let i = 8; i < 15; i++) assert.equal((await app.get('/profile?q=dev_test', peer)).status, 200);
    assert.equal((await app.get('/profile?q=dev_test', peer)).status, 429);
  } finally {
    await app.close();
    await db.close();
  }
});

test('cadastros simultâneos com o mesmo usuário normalizado criam uma só conta e um workspace', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const attempts = await Promise.all([
      app.post('/register', { ...account, username: 'Ｄｅｖ_Ｔｅｓｔ' }),
      app.post('/register', { ...account, username: 'Dev_Test', email: 'peer@example.test' })
    ]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [303, 409]);
    const winner = session(attempts.find(response => response.status === 303)!);
    const lost = attempts.find(response => response.status === 409)!;
    assert.equal(lost.headers.has('set-cookie'), false);
    assert.deepEqual((await db.query('SELECT username,discoverable FROM account')).rows,
      [{ username: 'dev_test', discoverable: false }]);
    assert.deepEqual((await db.query('SELECT count(*)::int AS total FROM workspace')).rows, [{ total: 1 }]);
    const peer = { ...account, email: 'third@example.test', username: 'r0bo' };
    assert.equal((await app.post('/register', { ...peer, name: 'Sh!t' })).status, 400);
    assert.equal((await app.post('/register', { ...peer, username: 'rоbo' })).status, 400); // Cyrillic о
    session(await app.post('/register', peer));
    assert.equal((await app.post('/profile', { name: 'Ana', username: 'ROBO' }, winner)).status, 409);
    assert.equal((await app.post('/profile', { name: 'Ana', username: 'Ｎｏｖｏ' }, winner)).status, 303);
    assert.deepEqual((await db.query('SELECT username FROM account ORDER BY username')).rows,
      [{ username: 'novo' }, { username: 'r0bo' }]);
  } finally {
    await app.close();
    await db.close();
  }
});

test('admin limitado, troca de papel, saída e readmissão invalidam os contextos anteriores', async () => {
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register', account));
    const admin = session(await app.post('/register', { ...account, email: 'admin@example.test' }));
    const member = session(await app.post('/register', { ...account, email: 'member@example.test' }));
    const current = async (cookie: string) => (await getViewer(db, cookie.split('=')[1]))!;
    const space = (await current(owner)).active!.workspace_id;
    const scope = '?workspace=' + space;
    const invite = async (who: string, role: string) => {
      const response = await app.post('/access/invites' + scope, { role }, who);
      assert.equal(response.status, 201);
      return (await response.text()).match(/name="invite-code" readonly value="([\w-]+)"/)![1];
    };
    const accept = (who: string, code: string) => app.post('/invites/accept', { code }, who);
    assert.equal((await accept(admin, await invite(owner, 'administrator'))).status, 303);
    assert.equal((await app.post('/access/invites' + scope, { role: 'administrator' }, admin)).status, 404);
    assert.equal((await app.get('/devices' + scope, admin)).status, 404);
    assert.equal((await accept(member, await invite(admin, 'member'))).status, 303);
    const target = (await current(member)).id;
    const change = (actor: string, id: string, role: string) => app.post('/access/role' + scope, { id, role }, actor);
    assert.equal((await change(admin, target, 'administrator')).status, 404);
    const { rows: [channel] } = await db.query<{id:string}>('SELECT id FROM channel WHERE workspace_id=$1', [space]);
    const actor = await current(member);
    const revision = hashToken(actor.scope + ':' + actor.active!.access_version);
    const old = '/events' + scope + '&channel=' + channel.id + '&v=' + revision;
    const response = await fetch(app.origin + old, { headers: { Cookie: member }, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    assert.equal((await change(admin, target, 'guest')).status, 303);
    assert.match(await response.text(), /event: revoked/);
    assert.equal((await app.get(old, member)).status, 404);
    assert.equal((await app.post('/messages' + scope, {channel:channel.id,body:'recusada'}, member)).status, 403);
    const pending = await invite(admin, 'guest');
    assert.equal((await change(owner, (await current(admin)).id, 'member')).status, 303);
    assert.equal((await app.post('/workspaces/leave' + scope, {}, member)).status, 303);
    assert.equal((await accept(member, pending)).status, 404);
    assert.equal((await accept(member, await invite(owner, 'member'))).status, 303);
    assert.equal((await app.get(old, member)).status, 404);
    assert.equal((await app.post('/workspaces/leave' + scope, {}, owner)).status, 403);
    assert.equal((await app.post('/workspaces/create', { name: 'Outro' }, owner)).status, 303);
    assert.equal((await app.get('/' + scope, owner)).status, 404);
    assert.equal((await app.post('/messages' + scope, {channel:channel.id,body:'antiga'}, owner)).status, 404);
  } finally {
    await app.close();
    await db.close();
  }
});

test('configurações: tema privado por conta persiste na reabertura e exige sessão válida', async () => {
  const path = await mkdtemp(join(tmpdir(), 'tb-theme-'));
  let db = await openDatabase(path);
  let app = await start(db);
  try {
    const first = session(await app.post('/register', account));
    const other = session(await app.post('/register', { ...account, email: 'other@example.test' }));
    assert.equal((await app.get('/settings')).status, 401);
    assert.equal((await app.post('/settings', { theme: 'light' }, first, 'null')).status, 403);
    assert.equal((await app.post('/settings', { theme: '__proto__' }, first)).status, 400);
    assert.equal((await app.post('/settings', { theme: 'orbit' }, first)).status, 303);
    await app.close();
    await db.close();
    db = await openDatabase(path);
    app = await start(db);
    for (const route of ['/', '/profile', '/feed', '/settings', '/devices']) {
      const [one,two] = await Promise.all([app.get(route, first), app.get(route, other)]);
      assert.match(await one.text(), /<html lang="pt-BR" data-theme="orbit">/);
      assert.match(await two.text(), /<html lang="pt-BR" data-theme="classic">/);
    }
    await app.post('/logout', {}, first);
    assert.equal((await app.post('/settings', { theme: 'light' }, first)).status, 401);
    assert.match(await (await app.get('/login')).text(), /data-theme="classic"/);
    const fresh = session(await app.post('/login', account));
    assert.match(await (await app.get('/settings', fresh)).text(), /value="orbit" required checked/);
    assert.equal((await app.post('/settings', { theme: 'system' }, fresh)).status, 303);
    const settings = await (await app.get('/settings', fresh)).text();
    assert.match(settings, /value="system" required checked/);
    assert.match(settings, /system-theme\.js[\s\S]*style\.css/);
    assert.doesNotMatch(await (await app.get('/settings', other)).text(), /system-theme\.js/);
    const fallback = await app.get('/manifest.webmanifest?theme=__proto__');
    assert.equal((await fallback.json()).theme_color, '#09090B');
  } finally {
    await app.close();
    await db.close();
    await rm(path, { recursive: true, force: true });
  }
});

test('Integrações v3: conexão do dono, roteamento por sala, SSE e revogação', async () => {
  const { executeRemoteAgent } = await import(new URL('../apps/bridge/adapters/remote-agent.mjs',import.meta.url).href);
  const db = await openDatabase();
  const app = await start(db);
  try {
    const owner = session(await app.post('/register',account));
    const other = session(await app.post('/register',{...account,email:'other@example.test'}));
    const workspace = (await (await app.get('/',owner)).text()).match(/\/devices\?workspace=([\w-]+)/)?.[1];
    assert(workspace);
    const scope = '?workspace='+workspace;
    const url = '/integrations'+scope;
    const pair = await app.post('/devices/pair'+scope,{},owner);
    const code = (await pair.text()).match(/name="pairing-code" readonly value="([\w-]+)"/)?.[1];
    assert(code);
    const {id:device,token} = await (await app.api('/api/bridge/v1/pair',{code,name:'Fixture'})).json();
    const request = (route:string,fields:Record<string,string>) =>
      app.api('/api/bridge/v1/agent/'+route,fields,'Bearer '+token);
    const offer = {adapter:'codex',version:'1.2.3',model:'small',auth:'ok',instance:'fixture',contractVersion:'3',
      capabilities:'detect,chat.text,cancel,auth.status'};
    assert.equal((await app.api('/api/bridge/v1/agent/announce',offer)).status,401);
    const {connection:id} = await (await request('announce',offer)).json();
    assert(id);
    assert.equal((await app.get(url,other)).status,404);
    assert.equal((await app.post('/integrations',{id,action:'connect'},other)).status,404);
    assert.match(await (await app.get(url,owner)).text(),/Conectar/);
    const selection = [device,offer.model,id].join('|');
    const submit = () => app.post('/agent/start'+scope,{selection,prompt:'Synthetic'},owner);
    assert.equal((await submit()).status,409);
    assert.equal((await app.post(url,{id,action:'connect'},owner)).status,303);
    assert.match(await (await app.get(url,owner)).text(),/Abrir conversa/);
    const page = await (await app.get('/agent'+scope+'&room='+encodeURIComponent(selection),owner)).text();
    assert(page.includes('value="'+selection+'"'));
    const startJob = await submit();
    assert.equal(startJob.status,303);
    const job = new URL(startJob.headers.get('location')!,app.origin).searchParams.get('session');
    assert(job);
    const adapter = { id:'codex', async *start({beforeSend}:{beforeSend:()=>Promise<void>}) {
      await beforeSend();
      yield 'fixture-answer';
    } };
    assert.equal(await executeRemoteAgent({request,model:offer.model,adapter,connection:id,approve:async()=>true}),'completed');
    const stream = '/agent/events'+scope+'&session='+job;
    const {connection:second} = await (await request('announce',{...offer, instance:'second'})).json();
    assert.equal((await app.post(url,{id:second,action:'connect'},owner)).status,303);
    const otherJob = await app.post('/agent/start'+scope,{selection:[device,offer.model,second].join('|'),prompt:'Other'},owner);
    const attempt = new URL(otherJob.headers.get('location')!,app.origin).searchParams.get('session');
    assert(attempt);
    const chatFor = async (sessionId:string) => (await db.query<{chat_id:string}>(
      'SELECT chat_id FROM agent_job WHERE id=$1',[sessionId])).rows[0].chat_id;
    const firstChat=await chatFor(job);
    const secondChat=await chatFor(attempt);
    assert(firstChat && secondChat && firstChat!==secondChat);
    const settings = '/agent/history'+scope+'&chat='+firstChat;
    assert.equal((await app.get(settings,other)).status,404);
    assert.equal((await app.post(settings,{days:'30'},owner,'https://example.invalid')).status,403);
    assert.equal((await app.post(settings,{days:'off'},owner)).status,400);
    assert.equal((await app.post(settings,{days:'8'},owner)).status,400);
    assert.deepEqual((await (await app.get(settings,owner)).json()).messages,[]);
    const crossed = await app.get(stream+'&chat='+secondChat,owner);
    assert.equal(crossed.status,404);
    assert.doesNotMatch(await crossed.text(),/fixture-answer|event: output/);
    assert.match(await (await app.get(stream+'&chat='+firstChat,owner)).text(),/fixture-answer/);
    const resume = stream+'&chat='+firstChat+'&resume=1';
    const replay = (after:string, header?:string) => fetch(app.origin+resume+after, {
      headers: { Cookie:owner, ...(header ? {'Last-Event-ID':header} : {}) }
    });
    for (const invalid of [attempt+':2',job+':999',job+':-1','2',job+':02']) {
      assert.equal((await replay('&after='+invalid)).status,404);
    }
    assert.equal((await replay('&after='+job+':1',job+':2')).status,404);
    const tail = await (await replay('',job+':2')).text();
    assert.match(tail,/fixture-answer/);
    assert.deepEqual([...tail.matchAll(/^id: (.+)$/gm)].map(m=>m[1]),[job+':3',job+':4']);
    const end = await (await replay('&after='+job+':3')).text();
    assert.doesNotMatch(end,/fixture-answer/);
    assert.match(end,/event: closed/);
    const restarted = await start(db);
    try {
      const lost = await (await restarted.get(resume,owner)).text();
      assert.match(lost,/event: unavailable/);
      assert.doesNotMatch(lost,/fixture-answer/);
    } finally { await restarted.close(); }
    assert.equal((await app.post('/agent/cancel'+scope,{id:attempt,chat:firstChat},owner)).status,404);
    assert.equal((await app.post('/agent/cancel'+scope,{id:attempt,chat:secondChat},owner)).status,303);
    assert.match(await (await app.get(stream,owner)).text(),/fixture-answer/);
    assert.equal((await app.get(stream,other)).status,404);
    assert.equal((await app.post(url,{id,action:'disconnect'},owner)).status,303);
    assert.equal((await submit()).status,409);
    assert.equal((await app.post(url,{id,action:'revoke'},owner)).status,400);
    assert.equal((await app.post(url,{id,action:'revoke',confirm:'yes'},owner)).status,303);
    assert.equal((await request('announce',offer)).status,409);
    assert.match(await (await app.get(url,owner)).text(),/Revogada/);
  } finally {
    await app.close();
    await db.close();
  }
});
