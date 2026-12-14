import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { PostError, createPost, setFollow } from '../apps/web/src/posts.ts';
import { getDevProfile, listAuthorPosts, saveDevProfile } from '../apps/web/src/devprofile.ts';

// Contas sintéticas. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
const pglite = async (): Promise<Opened> => { const db = await openDatabase(); return { db, close: () => db.close() }; };
async function postgres(): Promise<Opened> {
  const name = 'devprofile_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
async function person(db: Database, name: string, discoverable = true) {
  const { rows: [row] } = await db.query<{ id: string; username: string }>(
    `INSERT INTO account (name, email, password, discoverable) VALUES ($1,$2,'fixture',$3) RETURNING id, username`,
    [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`, discoverable]);
  return { id: row.id, username: row.username, token: await createSession(db, row.id) };
}
type Person = Awaited<ReturnType<typeof person>>;
const input = { headline: 'Dev de backend', bio: 'Gosto de Rust e SQL.', languages: ['rust', 'sql'] };
const save = (db: Database, who: Person, value: Partial<Record<string, unknown>> = {}) =>
  saveDevProfile(db, who.id, who.token, { ...input, ...value } as Parameters<typeof saveDevProfile>[3]);
const rejects = (promise: Promise<unknown>, status: number) =>
  assert.rejects(promise, (error: unknown) => error instanceof PostError && error.status === status);

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: valida e normaliza o perfil`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      await save(db, ana, { headline: '  Dev  ', bio: 'linha 1\r\nlinha 2\u0007', languages: ['rust', 'rust', 'sql'] });
      const view = await getDevProfile(db, ana.id, ana.username);
      assert.equal(view?.headline, 'Dev');
      assert.equal(view?.bio, 'linha 1\nlinha 2');
      assert.deepEqual(view?.languages, ['rust', 'sql']);
      await rejects(save(db, ana, { bio: 'x'.repeat(281) }), 400);
      await rejects(save(db, ana, { headline: 'x'.repeat(61) }), 400);
      await rejects(save(db, ana, { languages: ['rust', 'go', 'c', 'sql', 'bash', 'json'] }), 400);
      await rejects(save(db, ana, { languages: ['cobol'] }), 400);
      await rejects(save(db, ana, { languages: 'rust' }), 400);
      for (const bio of ['veja https://exemplo.test', 'veja exemplo.com/x', 'escreva ana@example.test', 'ligue 11 91234 5678', 'que merda']) {
        await rejects(save(db, ana, { bio }), 400);
      }
      await rejects(save(db, ana, { headline: 'fuck yeah' }), 400);
      assert.equal((await getDevProfile(db, ana.id, ana.username))?.bio, 'linha 1\nlinha 2', 'falha não altera o salvo');
    } finally { await close(); }
  });

  test(`${label}: sessão inválida não grava`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      await rejects(saveDevProfile(db, ana.id, 'token-falso', input), 403);
      const { rows } = await db.query('SELECT 1 FROM dev_profile');
      assert.equal(rows.length, 0);
    } finally { await close(); }
  });

  test(`${label}: privacidade, bloqueio e suspensão`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const oculta = await person(db, 'Oculta', false);
      await save(db, ana); await save(db, oculta);
      assert.ok(await getDevProfile(db, bia.id, ana.username));
      assert.ok(await getDevProfile(db, oculta.id, oculta.username), 'o próprio perfil sempre aparece');
      assert.equal(await getDevProfile(db, bia.id, oculta.username), null, 'sem consentimento: indisponível');
      assert.equal(await getDevProfile(db, bia.id, 'nao-existe'), null);
      assert.equal(await getDevProfile(db, bia.id, "x'; drop table account;--"), null);
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [bia.id, ana.id]);
      assert.equal(await getDevProfile(db, bia.id, ana.username), null, 'quem bloqueou não vê');
      assert.equal(await getDevProfile(db, ana.id, bia.username), null, 'quem foi bloqueado também não vê');
      await db.query('DELETE FROM account_block');
      assert.ok(await getDevProfile(db, bia.id, ana.username));
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [ana.id, bia.id]);
      assert.equal(await getDevProfile(db, bia.id, ana.username), null, 'quem foi bloqueado também não vê');
      await db.query('DELETE FROM account_block');
      await db.query("INSERT INTO account_feed_suspension (account_id, until, created_by) VALUES ($1, now() + interval '1 day', $2)", [ana.id, bia.id]);
      assert.equal(await getDevProfile(db, bia.id, ana.username), null, 'suspenso some para os outros');
      assert.ok(await getDevProfile(db, ana.id, ana.username), 'suspenso ainda vê o seu');
    } finally { await close(); }
  });

  test(`${label}: contagens, seguir e publicações do autor`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      const bia = await person(db, 'Bia');
      const caio = await person(db, 'Caio');
      process.env.TALKBYTE_FEED_POSTS_PER_HOUR = '100';
      for (let i = 0; i < 23; i++) await createPost(db, ana.id, ana.token, { topic: 'ia', body: `post ${i}` });
      await createPost(db, bia.id, bia.token, { topic: 'ia', body: 'da Bia' });
      await setFollow(db, bia.id, bia.token, { id: ana.id }, true);
      await setFollow(db, caio.id, caio.token, { who: ana.username }, true);
      await setFollow(db, ana.id, ana.token, { id: bia.id }, true);
      const view = await getDevProfile(db, bia.id, ana.username);
      assert.equal(view?.followers, 2);
      assert.equal(view?.following, 1);
      assert.equal(view?.is_following, true);
      assert.equal(view?.is_self, false);
      assert.equal((await getDevProfile(db, ana.id, ana.username))?.is_self, true);
      const first = await listAuthorPosts(db, bia.id, ana.id);
      assert.equal(first.items.length, 20);
      assert.ok(first.next);
      assert.ok(first.items.every(item => item.author_id === ana.id));
      const second = await listAuthorPosts(db, bia.id, ana.id, first.next!);
      assert.equal(second.items.length, 3);
      assert.equal(second.next, null);
      assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 23);
      assert.deepEqual((await listAuthorPosts(db, bia.id, ana.id, 'lixo')).items, []);
      await db.query("INSERT INTO account_feed_suspension (account_id, until, created_by) VALUES ($1, now() + interval '1 day', $2)", [ana.id, caio.id]);
      assert.equal((await listAuthorPosts(db, bia.id, ana.id)).items.length, 0);
      assert.equal((await listAuthorPosts(db, ana.id, ana.id)).items.length, 20);
      delete process.env.TALKBYTE_FEED_POSTS_PER_HOUR;
    } finally { await close(); }
  });

  test(`${label}: conta apagada leva o perfil junto`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const ana = await person(db, 'Ana');
      await save(db, ana);
      await db.query('DELETE FROM account WHERE id=$1', [ana.id]);
      assert.equal((await db.query('SELECT 1 FROM dev_profile')).rows.length, 0);
    } finally { await close(); }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
