import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { Client } from 'pg';
import { createSession, hashToken } from '../apps/web/src/auth.ts';
import { openDatabase, type Database } from '../apps/web/src/database.ts';
import { openPostgres } from '../apps/web/src/postgres.ts';
import { LiveHub, type CommunityConn, type CommunityThreadConn } from '../apps/web/src/live-hub.ts';
import {
  CommunityError, createCommunity, createReply, createRoom, editReply, joinCommunity, listReplies, moderate, removeMessage, removeReply,
  replyCounts, sendCommunityMessage, setBlock, threadRoot
} from '../apps/web/src/communities.ts';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';

// Respostas em fio nas salas de comunidade (migração 1055). Contas e textos sintéticos. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'cthread_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
async function person(db: Database, name: string, ageMinutes = 120) {
  const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO account (name, email, password, registered_at)
    VALUES ($1, $2, 'fixture', clock_timestamp() - make_interval(mins => $3::int)) RETURNING id`,
  [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`, ageMinutes]);
  return { id: row.id, token: await createSession(db, row.id) };
}
const input = (name: string) => ({ name, description: 'Fios e respostas', topic: 'SI e AGI', language: 'geral', locale: 'português', visibility: 'public' });
async function status(promise: Promise<unknown>) {
  try { await promise; return 200; } catch (error) {
    if (error instanceof CommunityError) return error.status;
    throw error;
  }
}
class FakeResponse extends EventEmitter {
  destroyed = false; writableEnded = false; frames = '';
  write(chunk: string) { this.frames += chunk; return true; }
  end(chunk?: string) { if (chunk) this.frames += chunk; this.writableEnded = true; this.emit('close'); }
  get response() { return this as unknown as ServerResponse; }
  events(name: string) { return Array.from(this.frames.matchAll(new RegExp(`^event: ${name}\\ndata: (.*)$`, 'gm')), match => JSON.parse(match[1])); }
}

// Em PostgreSQL o NOTIFY também acorda o hub; para afirmar sobre o estado depois das escritas, espera dois ticks que COMEÇARAM depois delas.
async function settle(hub: LiveHub) {
  const target = hub.stats.ticks + 2;
  for (let attempt = 0; hub.stats.ticks < target && attempt < 500; attempt++) { await hub.run(); await new Promise(done => setTimeout(done, 10)); }
  assert(hub.stats.ticks >= target, 'o hub não completou os ticks de assentamento ' + JSON.stringify(hub.stats));
}

// Espera até a condição valer (rodando o hub), com prazo generoso, sem tempo fixo: sob carga o tick pode demorar, e uma falha real
// (evento que nunca chega) ainda reprova ao fim do prazo, com o estado do hub na mensagem.
async function eventually(hub: LiveHub, check: () => boolean, what: string, ms = 30_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    await hub.run();
    if (check()) return;
    if (Date.now() > deadline) assert.fail('prazo vencido esperando: ' + what + ' ' + JSON.stringify(hub.stats));
    await new Promise(done => setTimeout(done, 20));
  }
}

