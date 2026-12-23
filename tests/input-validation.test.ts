import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import pg from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { validateInput } from '../apps/web/src/communities.ts';
import { openDatabase } from '../apps/web/src/database.ts';
import { getDevProfile } from '../apps/web/src/devprofile.ts';
import { searchPeople } from '../apps/web/src/feed-people.ts';
import { InvalidImage, maxImageBytes, sanitizeImage } from '../apps/web/src/feed-images.ts';
import { editProfile, insertAccount, reservedUsername, validNickname } from '../apps/web/src/identity.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { addComment, createPost, editComment, PostError, reportPost, setFollow } from '../apps/web/src/posts.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { checkFiles, diffVersions } from '../apps/web/src/skills.ts';
import { hasBidiControls, hasHidden, stripHidden } from '../apps/web/src/text-safety.ts';
import { insertWorkspace } from '../apps/web/src/workspaces.ts';
import { allowedEndpoint, WebPush } from '../apps/web/src/web-push.ts';
import { png, pngChunk, webp } from './support/images.ts';

// Contas, textos e imagens sintéticos.
const refused = (input: Buffer, status = 415) => assert.throws(() => sanitizeImage(input), (error: unknown) => error instanceof InvalidImage && error.status === status);
const signature = png().subarray(0, 8);
const custom = (header: number[], raw: Buffer, width = 2, height = 2) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set(header, 8);
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', raw), pngChunk('IEND', Buffer.alloc(0))]);
};

test('nomes: invisíveis e direção saem; emoji compostos, acentos, árabe, persa e hebraico ficam', () => {
  const good = ['José Ação', 'محمد', 'דָּוִד', 'می\u200cخوام', 'क्\u200dष', 'Ana 👩🏽\u200d💻', '🏳\ufe0f\u200d🌈 Bia', 'Time ❤\ufe0f', '1\ufe0f\u20e3'];
  for (const name of good) assert.equal(hasHidden(name), false, name);
  const bad = ['ad\u202enim', 'ad\u200bmin', 'ad\u200dmin', 'a\u200cb', 'x\u2066y\u2069', 'x\u200f', 'x\u061c', '\u3164', 'x\u2800', 'x\ufeff', 'x\u00ad', 'a\nb', 'x\u{E0041}'];
  for (const name of bad) assert.equal(hasHidden(name), true, JSON.stringify(name));
  assert.equal(stripHidden('a\u202eb 👩\u200d💻'), 'ab 👩\u200d💻');
  assert(validNickname('Ana 👩\u200d💻'));
  assert.equal(validNickname('Ana\u202eB'), false);
  assert.equal(validNickname('11\ufe0f\u20e3 9999 9999'), false, 'o seletor não esconde um telefone');
  const community = { name: 'Devs', description: '', topic: 'geral', language: 'ts', locale: 'pt-BR', visibility: 'public' };
  assert(validateInput(community));
  for (const field of ['name', 'topic', 'language', 'locale']) assert.equal(validateInput({ ...community, [field]: 'Dev\u202es' }), undefined, field);
  assert(hasBidiControls('if (a) \u202e{'));
  assert.equal(hasBidiControls('שלום 👩\u200d💻'), false);
});

test('nomes reservados: comparados sem separadores, com trocas visuais e dígitos no fim', () => {
  for (const name of ['admin', 'ad_min', 'adm1n', 'admin123', 'suporte', 'talkbyte', 'ta1kbyte_oficial', 'moderacao', 'r00t']) assert(reservedUsername(name), name);
  for (const name of ['ana', 'administra-ana', 'modesto', 'teamwork', 'dev-abc123']) assert.equal(reservedUsername(name), false, name);
});

