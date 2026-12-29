// Foto de perfil: reconstrução do GIF, rotas, acesso, bloqueio, exclusão, exportação, restauração e moderação. Só dados sintéticos.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { Client } from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { backupSettings, createBackup } from '../apps/web/src/backup.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { InvalidImage } from '../apps/web/src/feed-images.ts';
import { sanitizeGif } from '../apps/web/src/gif-images.ts';
import { maxGifBytes, preparePhoto } from '../apps/web/src/photos.ts';
import { decideProfileReport, profileQueue, reportProfile } from '../apps/web/src/profile-reports.ts';
import { restoreBackup } from '../apps/web/src/restore.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { animatedGif, extension, gif, lzw } from './support/gif.ts';
import { enableFactor } from './lifecycle-seed.ts';

const invalid = (input: Buffer, message?: RegExp) => assert.throws(() => sanitizeGif(input),
  (error: unknown) => error instanceof InvalidImage && (!message || message.test(error.message)));

test('GIF: reconstrói o necessário, separa o primeiro quadro e trata o atraso como os navegadores e impõe a repetição', () => {
  const clean = sanitizeGif(animatedGif());
  assert.equal(clean.animated, true);
  assert.deepEqual([clean.width, clean.height], [4, 4]);
  assert.ok(clean.data.includes(Buffer.from('NETSCAPE2.0')));
  assert.ok(!clean.still.includes(Buffer.from('NETSCAPE2.0')));
  assert.ok(clean.still.length < clean.data.length);
  assert.equal(sanitizeGif(clean.still).animated, false);
  assert.equal(sanitizeGif(clean.data).data.equals(clean.data), true, 'reconstruir de novo não muda nada');
  const fast = sanitizeGif(gif({ frames: [{ delay: 0 }, { delay: 1 }, { delay: 2 }, { delay: 4 }, { delay: 12, disposal: 2 }] })).data;
  const delays: number[] = [], disposals: number[] = [];
  for (let at = fast.indexOf(Buffer.from([0x21, 0xf9, 4])); at >= 0; at = fast.indexOf(Buffer.from([0x21, 0xf9, 4]), at + 8)) {
    delays.push(fast.readUInt16LE(at + 4));
    disposals.push(fast[at + 3] >> 2);
  }
  assert.deepEqual(delays, [10, 10, 2, 4, 12]);
  assert.deepEqual(disposals, [0, 0, 0, 0, 2]);
  assert.equal(sanitizeGif(gif({ version: 'GIF87a' })).animated, false);
  // Dados de imagem picados em blocos de 1 byte saem idênticos aos de blocos grandes.
  const whole = gif(), pixels = lzw(Array<number>(16).fill(0)), at = whole.indexOf(pixels) - 1;
  const chopped = Buffer.concat([whole.subarray(0, at), ...Array.from(pixels, byte => Buffer.from([1, byte])), whole.subarray(at + 1 + pixels.length)]);
  assert.equal(sanitizeGif(chopped).data.equals(sanitizeGif(whole).data), true);
  assert.equal(sanitizeGif(gif({ frames: [{ interlace: true }, { width: 2, height: 2, left: 2, top: 2, color: 1 }] })).animated, true);
  assert.equal(sanitizeGif(gif({ frames: [{ data: lzw(Array<number>(16).fill(1), false) }] })).animated, false, 'sem código de fim');
});

test('GIF: descarta comentários, XMP, texto e tudo depois do fim', () => {
  const secret = Buffer.from('gps-e-dados-pessoais');
  const extra = Buffer.concat([extension(0xfe, secret), extension(0xff, secret), extension(0x01, secret), extension(0x77, secret)]);
  const clean = sanitizeGif(gif({ extra, tail: secret, frames: [{ data: Buffer.concat([lzw(Array<number>(16).fill(0)), secret]) }, { color: 1 }] }));
  assert.ok(!clean.data.includes(secret) && !clean.still.includes(secret));
});

test('GIF: recusa truncado, bomba, quadro fora da tela, tetos e LZW inconsistente', () => {
  const whole = animatedGif();
  for (const size of [3, 10, 20, 30, whole.length - 1]) invalid(whole.subarray(0, size));
  invalid(gif({ frames: [{ data: lzw(Array<number>(400).fill(0)) }] }), /corrompido/);
  invalid(gif({ frames: [{ data: lzw([0, 1]) }] }));
  invalid(gif({ frames: [{ data: Buffer.from([0xff, 0xff, 0xff]) }] }));
  invalid(gif({ frames: [{ left: 2 }] }));
  invalid(gif({ frames: [] }));
  invalid(gif({ width: 1025, height: 1 }), /grande/);
  invalid(gif({ width: 1, height: 1, frames: Array.from({ length: 301 }, () => ({})) }), /grande/);
  // Muitos quadros grandes anunciados em poucos bytes: o teto de área para antes de percorrer tudo.
  const big = lzw(Array<number>(1024 * 1024).fill(0));
  invalid(gif({ width: 1024, height: 1024, frames: Array.from({ length: 40 }, () => ({ data: big })) }), /grande/);
});

