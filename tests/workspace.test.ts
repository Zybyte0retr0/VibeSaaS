import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
