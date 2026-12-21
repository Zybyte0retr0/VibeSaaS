import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { findProfile } from '../apps/web/src/identity.ts';
import { getDevProfile } from '../apps/web/src/devprofile.ts';
import { createPost, getPost, listPosts, PostError } from '../apps/web/src/posts.ts';
import { exportChunks } from '../apps/web/src/account-data.ts';
import { decideRequest, queue, setProcessingBlock } from '../apps/web/src/privacy.ts';
import { FactorRequired } from '../apps/web/src/privileged.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { enableFactor, seedLifecycle } from './lifecycle-seed.ts';

// Bloqueio de dados (art. 18, IV) e 2FA para responsáveis de privacidade (migração 1040). Contas sintéticas, PGlite.
async function setup() {
  const db = await openDatabase();
  const seed = await seedLifecycle(db);
  // Beto é o titular (autor de tudo); Ana é a responsável.
  process.env.TALKBYTE_PRIVACY_OFFICERS = seed.ana;
  process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '50';
  await db.query("UPDATE privacy_request SET kind = 'elimination', protocol = 'LGPD-2026-BLOCKAAA' WHERE id = $1", [seed.request]);
  await db.query("UPDATE account SET discoverable = true WHERE id IN ($1,$2)", [seed.ana, seed.beto]);
  return { db, seed, protocol: 'LGPD-2026-BLOCKAAA' };
}
const cleanup = async (db: Database) => { delete process.env.TALKBYTE_PRIVACY_OFFICERS; delete process.env.TALKBYTE_FEED_POSTS_PER_HOUR; await db.close(); };

test('sem 2FA ativa o responsável não vê a fila nem decide nem bloqueia; com 2FA confirmada, sim', async () => {
  const { db, seed, protocol } = await setup();
  try {
    await assert.rejects(queue(db, seed.ana, seed.anaToken), FactorRequired);
    await assert.rejects(setProcessingBlock(db, seed.ana, seed.anaToken, protocol, true), FactorRequired);
    await assert.rejects(decideRequest(db, seed.ana, seed.anaToken, protocol, 'in_review', ''), FactorRequired);
    // Segredo gerado mas não confirmado não conta.
    await db.query(`INSERT INTO account_totp (account_id, secret) VALUES ($1,'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567')`, [seed.ana]);
    await assert.rejects(queue(db, seed.ana, seed.anaToken), FactorRequired);
    await enableFactor(db, seed.ana);
    assert.equal((await queue(db, seed.ana, seed.anaToken)).rows.length, 1);
    // Quem não é responsável continua recebendo 404, não a página de 2FA.
    await enableFactor(db, seed.beto);
    await assert.rejects(queue(db, seed.beto, seed.betoToken), /Página indisponível/);
  } finally { await cleanup(db); }
});

test('bloquear some da busca, do perfil público e do Feed, impede publicar, não apaga e é reversível e auditado', async () => {
  const { db, seed, protocol } = await setup();
  try {
    await enableFactor(db, seed.ana);
    await db.query(`UPDATE post SET created_at = clock_timestamp() WHERE id = $1::bigint`, [seed.post]);
    const visible = async () => ({
      byUsername: Boolean(await findProfile(db, 'beto-dev-x', false)),
      byCode: Boolean(await findProfile(db, (await db.query<{ c: string }>('SELECT public_code AS c FROM account WHERE id=$1', [seed.beto])).rows[0].c, true)),
      profile: Boolean(await getDevProfile(db, seed.ana, 'beto-dev-x')),
      feed: (await listPosts(db, seed.ana, 'recentes')).items.some(item => item.id === seed.post),
      post: Boolean(await getPost(db, seed.ana, seed.post)),
      own: (await listPosts(db, seed.beto, 'recentes')).items.some(item => item.id === seed.post)
    });
    assert.deepEqual(await visible(), { byUsername: true, byCode: true, profile: true, feed: true, post: true, own: true });
    assert.equal(await setProcessingBlock(db, seed.ana, seed.anaToken, protocol, true), 'blocked');
    assert.deepEqual(await visible(), { byUsername: false, byCode: false, profile: false, feed: false, post: false, own: true }, 'a própria pessoa continua vendo o seu');
    await assert.rejects(createPost(db, seed.beto, seed.betoToken, { topic: 'ia', body: 'novo' }), (error: unknown) => error instanceof PostError && error.status === 403 && /bloqueado/.test(error.message));
    assert.equal(await setProcessingBlock(db, seed.ana, seed.anaToken, protocol, true), 'unchanged', 'repetir não duplica');
    // Nada foi apagado.
    assert.equal((await db.query('SELECT 1 FROM post WHERE id=$1::bigint AND body IS NOT NULL', [seed.post])).rows.length, 1);
    assert.equal((await db.query('SELECT 1 FROM message WHERE author_id=$1 AND deleted_at IS NULL', [seed.beto])).rows.length, 1);
    // Exportação do titular mostra o bloqueio.
    let exported = '';
    for await (const chunk of exportChunks(db, seed.beto)) exported += chunk;
    assert.equal(JSON.parse(exported).processing_blocks.length, 1);
    // Liberar volta tudo.
    assert.equal(await setProcessingBlock(db, seed.ana, seed.anaToken, protocol, false), 'released');
    assert.deepEqual(await visible(), { byUsername: true, byCode: true, profile: true, feed: true, post: true, own: true });
    assert.equal(await setProcessingBlock(db, seed.ana, seed.anaToken, protocol, false), 'unchanged');
    await createPost(db, seed.beto, seed.betoToken, { topic: 'ia', body: 'de novo' });
    // Trilha: quem, quando, sem conteúdo.
    const { rows: events } = await db.query<{ action: string; actor_role: string }>(
      "SELECT action, actor_role FROM privacy_request_event WHERE action IN ('blocked','released') ORDER BY id");
    assert.deepEqual(events.map(event => `${event.action}:${event.actor_role}`), ['blocked:officer', 'released:officer']);
    const { rows: [block] } = await db.query<{ blocked_by: string; released_by: string }>('SELECT blocked_by, released_by FROM data_block');
    assert.deepEqual([block.blocked_by, block.released_by], [seed.ana, seed.ana]);
  } finally { await cleanup(db); }
});

