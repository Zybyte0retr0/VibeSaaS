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
  CommunityError, createCommunity, createReply, decideReport, history, joinCommunity, listReplies, moderate, moderationQueue, removeMessage, removeReply,
  reportCommunity, sendCommunityMessage, setBlock, toggleCommunityReaction
} from '../apps/web/src/communities.ts';
import { eraseDueAccount, exportChunks } from '../apps/web/src/account-data.ts';
import { reactionCodes } from '../apps/web/src/reaction-codes.ts';

// Reações e denúncia de respostas nas comunidades (migrações 1063 e 1064). Contas e textos sintéticos. PGlite sempre; PostgreSQL com TALKBYTE_TEST_SOCKET.
const socket = process.env.TALKBYTE_TEST_SOCKET;
type Opened = { db: Database; close: () => Promise<void> };
async function pglite(): Promise<Opened> {
  const db = await openDatabase();
  return { db, close: () => db.close() };
}
async function postgres(): Promise<Opened> {
  const name = 'creact_' + randomBytes(6).toString('hex');
  const admin = new Client({ host: socket, port: 5432, user: 'postgres', database: 'postgres', ssl: false });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const db = await openPostgres(socket!, name, 'postgres');
  return { db, close: async () => { await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`); await admin.end(); } };
}
async function person(db: Database, name: string) {
  const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO account (name, email, password, registered_at)
    VALUES ($1, $2, 'fixture', clock_timestamp() - interval '2 hours') RETURNING id`, [name, `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@example.test`]);
  return { id: row.id, token: await createSession(db, row.id) };
}
const input = (name: string) => ({ name, description: 'Reações', topic: 'SI e AGI', language: 'geral', locale: 'português', visibility: 'public' });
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
// Espera até a condição valer (rodando o hub), com prazo generoso; falha com o estado se o prazo vence.
async function until(hub: LiveHub, check: () => boolean, what: string, ms = 20_000) {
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
  const out = await person(db, 'Fora');
  const community = await createCommunity(db, owner.id, owner.token, input('Dev com SI'));
  for (const who of [mod, ana, beto]) await joinCommunity(db, who.id, who.token, community);
  await moderate(db, owner.id, owner.token, community, mod.id, 'promote', {});
  const { rows: [room] } = await db.query<{ id: string }>("SELECT id FROM community_room WHERE community_id=$1 AND name='geral'", [community]);
  const message = await sendCommunityMessage(db, ana.id, ana.token, community, room.id, 'Alguém já testou agentes locais?');
  const reply = await createReply(db, beto.id, beto.token, community, room.id, message, 'Testei com Ollama.');
  return { owner, mod, ana, beto, out, community, room: room.id, message, reply };
}
const react = (db: Database, who: { id: string; token: string }, f: { community: string }, kind: 'message' | 'reply', id: string, code = 'up') =>
  toggleCommunityReaction(db, who.id, who.token, f.community, kind, id, code as 'up');

function suite(label: string, open: () => Promise<Opened>, skip = false) {
  test(`${label}: reagir na mensagem e na resposta alterna, conta e respeita a lista fechada`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      assert.deepEqual((await react(db, f.ana, f, 'message', f.message)).reactions, [{ code: 'up', count: 1, mine: true }]);
      const second = await react(db, f.beto, f, 'message', f.message, 'heart');
      assert.deepEqual(second.reactions, [{ code: 'up', count: 1, mine: false }, { code: 'heart', count: 1, mine: true }]);
      assert.deepEqual((await react(db, f.beto, f, 'message', f.message, 'heart')).reactions, [{ code: 'up', count: 1, mine: false }]);
      assert.deepEqual((await react(db, f.ana, f, 'reply', f.reply, 'done')).reactions, [{ code: 'done', count: 1, mine: true }]);
      // As seis reações da lista fechada são aceitas; qualquer outra é recusada antes de tocar o banco.
      for (const item of reactionCodes) assert.equal(await status(react(db, f.mod, f, 'message', f.message, item.code)), 200);
      assert.equal(await status(toggleCommunityReaction(db, f.mod.id, f.mod.token, f.community, 'message', f.message, 'x\'; DROP TABLE account;--' as 'up')), 404);
      assert.equal(await status(react(db, f.mod, f, 'message', 'abc')), 404);
      // As páginas trazem as contagens (e as marcas de quem lê), sem nomes.
      const room = (await history(db, f.mod.id, f.community, f.room))!;
      assert.equal(room[0].reactions?.find(item => item.code === 'up')?.count, 2);
      assert.equal(room[0].reactions?.find(item => item.code === 'up')?.mine, true);
      assert.equal(JSON.stringify(room[0].reactions).includes(f.ana.id), false);
      const replies = await listReplies(db, f.mod.id, f.message);
      assert.deepEqual(replies[0].reactions, [{ code: 'done', count: 1, mine: false }]);
      // Cada alvo marca o relógio da última reação (cursor do tempo real).
      assert((await db.query('SELECT 1 FROM community_message WHERE id=$1 AND reaction_changed_at IS NOT NULL', [f.message])).rows.length === 1);
    } finally { await close(); }
  });

  test(`${label}: quem não pode ler a sala não reage (silenciado, expulso, saiu, de fora, removido, bloqueado)`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      assert.equal(await status(react(db, f.out, f, 'message', f.message)), 404);
      assert.equal(await status(react(db, f.out, f, 'reply', f.reply)), 404);
      // Outra comunidade: o mesmo id não vale com o id de comunidade errado.
      const other = await createCommunity(db, f.out.id, f.out.token, input('Outra'));
      assert.equal(await status(toggleCommunityReaction(db, f.out.id, f.out.token, other, 'message', f.message, 'up')), 404);
      await moderate(db, f.mod.id, f.mod.token, f.community, f.beto.id, 'mute', { minutes: 30 });
      assert.equal(await status(react(db, f.beto, f, 'message', f.message)), 403);
      await moderate(db, f.mod.id, f.mod.token, f.community, f.beto.id, 'unmute', {});
      assert.equal(await status(react(db, f.beto, f, 'message', f.message)), 200);
      // Bloqueio: quem bloqueou não reage ao que a pessoa escreveu (a mensagem fica oculta) nem vê as reações dela.
      assert.equal(await status(react(db, f.mod, f, 'message', f.message, 'party')), 200);
      await setBlock(db, f.mod.id, f.mod.token, f.ana.id, true);
      assert.equal(await status(react(db, f.mod, f, 'message', f.message, 'eyes')), 404);
      assert.equal((await history(db, f.mod.id, f.community, f.room))!.length, 0);
      await setBlock(db, f.mod.id, f.mod.token, f.ana.id, false);
      await setBlock(db, f.mod.id, f.mod.token, f.beto.id, true);
      const seen = (await history(db, f.mod.id, f.community, f.room))![0].reactions!;
      assert.equal(seen.some(item => item.code === 'up'), false, 'a reação de quem o leitor bloqueou não conta para ele');
      assert.equal(seen.some(item => item.code === 'party'), true);
      const ana = (await history(db, f.ana.id, f.community, f.room))![0].reactions!;
      assert.equal(ana.find(item => item.code === 'up')?.count, 1, 'quem não bloqueou continua vendo a contagem');
      // Expulso não reage.
      await moderate(db, f.mod.id, f.mod.token, f.community, f.beto.id, 'expel', {});
      assert.equal(await status(react(db, f.beto, f, 'message', f.message, 'heart')), 404);
      // Removida: sem reação nova e as antigas somem junto com o texto.
      await removeMessage(db, f.mod.id, f.mod.token, f.community, f.message);
      assert.equal((await db.query('SELECT 1 FROM community_reaction WHERE message_id=$1', [f.message])).rows.length, 0);
      assert.equal(await status(react(db, f.ana, f, 'message', f.message)), 404);
      // A resposta de um fio cuja mensagem foi removida fica somente para leitura.
      assert.equal(await status(react(db, f.ana, f, 'reply', f.reply)), 404);
      // Resposta removida: o mesmo.
      const live = await createReply(db, f.ana.id, f.ana.token, f.community, f.room, await sendCommunityMessage(db, f.ana.id, f.ana.token, f.community, f.room, 'nova'), 'r');
      assert.equal(await status(react(db, f.ana, f, 'reply', live)), 200);
      await removeReply(db, f.ana.id, f.ana.token, f.community, live);
      assert.equal((await db.query('SELECT 1 FROM community_reply_reaction WHERE reply_id=$1', [live])).rows.length, 0);
      assert.equal(await status(react(db, f.ana, f, 'reply', live)), 404);
    } finally { await close(); }
  });

  test(`${label}: reações simultâneas da mesma conta nunca duplicam e o banco guarda um código por conta`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      const results = await Promise.all(Array.from({ length: 6 }, (_, index) => status(react(db, index % 2 ? f.ana : f.mod, f, 'message', f.message))));
      assert(results.every(code => code === 200 || code === 409), JSON.stringify(results));
      const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM community_reaction WHERE message_id=$1', [f.message]);
      assert(rows[0].n <= 2);
      await assert.rejects(db.query("INSERT INTO community_reaction (message_id, community_id, account_id, code) VALUES ($1,$2,$3,'texto-livre')", [f.message, f.community, f.ana.id]));
    } finally { await close(); }
  });

  test(`${label}: tempo real leva só contagens, na sala e no fio, sem as reações de pessoas bloqueadas`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      const hub = new LiveHub(db);
      const now = (await db.query<{ now: string }>(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now`)).rows[0].now;
      const version = async (who: { id: string }) => (await db.query<{ version: string }>('SELECT access_version::text AS version FROM community_member WHERE community_id=$1 AND account_id=$2', [f.community, who.id])).rows[0].version;
      const roomRes = new FakeResponse();
      const roomConn: CommunityConn = { kind: 'community', res: roomRes.response, tokenHash: hashToken(f.mod.token), account: f.mod.id, community: f.community,
        room: f.room, version: await version(f.mod), after: '0', cursor: '0', since: now, sinceId: '0', rsince: now, rsinceId: '0', validatedAt: Date.now() };
      const threadRes = new FakeResponse();
      const threadConn: CommunityThreadConn = { kind: 'cthread', res: threadRes.response, tokenHash: hashToken(f.mod.token), account: f.mod.id, community: f.community,
        room: f.room, parent: f.message, version: await version(f.mod), after: '0', cursor: '0', since: now, sinceId: '0', validatedAt: Date.now() };
      const otherRes = new FakeResponse();
      const otherThread: CommunityThreadConn = { kind: 'cthread', res: otherRes.response, tokenHash: hashToken(f.mod.token), account: f.mod.id, community: f.community,
        room: f.room, parent: '999999', version: await version(f.mod), after: '0', cursor: '0', since: now, sinceId: '0', validatedAt: Date.now() };
      hub.add(roomConn);
      hub.add(threadConn);
      hub.add(otherThread);
      await react(db, f.ana, f, 'message', f.message);
      await react(db, f.ana, f, 'reply', f.reply, 'heart');
      await until(hub, () => roomRes.events('reactions').length >= 2 && threadRes.events('reactions').length >= 1, 'eventos de reação');
      const onRoom = roomRes.events('reactions');
      assert.deepEqual(onRoom.find(item => item.kind === 'message'), { kind: 'message', id: f.message, reactions: [{ code: 'up', count: 1 }] });
      assert.deepEqual(threadRes.events('reactions'), [{ kind: 'reply', id: f.reply, reactions: [{ code: 'heart', count: 1 }] }]);
      assert.equal(otherRes.events('reactions').length, 0, 'outro fio não recebe');
      assert.equal(JSON.stringify([...onRoom, ...threadRes.events('reactions')]).includes(f.ana.id), false, 'nunca revela quem reagiu');
      // Desligar entrega zero reações (a barra some).
      await react(db, f.ana, f, 'message', f.message);
      await until(hub, () => roomRes.events('reactions').some(item => item.kind === 'message' && item.reactions.length === 0), 'contagem zerada');
      // Sem repetição: outro tick não reentrega.
      const total = roomRes.events('reactions').length;
      await hub.run(); await hub.run();
      assert.equal(roomRes.events('reactions').length, total);
      // Bloqueio: quem bloqueou Beto não recebe a contagem com a reação dele (a tela recarrega com a nova versão de acesso).
      await setBlock(db, f.mod.id, f.mod.token, f.beto.id, true);
      const fresh = new FakeResponse();
      const reopened: CommunityConn = { kind: 'community', res: fresh.response, tokenHash: hashToken(f.mod.token), account: f.mod.id, community: f.community,
        room: f.room, version: await version(f.mod), after: '0', cursor: '0', since: now, sinceId: '0', rsince: now, rsinceId: '0', validatedAt: Date.now() };
      hub.add(reopened);
      await react(db, f.beto, f, 'message', f.message, 'party');
      await react(db, f.ana, f, 'message', f.message, 'eyes');
      await until(hub, () => fresh.events('reactions').some(item => item.reactions.some((entry: { code: string }) => entry.code === 'eyes')), 'contagem sem bloqueados');
      assert.equal(fresh.events('reactions').some(item => item.reactions.some((entry: { code: string }) => entry.code === 'party')), false);
      // Expulsar derruba o fluxo (nenhuma reação chega depois).
      await moderate(db, f.owner.id, f.owner.token, f.community, f.mod.id, 'expel', {});
      await hub.run();
      assert.match(roomRes.frames, /event: revoked/);
    } finally { await close(); }
  });

  test(`${label}: exportação traz as reações e a exclusão da conta apaga as da conta (e só elas)`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      await react(db, f.beto, f, 'message', f.message, 'heart');
      await react(db, f.beto, f, 'reply', f.reply, 'done');
      await react(db, f.ana, f, 'message', f.message, 'up');
      const chunks: string[] = [];
      for await (const chunk of exportChunks(db, f.beto.id, { mode: 'access' })) chunks.push(String(chunk));
      const text = chunks.join('');
      assert.match(text, /"community_reactions"/);
      assert.match(text, /"community_reply_reactions"/);
      assert.match(text, /"heart"/);
      assert.match(text, /"done"/);
      assert.equal(text.includes('"up"'), false, 'a reação de outra pessoa não é exportada');
      await db.query('UPDATE account SET deletion_due_at = clock_timestamp() - interval \'1 second\' WHERE id=$1', [f.beto.id]);
      assert.equal((await eraseDueAccount(db, f.beto.id)).ok, true);
      assert.equal((await db.query('SELECT 1 FROM community_reaction WHERE account_id=$1', [f.beto.id])).rows.length, 0);
      assert.equal((await db.query('SELECT 1 FROM community_reply_reaction WHERE account_id=$1', [f.beto.id])).rows.length, 0);
      assert.equal((await db.query('SELECT 1 FROM community_reaction WHERE account_id=$1', [f.ana.id])).rows.length, 1);
      // Apagar a comunidade inteira (dono) leva as reações junto, pelas chaves em cascata.
      await db.query('DELETE FROM community WHERE id=$1', [f.community]);
      assert.equal((await db.query('SELECT 1 FROM community_reaction')).rows.length, 0);
    } finally { await close(); }
  });

  test(`${label}: denúncia de resposta de fio entra na fila, a moderação decide e a trilha registra`, { skip }, async () => {
    const { db, close } = await open();
    try {
      const f = await setup(db);
      // A própria resposta, resposta removida e quem está fora não denunciam.
      assert.equal(await status(reportCommunity(db, f.beto.id, f.beto.token, f.community, { reply: f.reply }, 'spam')), 404);
      assert.equal(await status(reportCommunity(db, f.out.id, f.out.token, f.community, { reply: f.reply }, 'spam')), 404);
      assert.equal(await status(reportCommunity(db, f.ana.id, f.ana.token, f.community, { reply: 'x' }, 'spam')), 404);
      assert.equal(await status(reportCommunity(db, f.ana.id, f.ana.token, f.community, { reply: f.reply }, 'inventado')), 400);
      assert.equal(await reportCommunity(db, f.ana.id, f.ana.token, f.community, { reply: f.reply }, 'harassment'), 'created');
      assert.equal(await reportCommunity(db, f.ana.id, f.ana.token, f.community, { reply: f.reply }, 'harassment'), 'duplicate');
      // Denunciar também a pessoa não colide com a denúncia da resposta.
      assert.equal(await reportCommunity(db, f.ana.id, f.ana.token, f.community, { account: f.beto.id }, 'abuse'), 'created');
      // Quem a moderação vê: texto da resposta, sem quem denunciou; membro comum não vê a fila.
      const queue = await moderationQueue(db, f.mod.id, f.community);
      const item = queue!.reports.find(entry => entry.reply_id === f.reply)!;
      assert.equal(item.excerpt, 'Testei com Ollama.');
      assert.equal(item.message_id, null);
      assert.equal(JSON.stringify(queue!.reports).includes(f.ana.id), false);
      assert.equal(await moderationQueue(db, f.ana.id, f.community), undefined);
      // Membro comum não decide; moderadora apaga a resposta, o caso fecha e a trilha registra.
      assert.equal(await status(decideReport(db, f.ana.id, f.ana.token, f.community, item.id, 'delete-message')), 403);
      await react(db, f.ana, f, 'reply', f.reply, 'up');
      assert.equal(await decideReport(db, f.mod.id, f.mod.token, f.community, item.id, 'delete-message'), true);
      const { rows: [row] } = await db.query<{ body: string | null; removed_by: string }>('SELECT body, removed_by FROM community_reply WHERE id=$1', [f.reply]);
      assert.equal(row.body, null);
      assert.equal(row.removed_by, f.mod.id);
      assert.equal((await db.query('SELECT 1 FROM community_reply_reaction WHERE reply_id=$1', [f.reply])).rows.length, 0);
      const { rows: [done] } = await db.query<{ state: string; decision: string }>('SELECT state, decision FROM community_report WHERE id=$1', [item.id]);
      assert.deepEqual(done, { state: 'actioned', decision: 'delete-message' });
      assert.equal((await db.query("SELECT 1 FROM community_action WHERE community_id=$1 AND action='delete-reply' AND actor_id=$2 AND target_id=$3", [f.community, f.mod.id, f.beto.id])).rows.length, 1);
      assert.equal(await status(decideReport(db, f.mod.id, f.mod.token, f.community, item.id, 'dismiss')), 409);
      // Resposta já removida não é denunciável.
      assert.equal(await status(reportCommunity(db, f.ana.id, f.ana.token, f.community, { reply: f.reply }, 'spam')), 404);
    } finally { await close(); }
  });
}

suite('PGlite', pglite);
suite('PostgreSQL', postgres, !socket);

test('migrações 1063 e 1064 são aditivas e a lista de reações do cliente coincide com a do servidor', async () => {
  const db = await openDatabase();
  try {
    const { rows } = await db.query<{ version: number }>('SELECT version FROM talkbyte_migration WHERE version IN (1063, 1064) ORDER BY version');
    assert.deepEqual(rows.map(row => row.version), [1063, 1064]);
    const { readFile } = await import('node:fs/promises');
    const script = await readFile('apps/web/public/community-reactions.js', 'utf8');
    for (const item of reactionCodes) assert(script.includes(`'${item.code}'`) && script.includes(`'${item.label}'`), item.code);
  } finally { await db.close(); }
});