async function setup(db: Database) {
  const owner = await person(db, 'Dona');
  const mod = await person(db, 'Moda');
  const ana = await person(db, 'Ana');
  const beto = await person(db, 'Beto');
  const novo = await person(db, 'Novo', 5);
  const out = await person(db, 'Fora');
  const community = await createCommunity(db, owner.id, owner.token, input('Dev com SI'));
  for (const who of [mod, ana, beto, novo]) await joinCommunity(db, who.id, who.token, community);
  await moderate(db, owner.id, owner.token, community, mod.id, 'promote', {});
  const { rows: [room] } = await db.query<{ id: string }>("SELECT id FROM community_room WHERE community_id=$1 AND name='geral'", [community]);
  const message = await sendCommunityMessage(db, ana.id, ana.token, community, room.id, 'Alguém já testou agentes locais?');
  return { owner, mod, ana, beto, novo, out, community, room: room.id, message };
}

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: migração 1055 aditiva, resposta, contagem, edição e remoção`, { skip }, async () => {
    const { db, close } = await open();
    try {
      assert.equal((await db.query('SELECT 1 FROM talkbyte_migration WHERE version=1055')).rows.length, 1);
      const f = await setup(db);
      assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM community_reply')).rows[0].n, 0);
      const first = await createReply(db, f.beto.id, f.beto.token, f.community, f.room, f.message, '  Sim, com Ollama.  ');
      await createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'Obrigada!');
      assert.deepEqual((await listReplies(db, f.out.id, f.message)).map(item => item.body), ['Sim, com Ollama.', 'Obrigada!']);
      assert.equal((await replyCounts(db, [f.message])).get(f.message), 2);
      // Edição: só o autor; marca editada; 404 para os outros.
      assert.equal(await status(editReply(db, f.ana.id, f.ana.token, f.community, first, 'invadida')), 404);
      assert.equal(await status(editReply(db, f.out.id, f.out.token, f.community, first, 'invadida')), 404);
      const home = await editReply(db, f.beto.id, f.beto.token, f.community, first, 'Sim, com Ollama e llama.cpp.');
      assert.deepEqual(home, { room: f.room, message: f.message });
      const [edited] = await listReplies(db, f.ana.id, f.message);
      assert.equal(edited.body, 'Sim, com Ollama e llama.cpp.');
      assert.equal(edited.edited, true);
      // Remoção: a de outro membro sem hierarquia falha; o autor e o moderador conseguem; o texto some do banco.
      assert.equal(await status(removeReply(db, f.ana.id, f.ana.token, f.community, first)), 403);
      await removeReply(db, f.mod.id, f.mod.token, f.community, first);
      const { rows: [gone] } = await db.query<{ body: string | null; removed_by: string }>('SELECT body, removed_by FROM community_reply WHERE id=$1', [first]);
      assert.equal(gone.body, null);
      assert.equal(gone.removed_by, f.mod.id);
      assert.equal((await db.query("SELECT 1 FROM community_action WHERE action='delete-reply' AND actor_id=$1 AND target_id=$2", [f.mod.id, f.beto.id])).rows.length, 1);
      assert.equal(await status(editReply(db, f.beto.id, f.beto.token, f.community, first, 'volta')), 404);
      assert.equal((await replyCounts(db, [f.message])).get(f.message), 1);
      // Moderador não remove resposta de outro moderador nem do dono; o dono remove a do moderador.
      const byMod = await createReply(db, f.mod.id, f.mod.token, f.community, f.room, f.message, 'Aviso da moderação');
      const byOwner = await createReply(db, f.owner.id, f.owner.token, f.community, f.room, f.message, 'Aviso do dono');
      assert.equal(await status(removeReply(db, f.mod.id, f.mod.token, f.community, byOwner)), 403);
      await removeReply(db, f.owner.id, f.owner.token, f.community, byMod);
      await removeReply(db, f.ana.id, f.ana.token, f.community, (await listReplies(db, f.ana.id, f.message)).find(item => item.body === 'Obrigada!')!.id);
      // Entradas inválidas.
      assert.equal(await status(createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, '   ')), 400);
      assert.equal(await status(createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'x'.repeat(2001))), 400);
      assert.equal(await status(createReply(db, f.ana.id, f.ana.token, f.community, f.room, 'abc', 'oi')), 404);
    } finally { await close(); }
  });

  test(`${label}: moderação vale nas respostas (silêncio, expulsão, bloqueio, sala errada, mensagem removida)`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      // Fora da comunidade e em outra comunidade: indistinguível de ausência.
      assert.equal(await status(createReply(db, f.out.id, f.out.token, f.community, f.room, f.message, 'oi')), 404);
      const other = await createCommunity(db, f.out.id, f.out.token, input('Outra'));
      assert.equal(await status(createReply(db, f.out.id, f.out.token, other, f.room, f.message, 'oi')), 404);
      const second = await createRoom(db, f.owner.id, f.owner.token, f.community, 'agentes');
      assert.equal(await status(createReply(db, f.ana.id, f.ana.token, f.community, second, f.message, 'sala errada')), 404);
      assert.equal(await threadRoot(db, f.ana.id, f.community, second, f.message), undefined);
      // Conta nova não manda link; texto sem link passa.
      assert.equal(await status(createReply(db, f.novo.id, f.novo.token, f.community, f.room, f.message, 'veja https://exemplo.com')), 403);
      await createReply(db, f.novo.id, f.novo.token, f.community, f.room, f.message, 'sem link');
      // Silêncio: não responde nem edita, mas ainda remove a própria resposta.
      const mine = await createReply(db, f.beto.id, f.beto.token, f.community, f.room, f.message, 'antes do silêncio');
      await moderate(db, f.mod.id, f.mod.token, f.community, f.beto.id, 'mute', { minutes: 30 });
      assert.equal(await status(createReply(db, f.beto.id, f.beto.token, f.community, f.room, f.message, 'mudo')), 403);
      assert.equal(await status(editReply(db, f.beto.id, f.beto.token, f.community, mine, 'mudo')), 403);
      await removeReply(db, f.beto.id, f.beto.token, f.community, mine);
      // Bloqueio da pessoa que escreveu a mensagem-mãe: o fio some para quem bloqueou e volta ao desbloquear.
      await setBlock(db, f.mod.id, f.mod.token, f.ana.id, true);
      assert.equal(await threadRoot(db, f.mod.id, f.community, f.room, f.message), undefined);
      await setBlock(db, f.mod.id, f.mod.token, f.ana.id, false);
      assert.equal((await threadRoot(db, f.mod.id, f.community, f.room, f.message))?.id, f.message);
      // Expulsão: perde a escrita e a leitura; a resposta antiga continua legível para os outros.
      const kept = await createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'resposta que fica');
      await moderate(db, f.mod.id, f.mod.token, f.community, f.ana.id, 'expel', {});
      assert.equal(await status(createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'expulsa')), 404);
      assert.equal(await status(editReply(db, f.ana.id, f.ana.token, f.community, kept, 'expulsa')), 404);
      assert.equal(await threadRoot(db, f.ana.id, f.community, f.room, f.message), undefined);
      assert.equal((await listReplies(db, f.owner.id, f.message)).some(item => item.id === kept), true);
      // A moderação remove resposta de quem foi expulso.
      await removeReply(db, f.mod.id, f.mod.token, f.community, kept);
      // Bloqueio: some do fio de quem bloqueou, e o fio some se o autor da mensagem foi bloqueado.
      await createReply(db, f.novo.id, f.novo.token, f.community, f.room, f.message, 'resposta do bloqueado');
      await setBlock(db, f.owner.id, f.owner.token, f.novo.id, true);
      assert.equal((await listReplies(db, f.owner.id, f.message)).some(item => item.body === 'resposta do bloqueado'), false);
      assert.equal((await listReplies(db, f.mod.id, f.message)).some(item => item.body === 'resposta do bloqueado'), true);
      // Mensagem-mãe removida: fio só de leitura.
      await removeMessage(db, f.owner.id, f.owner.token, f.community, f.message);
      assert.equal(await status(createReply(db, f.mod.id, f.mod.token, f.community, f.room, f.message, 'tarde')), 409);
      assert.equal((await threadRoot(db, f.owner.id, f.community, f.room, f.message))?.removed, true);
    } finally { await close(); }
  });

  test(`${label}: cota única de envio, limite do fio e simultaneidade`, { skip }, async () => {
    const { db, close } = await open();
    const saved = process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE;
    process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE = '3';
    try {
      const f = await setup(db);
      // ana já mandou 1 mensagem (setup): mais 2 respostas fecham a cota de 3 por minuto (mensagens e respostas somam).
      await createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'um');
      await createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'dois');
      assert.equal(await status(createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'três')), 429);
      assert.equal(await status(sendCommunityMessage(db, f.ana.id, f.ana.token, f.community, f.room, 'mensagem')), 429);
      // Simultâneas da mesma conta: nunca passa da cota.
      const results = await Promise.all(Array.from({ length: 6 }, (_, index) => status(createReply(db, f.beto.id, f.beto.token, f.community, f.room, f.message, 'r' + index))));
      assert.equal(results.filter(code => code === 200).length, 3);
      assert.equal(results.filter(code => code === 429).length, 3);
    } finally {
      if (saved === undefined) delete process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE; else process.env.TALKBYTE_COMMUNITY_MESSAGES_PER_MINUTE = saved;
      await close();
    }
  });

  test(`${label}: tempo real do fio e contagens da sala com cursor composto`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      const hub = new LiveHub(db);
      const now = (await db.query<{ now: string }>(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now`)).rows[0].now;
      const { rows: [{ version }] } = await db.query<{ version: string }>('SELECT access_version::text AS version FROM community_member WHERE community_id=$1 AND account_id=$2', [f.community, f.beto.id]);
      const watcher = new FakeResponse();
      const thread: CommunityThreadConn = { kind: 'cthread', res: watcher.response, tokenHash: hashToken(f.beto.token), account: f.beto.id, community: f.community,
        room: f.room, parent: f.message, version, after: '0', cursor: '0', since: now, sinceId: '0', validatedAt: Date.now() };
      const roomRes = new FakeResponse();
      const roomConn: CommunityConn = { kind: 'community', res: roomRes.response, tokenHash: hashToken(f.beto.token), account: f.beto.id, community: f.community,
        room: f.room, version, after: '0', cursor: '0', since: now, sinceId: '0', rsince: now, rsinceId: '0', validatedAt: Date.now() };
      hub.add(thread);
      hub.add(roomConn);
      const reply = await createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'ao vivo');
      await createReply(db, f.mod.id, f.mod.token, f.community, f.room, f.message, 'segunda');
      await eventually(hub, () => watcher.events('message').length >= 2 && roomRes.events('replies').at(-1)?.total === 2, 'duas respostas e a contagem da sala');
      assert.deepEqual(watcher.events('message').map(item => item.body), ['ao vivo', 'segunda']);
      assert.deepEqual(roomRes.events('replies').at(-1), { id: f.message, total: 2 });
      await editReply(db, f.ana.id, f.ana.token, f.community, reply, 'ao vivo, editada');
      await eventually(hub, () => watcher.events('updated').length >= 1, 'edição entregue');
      await removeReply(db, f.mod.id, f.mod.token, f.community, reply);
      await eventually(hub, () => watcher.events('updated').length >= 2 && roomRes.events('replies').at(-1)?.total === 1, 'remoção e contagem final');
      const updates = watcher.events('updated');
      assert.equal(updates.length, 2);
      assert.deepEqual(updates[0], { id: reply, body: 'ao vivo, editada', edited: true, removed: false });
      assert.deepEqual(updates[1], { id: reply, body: null, edited: true, removed: true });
      assert.deepEqual(roomRes.events('replies').at(-1), { id: f.message, total: 1 });
      // Sem repetição: outro tick não reentrega.
      const before = watcher.frames.length;
      await settle(hub);
      assert.equal(watcher.events('updated').length, 2);
      assert.equal(watcher.events('message').length, 2);
      assert(watcher.frames.length >= before);
      // Bloqueio: o bloqueio troca a versão de acesso de quem bloqueou (o fluxo aberto é revogado e a tela recarrega);
      // o novo fluxo não recebe respostas nem alterações de quem foi bloqueado.
      await setBlock(db, f.beto.id, f.beto.token, f.ana.id, true);
      // hub.run() não faz nada se o tick agendado estiver rodando: espera o evento.
      await eventually(hub, () => /event: revoked/.test(watcher.frames), 'fluxo revogado');
      const after = await createReply(db, f.mod.id, f.mod.token, f.community, f.room, f.message, 'visível');
      const hidden = await createReply(db, f.ana.id, f.ana.token, f.community, f.room, f.message, 'oculta');
      const { rows: [{ version: fresh }] } = await db.query<{ version: string }>('SELECT access_version::text AS version FROM community_member WHERE community_id=$1 AND account_id=$2', [f.community, f.beto.id]);
      const second = new FakeResponse();
      const reopened: CommunityThreadConn = { kind: 'cthread', res: second.response, tokenHash: hashToken(f.beto.token), account: f.beto.id, community: f.community,
        room: f.room, parent: f.message, version: fresh, after: '0', cursor: '0', since: now, sinceId: '0', validatedAt: Date.now() };
      hub.add(reopened);
      await eventually(hub, () => second.events('message').some(item => item.id === after && item.body === 'visível'), 'resposta visível no fio reaberto');
      await settle(hub);
      assert.equal(second.events('message').some(item => item.body === 'oculta'), false);
      await editReply(db, f.ana.id, f.ana.token, f.community, hidden, 'oculta editada');
      await settle(hub);
      assert.equal(second.events('updated').some(item => item.id === hidden), false);
      watcher.frames = '';
      second.frames = '';
      const survivor = reopened;
      // Revogação: expulsar derruba o fio.
      await moderate(db, f.mod.id, f.mod.token, f.community, f.beto.id, 'expel', {});
      // hub.run() não faz nada se o tick agendado estiver rodando: espera o evento.
      await eventually(hub, () => /event: revoked/.test(second.frames), 'fluxo revogado');
      assert(survivor);
    } finally { await close(); }
  });

  test(`${label}: exportação traz as respostas e a exclusão da conta preserva o fio dos outros`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      await createReply(db, f.beto.id, f.beto.token, f.community, f.room, f.message, 'minha resposta exportável');
      const chunks: string[] = [];
      for await (const chunk of exportChunks(db, f.beto.id, { mode: 'portability' })) chunks.push(String(chunk));
      const text = chunks.join('');
      assert.match(text, /"community_replies"/);
      assert.match(text, /minha resposta exportável/);
      // O dono não apaga a conta enquanto outras pessoas têm respostas na comunidade.
      await db.query('UPDATE account SET deletion_due_at = clock_timestamp() - interval \'1 second\' WHERE id=$1', [f.owner.id]);
      const blocked = await eraseDueAccount(db, f.owner.id);
      assert.equal(blocked.ok, false);
      // Quem sai mantém o vínculo enquanto há respostas dele (o vínculo é a chave da resposta).
      await db.query('UPDATE account SET deletion_due_at = clock_timestamp() - interval \'1 second\' WHERE id=$1', [f.beto.id]);
      const done = await eraseDueAccount(db, f.beto.id);
      assert.equal(done.ok, true);
      assert.equal((await db.query('SELECT 1 FROM community_reply WHERE author_id=$1', [f.beto.id])).rows.length, 1);
      assert.equal((await db.query('SELECT 1 FROM community_member WHERE account_id=$1', [f.beto.id])).rows.length, 1);
    } finally { await close(); }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);