const socket = process.env.TALKBYTE_TEST_SOCKET;
async function postgres() {
  const name = 'names_' + randomBytes(6).toString('hex');
  const admin = new pg.Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
const pglite = async () => { const db = await openDatabase(); return { db, close: () => db.close() }; };

for (const [label, open] of [['PGlite', pglite], ['PostgreSQL', postgres]] as const) {
test(`${label}: reservado recusado, nome antigo em quarentena, conta existente intacta e exclusão apaga`,
  { skip: label === 'PostgreSQL' && !socket, timeout: 120_000 }, async () => {
  const { db, close } = await open();
  try {
    const run = Date.now().toString(36).slice(-6);
    const make = async (tag: string, username: string) => {
      const id = await db.transaction(tx => insertAccount(tx, `${tag}-${run}@example.test`, 'Conta Teste', 'x', username, false));
      return { id, token: await createSession(db, id) };
    };
    await assert.rejects(make('r', 'suporte'), TypeError);
    const ana = await make('a', `ana-${run}`);
    const bia = await make('b', `bia-${run}`);
    const rename = (who: { id: string; token: string }, to: string) => editProfile(db, who.id, who.token, to, 'Conta Teste', false);
    assert.equal(await rename(ana, 'moderador'), false);
    assert(await rename(ana, `nova-${run}`));
    await assert.rejects(rename(bia, `ana-${run}`), /unavailable|unique/i);
    await assert.rejects(make('c', `ana-${run}`), /unavailable|unique/i);
    assert(await rename(ana, `ana-${run}`), 'a dona pode voltar');
    for (let n = 0; n < 4; n++) assert(await rename(ana, `n${n}-${run}`));
    await assert.rejects(rename(ana, `extra-${run}`), /Too many|unique/i);
    let text = '';
    for await (const chunk of exportChunks(db, ana.id)) text += chunk;
    assert.equal(JSON.parse(text).reserved_usernames.length, 5);
    // Nome reservado que a conta já tinha continua valendo.
    await db.query('UPDATE account SET username = $2 WHERE id = $1', [bia.id, 'suporte']);
    assert(await rename(bia, 'suporte'));
    await db.query("UPDATE username_quarantine SET expires_at = now() - interval '1 day' WHERE visual_key = talkbyte_username_key($1)", [`bia-${run}`]);
    assert.equal((await runRetention(db, {})).username_quarantine, 1);
    await db.query("UPDATE account SET deletion_requested_at = now() - interval '8 days', deletion_due_at = now() - interval '1 day' WHERE id = $1", [ana.id]);
    assert.equal((await eraseDueAccount(db, ana.id)).ok, true);
    assert.equal((await db.query('SELECT 1 FROM username_quarantine WHERE account_id = $1', [ana.id])).rows.length, 0);
    // Disputa: quem troca e quem tenta pegar o nome ao mesmo tempo; o antigo nunca muda de dono.
    for (let n = 0; n < 3; n++) {
      const dono = await make(`d${n}`, `dono${n}-${run}`);
      const outra = await make(`o${n}`, `outra${n}-${run}`);
      const results = await Promise.allSettled([rename(dono, `novo${n}-${run}`), rename(outra, `dono${n}-${run}`)]);
      assert.equal(results[1].status === 'fulfilled' && results[1].value, false, 'não assumiu');
    }
  } finally { await close(); }
});
}

test('imagem: pixels conferidos com o cabeçalho, sem sobra, sem animação e com teto', () => {
  const rows = Buffer.alloc(2 * 7);
  assert(sanitizeImage(custom([8, 2, 0, 0, 0], deflateSync(rows))));
  // Adam7 em 2 x 2: três passagens (1, 1 e 2 pixels).
  assert(sanitizeImage(custom([8, 2, 0, 0, 1], deflateSync(Buffer.alloc(4 + 4 + 7)))));
  refused(custom([8, 2, 0, 0, 0], deflateSync(Buffer.alloc(7))));
  refused(custom([8, 2, 0, 0, 0], deflateSync(Buffer.alloc(5000))));
  refused(custom([8, 2, 0, 0, 0], deflateSync(rows).subarray(0, 4)));
  refused(custom([8, 2, 0, 0, 0], Buffer.concat([deflateSync(rows), Buffer.from('escondido')])));
  refused(custom([3, 2, 0, 0, 0], deflateSync(rows)));
  refused(png(2, 2, [pngChunk('acTL', Buffer.alloc(8))]));
  refused(png(10_001, 1), 413);
  refused(png(5000, 4001), 413);
  refused(custom([16, 6, 0, 0, 0], deflateSync(rows), 4000, 4000), 413);
  const mismatch = webp();
  mismatch[24] = 9;
  refused(mismatch);
});

test('Web Push: só https de serviço conhecido; inscrição antiga fora da lista é descartada sem chamada', { timeout: 60_000 }, async () => {
  for (const bad of ['https://[::1]/x', 'https://169.254.169.254/x', 'https://2130706433/x', 'https://u:p@web.push.apple.com/x',
    'https://web.push.apple.com.example.test/x', 'https://push.apple.com/x', 'ftp://web.push.apple.com/x']) assert.equal(allowedEndpoint(bad), false, bad);
  for (const good of ['https://fcm.googleapis.com/fcm/send/a', 'https://web.push.apple.com/a', 'https://wns2-by3p.notify.windows.com/w/?token=a',
    'https://updates.push.services.mozilla.com/wpush/v2/a']) assert(allowedEndpoint(good), good);
  const dir = await mkdtemp(join(tmpdir(), 'tb-push-'));
  const db = await openDatabase('memory://', { keyDir: dir });
  try {
    const id = await db.transaction(tx => insertAccount(tx, 'push@example.test', 'Conta Push', 'x', 'conta-push', false));
    const token = await createSession(db, id);
    let calls = 0;
    const push = new WebPush(db, { enabled: true, send: (async () => { calls++; return new Response(null, { status: 201 }); }) as typeof fetch });
    assert(await push.subscribe(id, hashToken(token), 'https://fcm.googleapis.com/fcm/send/ficticio', 'Teste'));
    await db.query('UPDATE push_subscription SET sealed = $1', [db.secrets!.seal('https://127.0.0.1/antigo', 'push:' + id)]);
    assert.equal(await push.dispatch(id), 0);
    assert.equal(calls, 0);
    assert.equal((await db.query('SELECT 1 FROM push_subscription')).rows.length, 0);
  } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
});

test('Feed: chave herdada não é motivo, comentário tem até 4 links, e envio grande é recusado cedo', { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-in-'));
  const db = await openDatabase('memory://', { keyDir: dir });
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const id = await db.transaction(tx => insertAccount(tx, 'feed@example.test', 'Conta Feed', 'x', 'conta-feed', false));
    await db.transaction(tx => insertWorkspace(tx, id, 'Teste'));
    const token = await createSession(db, id);
    const post = await createPost(db, id, token, { topic: 'saas', body: 'Teste' }) as unknown as string;
    const status = (code: number) => (error: unknown) => error instanceof PostError && error.status === code;
    for (const reason of ['toString', 'constructor', '__proto__']) await assert.rejects(reportPost(db, id, token, post, reason), status(400), reason);
    const links = (n: number) => Array.from({ length: n }, (_, i) => `https://example.test/${i}`).join(' ');
    const comment = await addComment(db, id, token, post, links(4));
    await assert.rejects(addComment(db, id, token, post, links(5)), status(400));
    await assert.rejects(addComment(db, id, token, post, links(5).replaceAll(' ', ',')), status(400), 'colados contam um a um');
    await assert.rejects(editComment(db, id, token, comment, links(5)), status(400));

    // O corpo nunca termina: a resposta tem de chegar assim que o limite passa (ou já pelo Content-Length).
    const send = (headers: Record<string, string | number>, size: number) => new Promise<number>((resolve, reject) => {
      const req = request(`${base}/posts`, { method: 'POST', headers: { cookie: `tb_session=${token}`, origin: base,
        'content-type': 'multipart/form-data; boundary=x', ...headers } }, res => { resolve(res.statusCode!); res.resume(); req.destroy(); });
      req.on('error', reject);
      req.flushHeaders();
      for (let sent = 0; sent < size; sent += 65_536) req.write(Buffer.alloc(65_536));
    });
    assert.equal(await send({ 'content-length': 50_000_000 }, 0), 413);
    assert.equal(await send({ 'transfer-encoding': 'chunked' }, maxImageBytes + 600_000), 413);
  } finally {
    server.closeAllConnections();
    server.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Feed: emoji compostos ficam inteiros; menção e busca não alcançam nome em quarentena nem reservado', { timeout: 60_000 }, async () => {
  const db = await openDatabase();
  try {
    const make = async (username: string) => {
      const id = await db.transaction(tx => insertAccount(tx, `${username}@example.test`, 'Conta Teste', 'x', username, true, undefined, true));
      await db.transaction(tx => insertWorkspace(tx, id, 'Teste'));
      return { id, token: await createSession(db, id) };
    };
    const autora = await make('autora');
    const antiga = await make('nome-antigo');
    const outra = await make('outra-conta');
    const family = '👩\u200d💻 🏳\ufe0f\u200d🌈 می\u200cخوام';
    const post = await createPost(db, autora.id, autora.token, { topic: 'saas', body: `${family} a\u200bb\u202ec` }) as unknown as string;
    const comment = await addComment(db, autora.id, autora.token, post, family);
    const stored = async (table: string, id: string) => (await db.query<{ body: string }>(`SELECT body FROM ${table} WHERE id=$1::bigint`, [id])).rows[0].body;
    assert.equal(await stored('post', post), `${family} a b c`);
    assert.equal(await stored('post_comment', comment), family);
    await editComment(db, autora.id, autora.token, comment, `${family} 👨\u200d👩\u200d👧`);
    assert.equal(await stored('post_comment', comment), `${family} 👨\u200d👩\u200d👧`);

    assert(await editProfile(db, antiga.id, antiga.token, 'nome-novo', 'Conta Teste', true));
    await assert.rejects(editProfile(db, outra.id, outra.token, 'nome-antigo', 'Conta Teste', true), /unavailable|unique/i);
    assert.equal(await editProfile(db, outra.id, outra.token, 'suporte', 'Conta Teste', true), false);
    await addComment(db, autora.id, autora.token, post, 'oi @nome-antigo @suporte');
    assert.equal((await db.query("SELECT 1 FROM feed_notification WHERE kind='mention'")).rows.length, 0, 'ninguém é avisado');
    assert.equal(await getDevProfile(db, autora.id, 'nome-antigo'), null, 'o link da menção antiga não leva a outra conta');
    assert.deepEqual((await searchPeople(db, autora.id, 'nome-antigo')).items, []);
    await assert.rejects(setFollow(db, autora.id, autora.token, { who: '@nome-antigo' }, true), PostError);
    await addComment(db, autora.id, autora.token, post, 'oi @nome-novo');
    const { rows } = await db.query<{ account_id: string }>("SELECT account_id FROM feed_notification WHERE kind='mention'");
    assert.deepEqual(rows.map(row => row.account_id), [antiga.id]);
  } finally { await db.close(); }
});

test('diferença entre versões: arquivo com linhas demais degrada com aviso', () => {
  const file = (text: string) => checkFiles([{ path: 'SKILL.md', content: text }]);
  const [diff] = diffVersions(file('a\n'.repeat(3000)), file('b\n'.repeat(3000)));
  assert.equal(diff.tooLarge, true);
  assert.deepEqual(diff.lines, []);
});
