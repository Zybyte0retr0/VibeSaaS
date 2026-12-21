import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { saveDevProfile } from '../apps/web/src/devprofile.ts';
import { PostError, suspensionOf } from '../apps/web/src/posts.ts';
import { decideProfileReport, profileQueue, reportProfile } from '../apps/web/src/profile-reports.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Contas sintéticas. Denúncia de perfil de dev.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'profrep_' + randomBytes(6).toString('hex');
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
async function person(db: Database, name: string, discoverable = true) {
  const { rows: [row] } = await db.query<{ id: string; username: string }>(
    `INSERT INTO account (name, email, password, discoverable) VALUES ($1,$2,'fixture',$3) RETURNING id, username`,
    [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`, discoverable]);
  return { id: row.id, username: row.username, token: await createSession(db, row.id, 'totp') };
}
type Person = Awaited<ReturnType<typeof person>>;
async function rejects(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) => error instanceof PostError && error.status === status);
}
const profile = (db: Database, who: Person, headline = 'Dev de testes', bio = 'Escrevo testes') =>
  saveDevProfile(db, who.id, who.token, { headline, bio, languages: ['rust'] });
const count = async (db: Database, sql: string, params: unknown[] = []) => (await db.query<{ n: number }>(sql, params)).rows[0].n;

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: denunciar perfil respeita visibilidade, bloqueio e limites`, { skip }, async () => {
    const { db, close } = await open();
    const restore = process.env.TALKBYTE_FEED_MODERATORS;
    try {
      const mod = await person(db, 'Moda');
      const alvo = await person(db, 'Alvo');
      const ana = await person(db, 'Ana');
      const oculto = await person(db, 'Oculto', false);
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      await profile(db, alvo, 'Titulo <b>', 'Bio original');
      assert.equal(await count(db, 'SELECT count(*)::int AS n FROM profile_report'), 0);

      await rejects(reportProfile(db, ana.id, 'x'.repeat(43), alvo.username, 'spam'), 403);
      await rejects(reportProfile(db, ana.id, ana.token, alvo.username, 'nenhum'), 400);
      await rejects(reportProfile(db, ana.id, ana.token, ana.username, 'spam'), 400);
      await rejects(reportProfile(db, ana.id, ana.token, 'nao-existe', 'spam'), 404);
      await rejects(reportProfile(db, ana.id, ana.token, "a'; DROP TABLE account;--", 'spam'), 404);
      await rejects(reportProfile(db, ana.id, ana.token, oculto.username, 'spam'), 404);

      await reportProfile(db, ana.id, ana.token, alvo.username, 'abuse');
      await reportProfile(db, ana.id, ana.token, alvo.username, 'spam'); // idempotente
      assert.equal(await count(db, "SELECT count(*)::int AS n FROM profile_report WHERE state='open'"), 1);
      const { rows: [saved] } = await db.query<{ headline_seen: string; bio_seen: string; reason: string }>('SELECT headline_seen, bio_seen, reason FROM profile_report');
      assert.deepEqual({ ...saved }, { headline_seen: 'Titulo <b>', bio_seen: 'Bio original', reason: 'abuse' });

      // Bloqueio em qualquer sentido torna o perfil indisponível.
      const beto = await person(db, 'Beto');
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [beto.id, alvo.id]);
      await rejects(reportProfile(db, beto.id, beto.token, alvo.username, 'spam'), 404);
      const caio = await person(db, 'Caio');
      await db.query('INSERT INTO account_block (blocker_id, blocked_id) VALUES ($1,$2)', [alvo.id, caio.id]);
      await rejects(reportProfile(db, caio.id, caio.token, alvo.username, 'spam'), 404);
      // Perfil suspenso do Feed some para os outros.
      const dani = await person(db, 'Dani');
      await db.query("INSERT INTO account_feed_suspension (account_id, until) VALUES ($1, now() + interval '1 hour')", [alvo.id]);
      await rejects(reportProfile(db, dani.id, dani.token, alvo.username, 'spam'), 404);
      await db.query('DELETE FROM account_feed_suspension');

      // Teto de 30 denúncias abertas por conta.
      const cheia = await person(db, 'Cheia');
      for (let i = 0; i < 30; i++) {
        const outra = await person(db, `Dev${i}`);
        await reportProfile(db, cheia.id, cheia.token, outra.username, 'other');
      }
      await rejects(reportProfile(db, cheia.id, cheia.token, alvo.username, 'other'), 429);
    } finally {
      if (restore === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = restore;
      await close();
    }
  });

  test(`${label}: fila e decisões da moderação`, { skip }, async () => {
    const { db, close } = await open();
    const restore = process.env.TALKBYTE_FEED_MODERATORS;
    try {
      const mod = await person(db, 'Moda');
      const alvo = await person(db, 'Alvo');
      const ana = await person(db, 'Ana');
      const beto = await person(db, 'Beto');
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      await profile(db, alvo, 'Ruim', 'Texto ruim');
      await reportProfile(db, ana.id, ana.token, alvo.username, 'harassment');
      await reportProfile(db, beto.id, beto.token, alvo.username, 'spam');
      const { rows: reports } = await db.query<{ id: string }>('SELECT id FROM profile_report ORDER BY created_at, id');

      // Só moderação vê e decide; quem denuncia não aparece; casos contra o próprio moderador ficam fora.
      assert.equal(await profileQueue(db, ana.id, ana.token), undefined);
      const queue = (await profileQueue(db, mod.id, mod.token))!;
      assert.equal(queue.length, 2);
      assert.equal(queue[0].target, 'Alvo');
      assert.equal(JSON.stringify(queue).includes('Ana'), false);
      await rejects(decideProfileReport(db, ana.id, ana.token, reports[0].id, 'clear', 1), 403);
      await rejects(decideProfileReport(db, mod.id, mod.token, reports[0].id, 'banir', 1), 400);
      await rejects(decideProfileReport(db, mod.id, mod.token, reports[0].id, 'suspend', 0), 400);
      await rejects(decideProfileReport(db, mod.id, mod.token, 'nao-e-uuid', 'clear', 1), 400);
      await rejects(decideProfileReport(db, mod.id, 'x'.repeat(43), reports[0].id, 'clear', 1), 403);

      // Arquivar não mexe no perfil.
      await decideProfileReport(db, mod.id, mod.token, reports[0].id, 'dismiss', 0);
      assert.equal((await db.query<{ bio: string }>('SELECT bio FROM dev_profile WHERE account_id=$1', [alvo.id])).rows[0].bio, 'Texto ruim');
      await rejects(decideProfileReport(db, mod.id, mod.token, reports[0].id, 'clear', 1), 409);

      // Limpar zera título, bio e linguagens e fecha as outras denúncias abertas do mesmo perfil.
      await decideProfileReport(db, mod.id, mod.token, reports[1].id, 'clear', 0);
      const { rows: [after] } = await db.query<{ headline: string; bio: string; languages: string[] }>('SELECT headline, bio, languages FROM dev_profile WHERE account_id=$1', [alvo.id]);
      assert.deepEqual({ ...after }, { headline: '', bio: '', languages: [] });
      assert.equal(await suspensionOf(db, alvo.id), null);
      assert.equal(await count(db, "SELECT count(*)::int AS n FROM profile_report WHERE state='open'"), 0);
      assert.deepEqual((await db.query<{ action: string }>("SELECT action FROM post_action WHERE action LIKE 'profile-%' ORDER BY id")).rows.map(row => row.action), ['profile-dismiss', 'profile-clear']);
      // Depois de limpo, o texto antigo não vira a fila: ela mostra o que foi visto na denúncia.
      assert.equal((await profileQueue(db, mod.id, mod.token))!.length, 0);

      // Suspender: limpa e suspende do Feed; moderadores e o próprio caso do moderador ficam de fora.
      await profile(db, alvo, 'Outra vez', 'Mais texto');
      await reportProfile(db, ana.id, ana.token, alvo.username, 'illegal');
      const { rows: [again] } = await db.query<{ id: string }>("SELECT id FROM profile_report WHERE state='open'");
      await decideProfileReport(db, mod.id, mod.token, again.id, 'suspend', 5);
      assert((await suspensionOf(db, alvo.id)) !== null);
      assert.equal((await db.query<{ headline: string }>('SELECT headline FROM dev_profile WHERE account_id=$1', [alvo.id])).rows[0].headline, '');

      const outroMod = await person(db, 'Outra');
      process.env.TALKBYTE_FEED_MODERATORS = `${mod.id},${outroMod.id}`;
      await enableFactor(db, mod.id);
      await enableFactor(db, outroMod.id);
      await profile(db, outroMod, 'Mod', 'Sou moderadora');
      await reportProfile(db, ana.id, ana.token, outroMod.username, 'other');
      const { rows: [onMod] } = await db.query<{ id: string }>("SELECT id FROM profile_report WHERE state='open'");
      await rejects(decideProfileReport(db, mod.id, mod.token, onMod.id, 'suspend', 1), 403);
      await decideProfileReport(db, mod.id, mod.token, onMod.id, 'clear', 0);
      // Contra si mesmo: nunca aparece nem decide.
      await reportProfile(db, ana.id, ana.token, mod.username, 'other');
      const { rows: [self] } = await db.query<{ id: string }>("SELECT id FROM profile_report WHERE state='open'");
      assert.equal((await profileQueue(db, mod.id, mod.token))!.length, 0);
      assert.equal((await profileQueue(db, mod.id, mod.token))!.some(item => item.id === self.id), false);
      await rejects(decideProfileReport(db, mod.id, mod.token, self.id, 'clear', 1), 409);
    } finally {
      if (restore === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = restore;
      await close();
    }
  });

  test(`${label}: decisões simultâneas e sessão revogada`, { skip }, async () => {
    const { db, close } = await open();
    const restore = process.env.TALKBYTE_FEED_MODERATORS;
    try {
      const mod = await person(db, 'Moda');
      const alvo = await person(db, 'Alvo');
      const ana = await person(db, 'Ana');
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      await profile(db, alvo);
      await reportProfile(db, ana.id, ana.token, alvo.username, 'spam');
      const { rows: [row] } = await db.query<{ id: string }>('SELECT id FROM profile_report');
      const race = await Promise.allSettled([
        decideProfileReport(db, mod.id, mod.token, row.id, 'suspend', 2), decideProfileReport(db, mod.id, mod.token, row.id, 'clear', 0)
      ]);
      assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
      assert.equal((race.find(item => item.status === 'rejected') as PromiseRejectedResult).reason.status, 409);
      // Sessão revogada impede denunciar.
      await db.query('DELETE FROM session WHERE account_id=$1', [ana.id]);
      await rejects(reportProfile(db, ana.id, ana.token, alvo.username, 'spam'), 403);
    } finally {
      if (restore === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = restore;
      await close();
    }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
