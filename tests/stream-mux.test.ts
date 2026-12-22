import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import pg from 'pg';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { liveStats } from '../apps/web/src/live-hub.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { maxChannels, maxStreamsPerAccount, parseChannels } from '../apps/web/src/stream-mux.ts';

// Fluxo único (/mux/events): vários canais numa conexão, com as mesmas autorizações das rotas. PGlite sempre; PostgreSQL com socket.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'mux_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}

type Sub = [url: string, cursor?: string];
const muxPath = (subs: Sub[]) => {
  const query = new URLSearchParams();
  subs.forEach(([url, cursor = ''], index) => { query.append('s', String(index + 1)); query.append('u', url); query.append('c', cursor); });
  return '/mux/events?' + query;
};

async function harness(open: () => Promise<Opened>) {
  const opened = await open();
  const db = opened.db;
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '') => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: origin, Cookie: cookie }
  });
  const get = (path: string, cookie: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  const register = async (name: string) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const home = await (await get('/', cookie)).text();
    const events = home.match(/data-events="([^"]+)"/)![1].replaceAll('&amp;', '&');
    const workspace = home.match(/\/devices\?workspace=([\w-]+)/)![1];
    const channel = new URL(events, origin).searchParams.get('channel')!;
    const room = await (await get('/agent?workspace=' + workspace + '&room=limits', cookie)).text();
    const alerts = room.match(/data-alerts="([^"]+)"/)![1].replaceAll('&amp;', '&') + '&after=0';
    const say = (body: string) => post('/messages?workspace=' + workspace, { channel, body }, cookie);
    return { cookie, workspace, events, alerts, say };
  };
  // Lê o fluxo físico e separa os quadros por canal.
  const mux = async (subs: Sub[], cookie: string) => {
    const response = await get(muxPath(subs), cookie);
    assert.equal(response.status, 200);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const frames: { event: string; data: unknown }[] = [];
    let buffer = '';
    let done = false;
    const pump = async () => {
      const next = await reader.read();
      if (next.done) return void (done = true);
      buffer += decoder.decode(next.value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const event = block.match(/^event: (.+)$/m)?.[1];
        if (event) frames.push({ event, data: JSON.parse(block.match(/^data: (.+)$/m)![1]) });
      }
    };
    const until = async (ready: () => boolean) => {
      while (!ready() && !done) await pump();
      assert(ready(), 'quadro não chegou: ' + JSON.stringify(frames));
    };
    const text = (channel: number) => frames.filter(frame => frame.event === 'c' && (frame.data as string[])[0] === String(channel))
      .map(frame => (frame.data as string[])[1]).join('');
    const of = (event: string) => frames.filter(frame => frame.event === event).map(frame => frame.data);
    return { frames, until, text, of, ended: () => until(() => done), close: () => reader.cancel() };
  };
  const released = async (expected = 0) => {
    for (let index = 0; index < 100 && liveStats(db).connections !== expected; index++) await wait(20);
    assert.equal(liveStats(db).connections, expected);
  };
  const close = async () => { server.close(); server.closeAllConnections(); await opened.close(); };
  return { db, origin, post, get, register, mux, released, close };
}

test('fluxo único: só aceita rotas de stream, ids e cursores válidos', () => {
  const parse = (url: string, cursor = '') => parseChannels(new URL(muxPath([[url, cursor]]), 'http://x').searchParams);
  assert(parse('/events?channel=1&after=3'));
  assert(parse('/posts/events?after=0&post=1'));
  assert.equal(parse('/posts/images/00000000-0000-4000-8000-000000000000'), undefined);
  assert.equal(parse('/events?after=3', '9')![0].url.searchParams.get('after'), '9');
  for (const url of ['/settings', '/mux/events', '//evil.example/events', 'http://evil.example/events', '/events/../settings', '/agent/events/%2e%2e/start']) {
    assert.equal(parse(url), undefined, url);
  }
  assert.equal(parse('/events', '-1'), undefined);
  assert.equal(parseChannels(new URLSearchParams()), undefined);
  assert.equal(parseChannels(new URL(muxPath(Array.from({ length: 17 }, () => ['/events'] as Sub)), 'http://x').searchParams), undefined);
});

