import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { InvalidImage, maxImageBytes, sanitizeImage, stageImage } from '../apps/web/src/feed-images.ts';
import { feedLive } from '../apps/web/src/feed-live.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { maskForFeed } from '../apps/web/src/secret-scan.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor } from './lifecycle-seed.ts';
import { app1, comment, jpeg, png, pngChunk, webp } from './support/images.ts';

// Contas, textos e imagens sintéticos.
const refused = (input: Buffer, status = 415) => assert.throws(() => sanitizeImage(input), (error: unknown) => error instanceof InvalidImage && error.status === status);

test('print: formato pelos bytes; metadados e sobras saem; SVG, HTML, animação e excesso são recusados', () => {
  const hidden = 'GPS-SECRETO <script>alert(1)</script>';
  const fromPng = sanitizeImage(png(3, 2, [pngChunk('tEXt', Buffer.from(hidden)), pngChunk('eXIf', Buffer.from(hidden))], Buffer.from(`<html>${hidden}`)));
  assert.deepEqual([fromPng.mime, fromPng.width, fromPng.height], ['image/png', 3, 2]);
  assert.deepEqual(fromPng.data, png(3, 2));
  const fromJpeg = sanitizeImage(jpeg([app1(hidden), comment(hidden)], Buffer.from(`PK\x03\x04${hidden}`)));
  assert.deepEqual([fromJpeg.mime, fromJpeg.width, fromJpeg.height], ['image/jpeg', 6, 4]);
  assert.deepEqual(fromJpeg.data, jpeg());
  const fromWebp = sanitizeImage(webp({ metadata: hidden }));
  assert.equal(fromWebp.mime, 'image/webp');
  assert.doesNotMatch(fromWebp.data.toString('latin1'), /GPS|EXIF|XMP/);
  assert.equal(fromWebp.data[20], 0);
  assert.equal(fromWebp.data.readUInt32LE(4) + 8, fromWebp.data.length);

  refused(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'));
  refused(Buffer.from('<!doctype html><script>alert(1)</script>'));
  refused(Buffer.concat([png().subarray(0, 8), Buffer.from('<html><script>alert(1)</script></html>')]));
  refused(Buffer.from('GIF89a................'));
  refused(png().subarray(0, 40));
  refused(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('<script>')]));
  refused(webp({ animated: true }));
  const corrupted = png();
  corrupted[20] ^= 1;
  refused(corrupted);
  refused(png(20_000, 2), 413);
  refused(png(10_000, 10_000), 413);
  refused(Buffer.concat([png(), Buffer.alloc(maxImageBytes)]), 413);
});

test('máscara do Feed: esconde segredos e dados pessoais óbvios sem estragar código comum', () => {
  const fake = ['ghp_', 'a'.repeat(36)].join('');
  const masked = maskForFeed(`token=${fake}\nAuthorization: Bearer ${'b'.repeat(30)}\nsenha = "abcdefgh"\ncontato dev@example.test`).text;
  assert.doesNotMatch(masked, new RegExp(`${fake}|bbbbbbbbbb|abcdefgh|dev@example`));
  assert.match(masked, /\[oculto: e-mail\]/);
  const code = 'function f(token: string, password: Buffer) {}\nat 1766400000000 ms\nhttps://example.test/a?b=1';
  assert.deepEqual(maskForFeed(code), { text: code, masked: 0 });
});

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'tb-feed-'));
  const db = await openDatabase('memory://', { keyDir: dir });
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', requestOrigin = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: requestOrigin, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const upload = (cookie: string, fields: Record<string, string>, file?: Buffer, name = 'print.png', type = 'image/png') => {
    const form = new FormData();
    for (const [key, value] of Object.entries({ topic: 'programacao', body: 'texto', language: '', code: '', kind: '', ...fields })) form.set(key, value);
    if (file) form.set('image', new Blob([new Uint8Array(file)], { type }), name);
    return fetch(origin + '/posts', { method: 'POST', body: form, redirect: 'manual', headers: { Origin: origin, Cookie: cookie } });
  };
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  const register = async (name: string) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id, token: cookie.slice(cookie.indexOf('=') + 1) };
  };
  const files = () => readdir(join(dir, 'feed-images')).catch(() => [] as string[]);
  const close = async () => { server.close(); server.closeAllConnections(); await db.close(); await rm(dir, { recursive: true, force: true }); };
  return { db, dir, origin, post, upload, get, register, files, close };
}

