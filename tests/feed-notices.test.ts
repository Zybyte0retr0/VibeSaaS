import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { Client } from 'pg';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { AgentNotices } from '../apps/web/src/agent-notices.ts';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { migrate, openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { getDevProfile } from '../apps/web/src/devprofile.ts';
import { feedLive } from '../apps/web/src/feed-live.ts';
import { feedPreferences, listNotifications, markNoticesRead, saveFeedPreferences, unreadCount } from '../apps/web/src/feed-notices.ts';
import { listBlocked, listConnections, searchPeople, searchPosts, setFeedBlock } from '../apps/web/src/feed-people.ts';
import { mentionNames } from '../apps/web/src/mentions.ts';
import { consentHistory, setPreference } from '../apps/web/src/privacy.ts';
import { orderedMigrations } from '../apps/web/src/migration-plan.ts';
import { linkify } from '../apps/web/src/post-views.ts';
import {
  PostError, addComment, createPost, editComment, editPost, getPost, listFollowing, listPosts, removeComment, removePost,
  setFollow, setLike, setReaction, trendingPosts, visibleImage
} from '../apps/web/src/posts.ts';
import { runRetention } from '../apps/web/src/retention.ts';
import { createTalkByteServer } from '../apps/web/src/server.ts';
import { png } from './support/images.ts';

// Contas, publicações e termos sintéticos.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}

async function postgres(): Promise<Opened> {
  const name = 'notices72_' + randomBytes(6).toString('hex');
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

// `open` = perfil encontrável e com `feed_people` aceito (o que a maioria dos casos precisa).
async function person(db: Database, name: string, open = true) {
  const { rows: [row] } = await db.query<{ id: string; username: string }>(
    `INSERT INTO account (name, email, password, username, discoverable, feed_people) VALUES ($1,$2,'fixture',$3,$4,$4) RETURNING id, username`,
    [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`, `${name.toLowerCase()}-${randomBytes(2).toString('hex')}`, open]);
  return { ...row, name, token: await createSession(db, row.id, 'totp') };
}
type Person = Awaited<ReturnType<typeof person>>;

const publish = (db: Database, who: Person, body = 'texto sintético', extra: object = {}) =>
  createPost(db, who.id, who.token, { topic: 'programacao', body, ...extra });
const comment = (db: Database, who: Person, post: string, body = 'ok', parent?: string) => addComment(db, who.id, who.token, post, body, parent);
const follow = (db: Database, who: Person, target: Person, value = true) => setFollow(db, who.id, who.token, { id: target.id }, value);
const block = (db: Database, who: Person, target: Person, value = true) => setFeedBlock(db, who.id, who.token, target.id, value);
const inbox = async (db: Database, who: Person) => (await listNotifications(db, who.id)).items;
const kinds = async (db: Database, who: Person) => (await inbox(db, who)).map(item => item.kind).sort();
const rejects = (promise: Promise<unknown>, status: number) =>
  assert.rejects(promise, (error: unknown) => error instanceof PostError && error.status === status);

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: avisos por tipo, um só por pessoa, nunca para si mesmo, e toggles sem spam`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto, caio] = [await person(db, 'Ana'), await person(db, 'Beto'), await person(db, 'Caio')];
      const post = await publish(db, ana, `olá @${ana.username}`);
      await comment(db, ana, post, `eu mesma @${ana.username}`);
      await setLike(db, ana.id, ana.token, post, true);
      assert.deepEqual(await inbox(db, ana), [], 'nada para si mesmo');

      // Comentário + menção do autor na mesma ação: só o comentário.
      const root = await comment(db, beto, post, `concordo, @${ana.username}`);
      assert.deepEqual(await kinds(db, ana), ['comment']);
      // Resposta avisa o autor do comentário pai; o autor da publicação recebe o de comentário.
      await comment(db, caio, post, 'resposta', root);
      assert.deepEqual(await kinds(db, beto), ['reply']);
      assert.deepEqual(await kinds(db, ana), ['comment', 'comment']);
      // Autor da publicação e do comentário pai ao mesmo tempo: só resposta.
      const own = await comment(db, ana, post, 'pergunta');
      await comment(db, beto, post, `@${ana.username} respondi`, own);
      assert.deepEqual(await kinds(db, ana), ['comment', 'comment', 'reply']);
      await markNoticesRead(db, ana.id, ana.token, 'all');
      assert.equal(await unreadCount(db, ana.id), 0);

      // Alternar curtida, reação e seguir não empilha; desfazer remove o não lido.
      for (let round = 0; round < 3; round++) {
        await setLike(db, caio.id, caio.token, post, true);
        await setLike(db, caio.id, caio.token, post, false);
        await setReaction(db, caio.id, caio.token, post, 'heart');
        await setReaction(db, caio.id, caio.token, post, 'heart');
        await follow(db, caio, ana);
        await follow(db, caio, ana, false);
      }
      assert.equal(await unreadCount(db, ana.id), 0);
      await setLike(db, caio.id, caio.token, post, true);
      await setLike(db, caio.id, caio.token, post, true);
      await setReaction(db, caio.id, caio.token, post, 'heart');
      await setReaction(db, caio.id, caio.token, post, 'party');
      await follow(db, caio, ana);
      await follow(db, caio, ana);
      assert.equal(await unreadCount(db, ana.id), 3);
      // Uma reação ainda de pé mantém o aviso.
      await setReaction(db, caio.id, caio.token, post, 'heart');
      assert.equal(await unreadCount(db, ana.id), 3);
      await setReaction(db, caio.id, caio.token, post, 'party');
      assert.equal(await unreadCount(db, ana.id), 2);
      // Lido fica; alternar depois não cria outro.
      await markNoticesRead(db, ana.id, ana.token, 'all');
      await setLike(db, caio.id, caio.token, post, false);
      await setLike(db, caio.id, caio.token, post, true);
      await follow(db, caio, ana, false);
      await follow(db, caio, ana);
      assert.equal(await unreadCount(db, ana.id), 0);

      // Outra conta não marca o aviso alheio.
      await comment(db, beto, post, 'mais um');
      const [fresh] = await inbox(db, ana);
      await markNoticesRead(db, beto.id, beto.token, fresh.id);
      assert.equal(await unreadCount(db, ana.id), 1);
      await markNoticesRead(db, ana.id, ana.token, fresh.id);
      assert.equal(await unreadCount(db, ana.id), 0);
      assert.equal(await markNoticesRead(db, ana.id, ana.token, '1; DROP'), false);
      assert.equal(await markNoticesRead(db, ana.id, 'token-morto', 'all'), false);
    } finally { await close(); }
  });

  test(`${label}: menções só para conta encontrável que vê a publicação; edição avisa só quem é novo`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto, caio] = [await person(db, 'Ana'), await person(db, 'Beto'), await person(db, 'Caio')];
      const oculta = await person(db, 'Oculta', false);
      const post = await publish(db, ana, `oi @${beto.username} @${oculta.username} @ninguem-aqui \`@${caio.username}\` https://example.test/@${caio.username}`);
      assert.deepEqual(await kinds(db, beto), ['mention']);
      assert.deepEqual(await inbox(db, oculta), []);
      assert.deepEqual(await inbox(db, caio), [], 'dentro de código ou URL não é menção');

      await editPost(db, ana.id, ana.token, post, { topic: 'ia', body: `oi @${beto.username} e @${caio.username}` });
      assert.deepEqual(await kinds(db, beto), ['mention']);
      assert.deepEqual(await kinds(db, caio), ['mention']);
      // Tirar e pôr de novo não repete.
      await editPost(db, ana.id, ana.token, post, { topic: 'ia', body: 'sem ninguém' });
      await editPost(db, ana.id, ana.token, post, { topic: 'ia', body: `oi @${beto.username}` });
      assert.equal((await inbox(db, beto)).length, 1);

      const note = await comment(db, caio, post, 'sem menção');
      await editComment(db, caio.id, caio.token, note, `agora @${beto.username} e @${ana.username}`);
      assert.deepEqual(await kinds(db, beto), ['mention', 'mention']);
      assert.deepEqual(await kinds(db, ana), ['comment'], 'quem já recebeu o comentário não recebe menção dele');

      // Removidos e suspensos somem da lista e do contador.
      await removeComment(db, caio.id, caio.token, note);
      assert.equal((await inbox(db, beto)).length, 1);
      assert.equal(await unreadCount(db, beto.id), 1);
      await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() + interval '1 day')", [ana.id]);
      assert.deepEqual(await inbox(db, beto), []);
      assert.equal(await unreadCount(db, beto.id), 0);
      await db.query('DELETE FROM account_feed_suspension');
      await removePost(db, ana.id, ana.token, post);
      assert.deepEqual(await inbox(db, beto), []);
      assert.equal(await unreadCount(db, beto.id), 0);
    } finally { await close(); }
  });

  test(`${label}: preferências do Feed e dos limites não se zeram e valem para cada tipo`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto] = [await person(db, 'Ana'), await person(db, 'Beto')];
      const limits = new AgentNotices(db);
      assert.deepEqual(await feedPreferences(db, ana.id), { comments: true, reactions: true, follows: true, mentions: true });
      await saveFeedPreferences(db, ana.id, ana.token, { comments: false, reactions: false, follows: false, mentions: false });
      assert.deepEqual(await limits.preferences(ana.id), { restored: true, estimated: false });
      await limits.savePreferences(ana.id, hashToken(ana.token), { restored: false, estimated: true });
      assert.deepEqual(await feedPreferences(db, ana.id), { comments: false, reactions: false, follows: false, mentions: false });
      await saveFeedPreferences(db, ana.id, ana.token, { comments: false, reactions: false, follows: false, mentions: true });
      assert.deepEqual(await limits.preferences(ana.id), { restored: false, estimated: true });

      const post = await publish(db, ana);
      await setLike(db, beto.id, beto.token, post, true);
      await setReaction(db, beto.id, beto.token, post, 'heart');
      await follow(db, beto, ana);
      assert.deepEqual(await inbox(db, ana), []);
      // Comentário desligado, mas menção ligada: entra como menção.
      await comment(db, beto, post, `olha @${ana.username}`);
      assert.deepEqual(await kinds(db, ana), ['mention']);
      assert.equal(await saveFeedPreferences(db, ana.id, 'token-morto', { comments: true, reactions: true, follows: true, mentions: true }), false);
    } finally { await close(); }
  });

  test(`${label}: bloqueio pelo Feed vale nos dois sentidos e desfaz seguir e avisos`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto, caio] = [await person(db, 'Ana'), await person(db, 'Beto'), await person(db, 'Caio')];
      const fromAna = await publish(db, ana, 'publicação da ana');
      const fromBeto = await publish(db, beto, 'publicação do beto');
      const fromCaio = await publish(db, caio, 'publicação do caio');
      await follow(db, ana, beto);
      await follow(db, beto, ana);
      await comment(db, beto, fromCaio, 'comentário do beto no caio');
      await comment(db, ana, fromCaio, 'comentário da ana no caio');
      await setLike(db, beto.id, beto.token, fromCaio, true);
      await setReaction(db, beto.id, beto.token, fromCaio, 'heart');
      await setLike(db, beto.id, beto.token, fromAna, true);
      assert.equal((await inbox(db, ana)).length, 2);

      // Sem comunidade em comum, e sem revelar quem não dá para ver.
      const hidden = await person(db, 'Fantasma', false);
      await rejects(block(db, ana, hidden), 404);
      await rejects(setFeedBlock(db, ana.id, ana.token, '00000000-0000-4000-8000-000000000000', true), 404);
      await rejects(setFeedBlock(db, ana.id, ana.token, 'x', true), 404);
      await rejects(block(db, ana, ana), 400);
      await assert.rejects(setFeedBlock(db, ana.id, 'token-morto', beto.id, true));
      await block(db, ana, beto);

      assert.deepEqual((await db.query('SELECT 1 FROM account_follow')).rows, []);
      assert.deepEqual(await inbox(db, ana), []);
      assert.equal((await db.query('SELECT 1 FROM feed_notification WHERE account_id=$1 AND actor_id=$2', [ana.id, beto.id])).rows.length, 0);
      for (const [viewer, other, theirs] of [[ana, beto, fromBeto], [beto, ana, fromAna]] as const) {
        assert(!(await listPosts(db, viewer.id, 'recentes')).items.some(item => item.author_id === other.id));
        assert.equal(await getPost(db, viewer.id, theirs), undefined);
        assert.equal(await getDevProfile(db, viewer.id, other.username), null);
        await rejects(setLike(db, viewer.id, viewer.token, theirs, true), 404);
        await rejects(comment(db, viewer, theirs), 404);
        await rejects(follow(db, viewer, other), 404);
        await rejects(setFollow(db, viewer.id, viewer.token, { who: other.username }, true), 404);
        assert(!(await trendingPosts(db, viewer.id, new Date(0))).some(item => item.id === theirs));
        assert(!(await searchPosts(db, viewer.id, { term: 'publicação', topic: '', kind: '' })).items.some(item => item.id === theirs));
        assert(!(await searchPeople(db, viewer.id, other.name)).items.some(item => item.account_id === other.id));
      }
      // Na publicação de um terceiro, um não vê comentário, curtida nem reação do outro.
      const seen = (await getPost(db, ana.id, fromCaio))!;
      assert(!seen.comments.some(item => item.author_id === beto.id));
      assert.equal(seen.post.comments, 1);
      assert.equal(seen.post.likes, 0);
      assert.deepEqual(seen.post.reactions, []);
      assert.equal((await getPost(db, beto.id, fromCaio))!.post.comments, 1);
      assert.equal((await getPost(db, caio.id, fromCaio))!.post.comments, 2);
      // Nada de aviso entre os dois, mesmo por menção em publicação de terceiro.
      await publish(db, beto, `ei @${ana.username}`);
      await comment(db, beto, fromCaio, `ei @${ana.username}`);
      assert.deepEqual(await inbox(db, ana), []);
      assert.deepEqual((await listBlocked(db, ana.id)).map(item => item.account_id), [beto.id]);
      assert.deepEqual(await listBlocked(db, beto.id), []);
      await block(db, beto, ana, false); // desbloquear só tira o próprio bloqueio
      assert.equal(await getPost(db, beto.id, fromAna), undefined);
      await block(db, ana, beto, false);
      assert(await getPost(db, beto.id, fromAna));
    } finally { await close(); }
  });

  test(`${label}: busca escapa curingas, respeita visibilidade e não revela perfil fechado; cursores adulterados`, { skip, timeout: 120000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto] = [await person(db, 'Ana'), await person(db, 'Beto')];
      const hidden = await person(db, 'Fantasma', false);
      const percent = await publish(db, ana, 'desconto de 100% hoje');
      await publish(db, ana, 'desconto de 100 reais');
      const code = await publish(db, ana, 'olhem', { code: 'const soma_total = 1', language: 'javascript', kind: 'erro' });
      const find = (term: string, topic = '', kind = '') => searchPosts(db, beto.id, { term, topic, kind }).then(result => result.items.map(item => item.id));
      assert.deepEqual(await find('100%'), [percent]);
      assert.deepEqual(await find('soma_total'), [code]);
      assert.deepEqual(await find('%%%'), []);
      assert.deepEqual(await find('___'), []);
      assert.deepEqual(await find("' OR 1=1 --"), []);
      assert.deepEqual(await find('', '', 'erro'), [code]);
      assert.deepEqual(await find('desconto', 'ia'), []);
      assert.deepEqual(await find('desconto', 'futebol'), []);
      assert.deepEqual((await searchPosts(db, beto.id, { term: 'desconto', topic: '', kind: '' }, "x' OR 1=1")).items, []);
      await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() + interval '1 day')", [ana.id]);
      assert.deepEqual(await find('desconto'), []);
      assert(!(await searchPeople(db, beto.id, 'Ana')).items.length);
      await db.query('DELETE FROM account_feed_suspension');
      for (const term of ['Fantasma', hidden.username, '%%%']) assert.deepEqual((await searchPeople(db, beto.id, term)).items, []);
      assert.deepEqual((await searchPeople(db, beto.id, ana.username.slice(0, 6))).items.map(item => item.account_id), [ana.id]);
      assert.deepEqual((await searchPeople(db, beto.id, 'ana', 'lixo!')).items, []);
      assert.deepEqual((await listNotifications(db, ana.id, "1' OR '1")).items, []);
      assert.deepEqual((await listConnections(db, beto.id, ana.id, 'followers', 'lixo')).items, []);

      // Páginas sem repetir nem pular.
      for (let index = 0; index < 23; index++) {
        const one = await person(db, 'Zeta' + index);
        await follow(db, one, ana);
        await db.query("INSERT INTO post (author_id, topic, body) VALUES ($1,'ia','paginar')", [one.id]);
      }
      const pages = async <T>(read: (cursor: string) => Promise<{ items: T[]; next: string | null }>) => {
        const first = await read('');
        const second = await read(first.next!);
        assert.equal(second.next, null);
        return [...first.items, ...second.items];
      };
      assert.equal(new Set((await pages(cursor => searchPeople(db, beto.id, 'zeta', cursor))).map(item => item.account_id)).size, 23);
      assert.equal(new Set((await pages(cursor => searchPosts(db, beto.id, { term: 'paginar', topic: '', kind: '' }, cursor))).map(item => item.id)).size, 23);
      assert.equal(new Set((await pages(cursor => listConnections(db, beto.id, ana.id, 'followers', cursor))).map(item => item.account_id)).size, 23);
      assert.equal(new Set((await pages(cursor => listNotifications(db, ana.id, cursor))).map(item => item.id)).size, 23);

      // Listas: terceiro só vê encontráveis; a própria pessoa vê todos; bloqueados e suspensos somem de "seguindo".
      await follow(db, hidden, ana);
      await follow(db, ana, hidden);
      assert(!(await listConnections(db, beto.id, ana.id, 'followers')).items.some(item => item.account_id === hidden.id));
      assert((await listConnections(db, ana.id, ana.id, 'followers')).items.some(item => item.account_id === hidden.id && item.username === null));
      assert.deepEqual((await listFollowing(db, ana.id)).map(item => item.account_id), [hidden.id]);
      await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() + interval '1 day')", [hidden.id]);
      assert.deepEqual(await listFollowing(db, ana.id), []);
    } finally { await close(); }
  });

  test(`${label}: exportação, exclusão da conta e retenção dos avisos`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto] = [await person(db, 'Ana'), await person(db, 'Beto')];
      const post = await publish(db, ana);
      await comment(db, beto, post, 'texto-do-comentario-do-beto');
      await follow(db, beto, ana);
      await saveFeedPreferences(db, ana.id, ana.token, { comments: true, reactions: false, follows: true, mentions: true });
      const read = async () => {
        let text = '';
        for await (const chunk of exportChunks(db, ana.id)) text += chunk;
        return JSON.parse(text);
      };
      let data = JSON.stringify(await read());
      assert.match(data, /"feed_notifications"/);
      assert.match(data, /"from_name":"Beto"/);
      assert.match(data, /"feed_reactions":false/);
      assert.doesNotMatch(data, /texto-do-comentario-do-beto|beto-[0-9a-f]{4}@example/);
      // Bloqueado: o aviso some; a exportação não devolve o nome.
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [beto.id, ana.id]);
      data = JSON.stringify(await read());
      assert.doesNotMatch(data, /"from_name":"Beto"/);
      await db.query('DELETE FROM account_block');

      assert.equal((await runRetention(db, {})).feed_notification, 0);
      await db.query("UPDATE feed_notification SET created_at = now() - interval '91 days' WHERE kind='follow'");
      assert.equal((await runRetention(db, {})).feed_notification, 1);
      await db.query("UPDATE feed_notification SET created_at = now() - interval '8 days'");
      assert.equal((await runRetention(db, { TALKBYTE_RETENTION_FEED_NOTICE_DAYS: '7' })).feed_notification, 1);

      await comment(db, beto, post);
      await comment(db, ana, post, `oi @${beto.username}`);
      await db.query("UPDATE account SET deletion_requested_at = now() - interval '40 days', deletion_due_at = now() - interval '1 day' WHERE id=$1", [beto.id]);
      assert.equal((await eraseDueAccount(db, beto.id)).ok, true);
      assert.deepEqual((await db.query('SELECT 1 FROM feed_notification')).rows, []);
    } finally { await close(); }
  });
}