const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(4), tail = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  head.writeUInt32BE(data.length);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
};
const png = (extra: Buffer[] = [], side = 1) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side, 0); header.writeUInt32BE(side, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...extra,
    chunk('IDAT', deflateSync(Buffer.alloc(side * (1 + side * 3)))), chunk('IEND', Buffer.alloc(0))]);
};
// JPEG mínimo com EXIF de orientação 6 e um segredo ao lado.
const jpeg = () => {
  const segment = (marker: number, body: Buffer) => { const head = Buffer.from([0xff, marker, 0, 0]); head.writeUInt16BE(body.length + 2, 2); return Buffer.concat([head, body]); };
  const tiff = Buffer.from('4d4d002a00000008000101120003000000010006000000000000', 'hex');
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff, Buffer.from('gps-secreto')])),
    segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])), segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x12, 0xff, 0xd9])]);
};

test('foto: formatos aceitos, animação só em GIF, tetos e orientação do JPEG sem o resto do EXIF', () => {
  assert.equal(preparePhoto(png()).mime, 'image/png');
  const turned = preparePhoto(jpeg());
  assert.ok(!turned.data.includes(Buffer.from('gps-secreto')));
  assert.equal(turned.data.readUInt16BE(30), 6, 'orientação mantida');
  assert.equal(preparePhoto(turned.data).data.equals(turned.data), true);
  const still = preparePhoto(gif());
  assert.deepEqual([still.animated, still.still], [false, null]);
  assert.throws(() => preparePhoto(png([chunk('acTL', Buffer.alloc(8))])), /Só GIF pode ser animado/);
  const vp8x = Buffer.alloc(40);
  vp8x.write('RIFF', 0); vp8x.writeUInt32LE(32, 4); vp8x.write('WEBPVP8X', 8); vp8x.writeUInt32LE(10, 16); vp8x[20] = 0x02;
  assert.throws(() => preparePhoto(vp8x), /Só GIF pode ser animado/);
  assert.throws(() => preparePhoto(Buffer.from('<svg/>')), /Formato não aceito/);
  assert.throws(() => preparePhoto(Buffer.alloc(1024 * 1024 + 1)), /até 1 MB/);
  // GIF vai até 3 MB; o resto do limite continua em 1 MB.
  const padded = (size: number) => { const file = animatedGif(); return Buffer.concat([file, Buffer.alloc(size - file.length)]); };
  assert.equal(preparePhoto(padded(maxGifBytes)).animated, true);
  assert.throws(() => preparePhoto(padded(maxGifBytes + 1)), /GIF até 3 MB/);
});

// Rotas e moderação nos dois bancos: PGlite e, com TALKBYTE_TEST_SOCKET, PostgreSQL (banco próprio).
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'foto_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => {
    await db.close();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  } };
}