const engines = [['PGlite', pglite, false], ['PostgreSQL', postgres, !socket]] as const;
for (const [engine, open, skip] of engines) {
  test(`${engine}: fluxo único entrega cada canal, retoma pelo cursor, isola contas e libera ao fechar`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const bia = await h.register('Bia');
      await ana.say('primeira da ana');
      // Canais: sala da Ana (duas vezes, como duas abas), avisos dela, sala da Bia (alheia) e uma sessão inexistente.
      const stream = await h.mux([[ana.events], [ana.events], [ana.alerts], [bia.events],
        ['/agent/events?workspace=' + ana.workspace + '&session=00000000-0000-4000-8000-000000000000']], ana.cookie);
      await ana.say('ao vivo');
      await stream.until(() => stream.text(1).includes('ao vivo') && stream.text(2).includes('ao vivo') && stream.text(3).includes('event: state'));
      assert.deepEqual(stream.of('up').sort(), ['1', '2', '3']);
      assert.deepEqual((stream.of('down') as [string, number][]).sort(), [['4', 404], ['5', 404]]);
      await bia.say('segredo da bia');
      await ana.say('depois');
      await stream.until(() => stream.text(1).includes('depois'));
      assert(!JSON.stringify(stream.frames).includes('segredo da bia'));
      await h.released(3);

      // Retomada: o cursor do canal vale por canal, e o que já foi visto não volta.
      const cursor = [...stream.text(1).matchAll(/^id: (\d+)$/gm)].map(match => match[1])[0];
      await stream.close();
      await h.released();
      const again = await h.mux([[ana.events, cursor]], ana.cookie);
      await again.until(() => again.text(1).includes('depois'));
      assert(again.text(1).includes('ao vivo'));
      assert(!again.text(1).includes(`id: ${cursor}\n`));
      await again.close();

      // Sem sessão nada abre.
      const anonymous = await h.mux([[ana.events], [ana.alerts]], '');
      await anonymous.ended();
      assert.deepEqual(anonymous.of('down'), [['1', 401], ['2', 401]]);
      assert.equal(anonymous.of('c').length, 0);

      // Cinco canais da mesma conta (o teto antigo, de 4 conexões, derrubava o quinto) e o orçamento de conexões físicas.
      const five = await h.mux(Array.from({ length: 5 }, () => [ana.events] as Sub), ana.cookie);
      await five.until(() => five.of('up').length === 5);
      const many = [];
      for (let index = 1; index < maxStreamsPerAccount; index++) many.push(await h.mux([[ana.events]], ana.cookie));
      assert.equal((await h.get(muxPath([[ana.events]]), ana.cookie)).status, 429);
      for (const item of [five, ...many]) await item.close();
      await h.released();
      const freed = await h.mux([[ana.events]], ana.cookie);
      await freed.until(() => freed.of('up').length === 1);

      // Sair encerra os canais e a conexão física.
      await h.post('/logout', {}, ana.cookie);
      await freed.ended();
      assert(freed.text(1).includes('event: revoked'));
      assert.deepEqual(freed.of('end'), ['1']);
      await h.released();
    } finally { await h.close(); }
  });
}

for (const [engine, open, skip] of engines) {
  test(`${engine}: canal do Feed pelo fluxo único confere sessão, visibilidade e cursor, e encerra na revogação`, { skip, timeout: 60000 }, async () => {
    const h = await harness(open);
    try {
      const ana = await h.register('Ana');
      const bia = await h.register('Bia');
      assert.equal((await h.post('/posts', { topic: 'ia', body: 'conteudo-que-nao-sai', language: '', code: '' }, ana.cookie)).status, 303);
      const { rows: [post] } = await h.db.query<{ id: string }>('SELECT max(id)::text AS id FROM post');

      // Sem sessão nada abre, nem com publicação válida.
      const anonymous = await h.mux([['/posts/events?after=0'], [`/posts/events?after=0&post=${post.id}`]], '');
      await anonymous.ended();
      assert.deepEqual(anonymous.of('down'), [['1', 401], ['2', 401]]);
      assert.equal(anonymous.of('c').length, 0);

      // Lista, publicação aberta, publicação inexistente, cursor inválido e retomada pelo cursor do canal (vale mais que "after").
      const stream = await h.mux([['/posts/events?after=0'], [`/posts/events?after=0&post=${post.id}`], ['/posts/events?after=0&post=999999'],
        ['/posts/events?after=lixo'], ['/posts/events?after=999999999', '0']], bia.cookie);
      await stream.until(() => stream.text(1).includes('event: fresh') && stream.text(2).includes('event: post') && stream.text(5).includes('event: fresh'));
      assert.deepEqual((stream.of('down') as [string, number][]).sort(), [['3', 404], ['4', 400]]);
      assert.match(stream.text(1), /data: \{"count":1\}/);
      assert.match(stream.text(5), /id: 0\nevent: fresh\ndata: \{"count":1\}/);
      assert(!JSON.stringify(stream.frames).includes('conteudo-que-nao-sai'));

      // Revogação da sessão: todos os canais do Feed avisam e a conexão física fecha.
      await h.post('/logout', {}, bia.cookie);
      await stream.ended();
      for (const channel of [1, 2, 5]) assert(stream.text(channel).includes('event: revoked'), String(channel));
      assert.deepEqual((stream.of('end') as string[]).sort(), ['1', '2', '5']);
      const after = await h.mux([['/posts/events?after=0']], bia.cookie);
      await after.ended();
      assert.deepEqual(after.of('down'), [['1', 401]]);

      // Teto por conta também no fluxo único: o canal excedente é recusado sem derrubar os outros.
      const many = await h.mux(Array.from({ length: maxChannels }, () => ['/posts/events?after=0'] as Sub), ana.cookie);
      await many.until(() => many.of('up').length === maxChannels);
      const over = await h.mux([['/posts/events?after=0']], ana.cookie);
      await over.ended();
      assert.deepEqual(over.of('down'), [['1', 429]]);
      await many.close();
    } finally { await h.close(); }
  });
}