test('só responsável bloqueia: titular, outra conta e dono de workspace são recusados; pedido sem conta, fechado ou de outro tipo também', async () => {
  const { db, seed, protocol } = await setup();
  try {
    await enableFactor(db, seed.ana);
    await enableFactor(db, seed.beto);
    await assert.rejects(setProcessingBlock(db, seed.beto, seed.betoToken, protocol, true), /indisponível/i, 'o titular não bloqueia a si mesmo por aqui');
    await assert.rejects(setProcessingBlock(db, seed.ana, seed.betoToken, protocol, true), /Sessão inválida/, 'token de outra conta');
    await db.query("UPDATE privacy_request SET kind = 'access' WHERE id = $1", [seed.request]);
    await assert.rejects(setProcessingBlock(db, seed.ana, seed.anaToken, protocol, true), /eliminação, oposição/);
    await db.query("UPDATE privacy_request SET kind = 'elimination', closed_at = clock_timestamp(), status = 'answered' WHERE id = $1", [seed.request]);
    await assert.rejects(setProcessingBlock(db, seed.ana, seed.anaToken, protocol, true), /encerrada/);
    await db.query(`INSERT INTO privacy_request (protocol, channel, kind, tracking_hash) VALUES ('LGPD-2026-PUBLICAA','public','elimination',$1)`, ['a'.repeat(64)]);
    await assert.rejects(setProcessingBlock(db, seed.ana, seed.anaToken, 'LGPD-2026-PUBLICAA', true), /indisponível/i);
    assert.equal((await db.query('SELECT 1 FROM data_block')).rows.length, 0);
    assert.equal((await db.query('SELECT 1 FROM account WHERE processing_blocked_at IS NOT NULL')).rows.length, 0);
  } finally { await cleanup(db); }
});

test('HTTP: a fila e o botão exigem 2FA; a página de aviso tem o link; o bloqueio vale pela rota', async () => {
  const { db, seed, protocol } = await setup();
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const cookie = `tb_session=${seed.anaToken}`;
  const get = (path: string) => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  const post = (path: string, fields: Record<string, string> = {}) => fetch(origin + path, { method: 'POST', body: new URLSearchParams(fields), redirect: 'manual',
    headers: { Origin: origin, Cookie: cookie } });
  try {
    const denied = await get('/settings/privacy/queue');
    assert.equal(denied.status, 403);
    const text = await denied.text();
    assert.match(text, /verificação em duas etapas/i);
    assert.match(text, /href="\/settings#security"/);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/block`)).status, 403);
    await enableFactor(db, seed.ana);
    assert.equal((await get('/settings/privacy/queue')).status, 200);
    const item = await (await get(`/settings/privacy/queue/${protocol}`)).text();
    assert.match(item, /Bloquear o tratamento/);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/block`)).status, 303);
    const blocked = await (await get(`/settings/privacy/queue/${protocol}`)).text();
    assert.match(blocked, /Bloqueio de dados ativo/);
    assert.match(blocked, /Tratamento bloqueado/);
    assert.match(blocked, /Liberar o tratamento/);
    assert.equal((await post(`/settings/privacy/queue/${protocol}/release`)).status, 303);
    assert.match(await (await get(`/settings/privacy/queue/${protocol}`)).text(), /Bloquear o tratamento/);
  } finally { server.closeAllConnections(); server.close(); await cleanup(db); }
});