/** Conta que só aceitou a finalidade antiga (`discoverable` v1): é o que existe antes da 1072. */
async function onlyExact(db: Database, name: string) {
  const who = await person(db, name, false);
  await db.query('UPDATE account SET discoverable=true WHERE id=$1', [who.id]);
  await db.query("INSERT INTO consent_record (account_id, purpose, version, granted, source) VALUES ($1,'discoverable','v1',true,'signup')", [who.id]);
  const { rows: [row] } = await db.query<{ public_code: string }>('SELECT public_code FROM account WHERE id=$1', [who.id]);
  return { ...who, code: row.public_code };
}

function consent(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: quem só aceitou ser achado por usuário ou código não entra em busca por nome, listas nem menções até aceitar`, { skip, timeout: 90000 }, async () => {
    const { db, close } = await open();
    try {
      const [ana, beto] = [await person(db, 'Ana'), await person(db, 'Beto')];
      const vera = await onlyExact(db, 'Veridiana');
      const found = (term: string) => searchPeople(db, ana.id, term).then(result => result.items.map(item => item.account_id));
      const listed = (viewer: Person) => listConnections(db, viewer.id, beto.id, 'followers').then(result => result.items.map(item => item.account_id));
      const mentioned = async () => {
        const before = (await inbox(db, vera)).filter(item => item.kind === 'mention').length;
        await publish(db, ana, `oi @${vera.username}`);
        return (await inbox(db, vera)).filter(item => item.kind === 'mention').length > before;
      };
      await follow(db, vera, beto);

      // Parte do nome ou do usuário: igual a quem não existe.
      for (const term of ['Veridiana', 'eridi', vera.username.slice(0, -1)]) {
        assert.deepEqual(await searchPeople(db, ana.id, term), await searchPeople(db, ana.id, 'ninguem-assim'), term);
      }
      // Exato continua como antes.
      for (const term of [vera.username, '@' + vera.username, vera.code, vera.code.toLowerCase()]) assert.deepEqual(await found(term), [vera.id], term);
      assert((await getDevProfile(db, ana.id, vera.username))?.username);
      assert.deepEqual(await listed(ana), []);
      assert.deepEqual(await listed(beto), [vera.id], 'o dono do perfil vê os próprios seguidores');
      assert.equal(await mentioned(), false);

      assert(await setPreference(db, vera.id, vera.token, 'feed_people', true));
      assert.deepEqual(await found('eridi'), [vera.id]);
      assert.deepEqual(await listed(ana), [vera.id]);
      assert.equal(await mentioned(), true);

      // Retirar vale na hora; o resto da opção antiga continua.
      assert(await setPreference(db, vera.id, vera.token, 'feed_people', false));
      assert.deepEqual(await found('eridi'), []);
      assert.deepEqual(await found(vera.username), [vera.id]);
      assert.deepEqual(await listed(ana), []);
      assert.equal(await mentioned(), false);

      // Ligar a nova sem a primeira liga as duas; desligar a primeira desliga as duas. Tudo fica no histórico.
      const state = async () => (await db.query<{ discoverable: boolean; feed_people: boolean }>('SELECT discoverable, feed_people FROM account WHERE id=$1', [vera.id])).rows[0];
      assert(await setPreference(db, vera.id, vera.token, 'discoverable', false));
      assert(await setPreference(db, vera.id, vera.token, 'feed_people', true));
      assert.deepEqual(await state(), { discoverable: true, feed_people: true });
      assert(await setPreference(db, vera.id, vera.token, 'discoverable', false));
      assert.deepEqual(await state(), { discoverable: false, feed_people: false });
      assert.deepEqual(await found(vera.username), []);
      assert.deepEqual(await found(vera.code), []);
      await assert.rejects(db.query('UPDATE account SET feed_people=true WHERE id=$1', [vera.id]), /account_feed_people_check/);
      const history = (await consentHistory(db, vera.id)).filter(row => row.purpose === 'feed_people');
      assert.deepEqual(history.map(row => [row.granted, row.version]), [[false, 'v1'], [true, 'v1'], [false, 'v1'], [true, 'v1']]);

      // Bloqueio de tratamento (art. 18, IV) esconde mesmo com as duas ligadas.
      assert(await setPreference(db, vera.id, vera.token, 'feed_people', true));
      await db.query('UPDATE account SET processing_blocked_at=now() WHERE id=$1', [vera.id]);
      assert.deepEqual(await found('eridi'), []);
      assert.deepEqual(await found(vera.username), []);
      assert.deepEqual(await listed(ana), []);
      assert.equal(await mentioned(), false);

      // Exportação leva a escolha; exclusão da conta apaga tudo.
      let data = '';
      for await (const chunk of exportChunks(db, vera.id)) data += chunk;
      assert.match(data, /"feed_people":true/);
      assert.match(data, /"purpose":"feed_people"/);
      await db.query("UPDATE account SET processing_blocked_at=NULL, deletion_requested_at=now() - interval '40 days', deletion_due_at=now() - interval '1 day' WHERE id=$1", [vera.id]);
      assert.equal((await eraseDueAccount(db, vera.id)).ok, true);
      assert.deepEqual(await state(), { discoverable: false, feed_people: false });
    } finally { await close(); }
  });
}

consent('PGlite', pglite);
consent('PostgreSQL', postgres, !socket);

test('PostgreSQL: menção que começa durante a retirada espera e não avisa; a confirmada antes avisa', { skip: !socket, timeout: 90000 }, async () => {
  const { db, close } = await postgres();
  const limit = process.env.TALKBYTE_FEED_POSTS_PER_HOUR;
  process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '200';
  try {
    const [ana, beto] = [await person(db, 'Ana'), await person(db, 'Beto')];
    // Retirada em andamento (mesma trava de setPreference), ainda sem commit.
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let locked!: () => void;
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const withdrawal = db.transaction(async tx => {
      await tx.query('SELECT 1 FROM account WHERE id=$1 FOR UPDATE', [beto.id]);
      await tx.query('UPDATE account SET feed_people=false WHERE id=$1', [beto.id]);
      locked();
      await hold;
    });
    await ready;
    let done = false;
    const mention = publish(db, ana, `oi @${beto.username}`).then(id => { done = true; return id; });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(done, false, 'a menção espera a retirada');
    release();
    await Promise.all([withdrawal, mention]);
    assert.deepEqual(await inbox(db, beto), []);

    // Corridas reais: depois que a retirada confirma, nenhuma menção nova gera aviso.
    for (let round = 0; round < 8; round++) {
      await setPreference(db, beto.id, beto.token, 'feed_people', true);
      await Promise.all([publish(db, ana, `rodada @${beto.username}`), setPreference(db, beto.id, beto.token, 'feed_people', false)]);
      const before = (await inbox(db, beto)).length;
      await publish(db, ana, `depois @${beto.username}`);
      assert.equal((await inbox(db, beto)).length, before);
    }
  } finally {
    if (limit === undefined) delete process.env.TALKBYTE_FEED_POSTS_PER_HOUR; else process.env.TALKBYTE_FEED_POSTS_PER_HOUR = limit;
    await close();
  }
});

test('cadastro, perfil, central de privacidade e convite do Feed para conta antiga', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-consent-'));
  const db = await openDatabase('memory://', { keyDir: dir });
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', from = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: from, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' }).then(response => response.text());
  const register = async (name: string, extra: Record<string, string> = {}) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, username: `${name.toLowerCase()}-dev`, age: '1', password: 'test-only-passphrase', ...extra });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id };
  };
  const state = async (id: string) => (await db.query<{ discoverable: boolean; feed_people: boolean }>('SELECT discoverable, feed_people FROM account WHERE id=$1', [id])).rows[0];
  try {
    assert.match(await get('/register'), /<input type="checkbox" name="feed_people" {2}aria-describedby/);
    const plain = await register('Plana', { visible: '1' });
    assert.deepEqual(await state(plain.id), { discoverable: true, feed_people: false });
    assert.doesNotMatch(await get('/posts', plain.cookie), /Quer aparecer no Feed/, 'quem viu a caixa no cadastro não recebe convite');
    const both = await register('Dupla', { feed_people: '1' });
    assert.deepEqual(await state(both.id), { discoverable: true, feed_people: true });

    // Perfil: marcar só a segunda liga as duas; desmarcar a primeira desliga as duas.
    const profile = (fields: Record<string, string>) => post('/profile', { username: 'plana-dev', name: 'Plana', ...fields }, plain.cookie);
    assert.equal((await profile({ visible: '1', feed_people: '1' })).status, 303);
    assert.deepEqual(await state(plain.id), { discoverable: true, feed_people: true });
    await profile({ feed_people: '1' });
    assert.deepEqual(await state(plain.id), { discoverable: false, feed_people: false });
    await profile({ feed_people: '1' });
    assert.deepEqual(await state(plain.id), { discoverable: true, feed_people: true });
    await profile({ visible: '1' });
    assert.deepEqual(await state(plain.id), { discoverable: true, feed_people: false });
    // Corrigir apelido na central não mexe nas opções.
    await profile({ visible: '1', feed_people: '1' });
    await post('/settings/privacy/correct', { name: 'Plana', username: 'plana-dev' }, plain.cookie);
    assert.deepEqual(await state(plain.id), { discoverable: true, feed_people: true });
    const center = await get('/settings/privacy', plain.cookie);
    assert.match(center, /Aparecer na busca por nome, nas listas de seguidores e receber menções no Feed/);
    await post('/settings/privacy/preference', { purpose: 'feed_people', choice: 'off' }, plain.cookie);
    assert.deepEqual(await state(plain.id), { discoverable: true, feed_people: false });

    // Conta antiga (sem escolha registrada): convite discreto, sem nada marcado; "Agora não" fica lembrado.
    const old = await register('Antiga', { visible: '1' });
    const yes = await register('Aceita');
    await db.query("SELECT set_config('talkbyte.erasing','on',false)");
    await db.query("DELETE FROM consent_record WHERE purpose='feed_people' AND account_id IN ($1,$2)", [old.id, yes.id]);
    await db.query("SELECT set_config('talkbyte.erasing','off',false)");
    const invited = await get('/posts', old.cookie);
    assert.match(invited, /Quer aparecer no Feed/);
    assert.doesNotMatch(invited, /type="checkbox"[^>]*checked/);
    assert.equal((await post('/posts/discovery', { choice: 'on' }, old.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/posts/discovery', { choice: 'talvez' }, old.cookie)).status, 400);
    assert.equal((await post('/posts/discovery', { choice: 'dismiss' }, old.cookie)).status, 303);
    assert.doesNotMatch(await get('/posts', old.cookie), /Quer aparecer no Feed/);
    assert.deepEqual(await state(old.id), { discoverable: true, feed_people: false });
    assert.equal((await post('/posts/discovery', { choice: 'on' }, yes.cookie)).status, 303);
    assert.deepEqual(await state(yes.id), { discoverable: true, feed_people: true });
    assert.doesNotMatch(await get('/posts', yes.cookie), /Quer aparecer no Feed/);
  } finally {
    server.close();
    server.closeAllConnections();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('PostgreSQL: menções cruzadas, bloqueio e seguir ao mesmo tempo terminam sem deadlock nem sobra', { skip: !socket, timeout: 120000 }, async () => {
  const { db, close } = await postgres();
  try {
    const people = [await person(db, 'Ana'), await person(db, 'Beto'), await person(db, 'Caio'), await person(db, 'Duda')];
    const posts: string[] = [];
    for (const who of people) posts.push(await publish(db, who));
    const all = people.map(item => '@' + item.username);
    // Cada uma menciona as outras em ordens opostas, ao mesmo tempo.
    await Promise.all(people.flatMap((who, index) => [0, 1, 2, 3].map(round =>
      comment(db, who, posts[(index + round) % 4], (round % 2 ? [...all].reverse() : all).join(' ')))));
    assert((await inbox(db, people[0])).length >= 3);

    const [ana, beto] = people;
    for (let round = 0; round < 15; round++) {
      const results: PromiseSettledResult<unknown>[] = await Promise.allSettled([follow(db, beto, ana), block(db, ana, beto), comment(db, beto, posts[0], '@' + ana.username)]);
      for (const result of results) {
        if (result.status === 'rejected') assert(result.reason instanceof PostError, String(result.reason));
      }
      assert.equal(results[1].status, 'fulfilled');
      assert.deepEqual((await db.query('SELECT 1 FROM account_follow WHERE follower_id=$1 AND followed_id=$2', [beto.id, ana.id])).rows, []);
      assert.deepEqual(await inbox(db, ana).then(items => items.filter(item => item.actor === 'Beto')), []);
      await block(db, ana, beto, false);
    }
  } finally { await close(); }
});

test('1072 sobre um banco já em 1071 preserva dados e preferências; instalação limpa traz o mesmo esquema', { timeout: 120000 }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'tb-1072-'));
  try {
    const old = new PGlite(folder, { extensions: { pg_trgm } });
    await old.exec('CREATE TABLE talkbyte_migration (version integer PRIMARY KEY, applied_at timestamptz DEFAULT now() NOT NULL)');
    for (const { version, sql } of orderedMigrations) {
      if (version >= 1072) continue;
      await old.exec(sql);
      await old.query('INSERT INTO talkbyte_migration(version) VALUES ($1)', [version]);
    }
    await old.exec(`INSERT INTO account(email, name, password, discoverable) VALUES ('velha@example.test', 'Velha', 'fixture', true);
      INSERT INTO consent_record (account_id, purpose, version, granted, source) SELECT id, 'discoverable', 'v1', true, 'signup' FROM account;
      INSERT INTO notification_pref (account_id, limit_restored) SELECT id, false FROM account;
      INSERT INTO post (author_id, topic, body) SELECT id, 'ia', 'antes' FROM account;`);
    await old.close();
    const db = await openDatabase(folder);
    try {
      await migrate(db);
      const { rows: [row] } = await db.query<{ limit_restored: boolean; feed_comments: boolean; feed_mentions: boolean }>('SELECT * FROM notification_pref');
      assert.deepEqual([row.limit_restored, row.feed_comments, row.feed_mentions], [false, true, true]);
      assert.equal((await db.query('SELECT 1 FROM post')).rows.length, 1);
      assert.deepEqual((await db.query('SELECT discoverable, feed_people FROM account')).rows, [{ discoverable: true, feed_people: false }]);
      await db.query("INSERT INTO consent_record (account_id, purpose, version, granted, source) SELECT id, 'feed_people', 'v1', false, 'settings' FROM account");
      assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1072')).rows.length, 1);
      const indexes = (await db.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes WHERE indexname IN
        ('feed_notification_once','feed_notification_unread','post_body_trgm','account_name_trgm')`)).rows;
      assert.equal(indexes.length, 4);
    } finally { await db.close(); }
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('tela: menção vira link escapado, sem link em código ou URL, e nada vira marcação', () => {
  const html = linkify('@Ana-1 <img src=x> "@beto" foo@bar.test `@code` ```\n@bloco\n``` https://example.test/@caio @x');
  assert.match(html, /<a class="mention" href="\/posts\/u\/ana-1">@Ana-1<\/a> &lt;img src=x&gt;/);
  assert.match(html, /<a class="mention" href="\/posts\/u\/beto">@beto<\/a>/);
  assert.doesNotMatch(html, /u\/(code|bloco|caio|bar)|<img/);
  assert.match(html, /href="https:\/\/example\.test\/@caio"/);
  assert.match(linkify('@ana https://example.test/', false), /class="mention".* https:\/\/example\.test\/$/);
  assert.deepEqual(mentionNames('@Ana @ana `@beto` x@caio <script>@duda</script>'), ['ana', 'duda']);
});