async function world(t: TestContext, open: () => Promise<Opened>) {
  const { db, close } = await open();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const moderators = process.env.TALKBYTE_FEED_MODERATORS;
  t.after(async () => {
    process.env.TALKBYTE_FEED_MODERATORS = moderators;
    server.closeAllConnections();
    server.close();
    await close();
  });
  const get = (path: string, cookie = '', headers: Record<string, string> = {}) => fetch(origin + path, { headers: { Cookie: cookie, ...headers }, redirect: 'manual' });
  const post = (path: string, fields: Record<string, string>, cookie = '', from = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: from, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' } });
  const upload = (cookie: string, file: Buffer, from = origin) => {
    const body = new FormData();
    body.set('photo', new Blob([new Uint8Array(file)]), 'foto.gif');
    return fetch(origin + '/profile/photo', { method: 'POST', body, redirect: 'manual', headers: { Origin: from, Cookie: cookie } });
  };
  async function register(name: string) {
    const email = `${name.toLowerCase()}@example.test`;
    const response = await post('/register', { name, email, age: '1', password: 'test-only-passphrase' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string; username: string; workspace: string }>(
      'SELECT a.id, a.username, w.id AS workspace FROM account a JOIN workspace w ON w.owner_id=a.id WHERE a.email=$1', [email]);
    return { cookie, token: cookie.split('=')[1], ...row };
  }
  return { db, origin, get, post, upload, register };
}

const exported = async (db: Database, account: string) => {
  let text = '';
  for await (const part of exportChunks(db, account)) text += part;
  return JSON.parse(text);
};
const joinWorkspace = (db: Database, workspace: string, account: string) =>
  db.query("INSERT INTO membership (workspace_id, account_id, role) VALUES ($1,$2,'member')", [workspace, account]);

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: rotas: envio, versão parada e animada, acesso, bloqueio, telas, ao vivo, exportação, remoção e exclusão`, { skip, timeout: 120000 }, async t => {
    const { db, origin, get, post, upload, register } = await world(t, open);
    const ana = await register('Ana'), bia = await register('Bia'), estranho = await register('Caio');
    await joinWorkspace(db, ana.workspace, bia.id);
    await post('/workspaces/select', { workspace: ana.workspace }, bia.cookie);

    assert.equal((await upload(ana.cookie, animatedGif(), 'http://evil.test')).status, 403);
    assert.equal((await upload('', animatedGif())).status, 401);
    assert.equal((await post('/profile/photo', {}, ana.cookie)).status, 415);
    const bad = await upload(ana.cookie, Buffer.from('não é imagem'));
    assert.equal(bad.status, 415);
    assert.match(await bad.text(), /Formato não aceito/);
    assert.equal((await upload(ana.cookie, Buffer.alloc(1024 * 1024 + 100_000))).status, 413);
    assert.equal((await upload(ana.cookie, Buffer.alloc(3 * 1024 * 1024 + 100_000))).status, 413);
    const saved = await upload(ana.cookie, animatedGif());
    assert.equal(saved.headers.get('location'), '/profile?photo=saved#foto');
    const { rows: [photo] } = await db.query<{ v: string }>('SELECT version::text AS v FROM account_photo WHERE account_id=$1', [ana.id]);

    const still = `/avatars/${ana.id}?v=${photo.v}`, moving = `/avatars/${ana.id}/animated?v=${photo.v}`;
    for (const cookie of [ana.cookie, bia.cookie]) {
      const first = await get(still, cookie);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('content-type'), 'image/gif');
      assert.equal(first.headers.get('cache-control'), 'private, max-age=60');
      assert.equal(first.headers.get('vary'), 'Cookie');
      assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
      assert.match(first.headers.get('content-security-policy')!, /default-src 'none'; sandbox/);
      assert.equal(first.headers.get('content-disposition'), 'inline; filename="foto.gif"');
      const small = Buffer.from(await first.arrayBuffer());
      assert.equal(sanitizeGif(small).animated, false);
      assert.equal((await get(still, cookie, { 'If-None-Match': first.headers.get('etag')! })).status, 304);
      assert.equal(sanitizeGif(Buffer.from(await (await get(moving, cookie)).arrayBuffer())).animated, true);
    }
    for (const path of [still, moving]) {
      assert.equal((await get(path)).status, 401);
      assert.equal((await get(path, estranho.cookie)).status, 404);
    }
    assert.equal((await get(`/avatars/${bia.id}`, ana.cookie)).status, 404, 'sem foto');

    // Telas: a versão parada no src; a animada só em data-animated.
    const profile = await (await get('/profile', ana.cookie)).text();
    assert.match(profile, new RegExp(`<span class="avatar" aria-hidden="true">A<img src="/avatars/${ana.id}\\?v=${photo.v}" alt="" width="40" height="40" loading="lazy" data-animated="/avatars/${ana.id}/animated\\?v=${photo.v}"></span>`));
    assert.match(profile, /só se mexe enquanto você fala/);
    assert.doesNotMatch(profile, /data-avatar/);
    const { rows: [channel] } = await db.query<{ id: string }>('SELECT id FROM channel WHERE workspace_id=$1 LIMIT 1', [ana.workspace]);
    const room = `/?workspace=${ana.workspace}&channel=${channel.id}`;
    await db.query('INSERT INTO message (channel_id, author_id, body) VALUES ($1,$2,$3)', [channel.id, ana.id, 'oi']);
    assert.match(await (await get(room, bia.cookie)).text(), new RegExp(`<img src="/avatars/${ana.id}\\?v=`));
    const live = new AbortController();
    const stream = await fetch(`${origin}/events?workspace=${ana.workspace}&channel=${channel.id}&after=0`,
      { headers: { Cookie: bia.cookie }, signal: live.signal });
    const reader = stream.body!.getReader();
    let text = '';
    while (!text.includes('event: message')) text += new TextDecoder().decode((await reader.read()).value);
    live.abort();
    const event = JSON.parse(text.match(/event: message\ndata: (.*)\n/)![1]);
    assert.deepEqual([event.author_id, event.photo], [ana.id, { v: photo.v, animated: true }]);

    // Pelo Feed (sem workspace em comum) só quando a pessoa aparece lá; conta suspensa não aparece.
    await db.query('UPDATE account SET discoverable=true WHERE id=$1', [ana.id]);
    assert.equal((await get(still, estranho.cookie)).status, 200);
    await db.query("INSERT INTO account_feed_suspension (account_id, until, reason, created_by) VALUES ($1, clock_timestamp() + interval '1 hour', 'x', $2)", [ana.id, estranho.id]);
    assert.equal((await get(still, estranho.cookie)).status, 404);
    assert.equal((await get(still, bia.cookie)).status, 200, 'colega de workspace continua vendo');
    await db.query('DELETE FROM account_feed_suspension');

    // Bloqueio nos dois sentidos, inclusive entre colegas, com a mesma resposta de quem não existe.
    for (const [blocker, blocked] of [[ana.id, bia.id], [bia.id, ana.id]]) {
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [blocker, blocked]);
      assert.equal((await get(still, bia.cookie)).status, 404);
      assert.doesNotMatch(await (await get(room, bia.cookie)).text(), new RegExp(`<img src="/avatars/${ana.id}`));
      await db.query('DELETE FROM account_block');
    }

    const data = await exported(db, ana.id);
    assert.equal(data.photo.mime, 'image/gif');
    assert.equal(sanitizeGif(Buffer.from(data.photo.data_base64, 'base64')).animated, true);
    assert.equal((await exported(db, bia.id)).photo, null);

    // Trocar muda a versão e leva a antiga ao registro de exclusões; remover tem efeito na revalidação.
    const etag = (await get(still, bia.cookie)).headers.get('etag')!;
    await upload(ana.cookie, png());
    assert.equal((await get(still, bia.cookie, { 'If-None-Match': etag })).status, 200);
    assert.equal((await get(moving, bia.cookie)).status, 404);
    assert.equal((await post('/profile/photo/remove', {}, ana.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/profile/photo/remove', {}, ana.cookie)).headers.get('location'), '/profile?photo=removed#foto');
    assert.equal((await get(still, ana.cookie)).status, 404);
    const { rows } = await db.query("SELECT 1 FROM deletion_ledger WHERE kind='account_photo'");
    assert.equal(rows.length, 2);

    await upload(bia.cookie, animatedGif());
    assert.equal((await eraseDueAccount(db, bia.id, false, true)).ok, true);
    assert.equal((await db.query('SELECT 1 FROM account_photo')).rows.length, 0);
  });

  test(`${label}: moderação: limpar o perfil denunciado remove a foto`, { skip, timeout: 60000 }, async t => {
    const { db, upload, register, get } = await world(t, open);
    const mod = await register('Moda'), alvo = await register('Alvo'), ana = await register('Ana');
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    await enableFactor(db, mod.id);
    await db.query('UPDATE account SET discoverable=true WHERE id=$1', [alvo.id]);
    await upload(alvo.cookie, animatedGif());
    await reportProfile(db, ana.id, ana.token, alvo.username, 'abuse');
    assert.match(await (await get('/posts/moderation', mod.cookie)).text(), new RegExp(`<img src="/avatars/${alvo.id}`));
    const [item] = (await profileQueue(db, mod.id, mod.token))!;
    await decideProfileReport(db, mod.id, mod.token, item.id, 'clear', 0);
    assert.equal((await db.query('SELECT 1 FROM account_photo')).rows.length, 0);
  });
}
suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('restaurar um backup não traz de volta a foto removida nem a de conta excluída', { timeout: 120000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'talkbyte-foto-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, 'postgres');
  const settings = backupSettings(data, {});
  const open = () => openDatabase(data, { keyDir: dirname(data), backup: settings });
  let db = await open();
  const account = async (n: number) => {
    const id = `00000000-0000-4000-8000-00000000000${n}`;
    await db.query('INSERT INTO account (id, email, name, password, username) VALUES ($1,$2,$3,$4,$5)', [id, `p${n}@example.test`, 'Pessoa', 'x', `pessoa_${n}`]);
    await db.query("INSERT INTO account_photo (account_id, mime, bytes, animated, width, height) VALUES ($1,'image/png',$2,false,1,1)", [id, png()]);
    return id;
  };
  const removed = await account(1), erased = await account(2), kept = await account(3);
  const copy = await createBackup(settings, { dump: db.dump!, query: db.query.bind(db) }, 'manual');
  await db.query('DELETE FROM account_photo WHERE account_id=$1', [removed]);
  assert.deepEqual(await eraseDueAccount(db, erased, false, true), { ok: true });
  await db.close();
  await restoreBackup(settings, copy.id);
  db = await open();
  t.after(() => db.close());
  const { rows } = await db.query<{ account_id: string }>('SELECT account_id FROM account_photo');
  assert.deepEqual(rows.map(row => row.account_id), [kept]);
});
