import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { createSession } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { saveDevProfile } from '../apps/web/src/devprofile.ts';
import { PostError, suspensionOf } from '../apps/web/src/posts.ts';
import { decideProfileReport, reportProfile } from '../apps/web/src/profile-reports.ts';
import { appealNotice, appealQueue, decideAppeal, listNotices } from '../apps/web/src/profile-appeals.ts';
import { enableFactor } from './lifecycle-seed.ts';

// Contas sintéticas. Denúncia de perfil de dev.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };

async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'profapp_' + randomBytes(6).toString('hex');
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

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  const withMod = async (run: (db: Database, mod: Person) => Promise<void>) => {
    const { db, close } = await open();
    const restore = process.env.TALKBYTE_FEED_MODERATORS;
    try {
      const mod = await person(db, 'Moda');
      process.env.TALKBYTE_FEED_MODERATORS = mod.id;
      await enableFactor(db, mod.id);
      await run(db, mod);
    } finally {
      if (restore === undefined) delete process.env.TALKBYTE_FEED_MODERATORS; else process.env.TALKBYTE_FEED_MODERATORS = restore;
      await close();
    }
  };
  const decide = async (db: Database, mod: Person, alvo: Person, reporter: Person, decision: string, hours = 0) => {
    await reportProfile(db, reporter.id, reporter.token, alvo.username, 'harassment');
    const { rows: [row] } = await db.query<{ id: string }>("SELECT id FROM profile_report WHERE state='open' AND target_id=$1", [alvo.id]);
    await decideProfileReport(db, mod.id, mod.token, row.id, decision, hours);
  };

  test(`${label}: aviso só nasce de limpar ou suspender, sem revelar quem denunciou`, { skip }, async () => withMod(async (db, mod) => {
    const alvo = await person(db, 'Alvo');
    const ana = await person(db, 'Ana');
    await profile(db, alvo, 'Titulo ruim', 'Bio ruim');
    await decide(db, mod, alvo, ana, 'dismiss');
    assert.deepEqual(await listNotices(db, alvo.id), []);
    await decide(db, mod, alvo, ana, 'suspend', 3);
    const notices = await listNotices(db, alvo.id);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].decision, 'suspend');
    assert.equal(notices[0].reason, 'harassment');
    assert.equal(notices[0].headline_before, 'Titulo ruim');
    assert.equal(notices[0].can_appeal, true);
    assert((notices[0].suspended_until as Date).getTime() > Date.now());
    assert.equal(JSON.stringify(notices).includes('Ana'), false);
    assert.deepEqual(await listNotices(db, ana.id), []);
  }));

  test(`${label}: recurso valida texto, dono, prazo e um por aviso`, { skip }, async () => withMod(async (db, mod) => {
    const alvo = await person(db, 'Alvo');
    const ana = await person(db, 'Ana');
    await profile(db, alvo);
    await decide(db, mod, alvo, ana, 'clear');
    const [notice] = await listNotices(db, alvo.id);
    await rejects(appealNotice(db, alvo.id, 'x'.repeat(43), notice.id, 'Peço revisão por favor'), 403);
    await rejects(appealNotice(db, alvo.id, alvo.token, 'nao-uuid', 'Peço revisão por favor'), 404);
    await rejects(appealNotice(db, ana.id, ana.token, notice.id, 'Peço revisão por favor'), 404);
    await rejects(appealNotice(db, alvo.id, alvo.token, notice.id, 'curto'), 400);
    await rejects(appealNotice(db, alvo.id, alvo.token, notice.id, 'x'.repeat(501)), 400);
    await rejects(appealNotice(db, alvo.id, alvo.token, notice.id, '\u202E\u200F         \n'), 400);
    await appealNotice(db, alvo.id, alvo.token, notice.id, 'Era uma <b>piada</b>\u202E interna do time.');
    const { rows: [saved] } = await db.query<{ appeal_text: string; appeal_state: string }>('SELECT appeal_text, appeal_state FROM profile_notice');
    assert.deepEqual({ ...saved }, { appeal_text: 'Era uma <b>piada</b> interna do time.', appeal_state: 'open' });
    await rejects(appealNotice(db, alvo.id, alvo.token, notice.id, 'Segundo recurso do mesmo aviso'), 409);
    // Prazo: aviso antigo não aceita recurso.
    await db.query("UPDATE profile_notice SET appeal_state='none', appeal_text='', appealed_at=NULL, created_at = now() - interval '15 days'");
    assert.equal((await listNotices(db, alvo.id))[0].can_appeal, false);
    await rejects(appealNotice(db, alvo.id, alvo.token, notice.id, 'Fora do prazo, mas tento mesmo'), 409);
    // Corrida: dois recursos simultâneos, só um entra.
    await db.query("UPDATE profile_notice SET created_at = now()");
    const race = await Promise.allSettled([
      appealNotice(db, alvo.id, alvo.token, notice.id, 'Primeira tentativa em corrida'), appealNotice(db, alvo.id, alvo.token, notice.id, 'Segunda tentativa em corrida')]);
    assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
  }));

  test(`${label}: moderação mantém ou aceita o recurso (texto e suspensão voltam só quando seguro)`, { skip }, async () => withMod(async (db, mod) => {
    const alvo = await person(db, 'Alvo');
    const ana = await person(db, 'Ana');
    await profile(db, alvo, 'Meu titulo', 'Minha bio');
    await decide(db, mod, alvo, ana, 'suspend', 24);
    const [notice] = await listNotices(db, alvo.id);
    // Sem recurso aberto não há o que decidir; só moderação decide.
    await rejects(decideAppeal(db, mod.id, mod.token, notice.id, 'accept'), 409);
    await appealNotice(db, alvo.id, alvo.token, notice.id, 'Isso foi um engano da denúncia.');
    assert.equal(await appealQueue(db, ana.id, ana.token), undefined);
    assert.equal(await appealQueue(db, alvo.id, alvo.token), undefined);
    const queue = (await appealQueue(db, mod.id, mod.token))!;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].username, alvo.username);
    assert.equal(JSON.stringify(queue).includes('Ana'), false);
    await rejects(decideAppeal(db, ana.id, ana.token, notice.id, 'accept'), 403);
    await rejects(decideAppeal(db, alvo.id, alvo.token, notice.id, 'accept'), 403);
    await rejects(decideAppeal(db, mod.id, mod.token, notice.id, 'banir'), 400);
    await rejects(decideAppeal(db, mod.id, 'x'.repeat(43), notice.id, 'accept'), 403);
    // Manter: nada muda.
    await decideAppeal(db, mod.id, mod.token, notice.id, 'uphold');
    assert((await suspensionOf(db, alvo.id)) !== null);
    assert.equal((await listNotices(db, alvo.id))[0].appeal_state, 'upheld');
    await rejects(decideAppeal(db, mod.id, mod.token, notice.id, 'accept'), 409);

    // Aceitar: levanta a suspensão do aviso e devolve o texto, porque o perfil continua vazio.
    await db.query('DELETE FROM profile_notice');
    await db.query('DELETE FROM account_feed_suspension');
    await profile(db, alvo, 'Meu titulo', 'Minha bio');
    await decide(db, mod, alvo, ana, 'suspend', 24);
    const [second] = await listNotices(db, alvo.id);
    await appealNotice(db, alvo.id, alvo.token, second.id, 'Peço revisão, o texto era legítimo.');
    await decideAppeal(db, mod.id, mod.token, second.id, 'accept');
    assert.equal(await suspensionOf(db, alvo.id), null);
    const { rows: [back] } = await db.query<{ headline: string; bio: string; languages: string[] }>('SELECT headline, bio, languages FROM dev_profile WHERE account_id=$1', [alvo.id]);
    assert.deepEqual({ ...back }, { headline: 'Meu titulo', bio: 'Minha bio', languages: ['rust'] });
    assert.equal((await listNotices(db, alvo.id))[0].appeal_state, 'accepted');
    assert.deepEqual((await db.query<{ action: string }>("SELECT action FROM post_action WHERE action LIKE 'profile-appeal-%' ORDER BY id")).rows.map(row => row.action), ['profile-appeal-uphold', 'profile-appeal-accept']);

    // Aceitar não sobrescreve texto novo nem derruba suspensão mais nova de outra decisão.
    await db.query('DELETE FROM profile_notice');
    await decide(db, mod, alvo, ana, 'suspend', 24);
    const [third] = await listNotices(db, alvo.id);
    await appealNotice(db, alvo.id, alvo.token, third.id, 'Terceiro recurso, com texto novo.');
    await db.query("UPDATE dev_profile SET bio='Texto novo' WHERE account_id=$1", [alvo.id]);
    await db.query("UPDATE account_feed_suspension SET until = until + interval '1 hour' WHERE account_id=$1", [alvo.id]);
    await decideAppeal(db, mod.id, mod.token, third.id, 'accept');
    assert((await suspensionOf(db, alvo.id)) !== null);
    assert.equal((await db.query<{ bio: string }>('SELECT bio FROM dev_profile WHERE account_id=$1', [alvo.id])).rows[0].bio, 'Texto novo');
  }));

  test(`${label}: recurso do próprio moderador não aparece nem é decidido por ele; decisões simultâneas`, { skip }, async () => withMod(async (db, mod) => {
    const outra = await person(db, 'Outra');
    const ana = await person(db, 'Ana');
    process.env.TALKBYTE_FEED_MODERATORS = `${mod.id},${outra.id}`;
    await enableFactor(db, mod.id);
    await enableFactor(db, outra.id);
    await profile(db, outra);
    await decide(db, mod, outra, ana, 'clear');
    const [notice] = await listNotices(db, outra.id);
    await appealNotice(db, outra.id, outra.token, notice.id, 'Recurso da própria moderadora.');
    assert.equal((await appealQueue(db, outra.id, outra.token))!.length, 0);
    await rejects(decideAppeal(db, outra.id, outra.token, notice.id, 'accept'), 409);
    const alvo = await person(db, 'Alvo');
    await profile(db, alvo);
    await decide(db, mod, alvo, ana, 'clear');
    const [mine] = await listNotices(db, alvo.id);
    await appealNotice(db, alvo.id, alvo.token, mine.id, 'Recurso em corrida de decisão.');
    const race = await Promise.allSettled([decideAppeal(db, mod.id, mod.token, mine.id, 'accept'), decideAppeal(db, outra.id, outra.token, mine.id, 'uphold')]);
    assert.equal(race.filter(item => item.status === 'fulfilled').length, 1);
    assert.equal((race.find(item => item.status === 'rejected') as PromiseRejectedResult).reason.status, 409);
  }));
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