test('rotas: contador, busca, bloqueio, limite de taxa e canal ao vivo só com números e sessão válida', { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-notices-'));
  const db = await openDatabase('memory://', { keyDir: dir });
  const server = createTalkByteServer(db);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  const post = (path: string, fields: Record<string, string>, cookie = '', from = origin) => fetch(origin + path, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', headers: { Origin: from, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const get = (path: string, cookie = '') => fetch(origin + path, { headers: { Cookie: cookie }, redirect: 'manual' });
  const register = async (name: string) => {
    const response = await post('/register', { name, email: `${name.toLowerCase()}@example.test`, username: `${name.toLowerCase()}-dev`, visible: '1', feed_people: '1', age: '1', password: 'test-only-passphrase' });
    assert.equal(response.status, 303);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM account WHERE email=$1', [`${name.toLowerCase()}@example.test`]);
    return { cookie, id: row.id, token: cookie.slice(cookie.indexOf('=') + 1) };
  };
  const live = feedLive(db, 60_000);
  try {
    const [ana, beto] = [await register('Ana'), await register('Beto')];
    await post('/posts', { topic: 'ia', body: 'segredo-do-texto para @beto-dev <b>x</b>', language: '', code: '' }, ana.cookie);
    for (const path of ['/dashboard', '/posts', '/posts/search', '/posts/notifications']) {
      assert.match(await (await get(path, beto.cookie)).text(), /data-feed-unread>1</, path);
      assert.match(await (await get(path, ana.cookie)).text(), /data-feed-unread hidden>/, path);
    }
    const page = await (await get('/posts/notifications', beto.cookie)).text();
    assert.match(page, /mencionou você em uma publicação/);
    assert.doesNotMatch(page, /segredo-do-texto/);

    const controller = new AbortController();
    const response = await fetch(origin + '/posts/events?inbox=1', { headers: { Cookie: beto.cookie }, signal: controller.signal });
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
    assert.match(await until(/unread/), /event: unread\ndata: \{"count":1\}/);
    assert.doesNotMatch(text, /segredo-do-texto|Ana|fresh/);
    controller.abort();
    assert.equal((await get('/posts/events?inbox=1')).status, 401);

    assert.equal((await post('/posts/notifications/read', { id: 'all' }, beto.cookie, 'http://evil.test')).status, 403);
    assert.equal((await post('/posts/notifications/read', { id: 'all' }, beto.cookie)).status, 303);
    assert.doesNotMatch(await (await get('/posts', beto.cookie)).text(), /data-feed-unread>/);
    assert.equal((await post('/settings/notifications/feed', { comments: '1' }, beto.cookie)).status, 303);
    assert.deepEqual(await feedPreferences(db, beto.id), { comments: true, reactions: false, follows: false, mentions: false });

    assert.equal((await get('/posts/search?q=ab', beto.cookie)).status, 400);
    assert.equal((await get('/posts/search?q=' + 'a'.repeat(81), beto.cookie)).status, 400);
    const found = await (await get('/posts/search?q=segredo-do', beto.cookie)).text();
    assert.match(found, /Publicações encontradas/);
    assert.doesNotMatch(found, /<b>x<\/b>/);
    assert.doesNotMatch(await (await get('/posts/search?type=people&q=%22%3E%3Cscript%3E', beto.cookie)).text(), /"><script>/);
    assert.match(await (await get('/posts/search?type=people&q=ana', beto.cookie)).text(), /@ana-dev/);
    assert.equal((await get('/posts/u/ana-dev/followers', beto.cookie)).status, 200);
    assert.equal((await get('/posts/u/nao-existe/followers', beto.cookie)).status, 404);

    assert.equal((await post('/posts/block', { account: ana.id, action: 'block', back: 'https://evil.test' }, beto.cookie)).headers.get('location'), '/posts/blocked?done=1');
    assert.equal((await get('/posts/u/ana-dev/followers', beto.cookie)).status, 404);
    assert.match(await (await get('/posts/blocked', beto.cookie)).text(), /Desbloquear/);
    assert.equal((await post('/posts/block', { account: ana.id, action: 'unblock' }, beto.cookie)).status, 303);

    let last = 200;
    for (let index = 0; index < 31; index++) last = (await get('/posts/search?q=segredo', ana.cookie)).status;
    assert.equal(last, 429);
  } finally {
    live.close();
    server.close();
    server.closeAllConnections();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('canal ao vivo encerra quando a sessão é revogada e o print segue a visibilidade', { timeout: 90000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tb-notices-img-'));
  const db = await openDatabase('memory://', { keyDir: dir });
  const previous = process.env.TALKBYTE_FEED_MODERATORS;
  try {
    const [ana, beto, mod] = [await person(db, 'Ana'), await person(db, 'Beto'), await person(db, 'Mod')];
    const written: string[] = [];
    const res = Object.assign(new (await import('node:events')).EventEmitter(), {
      destroyed: false, writableEnded: false, writableNeedDrain: false,
      writeHead() { return this; }, write(chunk: string) { written.push(chunk); return true; },
      end(chunk?: string) { if (chunk) written.push(chunk); this.writableEnded = true; return this; }
    });
    const live = feedLive(db, 60_000);
    assert.equal(await live.open(res as never, beto.id, beto.token, '', '0', true), 'ok');
    await db.query('DELETE FROM session WHERE account_id=$1', [beto.id]);
    await live.tick();
    assert.match(written.join(''), /event: revoked/);
    assert.equal(live.size(), 0);
    live.close();

    const { sanitizeImage } = await import('../apps/web/src/feed-images.ts');
    const post = await createPost(db, ana.id, ana.token, { topic: 'ia', body: 'com print' }, sanitizeImage(png(3, 2)));
    const { rows: [image] } = await db.query<{ id: string }>('SELECT id::text FROM post_image WHERE post_id=$1::bigint', [post]);
    await block(db, mod, ana);
    assert.equal(await visibleImage(db, mod.id, image.id), undefined);
    // Moderação continua vendo o print denunciado, mesmo bloqueada por quem publicou.
    process.env.TALKBYTE_FEED_MODERATORS = mod.id;
    assert.equal(await visibleImage(db, mod.id, image.id), undefined);
    await db.query("INSERT INTO post_report (post_id, reporter_id, target_id, reason) VALUES ($1::bigint,$2,$3,'spam')", [post, beto.id, ana.id]);
    assert(await visibleImage(db, mod.id, image.id));
  } finally {
    if (previous === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = previous;
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