const lastPost = async (db: Database) => (await db.query<{ id: string; image: string | null }>(
  'SELECT p.id::text, i.id::text AS image FROM post p LEFT JOIN post_image i ON i.post_id=p.id ORDER BY p.id DESC LIMIT 1')).rows[0];

test('Feed social pelas rotas: print autorizado, tipos, XSS, edição, reações, denúncia de comentário e LGPD', { timeout: 90000 }, async () => {
  const previous = process.env.TALKBYTE_FEED_MODERATORS;
  const h = await harness();
  const { db } = h;
  try {
    const ana = await h.register('Ana');
    const beto = await h.register('Beto');
    const mod = await h.register('Moderadora');
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    await enableFactor(db, mod.id);

    // Upload malicioso: nada é publicado nem gravado, e o texto digitado volta no formulário.
    for (const [file, name, type] of [
      [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'a.svg', 'image/svg+xml'],
      [Buffer.from('<html><script>alert(1)</script></html>'), 'a.png', 'image/png'],
      [Buffer.concat([png(), Buffer.alloc(maxImageBytes)]), 'big.png', 'image/png']
    ] as const) {
      const response = await h.upload(ana.cookie, { body: 'rascunho guardado' }, file, name, type);
      assert([413, 415].includes(response.status), `${name}: ${response.status}`);
      assert.match(await response.text(), /rascunho guardado/);
    }
    assert.equal((await h.upload('', {}, png())).status, 401);
    assert.equal((await lastPost(db)), undefined);
    assert.deepEqual(await h.files(), []);

    // Publicação do tipo Erro com print (o MIME mentiroso é ignorado) e segredo mascarado.
    const secret = ['sk-', 'x'.repeat(30)].join('');
    const sent = await h.upload(ana.cookie, { kind: 'erro', body: 'Quebrou <img src=x onerror=1> https://example.test/a?q="><b>', code: `Error: boom\n  key ${secret}` },
      png(3, 2, [pngChunk('tEXt', Buffer.from('GPS-SECRETO'))], Buffer.from('<script>')), 'x.html', 'text/html');
    assert.equal(sent.status, 303);
    assert.match(sent.headers.get('location')!, /masked=1/);
    const created = await lastPost(db);
    assert(created.image);
    assert.deepEqual(await h.files(), [created.image]);
    assert.deepEqual(await readFile(join(h.dir, 'feed-images', created.image)), png(3, 2));
    const feed = await (await h.get('/posts', beto.cookie)).text();
    assert.doesNotMatch(feed, /<img src=x|<b>|sk-xxxx|<script>alert/);
    assert.match(feed, /Log do erro · Texto/);
    assert.match(feed, /\[oculto: chave de API\]/);
    assert.match(feed, /<a href="https:\/\/example\.test\/a\?q=" /);
    assert.match(feed, /enctype="multipart\/form-data"[\s\S]*Não cole senhas/);

    const served = await h.get(`/posts/images/${created.image}`, beto.cookie);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
    assert.match(served.headers.get('content-security-policy')!, /default-src 'none'; sandbox/);
    assert.equal(served.headers.get('cache-control'), 'no-store');
    assert.equal((await h.get(`/posts/images/${created.image}`)).status, 401);
    assert.equal((await h.get('/posts/images/00000000-0000-4000-8000-000000000000', beto.cookie)).status, 404);
    assert.equal((await h.get('/posts/images/..%2f..%2fserver-secret.key', beto.cookie)).status, 404);
    // Quem bloqueou o autor não recebe a imagem nem a publicação.
    await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [beto.id, ana.id]);
    assert.equal((await h.get(`/posts/images/${created.image}`, beto.cookie)).status, 404);
    await db.query('DELETE FROM account_block');

    // Comentário e reação; XSS no comentário.
    const id = created.id;
    assert.equal((await h.post(`/posts/${id}/comments`, { body: '<script>alert(3)</script> meu e-mail a@example.test' }, beto.cookie)).status, 303);
    const { rows: [c] } = await db.query<{ id: string }>('SELECT id::text FROM post_comment');
    for (const code of ['heart', 'eyes']) assert.equal((await h.post(`/posts/${id}/react`, { code }, beto.cookie)).status, 303);
    assert.equal((await h.post(`/posts/${id}/react`, { code: 'up' }, beto.cookie)).status, 400);
    assert.equal((await h.post(`/posts/${id}/react`, { code: '<x>' }, beto.cookie)).status, 400);
    assert.equal((await h.post(`/posts/${id}/react`, { code: 'heart' }, beto.cookie, 'http://evil.test')).status, 403);
    let detail = await (await h.get(`/posts/${id}`, beto.cookie)).text();
    assert.doesNotMatch(detail, /<script>alert|a@example\.test/);
    assert.match(detail, /aria-pressed="true" aria-label="Amei, 1"/);
    await h.post(`/posts/${id}/react`, { code: 'heart' }, beto.cookie);
    detail = await (await h.get(`/posts/${id}`, beto.cookie)).text();
    assert.doesNotMatch(detail, /Amei, 1/);
    assert.doesNotMatch(detail, /Editar publicação/);

    // Só o autor edita.
    const edit = { topic: 'programacao', kind: 'conselho', body: 'Texto <i>novo</i>', language: '', code: '' };
    assert.equal((await h.post(`/posts/${id}/edit`, edit, beto.cookie)).status, 404);
    assert.equal((await h.post(`/posts/${id}/edit`, edit, mod.cookie)).status, 404);
    assert.equal((await h.post(`/posts/comments/${c.id}/edit`, { body: 'invasão' }, ana.cookie)).status, 404);
    assert.equal((await h.post(`/posts/comments/${c.id}/edit`, { body: 'comentário trocado <b>' }, beto.cookie)).status, 303);

    // Denúncia do comentário: o autor edita depois e a moderação ainda vê o texto denunciado.
    assert.equal((await h.post(`/posts/comments/${c.id}/report`, { reason: 'abuse' }, beto.cookie)).status, 400);
    assert.equal((await h.post(`/posts/comments/${c.id}/report`, { reason: 'abuse' }, ana.cookie)).status, 303);
    assert.equal((await h.post(`/posts/comments/${c.id}/report`, { reason: 'abuse' }, ana.cookie)).status, 303);
    assert.equal((await h.post(`/posts/${id}/report`, { reason: 'spam' }, beto.cookie)).status, 303);
    await h.post(`/posts/comments/${c.id}/edit`, { body: 'agora inofensivo' }, beto.cookie);
    const queue = await (await h.get('/posts/moderation', mod.cookie)).text();
    assert.match(queue, /Texto quando foi denunciado<\/small><br>comentário trocado &lt;b&gt;/);
    assert.doesNotMatch(queue, /editou/);
    const { rows: [report] } = await db.query<{ id: string }>("SELECT id FROM post_report WHERE comment_id IS NOT NULL AND state='open'");
    assert.equal((await h.post(`/posts/moderation/${report.id}`, { decision: 'remove', hours: '1' }, mod.cookie)).status, 303);
    const after = await db.query<{ body: string | null }>('SELECT body FROM post_comment');
    assert.equal(after.rows[0].body, null);
    assert.equal((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM post_report WHERE state='open'")).rows[0].n, 1);
    assert.equal((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM post_report WHERE comment_id IS NOT NULL AND excerpt_seen IS NOT NULL")).rows[0].n, 0);
    assert.match(await (await h.get('/posts/moderation', mod.cookie)).text(), /removeu comentário de/);

    // Exportação leva texto, reações e o arquivo do print.
    let text = '';
    for await (const chunk of exportChunks(db, ana.id)) text += chunk;
    const data = JSON.parse(text) as { posts: { kind: string }[]; post_images: { base64: string }[]; post_reactions: unknown[] };
    assert.equal(data.posts[0].kind, 'erro');
    assert.equal(data.post_images[0].base64, png(3, 2).toString('base64'));
    assert.deepEqual(data.post_reactions, []);

    // Remover o print pela edição apaga o arquivo; apagar a publicação também.
    assert.equal((await h.post(`/posts/${id}/edit`, { ...edit, remove_image: '1' }, ana.cookie)).status, 303);
    assert.deepEqual(await h.files(), []);
    assert.equal((await h.get(`/posts/images/${created.image}`, beto.cookie)).status, 404);
    await h.upload(ana.cookie, {}, jpeg([app1('GPS')]));
    const second = await lastPost(db);
    assert.deepEqual(await readFile(join(h.dir, 'feed-images', second.image!)), jpeg());
    await h.post(`/posts/${second.id}/remove`, {}, ana.cookie);
    assert.deepEqual(await h.files(), []);

    // Exclusão de conta: print e reações somem (arquivo inclusive).
    await h.upload(beto.cookie, {}, webp());
    await h.upload(ana.cookie, {}, png());
    const anas = await lastPost(db);
    await h.post(`/posts/${anas.id}/react`, { code: 'done' }, beto.cookie);
    assert.equal((await h.files()).length, 2);
    await db.query('UPDATE account SET deletion_requested_at = now() - interval \'8 days\', deletion_due_at = now() - interval \'1 day\' WHERE id=$1', [beto.id]);
    assert.deepEqual(await eraseDueAccount(db, beto.id), { ok: true });
    assert.deepEqual(await h.files(), [anas.image]);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM post_reaction')).rows[0].n, 0);

    // Envio interrompido no meio: o arquivo fica na fila e a retenção apaga quando vence.
    const orphan = await stageImage(db, sanitizeImage(png()));
    await runRetention(db, {});
    assert((await h.files()).includes(orphan));
    await db.query("UPDATE post_image_purge SET due_at = now() - interval '1 second'");
    await runRetention(db, {});
    assert.deepEqual(await h.files(), [anas.image]);
  } finally {
    await h.close();
    if (previous === undefined) delete process.env.TALKBYTE_FEED_MODERATORS;
    else process.env.TALKBYTE_FEED_MODERATORS = previous;
  }
});

test('Feed ao vivo: cursor conferido, contagem sem texto, respeita bloqueio e encerra quando a sessão acaba', { timeout: 60000 }, async () => {
  const h = await harness();
  const live = feedLive(h.db, 60_000);
  try {
    const ana = await h.register('Ana');
    const beto = await h.register('Beto');
    assert.equal((await h.get('/posts/events?after=lixo', beto.cookie)).status, 400);
    assert.equal((await h.get('/posts/events', beto.cookie)).status, 400);
    assert.equal((await h.get('/posts/events?after=0&post=1x', beto.cookie)).status, 400);
    assert.equal((await h.get('/posts/events?after=0')).status, 401);
    assert.equal((await h.get('/posts/events?after=0&post=999', beto.cookie)).status, 404);
    await h.post('/posts', { topic: 'ia', body: 'conteudo-que-nao-sai', language: '', code: '' }, ana.cookie);

    const stream = async (path: string, headers: Record<string, string> = {}) => {
      const controller = new AbortController();
      const response = await fetch(h.origin + path, { headers: { Cookie: beto.cookie, ...headers }, signal: controller.signal });
      assert.equal(response.status, 200);
      const reader = response.body!.getReader();
      let text = '';
      const until = async (pattern: RegExp) => {
        while (!pattern.test(text)) {
          const { value, done } = await reader.read();
          if (done) break;
          text += Buffer.from(value).toString();
        }
        return text;
      };
      return { until, stop: () => controller.abort() };
    };
    // Cursor do futuro é trazido para o maior id existente.
    const forged = await stream('/posts/events?after=999999999');
    assert.match(await forged.until(/fresh/), /id: 1\nevent: fresh\ndata: \{"count":0\}/);
    forged.stop();
    // Retomada: Last-Event-ID vale mais que o endereço.
    const resumed = await stream('/posts/events?after=1', { 'Last-Event-ID': '0' });
    assert.match(await resumed.until(/fresh/), /data: \{"count":1\}/);
    assert.doesNotMatch(await resumed.until(/fresh/), /conteudo-que-nao-sai/);
    // Próximas passadas: logout (ou revogação) encerra o fluxo.
    await h.db.query('DELETE FROM session WHERE account_id=$1', [beto.id]);
    assert.match(await resumed.until(/revoked/), /event: revoked/);
    assert.equal(live.size(), 0);
  } finally {
    live.close();
    await h.close();
  }
});
