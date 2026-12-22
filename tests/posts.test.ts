import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { listFeed } from '../apps/web/src/feed.ts';
import { setBlock } from '../apps/web/src/communities.ts';
import { enableFactor } from './lifecycle-seed.ts';
import {
  PostError, addComment, createPost, decideReport, getPost, listFollowing, listPosts, moderationQueue, myReports, removeComment,
  removePost, reportPost, setFollow, setLike, setSave, suspensionOf
} from '../apps/web/src/posts.ts';

// Contas e publicações sintéticas.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}

async function postgres(): Promise<Opened> {
  const name = 'posts_' + randomBytes(6).toString('hex');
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

async function person(db: Database, name: string, discoverable = false) {
  const { rows: [row] } = await db.query<{ id: string; username: string; public_code: string }>(
    `INSERT INTO account (name, email, password, discoverable) VALUES ($1,$2,'fixture',$3) RETURNING id, username, public_code`,
    [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`, discoverable]);
  return { id: row.id, username: row.username, code: row.public_code, token: await createSession(db, row.id, 'totp') };
}
type Person = Awaited<ReturnType<typeof person>>;

const base = { topic: 'programacao', body: 'Olá, mundo' };
const publish = (db: Database, who: Person, body = 'Olá, mundo', extra: object = {}) => createPost(db, who.id, who.token, { ...base, body, ...extra });

async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => error instanceof PostError && error.status === status);
}

function env(name: string, value: string | undefined) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  return () => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; };
}

async function all(db: Database, viewer: string, tab: 'recentes' | 'seguindo' | 'salvos' = 'recentes') {
  const ids: string[] = [];
  let cursor = '';
  for (let pages = 0; pages < 20; pages++) {
    const result = await listPosts(db, viewer, tab, '', cursor);
    ids.push(...result.items.map(item => item.id));
    if (!result.next) break;
    cursor = result.next;
  }
  return ids;
}

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: 1018 cria tabelas vazias e restrições fechadas`, { skip }, async () => {
    const { db, close } = await open();
    try {
      for (const table of ['post', 'post_comment', 'post_like', 'post_save', 'account_follow', 'post_report', 'post_action', 'account_feed_suspension']) {
        assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0);
      }
      const a = await person(db, 'Ana');
      await assert.rejects(db.query("INSERT INTO post (author_id, topic, body) VALUES ($1,'futebol','x')", [a.id]));
      await assert.rejects(db.query("INSERT INTO post (author_id, topic, body, code, code_language) VALUES ($1,'ia','x','y','cobol')", [a.id]));
      await assert.rejects(db.query("INSERT INTO post (author_id, topic, body, code) VALUES ($1,'ia','x','y')", [a.id]));
      await assert.rejects(db.query('INSERT INTO account_follow (follower_id, followed_id) VALUES ($1,$1)', [a.id]));
      await rejects(publish(db, a, ''), 400);
      await rejects(publish(db, a, 'x'.repeat(2001)), 400);
      await publish(db, a, 'x'.repeat(2000));
      await publish(db, a, 'a.com b.dev https://c.io/x www.d.net');
      await rejects(publish(db, a, 'a.com b.dev https://c.io/x www.d.net e.org'), 400);
      await rejects(publish(db, a, 'hxxp://a hxxp://b exemplo[.]com exemplo (dot) com ｗｗｗ.x.com'), 400);
      await assert.rejects(db.query("INSERT INTO post (author_id, topic, body) VALUES ($1,'ia',$2)", [a.id, 'x'.repeat(2001)]));
      await rejects(createPost(db, a.id, a.token, { topic: 'astrologia', body: 'x' }), 400);
      await rejects(createPost(db, a.id, a.token, { ...base, code: 'let a', language: 'cobol' }), 400);
      await rejects(createPost(db, a.id, a.token, { ...base, code: 'x'.repeat(8001), language: 'rust' }), 400);
      await rejects(createPost(db, a.id, 'x'.repeat(43), base), 403);
      await createPost(db, a.id, a.token, { ...base, body: 'x'.repeat(2000), code: 'x'.repeat(8000), language: 'rust' });
    } finally {
      await close();
    }
  });

  test(`${label}: conteúdo fica como texto e o bloco de código é guardado sem alteração`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const snippet = '<script>alert(1)</script></code></pre>\n\tif (a < b && "x") {}';
      const id = await createPost(db, a.id, a.token, { topic: 'ia', body: '<img src=x onerror=alert(1)>', code: snippet, language: 'html' });
      const found = (await getPost(db, a.id, id))!;
      assert.equal(found.post.body, '<img src=x onerror=alert(1)>');
      assert.equal(found.post.code, snippet);
      assert.equal(found.post.code_language, 'html');
      assert.equal(await getPost(db, a.id, '999999'), undefined);
      assert.equal(await getPost(db, a.id, '1; DROP TABLE post'), undefined);
    } finally {
      await close();
    }
  });

  test(`${label}: cursor estável com publicações chegando e empates de horário`, { skip }, async () => {
    const restore = env('TALKBYTE_FEED_POSTS_PER_HOUR', '200');
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const b = await person(db, 'Beto');
      for (let index = 0; index < 30; index++) await publish(db, a, `p${index}`);
      // Vinte publicações com o mesmo created_at: só o id desempata.
      await db.query(`INSERT INTO post (author_id, topic, body, created_at)
        SELECT $1, 'ia', 'empate ' || n, TIMESTAMPTZ '2020-01-01 00:00:00.123456+00' FROM generate_series(1, 45) n`, [a.id]);
      const first = await listPosts(db, b.id, 'recentes');
      assert.equal(first.items.length, 20);
      assert(first.next);
      const arrivals: string[] = [];
      for (let index = 0; index < 5; index++) arrivals.push(await publish(db, a, `nova ${index}`));
      const seen = first.items.map(item => item.id);
      let cursor: string | null = first.next;
      while (cursor) {
        const next = await listPosts(db, b.id, 'recentes', '', cursor);
        seen.push(...next.items.map(item => item.id));
        cursor = next.next;
      }
      assert.equal(new Set(seen).size, seen.length, 'sem duplicatas');
      assert.equal(seen.length, 75, 'sem faltas');
      for (const id of arrivals) assert(!seen.includes(id), 'chegadas ficam acima da primeira página');
      const fresh = await listPosts(db, b.id, 'recentes');
      assert.deepEqual(fresh.items.slice(0, 5).map(item => item.id), [...arrivals].reverse());
      assert.deepEqual((await listPosts(db, b.id, 'recentes', '', 'lixo')).items, []);
      assert.deepEqual((await listPosts(db, b.id, 'recentes', '', "2030-01-01T00:00:00.000000_1' OR 1=1")).items, []);
      // Uma publicação apagada no meio some das listas sem quebrar a ordem.
      await removePost(db, a.id, a.token, seen[3]);
      assert(!(await all(db, b.id)).includes(seen[3]));
    } finally {
      await close();
      restore();
    }
  });

  test(`${label}: tópicos, seguir, deixar de seguir e salvos privados`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana', true);
      const b = await person(db, 'Beto');
      const c = await person(db, 'Caio');
      const hidden = await person(db, 'Oculta', false);
      const ia = await createPost(db, a.id, a.token, { topic: 'ia', body: 'sobre ia' });
      const vagas = await createPost(db, c.id, c.token, { topic: 'vagas', body: 'vaga dev' });
      assert.deepEqual((await listPosts(db, b.id, 'topicos', 'ia')).items.map(item => item.id), [ia]);
      assert.deepEqual((await listPosts(db, b.id, 'topicos', 'inexistente')).items, []);
      assert.deepEqual((await listPosts(db, b.id, 'topicos')).items.map(item => item.id), [vagas, ia]);

      assert.deepEqual((await listPosts(db, b.id, 'seguindo')).items, []);
      await setFollow(db, b.id, b.token, { who: a.code.toLowerCase() }, true);
      await setFollow(db, b.id, b.token, { who: '@' + a.username }, true);
      assert.deepEqual((await listFollowing(db, b.id)).map(item => item.name), ['Ana']);
      assert.deepEqual((await listPosts(db, b.id, 'seguindo')).items.map(item => item.id), [ia]);
      await rejects(setFollow(db, b.id, b.token, { who: hidden.code }, true), 404);
      await rejects(setFollow(db, b.id, b.token, { id: b.id }, true), 400);
      await rejects(setFollow(db, b.id, b.token, { who: 'x' }, true), 400);
      await rejects(setFollow(db, b.id, 'x'.repeat(43), { id: a.id }, true), 403);
      await setFollow(db, b.id, b.token, { id: a.id }, false);
      await setFollow(db, b.id, b.token, { id: a.id }, false);
      assert.deepEqual(await listFollowing(db, b.id), []);

      await setSave(db, b.id, b.token, ia, true);
      await setSave(db, b.id, b.token, ia, true);
      assert.deepEqual(await all(db, b.id, 'salvos'), [ia]);
      assert.deepEqual(await all(db, a.id, 'salvos'), [], 'salvos são privados');
      assert.equal((await getPost(db, a.id, ia))!.post.saved, false);
      await rejects(setSave(db, b.id, b.token, '99999', true), 404);
      await setSave(db, b.id, b.token, ia, false);
      assert.deepEqual(await all(db, b.id, 'salvos'), []);
    } finally {
      await close();
    }
  });

  test(`${label}: curtir duas vezes é idempotente e comentários têm um nível de resposta`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const b = await person(db, 'Beto');
      const post = await publish(db, a);
      await Promise.all([setLike(db, b.id, b.token, post, true), setLike(db, b.id, b.token, post, true), setLike(db, a.id, a.token, post, true)]);
      assert.equal((await getPost(db, b.id, post))!.post.likes, 2);
      await setLike(db, b.id, b.token, post, false);
      await setLike(db, b.id, b.token, post, false);
      assert.equal((await getPost(db, b.id, post))!.post.likes, 1);
      await rejects(setLike(db, b.id, b.token, '404404', true), 404);

      const root = await addComment(db, b.id, b.token, post, '<b>primeiro</b>');
      const reply = await addComment(db, a.id, a.token, post, 'resposta', root);
      await rejects(addComment(db, b.id, b.token, post, 'neta', reply), 404);
      await rejects(addComment(db, b.id, b.token, post, 'vazio'.repeat(500)), 400);
      await rejects(addComment(db, b.id, b.token, post, '  '), 400);
      const other = await publish(db, a, 'outra');
      await rejects(addComment(db, b.id, b.token, other, 'pai de outra publicação', root), 404);
      let thread = (await getPost(db, b.id, post))!;
      assert.equal(thread.post.comments, 2);
      assert.deepEqual(thread.comments.map(item => [item.id, item.parent_id, item.body]), [[root, null, '<b>primeiro</b>'], [reply, root, 'resposta']]);
      // Apagar o comentário-raiz mantém um marcador por causa da resposta; só o autor ou moderação apaga.
      await rejects(removeComment(db, a.id, a.token, root), 404);
      await removeComment(db, b.id, b.token, root);
      thread = (await getPost(db, b.id, post))!;
      assert.deepEqual(thread.comments.map(item => [item.removed, item.body]), [[true, null], [false, 'resposta']]);
      await removeComment(db, a.id, a.token, reply);
      assert.deepEqual((await getPost(db, b.id, post))!.comments, []);
      // Apagar a publicação tira ela de todas as listas e impede novas interações.
      await removePost(db, a.id, a.token, post);
      assert.equal(await getPost(db, b.id, post), undefined);
      await rejects(addComment(db, b.id, b.token, post, 'tarde'), 404);
      await rejects(setLike(db, b.id, b.token, post, true), 404);
      assert.equal((await db.query<{ body: string | null }>('SELECT body FROM post WHERE id=$1::bigint', [post])).rows[0].body, null);
    } finally {
      await close();
    }
  });

  test(`${label}: só o autor apaga, e moderação só existe para contas configuradas`, { skip }, async () => {
    const restore = env('TALKBYTE_FEED_MODERATORS', undefined);
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const b = await person(db, 'Beto');
      const post = await publish(db, a);
      await rejects(removePost(db, b.id, b.token, post), 404);
      await rejects(removePost(db, a.id, 'x'.repeat(43), post), 403);
      assert.equal(await moderationQueue(db, b.id, b.token), undefined);
      process.env.TALKBYTE_FEED_MODERATORS = `lixo, ${b.id.toUpperCase()}`;
      await enableFactor(db, b.id);
      assert.deepEqual((await moderationQueue(db, b.id, b.token))!.reports, []);
      await removePost(db, b.id, b.token, post);
      assert.equal(await getPost(db, a.id, post), undefined);
      await rejects(removePost(db, a.id, a.token, post), 404);
      const actions = (await moderationQueue(db, b.id, b.token))!.actions;
      assert.deepEqual(actions.map(item => item.action), ['remove']);
    } finally {
      await close();
      restore();
    }
  });

  test(`${label}: denúncia sigilosa, decisão única e suspensão`, { skip }, async () => {
    const restore = env('TALKBYTE_FEED_MODERATORS', undefined);
    const { db, close } = await open();
    try {
      const author = await person(db, 'Autora');
      const reporter = await person(db, 'Denunciante');
      const other = await person(db, 'Outro');
      const mod = await person(db, 'Moderador');
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      const post = await publish(db, author, 'conteúdo ofensivo');
      await rejects(reportPost(db, author.id, author.token, post, 'spam'), 400);
      await rejects(reportPost(db, reporter.id, reporter.token, post, 'inventado'), 400);
      await rejects(reportPost(db, reporter.id, reporter.token, '9999', 'spam'), 404);
      await reportPost(db, reporter.id, reporter.token, post, 'abuse');
      await reportPost(db, reporter.id, reporter.token, post, 'abuse');
      await reportPost(db, other.id, other.token, post, 'spam');
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM post_report WHERE reporter_id=$1', [reporter.id])).rows[0].n, 1);
      const queue = (await moderationQueue(db, mod.id, mod.token))!;
      assert.equal(queue.reports.length, 2);
      assert(!JSON.stringify(queue).includes(reporter.id) && !JSON.stringify(queue).includes('Denunciante'), 'denunciante nunca exposto');
      assert.equal(await moderationQueue(db, reporter.id, reporter.token), undefined);
      assert.deepEqual((await myReports(db, reporter.id)).map(item => item.state), ['open']);
      const [first, second] = queue.reports;

      await rejects(decideReport(db, reporter.id, reporter.token, first.id, 'remove', 1), 403);
      await rejects(decideReport(db, mod.id, mod.token, first.id, 'banir', 1), 400);
      await rejects(decideReport(db, mod.id, mod.token, first.id, 'suspend', 0), 400);
      await rejects(decideReport(db, mod.id, 'x'.repeat(43), first.id, 'remove', 1), 403);
      // Duas decisões simultâneas: só uma vence.
      const race = await Promise.allSettled([
        decideReport(db, mod.id, mod.token, first.id, 'suspend', 2), decideReport(db, mod.id, mod.token, first.id, 'dismiss', 1)
      ]);
      assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
      const lost = race.find(item => item.status === 'rejected') as PromiseRejectedResult;
      assert.equal(lost.reason.status, 409);
      await rejects(decideReport(db, mod.id, mod.token, first.id, 'remove', 1), 409);
      const decided = (await db.query<{ state: string }>('SELECT state FROM post_report WHERE id=$1', [first.id])).rows[0].state;
      // Se a decisão vencedora tirou a publicação, a outra denúncia aberta fecha junto.
      if (decided === 'actioned') {
        assert.equal((await db.query<{ state: string }>('SELECT state FROM post_report WHERE id=$1', [second.id])).rows[0].state, 'actioned');
        assert.equal(await getPost(db, other.id, post), undefined);
        assert((await suspensionOf(db, author.id)) !== null);
      }
      assert.deepEqual((await myReports(db, reporter.id)).map(item => item.state), [decided]);
    } finally {
      await close();
      restore();
    }
  });

  test(`${label}: conta suspensa não publica, comenta ou curte, e some para os outros`, { skip }, async () => {
    const restore = env('TALKBYTE_FEED_MODERATORS', undefined);
    const { db, close } = await open();
    try {
      const bad = await person(db, 'Suspensa');
      const reader = await person(db, 'Leitor');
      const mod = await person(db, 'Moderador');
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      const good = await publish(db, reader, 'boa');
      const own = await publish(db, bad, 'antes');
      const own2 = await publish(db, bad, 'também antes');
      const comment = await addComment(db, bad.id, bad.token, good, 'comentário antigo');
      await reportPost(db, reader.id, reader.token, own, 'spam');
      const [report] = (await moderationQueue(db, mod.id, mod.token))!.reports;
      await decideReport(db, mod.id, mod.token, report.id, 'suspend', 24);
      const until = (await suspensionOf(db, bad.id))!;
      assert(until.getTime() > Date.now() + 23 * 3600_000);
      await rejects(publish(db, bad, 'de novo'), 403);
      await rejects(addComment(db, bad.id, bad.token, good, 'x'), 403);
      await rejects(setLike(db, bad.id, bad.token, good, true), 403);
      assert.equal(await getPost(db, reader.id, own2), undefined, 'some para os outros');
      assert(!(await all(db, reader.id)).includes(own2));
      assert.deepEqual((await getPost(db, reader.id, good))!.comments, [], 'comentários também somem');
      assert(await getPost(db, bad.id, own2), 'a própria pessoa ainda lê');
      await removePost(db, bad.id, bad.token, own2);
      // Suspensão vencida volta ao normal e não é apagada à força.
      await db.query("UPDATE account_feed_suspension SET until=clock_timestamp() - interval '1 second' WHERE account_id=$1", [bad.id]);
      assert.equal(await suspensionOf(db, bad.id), null);
      assert(await getPost(db, reader.id, good));
      assert.equal((await getPost(db, reader.id, good))!.comments[0].id, comment);
      await publish(db, bad, 'voltei');
      // Moderação não é suspensa por esse caminho.
      const modPost = await publish(db, mod, 'da moderação');
      await reportPost(db, reader.id, reader.token, modPost, 'spam');
      assert.deepEqual((await moderationQueue(db, mod.id, mod.token))!.reports, [], 'caso contra o próprio moderador não aparece');
    } finally {
      await close();
      restore();
    }
  });

  test(`${label}: limite por hora concorrente conta também os removidos`, { skip }, async () => {
    const restorePosts = env('TALKBYTE_FEED_POSTS_PER_HOUR', '3');
    const restoreComments = env('TALKBYTE_FEED_COMMENTS_PER_HOUR', '2');
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const b = await person(db, 'Beto');
      const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => publish(db, a, `rajada ${index}`)));
      const ok = results.filter(item => item.status === 'fulfilled');
      assert.equal(ok.length, 3);
      for (const item of results) {
        if (item.status === 'rejected') {
          assert(item.reason instanceof PostError && item.reason.status === 429);
          assert(item.reason.retryAfter! >= 1 && item.reason.retryAfter! <= 3600);
        }
      }
      // Apagar não devolve a cota.
      await removePost(db, a.id, a.token, (ok[0] as PromiseFulfilledResult<string>).value);
      await rejects(publish(db, a, 'mais uma'), 429);
      // Outra conta não é afetada.
      const post = await publish(db, b, 'minha');
      const commentResults = await Promise.allSettled(Array.from({ length: 6 }, (_, index) => addComment(db, a.id, a.token, post, `c${index}`)));
      assert.equal(commentResults.filter(item => item.status === 'fulfilled').length, 2);
      assert.equal(commentResults.filter(item => item.status === 'rejected' && (item.reason as PostError).status === 429).length, 4);
      // Depois de uma hora a janela libera.
      await db.query("UPDATE post SET created_at = created_at - interval '2 hours' WHERE author_id=$1", [a.id]);
      await publish(db, a, 'liberada');
    } finally {
      await close();
      restorePosts();
      restoreComments();
    }
  });

  test(`${label}: bloqueio esconde as publicações e os comentários de quem foi bloqueado`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const b = await person(db, 'Beto');
      const c = await person(db, 'Caio');
      const community = await db.query<{ id: string }>(`INSERT INTO community (slug, name, topic, language, locale, visibility, owner_id)
        VALUES ('x-y','Comunidade','t','l','p','public',$1) RETURNING id`, [a.id]);
      await db.query("INSERT INTO community_member (community_id, account_id, state) VALUES ($1,$2,'active'),($1,$3,'active')", [community.rows[0].id, a.id, b.id]);
      const post = await publish(db, b, 'do Beto');
      const mine = await publish(db, c, 'do Caio');
      await addComment(db, b.id, b.token, mine, 'comentário do Beto');
      await setFollow(db, a.id, a.token, { id: b.id }, true);
      assert.equal((await listPosts(db, a.id, 'seguindo')).items.length, 1);
      await setBlock(db, a.id, a.token, b.id, true);
      assert.equal(await getPost(db, a.id, post), undefined);
      assert.deepEqual((await all(db, a.id)), [mine]);
      assert.deepEqual((await listPosts(db, a.id, 'seguindo')).items, []);
      assert.deepEqual((await getPost(db, a.id, mine))!.comments, []);
      await rejects(setLike(db, a.id, a.token, post, true), 404);
      await rejects(setFollow(db, a.id, a.token, { id: b.id }, true), 404);
      // O bloqueio é pessoal: o Beto e o Caio continuam vendo tudo.
      assert.equal((await all(db, c.id)).length, 2);
      assert(await getPost(db, b.id, post));
      await setBlock(db, a.id, a.token, b.id, false);
      assert(await getPost(db, a.id, post));
    } finally {
      await close();
    }
  });

  test(`${label}: Feed próprio e leitor RSS não se misturam`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const a = await person(db, 'Ana');
      const post = await publish(db, a, 'publicação própria');
      await db.query("INSERT INTO feed_entry (account_id, url, title) VALUES ($1,'https://example.test/rss','Item de RSS')", [a.id]);
      const rss = await listFeed(db, a.id, { query: '', category: '', favorite: false, page: 1 });
      assert(JSON.stringify(rss).includes('Item de RSS'));
      assert(!JSON.stringify(rss).includes('publicação própria'));
      const own = await listPosts(db, a.id, 'recentes');
      assert.deepEqual(own.items.map(item => item.id), [post]);
      assert(!JSON.stringify(own).includes('Item de RSS'));
      const { rows } = await db.query<{ table_name: string }>(`SELECT table_name FROM information_schema.columns
        WHERE table_schema='public' AND table_name LIKE 'feed\\_%' AND table_name <> 'feed_notification' AND column_name IN ('topic','code','post_id')`);
      assert.deepEqual(rows, []);
    } finally {
      await close();
    }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
